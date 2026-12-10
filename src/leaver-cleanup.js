// Leaver cleanup: when a member leaves the clan, a case opens and
// the reversible steps run at once, so nobody has to chase the
// pieces by hand and nothing lingers on the website or the rosters.
//
// Two triggers open a case:
//  - The member leaves the server (guildMemberRemove, wired in
//    index.js after the WOM sync snapshot, which reads the link
//    before this module parks it).
//  - Staff tap "Remove from clan" on the Website controls panel.
//
// Opening a case snapshots everything needed to undo it (standing,
// the raw RSN link, held access/rank roles, the CC rank name) into
// data/cleanup-cases.json, then:
//  - marks the membership record 'left' (every consumer already
//    reads that as no record: the website roster, the comp roster,
//    the seniority sync, the role watch),
//  - parks the RSN link inside the case (out of rsn-links.json),
//  - revokes the plugin connect code,
//  - snapshots the departure for the WOM removal alert
//    (src/departed.js),
//  - closes the member's open CC checklist entries (userId-keyed
//    AND RSN-keyed: a title entry filed for their unlinked RSN is
//    the same dead work) and adds one "Remove CC rank" entry for
//    the CC Updater,
//  - refreshes the comp roster.
// The profile comes off the website at the next export on its own,
// because the roster follows the record.
//
// The announcement is the checklist entry alone (owner ruling,
// Dec 9, 2026): a server leave posts no cleanup paragraph and no
// button in the checklist thread - the "Remove CC rank" entry
// reads exactly like a join entry. A panel removal still posts
// its paragraph with the Restore button: that removal is a staff
// call, and its undo stays a staff tap.
//
// Undo: if the member rejoins while a leave case is open, the
// restore runs on its own at rejoin - the standing, the link,
// the roles, and the seniority eligibility (the assigned marker
// is cleared, so the sync can rank them again) come back, the
// removal entry closes, and the case closes. A panel case keeps
// the button flow: its case post (and the rejoin offer, if the
// member leaves and returns) carries Restore, and a staff tap
// runs the same restore.
//
// Part 2 (closeExpiredCases, run daily from index.js): a case open
// for 7 days is closed - plugin records archived, a tombstone
// written to data/cleanup-closed.json without the link or role
// snapshot, the live case deleted, one staff line posted.
const fs = require('fs');
const path = require('path');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('./config');
const store = require('./store');
const { atomicWrite } = require('./store');
const { safeFetch, isStaff, needChannel } = require('./utils');
const { loadLinks } = require('./membership');
const { getRsnEntry, mutateRsnLinks } = require('./teams');
const { addEntry: addCcEntry, removeEntriesForUser } = require('./cc-checklist');
const { recordDeparture, clearDeparture } = require('./departed');
const { ACCESS_ROLE_IDS, roleIdsOf } = require('./role-watch');

const CASES_FILE = path.join(__dirname, '..', 'data', 'cleanup-cases.json');
const RANKS_FILE = path.join(__dirname, '..', 'data', 'rank-holders.json');
const CLOSED_FILE = path.join(__dirname, '..', 'data', 'cleanup-closed.json');
const CLOSE_AFTER_MS = 7 * 24 * 3600 * 1000;
const TAG = '[leaver-cleanup]';

// =====================================================================
// STAFF TEXT - approved Nov 29, 2026 (wording pass item 3).
// These strings were ruled on by the clan owner. They live here, in
// this one block, so wording changes land with a single edit. Posts go to the CC
// checklist thread with mentions parsing disabled - no pings.
// (The openedLeave string was removed Dec 9, 2026, owner ruling: a
// server leave no longer posts a paragraph at all.)
// =====================================================================
const TEXT = {
  openedPanel: (name, rsns) => `Cleanup: staff removed ${name} from the clan. Their record is marked left, their RSN link is on hold, and the comp roster has been updated. Remove CC rank is on the checklist.${rsns.length ? ` RSNs: ${rsns.join(', ')}.` : ''} Restore below undoes this if it was a mistake.`,
  rejoin: (name) => `Cleanup: ${name} is back in the server and their case is still open. Restore gives back their record, link, roles and rank eligibility.`,
  restored: (name) => `Cleanup: ${name} was restored - record, link, roles and rank eligibility are back. The case is closed.`,
  closed: (name, rsns) => `Cleanup: ${name}'s case closed after 7 days. Their RSN link is deleted and their plugin data is archived.${rsns.length ? ` RSNs: ${rsns.join(', ')}.` : ''}`,
};

