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
//    (src/leavers/departed.js),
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
// snapshot, the live case deleted. Nothing is posted: the rank work
// was finished when the person left (owner ruling, Dec 21, 2026).
const fs = require('fs');
const path = require('path');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, AuditLogEvent, ChannelType } = require('discord.js');
const config = require('../config');
const store = require('../store');
const events = require('../events');
const { atomicWrite } = require('../store');
const { safeFetch, isStaff, needChannel, deleteThreadNotification, DAY_MS } = require('../utils');
const { loadLinks } = require('../membership');
const { addEntry: addCcEntry, removeEntriesForUser } = require('../cc-checklist');
const { recordDeparture, clearDeparture, womIdsFromLinkEntry } = require('./departed');
const { normRsnName, getRsnEntry, mutateRsnLinks } = require('../rsn-links');
const { loadRankHolders } = require('../website/friends');
const { logDeparture } = require('./departure-log');
const caseCard = require('./case-card');
const { ACCESS_ROLE_IDS, roleIdsOf } = require('../staff/role-watch');
const layouts = require('../layouts');

// Leave kinds whose undo is a staff decision, never an automatic
// restore: a kick, a ban, and an unclassified leave (the audit log
// could not be read, so nobody restores on a guess).
const staffGatedKind = (kind) => kind === 'kick' || kind === 'ban' || kind === 'unknown';

const CASES_FILE = path.join(__dirname, '..', '..', 'data', 'cleanup-cases.json');
const CLOSED_FILE = path.join(__dirname, '..', '..', 'data', 'cleanup-closed.json');
const CLOSE_AFTER_MS = 7 * DAY_MS;
const TAG = '[leaver-cleanup]';

// =====================================================================
// STAFF TEXT - approved Nov 29, 2026 (wording pass item 3).
// These strings were ruled on by the clan owner. They live here, in
// this one block, so wording changes land with a single edit. Posts go to the CC
// checklist thread with mentions parsing disabled - no pings.
// (The openedLeave string was removed Dec 9, 2026, owner ruling: a
// server leave no longer posts a paragraph at all. The restored and
// day-7 closed strings went Dec 21, 2026, owner ruling: a cleanup
// notice that gives staff nothing to do does not post to that thread.
// Both posts here carry the Restore button.)
// =====================================================================
// Name once, RSN in brackets when it adds something.
const who = (name, rsns) => {
  const others = (rsns || []).filter((r) => r.toLowerCase() !== String(name).toLowerCase());
  return `**${name}${others.length ? ` (${others.join(', ')})` : ''}**`;
};
const TEXT = {
  openedPanel: (name, rsns) => `Staff removed ${who(name, rsns)} from the clan. Taking off their clan chat rank is on the checklist.\nIf this was a mistake, press Restore within 7 days.`,
  rejoin: (name, rsns) => `${who(name, rsns)} is back in the server but is no longer in the clan.\nPress Restore to put them back in the clan. If they should stay out, do nothing.`,
};

// ---- Case store -------------------------------------------------------
// Only this feature's own file is ever written. A corrupt or
// missing file reads as "no open cases" rather than throwing (B20: corrupt = moved aside + alert).

// Restores in flight (Dec 9, 2026): a restore awaits Discord calls;
// a leave landing mid-restore must not snapshot the half-restored
// state or file a second Remove entry under it. openCase waits for
// an in-flight restore of the same person to settle, then re-reads
// the world before deciding anything.
const restoring = new Set();