// ---- Case store -------------------------------------------------------
// Only this feature's own file is ever written. A corrupt or
// missing file reads as "no open cases" rather than throwing (B20: corrupt = moved aside + alert).
function loadCases() {
  // B20: a missing file is "no open cases"; a corrupt one is moved aside and reported.
  return require('./store').loadJsonSafe(CASES_FILE, () => ({}), (raw) => raw && typeof raw === 'object' && !Array.isArray(raw));
}

function saveCases(cases) {
  fs.mkdirSync(path.dirname(CASES_FILE), { recursive: true });
  atomicWrite(CASES_FILE, cases && typeof cases === 'object' ? cases : {});
}

function getCase(userId) {
  const cases = loadCases();
  return cases[String(userId)] || null;
}

// ---- Snapshots ----------------------------------------------------------
// The member's RSNs: the link list plus the plugin-verified list,
// deduped, in recorded order (same merge as the role watch).
function rsnsOf(userId) {
  const entry = getRsnEntry(userId);
  const out = [];
  const seen = new Set();
  for (const rsn of [...(entry.rsns || []), ...(entry.verified || [])]) {
    if (typeof rsn !== 'string' || !rsn.trim()) continue;
    const key = rsn.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rsn.trim());
  }
  return out;
}

// Rank role ids from config, highest first.
function rankRoleIds() {
  return [...(config.seniorityRanks || [])]
    .sort((a, b) => b.minMonths - a.minMonths)
    .map((r) => r.roleId)
    .filter(Boolean);
}

// The CC rank name a member holds: their roles when a member object
// is at hand, else the last published rank-holders list. Null when
// they hold no rank either way.
function heldRankName(userId, member) {
  const held = member ? roleIdsOf(member) : new Set();
  const ranks = [...(config.seniorityRanks || [])].sort((a, b) => b.minMonths - a.minMonths);
  for (const r of ranks) {
    if (r.roleId && held.has(r.roleId)) return r.name.split(' ')[0];
  }
  if (member) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(RANKS_FILE, 'utf8'));
    if (Array.isArray(raw)) {
      const row = raw.find((x) => x && x.discordId === String(userId));
      if (row && typeof row.rank === 'string' && row.rank) return row.rank;
    }
  } catch { /* no published list yet */ }
  return null;
}

// The label roles (Iron Sworn / Unbound) and the type-of-iron mode
// roles the application flow grants, all read from config.
function labelAndModeRoleIds() {
  const roles = config.roles || {};
  const modeRoles = (config.teams && config.teams.modeRoles) || {};
  return [roles.iron, roles.main, ...Object.values(modeRoles)].filter(Boolean).map(String);
}

// The roles worth restoring: access roles (Member / Guest), the label
// and mode roles, plus seniority rank roles. Everything else a member
// wore is theirs to re-earn or staff's to re-grant by hand.
function restorableRoleIds(member) {
  if (!member) return [];
  const held = roleIdsOf(member);
  const wanted = new Set([...(ACCESS_ROLE_IDS || []), ...labelAndModeRoleIds(), ...rankRoleIds()]);
  return [...held].filter((id) => wanted.has(id));
}

function displayNameOf(member, userId) {
  if (member) return member.displayName || (member.user && member.user.username) || `user ${userId}`;
  return `user ${userId}`;
}

// ---- Posting --------------------------------------------------------------
function restoreRow(userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`cleanup:restore:${userId}`)
      .setLabel('Restore')
      .setStyle(ButtonStyle.Danger),
  );
}

async function postToChecklist(client, payload) {
  const threadId = config.ccChecklist && config.ccChecklist.threadId;
  if (!threadId || !client) return false;
  const channel = await needChannel(client, threadId, 'leaver-cleanup checklist thread');
  if (!channel || typeof channel.send !== 'function') return false;
  try {
    await channel.send({ allowedMentions: { parse: [] }, ...payload });
    return true;
  } catch (err) {
    console.error(`${TAG} checklist post failed:`, err.message);
    return false;
  }
}

function refreshCompRoster(guild) {
  try {
    require('./comp-roster').scheduleRefresh(guild);
  } catch (e) {
    console.error(`${TAG} comp roster refresh failed:`, e.message);
  }
}

// ---- Open a case ------------------------------------------------------------
// Runs the reversible steps for one departure. Returns the case, or
// null when there is nothing to clean (no member/guest record, or a
// case is already open). Never throws to its callers' detriment:
// each outside step is guarded and logged, and the snapshot is
// saved first so a half-finished open can still be restored.
async function openCase(client, guild, { userId, via, byId = null, member = null }) {
  try {
    if (!guild || !userId) return null;
    const guildId = guild.id || config.guildId;
    const rec = store.getMembership(guildId)[userId];
    if (!rec || (rec.standing !== 'member' && rec.standing !== 'guest')) return null;
    if (getCase(userId)) return null;

    const name = displayNameOf(member, userId);
    const rsns = rsnsOf(userId);
    const theCase = {
      openedAt: Date.now(),
      openedBy: via,
      by: byId,
      name,
      rsns,
      priorStanding: rec.standing,
      priorLink: loadLinks()[userId] || null,
      priorRank: heldRankName(userId, member),
      priorRoleIds: restorableRoleIds(member),
    };
    const cases = loadCases();
    cases[String(userId)] = theCase;
    saveCases(cases);

    store.setMembershipStanding(guildId, userId, 'left', 'cleanup');
    if (theCase.priorLink) {
      mutateRsnLinks((links) => { delete links[userId]; });
    }
    try {
      require('./plugin-connect').revokeCodeFor(userId);
    } catch (e) {
      console.error(`${TAG} connect code revoke failed:`, e.message);
    }
    if (rsns.length) recordDeparture(userId, name, rsns, via);
    await removeEntriesForUser(guild, userId, rsns)
      .catch((e) => console.error(`${TAG} checklist close failed:`, e.message));
    await addCcEntry(guild, userId, theCase.priorRank || 'None', 'Remove')
      .catch((e) => console.error(`${TAG} checklist entry failed:`, e.message));
    refreshCompRoster(guild);

    // A server leave announces itself with the checklist entry
    // alone (Dec 9, 2026 ruling - it mirrors a join entry). Only a
    // panel removal posts the paragraph + Restore button: that
    // removal is a staff call and its undo stays a staff tap.
    if (via === 'panel') {
      await postToChecklist(client, { content: TEXT.openedPanel(name, rsns), components: [restoreRow(userId)] });
    }
    console.log(`${TAG} case opened for ${userId} (${via})`);
    return theCase;
  } catch (err) {
    console.error(`${TAG} case open failed:`, err.message);
    return null;
  }
}

// Server leave (index.js guildMemberRemove, after the WOM sync
// snapshot). The departing member object still carries their roles.
async function onMemberLeave(client, member) {
  if (!member || !member.id) return false;
  const guild = member.guild || (client && client.guilds.cache.get(config.guildId));
  const opened = await openCase(client, guild, { userId: member.id, via: 'leave', member });
  return !!opened;
}