function loadCases() {
  // B20: a missing file is "no open cases"; a corrupt one is moved aside and reported.
  return require('../store').loadJsonSafe(CASES_FILE, () => ({}), (raw) => raw && typeof raw === 'object' && !Array.isArray(raw));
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
    const key = normRsnName(rsn);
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
  // The published rank-holders list, through the reader door in
  // src/website/friends.js (the store's snapshot read underneath,
  // STORE_BACKEND aware).
  const raw = loadRankHolders();
  if (Array.isArray(raw)) {
    const row = raw.find((x) => x && x.discordId === String(userId));
    if (row && typeof row.rank === 'string' && row.rank) return row.rank;
  }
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

// The restore offers post in the Leaver cases thread (Dec 25,
// 2026 ruling): the CC Rank Checklist thread is for rank updates
// only, and an offer is part of the case, not the checklist. An
// offer stands in a staff thread because a person takes its
// Restore tap - the case cards themselves post nowhere, their
// record is the surface. The thread is found by name under the
// staff hub or created once (the house find-or-create shape, as
// the reminder panel's threads use); nothing remembers its id,
// the name is the address.
// The removal wording of the restore offer, through the layout
// store ("Restore Offer"). The template carries the removal words,
// so only this wording takes a stored layout; the rejoin wording
// stays built-in.
function removalOfferPayload(name, rsns, userId) {
  const payload = { content: TEXT.openedPanel(name, rsns), components: [restoreRow(userId)] };
  const list = (rsns || []).filter(Boolean);
  return layouts.applyLayout('Restore Offer', payload, {
    slots: {
      'Member name': String(name),
      RSN: list.length ? list.join(', ') : String(name),
      'User ID': String(userId),
    },
  });
}

async function ensureLeaverThread(client) {
  try {
    if (!client) return null;
    const threadId = config.leavers && config.leavers.threadParentChannelId;
    if (!threadId) return null;
    const parent = await needChannel(client, threadId, 'leaver thread parent');
    if (!parent || !parent.threads) return null;
    const name = (config.leavers && config.leavers.threadName) || 'Leaver cases';
    let found = null;
    try {
      const active = await parent.threads.fetchActive();
      found = [...active.threads.values()].find((t) => t.name === name) || null;
    } catch { /* fall through to archived */ }
    if (!found) {
      try {
        const archived = await parent.threads.fetchArchived({ limit: 100 });
        found = [...archived.threads.values()].find((t) => t.name === name) || null;
      } catch { /* fall through to create */ }
    }
    if (!found) {
      try {
        found = await parent.threads.create({
          name,
          autoArchiveDuration: 10080,
          type: ChannelType.PublicThread,
          reason: 'Leaver restore offers',
        });
        await deleteThreadNotification(parent, found).catch(() => {});
      } catch (e) {
        console.error(`${TAG} could not create the leaver thread:`, e.message);
        return null;
      }
    }
    if (found && found.archived) { try { await found.setArchived(false); } catch { /* the next pass retries */ } }
    return found || null;
  } catch (e) {
    console.error(`${TAG} leaver thread ensure failed:`, e.message);
    return null;
  }
}

async function postToLeaverThread(client, payload) {
  if (!client) return false;
  const thread = await ensureLeaverThread(client);
  if (!thread || typeof thread.send !== 'function') return false;
  try {
    await thread.send({ allowedMentions: { parse: [] }, ...payload });
    return true;
  } catch (err) {
    console.error(`${TAG} leaver thread post failed:`, err.message);
    return false;
  }
}

// Restore offers post ONCE per case (fix pass, N2): the case
// carries the stamp, and every offer site (panel open, rejoin,
// reconcile) checks it before posting. Before this, the startup
// reconcile re-posted "back in the server" with a live Restore
// button for every open panel case on every boot - panel-case
// people usually never left, so the text was false and a stray tap
// could undo a deliberate removal.
function stampOfferPosted(userId) {
  const cases = loadCases();
  const c = cases[String(userId)];
  if (!c || c.offerPostedAt) return;
  c.offerPostedAt = Date.now();
  saveCases(cases);
}

// The WOM Sync panel recompute at the end of a leave / restore
// (Dec 9, 2026) is a subscription now (Stage 6): the case open and
// the restore announce member.left / member.returned, and the
// WOM Sync panel refresh is wired in src/events.js. The refresh
// does live WOM calls, so the announcement stays fire-and-forget
// exactly like the direct call was.

// ---- Open a case ------------------------------------------------------------
// Runs the reversible steps for one departure. Returns the case, or
// null when there is nothing to clean (no tracked presence, or a
// case is already open). Never throws to its callers' detriment:
// each outside step is guarded and logged, and the snapshot is
// saved first so a half-finished open can still be restored.
//
// Every call writes one departure log line (Dec 24, 2026): the
// outcome and, for a no-case outcome, the reason the gate read -
// a skipped departure used to leave no mark anywhere (Gap 1 and
// Gap 4 of the leaver tracking design). The case card opens at
// the end of a successful open (src/leavers/case-card.js).
async function openCase(client, guild, { userId, via, byId = null, member = null, leaveKind = null }) {
  const logLine = (outcome, reason, name) => {
    const best = name || displayNameOf(member, userId);
    logDeparture({
      userId, name: best === `user ${userId}` ? null : best, via, leaveKind, outcome, reason,
    });
  };
  try {
    if (!guild || !userId) { logLine('error', 'no guild or user id'); return null; }
    // A restore of this same person may be mid-flight (leave ->
    // rejoin -> leave inside a few seconds). Wait for it to settle
    // so the snapshot below reads the finished state, not the
    // half-restored one.
    for (let i = 0; i < 15 && restoring.has(String(userId)); i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const guildId = guild.id || config.guildId;
    const rec = store.getMembership(guildId)[userId];
    // Tracked presence (Dec 23, 2026): a case opens for anyone the
    // clan tracks, not only record holders. A Friend of the Clan
    // holds NO membership record by design (friend standing is the
    // cleared record - see standing-watch), so the old record-only
    // gate let a departing Friend slip through with no case, no
    // departed entry, and their RSN link left live (m o u z, left
    // Dec 23, 2026, nothing registered). Presence is any of: a
    // member/guest record, an RSN link, or the Friend role on the
    // departing member object. A person with none of the three is
    // not tracked and stays silent, exactly as before.
    const priorLink = loadLinks()[userId] || null;
    const hasRecord = !!rec && (rec.standing === 'member' || rec.standing === 'guest');
    const friendRoleId = config.roles && config.roles.friend;
    const hasFriendRole = !!member && !!friendRoleId && roleIdsOf(member).has(String(friendRoleId));
    if (!hasRecord && !priorLink && !hasFriendRole) {
      logLine('no-case', 'no tracked presence: no member or guest record, no RSN link, no Friend role');
      return null;
    }
    if (getCase(userId)) {
      logLine('already-open', 'a cleanup case is already open for this person');
      return null;
    }

    const name = displayNameOf(member, userId);
    const rsns = rsnsOf(userId);
    const theCase = {
      openedAt: Date.now(),
      openedBy: via,
      by: byId,
      name,
      rsns,
      priorStanding: hasRecord ? rec.standing : 'friend',
      priorLink,
      priorRank: heldRankName(userId, member),
      priorRoleIds: restorableRoleIds(member),
    };
    if (via === 'leave' && leaveKind) theCase.leaveKind = leaveKind;
    const cases = loadCases();
    cases[String(userId)] = theCase;
    saveCases(cases);

    store.setMembershipStanding(guildId, userId, 'left', 'cleanup');
    if (theCase.priorLink) {
      mutateRsnLinks((links) => { delete links[userId]; });
    }
    try {
      require('../website/plugin-connect').revokeCodeFor(userId);
    } catch (e) {
      console.error(`${TAG} connect code revoke failed:`, e.message);
    }
    // The departure snapshot also takes the WOM player ids the
    // parked link held (Dec 10, 2026): an id survives an in-game
    // rename, so the WOM removal alert can still match this member
    // after their names stop matching the group.
    if (rsns.length) recordDeparture(userId, name, rsns, via, womIdsFromLinkEntry(theCase.priorLink, rsns));
    // The entries this sweep is about to close, captured first: a
    // swept winner title entry takes its ccFiled guard with it, so
    // a restored winner's title can be filed again (and the 14-day
    // title-off never files a removal for a title never set).
    let sweptEntries = [];
    try {
      const { normName } = require('../membership');
      const rsnKeys = new Set(rsns.map((r) => normName(r)));
      sweptEntries = require('../cc-checklist').load().entries
        .filter((e) => e && (e.userId === String(userId) || (!e.userId && e.rsnKey && rsnKeys.has(e.rsnKey))));
    } catch { /* the guard clear below is best-effort */ }
    // The swept entries ride on the case (fix pass): the restore
    // re-files whatever is still owed - a pending rank-up swept here
    // used to vanish for good, so the member came back with the
    // Discord rank and the in-game rank a step behind.
    if (sweptEntries.length) {
      const reload = loadCases();
      if (reload[String(userId)]) {
        reload[String(userId)].sweptEntries = sweptEntries.map((e) => ({
          userId: e.userId || null, rsn: e.rsn || null,
          oldRank: e.oldRank || 'None', newRank: e.newRank,
        }));
        saveCases(reload);
      }
    }
    await removeEntriesForUser(guild, userId, rsns)
      .catch((e) => console.error(`${TAG} checklist close failed:`, e.message));
    // The champions guard clear for the swept entries is a
    // member.left subscriber now (Dec 23, 2026, fix-all round 2):
    // the swept entries ride the announcement below.
    // File-time re-check (Dec 12, 2026, audit must-fix): a rejoin
    // landing while this open was mid-flight restores the member
    // and closes the case behind us - and the checklist guard
    // exempts 'Remove' entries by design (a departure is their
    // whole purpose), so without this check the Remove still filed
    // and pinged CC Updaters to strip a present, restored member.
    // File only while THIS case is still the open one and the
    // record still says left; a newer case (the member left again)
    // files its own Remove from its own open.
    const caseNow = getCase(userId);
    const standingNow = store.getMembership(guildId)[userId];
    // Rank guard (Dec 22, 2026): the Remove entry is the CC
    // Updaters' "take their in-game rank away" job, so it files
    // only when the snapshot recorded a rank to take. Guests never
    // hold a CC rank and a member who left before their first rank
    // role landed holds none either - filing for them queued dead
    // work (haaqo: a guest, filed as "New -> Remove CC rank").
    // priorRank is the system's own record (heldRankName: the
    // rank roles, else the published rank-holders list), the same
    // record the restore's put-back already keys on.
    if (caseNow && caseNow.openedAt === theCase.openedAt && standingNow && standingNow.standing === 'left' && theCase.priorRank) {
      // The filing carries the case snapshot (Dec 14, 2026): the
      // member is gone and their link is parked above, so the
      // checklist cannot resolve a name or an RSN for the entry on
      // its own - without the snapshot the panel line rendered as
      // a bare user ID and a CC Updater could not tell whose rank
      // to remove. The name passes only when it is a real one (the
      // `user <id>` placeholder is not a name); the RSN prefers the
      // parked link's active name, else the case's first RSN.
      const linkActive = theCase.priorLink && typeof theCase.priorLink.active === 'string'
        ? theCase.priorLink.active
        : null;
      await addCcEntry(guild, userId, theCase.priorRank || 'None', 'Remove', {
        name: name !== `user ${userId}` ? name : null,
        rsn: linkActive && rsns.includes(linkActive) ? linkActive : (rsns[0] || null),
      }).catch((e) => console.error(`${TAG} checklist entry failed:`, e.message));
    } else if (!theCase.priorRank) {
      console.log(`${TAG} Remove CC rank filing skipped for ${userId}: no CC rank held (${theCase.priorStanding})`);
    } else {
      console.log(`${TAG} Remove CC rank filing skipped for ${userId}: the case was restored while the open was in flight`);
    }
    events.emit('member.left', { client, guild, userId, via, sweptEntries });

    // A server leave announces itself with the checklist entry
    // alone (Dec 9, 2026 ruling - it mirrors a join entry). Only a
    // panel removal posts the paragraph + Restore button: that
    // removal is a staff call and its undo stays a staff tap. The
    // offer posts in the Leaver cases thread (Dec 25, 2026).
    if (via === 'panel') {
      const posted = await postToLeaverThread(client, removalOfferPayload(name, rsns, userId));
      // That post IS this case's restore offer (fix pass, N2): stamp
      // it, so the startup reconcile never re-posts the offer.
      if (posted) stampOfferPosted(userId);
    }
    logLine('case-opened', null, name);
    // The case card (Dec 24, 2026): one card per leaving in the
    // leaver thread, legs seeded from this open's own writes. The
    // card never fails the case - openCard guards itself.
    await caseCard.openCard(client, guild, theCase, userId)
      .catch((e) => console.error(`${TAG} case card open failed:`, e.message));
    console.log(`${TAG} case opened for ${userId} (${via})`);
    return theCase;
  } catch (err) {
    console.error(`${TAG} case open failed:`, err.message);
    logLine('error', `case open failed: ${err.message}`);
    return null;
  }
}

// ---- Leave classification (Dec 9, 2026) -------------------------------
// A kick is not a voluntary leave: a kicked member who rejoins must
// not be silently auto-restored. The audit log says which happened
// (the bot runs with Administrator, so it can read it). The log
// entry lands a beat after the leave event, so the check waits
// briefly, then looks for a kick/ban entry targeting this member
// inside the last minute. Outcomes: 'voluntary' (log readable, no
// kick entry - or no audit surface at all, e.g. a test fake, where
// behaviour stays as it has always been), 'kick', or 'unknown'
// (the log exists but could not be read - treated like a kick:
// staff get the restore offer, nobody is auto-restored on a guess).
async function classifyLeave(member, opts = {}) {
  const guild = member && member.guild;
  if (!guild || typeof guild.fetchAuditLogs !== 'function') return 'voluntary';
  const delayMs = typeof opts.auditDelayMs === 'number' ? opts.auditDelayMs : 3000;
  if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  // The live path looks at the last minute (the entry lands with the
  // event). The reconcile classifies a departure it discovered late,
  // so it passes a wider window (bounded by when the member's
  // standing was last set) and a deeper page of the log.
  const limit = typeof opts.auditLimit === 'number' ? opts.auditLimit : 10;
  const windowMs = typeof opts.auditWindowMs === 'number' ? opts.auditWindowMs : 60 * 1000;
  try {
    const fetchLogs = opts.fetchAuditLogs || ((q) => guild.fetchAuditLogs(q));
    // A ban is recorded as its own kind (Dec 24, 2026): the two
    // are staff-gated alike at restore, but the record says which
    // one it was. A ban usually also drops the member, yet it
    // writes only the ban entry, so checking kick first is safe:
    // a kick-only leave matches the kick pass, a ban matches the
    // ban pass, and a leave with both reads as the kick that the
    // log shows first.
    for (const [type, kind] of [[AuditLogEvent.MemberKick, 'kick'], [AuditLogEvent.MemberBanAdd, 'ban']]) {
      const logs = await fetchLogs({ type, limit });
      const entries = logs && logs.entries ? [...logs.entries.values()] : [];
      const hit = entries.find((e) => e && e.target && String(e.target.id) === String(member.id)
        && Math.abs(Date.now() - (e.createdTimestamp || 0)) < windowMs);
      if (hit) return kind;
    }
    return 'voluntary';
  } catch (err) {
    console.error(`${TAG} audit log classification failed:`, err.message);
    return 'unknown';
  }
}

// Server leave (index.js guildMemberRemove, after the WOM sync
// snapshot). The departing member object still carries their roles.
async function onMemberLeave(client, member, opts = {}) {
  if (!member || !member.id) return false;
  const guild = member.guild || (client && client.guilds.cache.get(config.guildId));
  const leaveKind = await classifyLeave(member, opts);
  // The classification wait is a window where the member can rejoin
  // (fix pass, N6): if they are provably back in the server, opening
  // a case now would file a Remove entry for someone sitting here.
  // A failed fetch (they really are gone) reads as no member and the
  // open proceeds as before.
  if (guild && guild.members && typeof guild.members.fetch === 'function') {
    const back = await safeFetch(guild.members.fetch(member.id), 'leaver-cleanup leave recheck');
    if (back) {
      console.log(`${TAG} leave for ${member.id} skipped: they are already back in the server`);
      logDeparture({
        userId: member.id, name: displayNameOf(member, member.id), via: 'leave', leaveKind,
        outcome: 'skipped-returned', reason: 'already back in the server when the leave was processed',
      });
      return false;
    }
  }
  const opened = await openCase(client, guild, { userId: member.id, via: 'leave', member, leaveKind });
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
    // The WOM removal case files as a member.left subscriber
    // (Stage 6, src/events.js); the case open already announced
    // the event once for the panel refresh, so this announcement
    // carries the case snapshot and skips the second refresh.
    await events.emit('member.left', {
      client, guild, userId: targetId, via: 'panel', opened, skipPanelRefresh: true,
    });
  }
  return opened;
}

// Rejoin (index.js guildMemberAdd): with a case still open, a
// leave case restores itself - the member is back, so the
// standing, link, roles and rank eligibility come back with no
// staff tap (Dec 9, 2026 ruling), and posts nothing. A panel case is a staff removal, so
// its undo stays a staff decision: the rejoin posts the restore
// offer, like before.
async function onMemberRejoin(client, member) {
  try {
    if (!member || !member.id) return false;
    const theCase = getCase(member.id);
    if (!theCase) return false;
    // Panel removals and kick/ban/unclassified leaves are staff
    // calls: their undo stays a staff tap on the offer. A plain
    // voluntary leave restores itself.
    const staffGated = theCase.openedBy === 'panel'
      || staffGatedKind(theCase.leaveKind);
    if (!staffGated) {
      const guild = member.guild || (client && client.guilds.cache.get(config.guildId));
      return restoreCase(client, guild, member.id, member);
    }
    // A real rejoin is an event, not a boot: the offer posts for it
    // (once per rejoin), and the stamp then keeps the startup
    // reconcile from re-posting the same offer on later boots (N2).
    const posted = await postToLeaverThread(client, {
      content: TEXT.rejoin(theCase.name || displayNameOf(member, member.id), theCase.rsns),
      components: [restoreRow(member.id)],
    });
    if (posted) stampOfferPosted(member.id);
    return posted;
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
  if (!guild || !userId) return false;
  restoring.add(String(userId));
  try {
    const guildId = guild.id || config.guildId;
    const theCase = getCase(userId);
    if (!theCase) return false;

    // Was the Remove CC rank entry already actioned in game before
    // this restore? Read before the sweep below closes it: if it is
    // gone, the rank was actually removed, so the restore files the
    // put-back entry (None -> priorRank) after closing.
    let removeEntryOpen = true;
    try {
      removeEntryOpen = require('../cc-checklist').load().entries
        .some((e) => e && e.userId === String(userId) && e.newRank === 'Remove');
    } catch { /* unreadable panel: assume still open, file nothing extra */ }

    // A friend's standing IS the absence of a record: restoring a
    // friend case clears the 'left' marker the open wrote, rather
    // than writing a 'friend' record nothing else understands. The
    // Friend role itself is not in the role snapshot (it is not an
    // access, label, mode, or rank role), so it comes back by hand
    // the way it does today - this restore puts back the record
    // state and the link, and role watch sees a consistent
    // no-record Friend holder once staff re-add the role.
    if (theCase.priorStanding === 'friend') {
      store.clearMembershipStanding(guildId, userId);
    } else {
      store.setMembershipStanding(guildId, userId, theCase.priorStanding || 'member', 'cleanup-restore');
    }
    if (theCase.priorLink) {
      const parked = theCase.priorLink;
      // Never clobber a newer link: if the person (or staff) linked
      // a name while the case was open, that live link wins and the
      // parked snapshot is dropped, not restored over it.
      const current = loadLinks()[userId];
      if (current && JSON.stringify(current) !== JSON.stringify(parked)) {
        console.log(`${TAG} restore for ${userId}: a newer link exists, parked link not restored`);
      } else {
        mutateRsnLinks((links) => { links[userId] = parked; });
      }
    }
    store.clearSeniorityAssigned(guildId, userId);
    clearDeparture(userId);
    if (member && member.roles && typeof member.roles.add === 'function') {
      const held = roleIdsOf(member);
      // Panel cases: the member never left Discord, so a snapshot
      // role they no longer hold was taken off deliberately after
      // the snapshot (staff or another flow) - never re-add it.
      // Leave cases re-add the snapshot: a rejoining member holds
      // nothing and the snapshot is the record of what they had.
      const readd = theCase.openedBy === 'panel' ? [] : (theCase.priorRoleIds || []);
      for (const roleId of readd) {
        if (held.has(roleId)) continue;
        const role = guild.roles && guild.roles.cache ? guild.roles.cache.get(roleId) : null;
        if (!role) continue;
        await member.roles.add(roleId, 'Leaver cleanup restore')
          .catch((e) => console.error(`${TAG} role restore failed:`, e.message));
      }
    }
    await removeEntriesForUser(guild, userId)
      .catch((e) => console.error(`${TAG} checklist close failed:`, e.message));
    // Delete only THIS case (fix pass, N5): a leave that landed
    // during the restore may have opened a newer case behind it,
    // and deleting by userId alone would take the new case with it.
    const cases = loadCases();
    const current = cases[String(userId)];
    if (current && current.openedAt === theCase.openedAt) {
      delete cases[String(userId)];
      saveCases(cases);
    }

    // A leave that landed while this restore was running opened a
    // fresh case behind it (openCase waits for restores, then
    // re-reads). That case owns the person's state now - leave it,
    // and file no put-back for someone who is gone again.
    if (getCase(userId)) {
      console.log(`${TAG} case restored for ${userId}, and a newer case is already open`);
      return true;
    }

    // Filed only now, with the case closed: the checklist guard
    // (rightly) refuses entries for anyone with an open case.
    if (!removeEntryOpen && theCase.priorRank) {
      await addCcEntry(guild, userId, 'None', theCase.priorRank)
        .catch((e) => console.error(`${TAG} put-back entry failed:`, e.message));
    }

    // Re-file the entries the leave swept off the panel (fix pass):
    // a pending rank-up is still owed work now the member is back.
    // Title entries ride along - champions' own re-file dedupes
    // against them, and its guard was cleared at the sweep, so the
    // two paths converge on one entry either way.
    for (const se of theCase.sweptEntries || []) {
      if (!se || !se.newRank || se.newRank === 'Remove') continue;
      try {
        if (se.userId) {
          await addCcEntry(guild, se.userId, se.oldRank, se.newRank);
        } else if (se.rsn) {
          await require('../cc-checklist').addRsEntry(guild, se.rsn, se.oldRank, se.newRank);
        }
      } catch (e) {
        console.error(`${TAG} swept entry re-file failed:`, e.message);
      }
    }

    // The case card gains its Returned section (Dec 24, 2026):
    // the return lands on the same card, under the same proof
    // rules, instead of the card vanishing with the case.
    await caseCard.markReturned(client, guild, userId)
      .catch((e) => console.error(`${TAG} case card return mark failed:`, e.message));

    events.emit('member.returned', { client, guild, userId });
    console.log(`${TAG} case restored for ${userId}`);
    return true;
  } catch (err) {
    console.error(`${TAG} restore failed:`, err.message);
    return false;
  } finally {
    restoring.delete(String(userId));
  }
}

// ---- Day-7 close ----------------------------------------------------------
function loadClosed() {
  // B20 policy (Dec 16, 2026, security hunt B-6): a corrupt
  // tombstone file is quarantined and Bot Health told, never read
  // as empty - the next close would have saved over the departed
  // index's memory of who left.
  return require('../store').loadJsonSafe(CLOSED_FILE, () => ({}), (raw) => raw && typeof raw === 'object' && !Array.isArray(raw));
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
// live case. Nothing is posted to staff. A failure in the first two leaves the
// case open. Idempotent; never throws. Returns the closed user ids.
// Thirty days: the hard archive for a case with a leg nobody can
// finish (Design C's backstop - a banned account with a group
// name nobody can remove, say). The archive records which legs
// were unproven and posts one Bot Health entry; no pings.
const HARD_ARCHIVE_MS = 30 * DAY_MS;

async function closeExpiredCases(client, guild, now = Date.now(), deps = {}) {
  const closedIds = [];
  store.setHealthClient(client); // B20: hand Bot Health the client so queued corrupt-file alerts go out
  try {
    const due = Object.entries(loadCases())
      .filter(([, c]) => c && typeof c.openedAt === 'number' && now - c.openedAt >= CLOSE_AFTER_MS);
    for (const [userId, c] of due) {
      try {
        // Presence check (Dec 9, 2026): a leave case must never
        // close under someone sitting in the server - closing
        // deletes their link for good. If they are provably back,
        // the restore path runs instead (or, for a kick/unclassified
        // leave, the case simply stays open for staff). Unknown
        // presence closes as before. Panel cases are exempt: their
        // person is expected to be in the server.
        if (c.openedBy !== 'panel') {
          const { presenceOf } = require('../actionable');
          const present = await presenceOf(guild, userId);
          if (present === true) {
            console.log(`${TAG} day-7 close skipped for ${userId}: they are in the server`);
            if (!staffGatedKind(c.leaveKind)) {
              let member = null;
              try {
                member = await safeFetch(guild.members.fetch(userId), 'leaver-cleanup close presence fetch');
              } catch { /* no member object: the case stays open */ }
              if (member) await restoreCase(client, guild, userId, member);
            }
            continue;
          }
        }
        // Leg gate (Dec 24, 2026, leaver tracking design B): the
        // timer alone no longer closes a case. The case card is
        // refreshed from the stores and live reads, and the case
        // archives only when every leg reads Proven - the
        // tombstone is written from the card and carries a proof
        // time per leg. A case past thirty days with legs still
        // unproven hard-archives instead, with the unproven legs
        // recorded and one Bot Health entry (no pings).
        const gate = await caseCard.legGate(client, guild, userId, c, deps);
        const hardArchive = !gate.proven && now - c.openedAt >= HARD_ARCHIVE_MS;
        if (!gate.proven && !hardArchive) {
          console.log(`${TAG} day-7 close held for ${userId}: legs unproven (${gate.unproven.join(', ')})`);
          continue;
        }
        const rsns = Array.isArray(c.rsns) ? c.rsns : [];
        require('../website/plugin-connect').archiveRecordsFor(rsns);
        const closed = loadClosed();
        closed[userId] = {
          name: c.name, rsns, priorStanding: c.priorStanding, priorRank: c.priorRank,
          openedBy: c.openedBy, openedAt: c.openedAt, closedAt: now, closedBy: 'day-7 sweep',
          legs: caseCard.cardLegProofs(userId),
          ...(hardArchive ? { unprovenLegs: gate.unproven } : {}),
        };
        fs.mkdirSync(path.dirname(CLOSED_FILE), { recursive: true });
        atomicWrite(CLOSED_FILE, closed);
        const cases = loadCases();
        delete cases[userId];
        saveCases(cases);
        closedIds.push(userId);
        dropApplicationRecord(guild, userId);
        caseCard.markClosed(userId, hardArchive ? 'hard-archive' : 'proven', hardArchive ? gate.unproven : null);
        if (hardArchive) {
          const label = { record: 'Membership record', link: 'RSN link', connectCode: 'Plugin connect code', ccRank: 'CC rank', roles: 'Server roles', group: 'Wise Old Man group', website: 'Website card', trackedSet: 'Tracked set', seniority: 'Seniority clock', card: 'Case card' };
          await require('../bot-health').alertHealth(client, `case-hard-archive-${userId}`,
            `Leaver case: ${c.name || `user ${userId}`} archived at thirty days with legs unproven: `
            + `${gate.unproven.map((k) => label[k] || k).join(', ')}. The tombstone records the legs; the case card in the leaver thread carries the state.`)
            .catch(() => {});
          console.log(`${TAG} case hard-archived for ${userId} (30d, unproven: ${gate.unproven.join(', ')})`);
        } else {
          console.log(`${TAG} case closed for ${userId} (day-7, every leg proven)`);
        }
      } catch (err) {
        console.error(`${TAG} day-7 close failed for ${userId}, case stays open:`, err.message);
      }
    }
  } catch (err) {
    console.error(`${TAG} day-7 sweep failed:`, err.message);
  }
  return closedIds;
}

// ---- Missed-event reconcile (Dec 9, 2026) ------------------------------
// Discord events can be missed (bot down, gateway gap) - tonight a
// departure was only caught because a title push tripped over it.
// On startup and daily, the recorded world is compared against a
// fresh member fetch: a recorded member/guest who is not in the
// guild gets the full leave processing, and so does a link holder
// with no record (a Friend of the Clan - the link store is the
// only record of their presence, Dec 23, 2026); a person with an
// open case who IS in the guild gets the restore path (leave
// cases) or, for panel/kick cases, the staff offer - posted only
// when offerPanel is set (startup) and only once per case (the
// offerPostedAt stamp), so a boot never re-posts an offer that
// already stands.
//
// THE BRAKE (fix pass, N1 - the top item of the re-check): this is
// the one path that can act on the whole roster at once, so it
// refuses to act on a member list that looks wrong. The fetch is
// strict (a failed fetch aborts the run - never the stale-cache
// fallback), and before anything is processed the run counts what
// it WOULD do: if the fetched list covers under 80% of the recorded
// members, or one run would open leave cases for more than
// RECONCILE_MAX_LEAVES people, it processes NOTHING and alerts Bot
// Health. A real mass departure is then a staff decision, not an
// automation accident.
//
// Failures throw (fix pass): the job wrapper records the failure
// and alerts Bot Health. The old blanket catch recorded OK for a
// reconcile that never ran - the January safety net must not fail
// silently. Returns { leftProcessed, restored, offered, aborted }.
const RECONCILE_MAX_LEAVES = 5;
const RECONCILE_MIN_COVERAGE = 0.8;
async function reconcileMembership(client, guild, opts = {}) {
  const out = { leftProcessed: [], restored: [], offered: [], aborted: false };
  if (!client || !guild) return out;
  const { getMembersStrict, getLastMembersFetchError } = require('../guild-cache');
  let members = await getMembersStrict(guild);
  if (!members) {
    // Retry before giving up: at boot the member fetch fails while
    // the gateway is still settling (seen live at both fix-pass
    // deploys, Dec 9, 2026 - fetches succeed a minute or two in),
    // and a boot transient must not become a day-long failure
    // record. Every attempt is a NEW fetch - never the stale
    // cache - so the safety property is unchanged: if every
    // attempt fails, the reconcile still processes nothing, and
    // the thrown error carries the fetch's own message so the
    // Bot-Health alert says why.
    const delays = Array.isArray(opts.retryDelaysMs) ? opts.retryDelaysMs : [20000, 60000];
    for (const delayMs of delays) {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      members = await getMembersStrict(guild);
      if (members) break;
    }
  }
  if (!members) {
    const why = getLastMembersFetchError();
    throw new Error(`reconcile aborted: the member fetch failed${why ? ` (${why})` : ''}, so nothing was processed`);
  }
  const present = new Set(members.keys());
  const guildId = guild.id || config.guildId;
  const membership = store.getMembership(guildId) || {};
  const recorded = Object.entries(membership)
    .filter(([, rec]) => rec && (rec.standing === 'member' || rec.standing === 'guest'));
  const candidates = recorded
    .filter(([userId]) => !present.has(userId) && !getCase(userId))
    .map(([userId]) => userId);
  // Friend-presence leg (Dec 23, 2026): a link holder with no
  // member/guest record is tracked too. A Friend of the Clan holds
  // no record, so the record loop above can never see their missed
  // departure; the link store is the only place their presence is
  // written. Their case opens from the link, the same presence the
  // leave gate accepts. The brake below counts both legs together:
  // a wrong member list must not mass-open friend cases either.
  const recordedIds = new Set(recorded.map(([userId]) => userId));
  const linkCandidates = Object.keys(loadLinks())
    .filter((userId) => !recordedIds.has(userId) && !present.has(userId) && !getCase(userId));
  const allCandidates = [...candidates, ...linkCandidates];

  const coverage = recorded.length ? present.size / recorded.length : 1;
  if ((recorded.length >= 10 && coverage < RECONCILE_MIN_COVERAGE) || allCandidates.length > RECONCILE_MAX_LEAVES) {
    out.aborted = true;
    const why = `member list covers ${present.size} present vs ${recorded.length} recorded, and ${allCandidates.length} leave(s) would open (cap ${RECONCILE_MAX_LEAVES})`;
    console.error(`${TAG} reconcile BRAKE: ${why} - nothing processed`);
    try {
      await require('../bot-health').alertHealth(client, 'leaver-reconcile-brake',
        `Leaver reconcile stopped itself: ${why}. Nothing was processed. If a lot of people really left at once, their cases open on a staff word; otherwise the member list was wrong.`.slice(0, 300));
    } catch { /* alerting must never reach the reconcile */ }
    return out;
  }

  for (const [userId, c] of Object.entries(loadCases())) {
    if (!present.has(userId)) continue;
    const member = members.get(userId);
    const staffGated = c.openedBy === 'panel' || staffGatedKind(c.leaveKind);
    if (staffGated) {
      if (opts.offerPanel && !c.offerPostedAt) {
        const posted = await postToLeaverThread(client, {
          content: TEXT.rejoin(c.name || displayNameOf(member, userId), c.rsns),
          components: [restoreRow(userId)],
        });
        if (posted) {
          stampOfferPosted(userId);
          out.offered.push(userId);
        }
      }
      continue;
    }
    if (await restoreCase(client, guild, userId, member)) out.restored.push(userId);
  }

  for (const userId of allCandidates) {
    // A departure discovered late gets the same kick check as a
    // live one (fix pass): the audit window is bounded by when the
    // member's standing was last set, so only an entry from THIS
    // membership can match. kick/unknown cases are staff-gated at
    // restore time, exactly like a live kick - a downtime kick no
    // longer auto-restores as if it were a voluntary leave. A
    // link-only friend has no record to bound the window with, so
    // theirs is the minimum window, like a fresh record.
    const rec = membership[userId] || {};
    const sinceMs = typeof rec.at === 'number' ? Date.now() - rec.at : 0;
    const windowMs = Math.min(Math.max(sinceMs, 60 * 1000), 30 * 24 * 3600 * 1000);
    let leaveKind = null;
    try {
      leaveKind = await classifyLeave({ id: userId, guild }, { auditDelayMs: 0, auditWindowMs: windowMs, auditLimit: 25 });
    } catch { leaveKind = 'unknown'; }
    const opened = await openCase(client, guild, { userId, via: 'leave', member: null, leaveKind });
    if (opened) out.leftProcessed.push(userId);
  }
  if (out.leftProcessed.length || out.restored.length || out.offered.length) {
    console.log(`${TAG} reconcile: left=${out.leftProcessed.length} restored=${out.restored.length} offered=${out.offered.length}`);
  }
  return out;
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
  // Answer first: the fetch and the restore together can pass
  // Discord's 3-second window, and a restore that worked must not
  // read as "interaction failed".
  await interaction.deferReply({ ephemeral: true });
  let member = null;
  try {
    member = await safeFetch(interaction.guild.members.fetch(targetId), 'leaver-cleanup restore fetch');
  } catch { /* handled below */ }
  if (!member) {
    await interaction.editReply({
      content: `<@${targetId}> is not in the server right now, so their roles cannot be put back. The case stays open.`,
    });
    return;
  }
  const restored = await restoreCase(interaction.client, interaction.guild, targetId, member);
  await interaction.editReply({
    content: restored
      ? `<@${targetId}> is restored - record, link, roles and rank eligibility are back.`
      : 'The restore did not finish. The case is still open; check the log.',
  });
}

module.exports = {
  dropApplicationRecord,
  TEXT,
  removalOfferPayload,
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
  reconcileMembership,
  classifyLeave,
  staffGatedKind,
  CLOSE_AFTER_MS,
  HARD_ARCHIVE_MS,
  RECONCILE_MAX_LEAVES,
  RECONCILE_MIN_COVERAGE,
  CLOSED_FILE,
  handleCleanupButton,
};