// Staff Remove on the Website controls panel. Fetches the member
// for the name/role snapshot when they are still in the server.
// After the case opens, the WOM sync hook files the removal case on
// the WOM Sync panel at once (owner ruling, Dec 8, 2026: a clan
// leave pings WOM Sync, same as a server leave) - the person may
// still be in the Discord server, so the daily sweep alone would
// never flag them. The hook never fails the removal.
async function onPanelRemove(client, guild, targetId, staffId) {
  if (!guild || !targetId) return null;
  let member = null;
  try {
    member = await safeFetch(guild.members.fetch(targetId), 'leaver-cleanup member fetch');
  } catch { /* not in the server anymore: snapshot from records */ }
  const opened = await openCase(client, guild, { userId: targetId, via: 'panel', byId: staffId, member });
  if (opened) {
    try {
      await require('./wom-sync-alerts').onClanRemove(client, {
        userId: targetId, name: opened.name, rsns: opened.rsns,
      });
    } catch (e) {
      console.error(`${TAG} WOM sync clan-remove alert failed:`, e.message);
    }
  }
  return opened;
}

// Rejoin (index.js guildMemberAdd): with a case still open, a
// leave case restores itself - the member is back, so the
// standing, link, roles and rank eligibility come back with no
// staff tap (Dec 9, 2026 ruling; restoreCase posts the short
// "restored" line itself). A panel case is a staff removal, so
// its undo stays a staff decision: the rejoin posts the restore
// offer, like before.
async function onMemberRejoin(client, member) {
  try {
    if (!member || !member.id) return false;
    const theCase = getCase(member.id);
    if (!theCase) return false;
    if (theCase.openedBy !== 'panel') {
      const guild = member.guild || (client && client.guilds.cache.get(config.guildId));
      return restoreCase(client, guild, member.id, member);
    }
    return postToChecklist(client, {
      content: TEXT.rejoin(theCase.name || displayNameOf(member, member.id)),
      components: [restoreRow(member.id)],
    });
  } catch (err) {
    console.error(`${TAG} rejoin handling failed:`, err.message);
    return false;
  }
}

// ---- Restore ------------------------------------------------------------------
// The undo: run automatically at rejoin for leave cases, and by
// the Restore button for panel cases. Puts back the standing, the
// parked link, the snapshot roles, and the seniority eligibility;
// closes the removal checklist entry; closes the case. Returns
// true when a case was restored. Never throws.
async function restoreCase(client, guild, userId, member) {
  try {
    if (!guild || !userId) return false;
    const guildId = guild.id || config.guildId;
    const theCase = getCase(userId);
    if (!theCase) return false;

    store.setMembershipStanding(guildId, userId, theCase.priorStanding || 'member', 'cleanup-restore');
    if (theCase.priorLink) {
      const parked = theCase.priorLink;
      mutateRsnLinks((links) => { links[userId] = parked; });
    }
    store.clearSeniorityAssigned(guildId, userId);
    clearDeparture(userId);
    if (member && member.roles && typeof member.roles.add === 'function') {
      const held = roleIdsOf(member);
      for (const roleId of theCase.priorRoleIds || []) {
        if (held.has(roleId)) continue;
        const role = guild.roles && guild.roles.cache ? guild.roles.cache.get(roleId) : null;
        if (!role) continue;
        await member.roles.add(roleId, 'Leaver cleanup restore')
          .catch((e) => console.error(`${TAG} role restore failed:`, e.message));
      }
    }
    await removeEntriesForUser(guild, userId)
      .catch((e) => console.error(`${TAG} checklist close failed:`, e.message));
    refreshCompRoster(guild);

    const cases = loadCases();
    delete cases[String(userId)];
    saveCases(cases);

    await postToChecklist(client, { content: TEXT.restored(theCase.name || `user ${userId}`) });
    console.log(`${TAG} case restored for ${userId}`);
    return true;
  } catch (err) {
    console.error(`${TAG} restore failed:`, err.message);
    return false;
  }
}

// ---- Day-7 close ----------------------------------------------------------
function loadClosed() {
  try {
    const raw = JSON.parse(fs.readFileSync(CLOSED_FILE, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  } catch { /* none yet */ }
  return {};
}

// B22: when a leaver case closes, drop that user's applications.json record
// (it only exists to feed Become a Member). Kept when they are a Friend now.
// Never throws.
function dropApplicationRecord(guild, userId) {
  try {
    const friendId = config.roles && config.roles.friend;
    const gid = (guild && guild.id) || config.guildId;
    const member = guild && guild.members && guild.members.cache ? guild.members.cache.get(userId) : null;
    if (friendId && member && member.roles && member.roles.cache && member.roles.cache.has(friendId)) return false;
    if (!store.getApplicationFull(gid, userId)) return false;
    store.removeApplication(gid, userId);
    return true;
  } catch (err) {
    console.error(`${TAG} application record drop failed for ${userId}:`, err.message);
    return false;
  }
}

// Closes every case open 7+ days (by openedAt). Per case: archive plugin
// records, write the tombstone (no priorLink / priorRoleIds), delete the
// live case, post one staff line. A failure in the first two leaves the
// case open. Idempotent; never throws. Returns the closed user ids.
async function closeExpiredCases(client, guild, now = Date.now()) {
  const closedIds = [];
  store.setHealthClient(client); // B20: hand Bot Health the client so queued corrupt-file alerts go out
  try {
    const due = Object.entries(loadCases())
      .filter(([, c]) => c && typeof c.openedAt === 'number' && now - c.openedAt >= CLOSE_AFTER_MS);
    for (const [userId, c] of due) {
      try {
        const rsns = Array.isArray(c.rsns) ? c.rsns : [];
        require('./plugin-connect').archiveRecordsFor(rsns);
        const closed = loadClosed();
        closed[userId] = {
          name: c.name, rsns, priorStanding: c.priorStanding, priorRank: c.priorRank,
          openedBy: c.openedBy, openedAt: c.openedAt, closedAt: now, closedBy: 'day-7 sweep',
        };
        fs.mkdirSync(path.dirname(CLOSED_FILE), { recursive: true });
        atomicWrite(CLOSED_FILE, closed);
        const cases = loadCases();
        delete cases[userId];
        saveCases(cases);
        closedIds.push(userId);
        dropApplicationRecord(guild, userId);
        console.log(`${TAG} case closed for ${userId} (day-7)`);
        await postToChecklist(client, { content: TEXT.closed(c.name || `user ${userId}`, rsns) });
      } catch (err) {
        console.error(`${TAG} day-7 close failed for ${userId}, case stays open:`, err.message);
      }
    }
  } catch (err) {
    console.error(`${TAG} day-7 sweep failed:`, err.message);
  }
  return closedIds;
}

// The Restore button (buttons.js routes kind 'cleanup'). Staff
// only, like the panel it undoes.
async function handleCleanupButton(interaction) {
  const [, action, targetId] = interaction.customId.split(':');
  if (action !== 'restore' || !targetId) return;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'That button is for staff only.', ephemeral: true });
    return;
  }
  if (!getCase(targetId)) {
    await interaction.reply({ content: 'That cleanup case is already closed.', ephemeral: true });
    return;
  }
  let member = null;
  try {
    member = await safeFetch(interaction.guild.members.fetch(targetId), 'leaver-cleanup restore fetch');
  } catch { /* handled below */ }
  if (!member) {
    await interaction.reply({
      content: `<@${targetId}> is not in the server right now, so their roles cannot be put back. The case stays open.`,
      ephemeral: true,
    });
    return;
  }
  const restored = await restoreCase(interaction.client, interaction.guild, targetId, member);
  await interaction.reply({
    content: restored
      ? `<@${targetId}> is restored - record, link, roles and rank eligibility are back.`
      : 'The restore did not finish. The case is still open; check the log.',
    ephemeral: true,
  });
}

module.exports = {
  dropApplicationRecord,
  TEXT,
  CASES_FILE,
  loadCases,
  saveCases,
  getCase,
  rsnsOf,
  heldRankName,
  restorableRoleIds,
  openCase,
  onMemberLeave,
  onPanelRemove,
  onMemberRejoin,
  restoreCase,
  closeExpiredCases,
  CLOSED_FILE,
  handleCleanupButton,
};
