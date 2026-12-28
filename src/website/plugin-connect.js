// The plugin link store: member records, held posts, and the connect
// codes the site plugin API reads (identity redesign, Oct 31 2026).
// A code belongs to the person, not an RSN: the plugin reports the
// account being played with every sync, the API files data under
// that RSN, and playing an account is what verifies the link.
// Codes are stored hashed in data/plugin-sync/codes.json.
// /connect, the member self-serve code issuer, was removed on
// Dec 10, 2026 (owner ruling); no command issues codes anymore.
// Existing codes stay readable by the API, and leaver cleanup still
// revokes a departed member's code (revokeCodeFor below).
const fs = require('fs');
const path = require('path');
const {
  SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, StringSelectMenuBuilder, UserSelectMenuBuilder,
} = require('discord.js');
const { atomicWrite } = require('../store');
const config = require('../config');
const { getRsnEntry, removeRsn, markVerified, verifiedOwnerOf } = require('../rsn-links');
const { getPlayerIdentity } = require('../cards/wom');
const { normName } = require('../membership');
const layouts = require('../layouts');

const SYNC_DIR = path.join(__dirname, '..', '..', 'data', 'plugin-sync');
const CODES_FILE = path.join(SYNC_DIR, 'codes.json');
const MEMBERS_DIR = path.join(SYNC_DIR, 'members');
const HELD_FILE = path.join(SYNC_DIR, 'held.jsonl');
const FLAGS_FILE = path.join(__dirname, '..', '..', 'data', 'bot-flags.json');
// Hot-read flags: read fresh at each use so a data-dir edit lands without a
// rebuild. Missing or unreadable file means defaults.
function loadFlags() {
  const flags = { pluginLive: false };
  try {
    const parsed = JSON.parse(fs.readFileSync(FLAGS_FILE, 'utf8'));
    if (parsed && parsed.pluginLive === true) flags.pluginLive = true;
  } catch {}
  return flags;
}
const HELD_STATE_FILE = path.join(__dirname, '..', '..', 'data', 'held-state.json');

function loadCodes() {
  try {
    return JSON.parse(fs.readFileSync(CODES_FILE, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw err;
  }
}

function saveCodes(codes) {
  atomicWrite(CODES_FILE, codes);
}

function revokeCodeFor(discordId) {
  const codes = loadCodes();
  let removed = 0;
  for (const h of Object.keys(codes)) {
    if (codes[h].discordId === discordId) {
      delete codes[h];
      removed++;
    }
  }
  if (removed) saveCodes(codes);
  return removed;
}

// ─── Member records (written by the site plugin API) ─────────────────
function slugOf(rsn) {
  return rsn.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function recordPath(rsn) {
  return path.join(MEMBERS_DIR, `${slugOf(rsn)}.json`);
}

function readRecord(rsn) {
  try {
    return JSON.parse(fs.readFileSync(recordPath(rsn), 'utf8'));
  } catch {
    return null;
  }
}

// Release a record's owner stamp (self-unlink of a verified name, or a
// staff clear). The synced data stays; the next verified sync claims it.
function clearRecordOwner(rsn, discordId) {
  const record = readRecord(rsn);
  if (!record || record.discordId !== discordId) return false;
  record.discordId = null;
  atomicWrite(recordPath(rsn), record);
  return true;
}

// Does a member record carry data a real plugin sync wrote? A bare
// owner stamp with no synced data behind it proves nothing: before
// the Dec 16, 2026 fix (security hunt B-1), a website self-claim
// could stamp a record it had never played, and this reconcile then
// stamped the link verified off the stamp alone. Synced data -
// collection log entries, PBs, skill progress, slayer kills, diary
// completions - only lands when the plugin actually ran on the
// account under the member's code.
function recordHasSyncData(record) {
  const clogItems = (record.collectionLog || {}).items;
  if (clogItems && typeof clogItems === 'object' && Object.keys(clogItems).length) return true;
  if (record.personalBests && typeof record.personalBests === 'object' && Object.keys(record.personalBests).length) return true;
  const skills = (record.progress || {}).skills;
  if (skills && typeof skills === 'object' && Object.keys(skills).length) return true;
  const monsters = (record.slayerLog || {}).monsters;
  if (monsters && typeof monsters === 'object' && Object.keys(monsters).length) return true;
  if (record.diaries && Array.isArray(record.diaries.done) && record.diaries.done.length) return true;
  return false;
}

// Verified links come from member records now: a record stamped with a
// Discord id means that member played the RSN under their own code.
// Runs at startup so links catch up with whatever the API recorded.
// Also backfills each record's WOM player id (the rename anchor) the
// first time it is seen. Returns how many links changed.
async function reconcileVerifiedLinks() {
  let files = [];
  try {
    files = fs.readdirSync(MEMBERS_DIR).filter((f) => f.endsWith('.json'));
  } catch {
    return 0;
  }
  let changed = 0;
  // Departed skip (Dec 9, 2026): a departed member's plugin record
  // survives until the day-7 archive, but stamping its link verified
  // would un-park the name behind the cleanup case's back. Skip
  // anyone the shared departed index holds.
  const { buildGoneIndex, goneUser } = require('../actionable');
  const gone = buildGoneIndex();
  for (const file of files) {
    let record = null;
    try {
      record = JSON.parse(fs.readFileSync(path.join(MEMBERS_DIR, file), 'utf8'));
    } catch {
      continue;
    }
    if (!record || !record.discordId || !record.rsn) continue;
    if (goneUser(gone, record.discordId)) continue;
    let womId = typeof record.womId === 'number' ? record.womId : null;
    if (womId === null) {
      const ident = await getPlayerIdentity(record.rsn).catch(() => null);
      if (ident) {
        womId = ident.id;
        // The site plugin API writes this same record on every sync,
        // and a sync can land while the identity lookup is away.
        // Re-read the record and stamp the fresh copy: writing the
        // pre-lookup copy back would erase whatever the sync wrote.
        let fresh = null;
        try {
          fresh = JSON.parse(fs.readFileSync(path.join(MEMBERS_DIR, file), 'utf8'));
        } catch { /* unreadable: stamp the copy we have */ }
        if (fresh && typeof fresh === 'object') {
          if (fresh.rsn !== record.rsn || fresh.discordId !== record.discordId) {
            continue; // the record changed hands mid-lookup; the next sweep settles it
          }
          record = fresh;
        }
        if (typeof record.womId === 'number') {
          womId = record.womId; // someone else stamped it meanwhile
        } else {
          record.womId = womId;
          try {
            atomicWrite(path.join(MEMBERS_DIR, file), record);
          } catch { /* the stamp lands on a later sweep */ }
        }
      }
    }
    // B-1 gate (Dec 16, 2026): the stamp alone no longer verifies.
    // The record must carry data a real sync wrote (recordHasSyncData);
    // first syncs now verify through verifyFromHeldPosts below,
    // which reads the API's held-post log instead.
    if (!recordHasSyncData(record)) continue;
    if (markVerified(record.discordId, record.rsn, womId)) changed++;
  }
  return changed;
}

const HELD_VERIFY_STATE_FILE = path.join(__dirname, '..', '..', 'data', 'held-verify-state.json');

// B-1 bootstrap (Dec 16, 2026, security hunt): the API now refuses
// a first sync for an unverified RSN and appends the post to
// held.jsonl instead of stamping the record. That held post is the
// sync-code proof the link system always rested on - it exists only
// because a code-authenticated plugin reported the account being
// played - so the bot verifies the link from it, and the member's
// next sync lands. Two cases stay staff matters, never auto-verified:
// the record is owned by a different member, and the name sits on
// another member's link list (markVerified's H2 guard refuses those
// itself). Departed members are skipped like the reconcile above.
// A cursor (held-verify-state.json) keeps the hourly sweep from
// re-walking old lines; a line skipped over a rival claim that later
// clears is a staff link, surfaced by surfaceHeldPosts as before.
async function verifyFromHeldPosts() {
  let lines = [];
  try {
    lines = fs.readFileSync(HELD_FILE, 'utf8').split('\n').filter(Boolean);
  } catch {
    return 0;
  }
  let cursor = 0;
  try {
    cursor = JSON.parse(fs.readFileSync(HELD_VERIFY_STATE_FILE, 'utf8')).cursor || 0;
  } catch { /* first run */ }
  if (cursor > lines.length) cursor = lines.length;
  const { buildGoneIndex, goneUser } = require('../actionable');
  const gone = buildGoneIndex();
  let changed = 0;
  for (const line of lines.slice(cursor)) {
    cursor++;
    let entry = null;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry || !entry.discordId || !entry.rsn) continue;
    if (goneUser(gone, entry.discordId)) continue;
    const record = readRecord(entry.rsn);
    if (record && record.discordId && record.discordId !== entry.discordId) continue;
    let womId = record && typeof record.womId === 'number' ? record.womId : null;
    if (womId === null) {
      const ident = await getPlayerIdentity(entry.rsn).catch(() => null);
      if (ident) womId = ident.id;
    }
    if (markVerified(entry.discordId, entry.rsn, womId)) changed++;
  }
  try {
    atomicWrite(HELD_VERIFY_STATE_FILE, { cursor });
  } catch { /* the next sweep re-walks; markVerified is idempotent */ }
  return changed;
}

// ─── Guild snapshot for the site API (security fix M1) ───────────────
// The API no longer holds the bot token. It reads this file for member
// roles and role names. Atomic write, same store style as the rest.
const ROLES_SNAPSHOT_FILE = path.join(SYNC_DIR, 'roles-snapshot.json');

function buildRolesSnapshot(guild, members) {
  const out = { generatedAt: new Date().toISOString(), members: {}, roles: {} };
  for (const role of guild.roles.cache.values()) out.roles[role.id] = role.name;
  for (const m of members.values()) {
    out.members[m.id] = [...m.roles.cache.keys()].filter((id) => id !== guild.id);
  }
  return out;
}

async function publishRolesSnapshot(client) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) return false;
  const { getMembers } = require('../guild-cache');
  const members = await getMembers(guild, true);
  if (!members) return false; // fetch failed: keep the old file, it ages out
  atomicWrite(ROLES_SNAPSHOT_FILE, buildRolesSnapshot(guild, members));
  return true;
}

// ─── Staff log ────────────────────────────────────────────────────────
// The real Mod-Log channel, for every staff-log notice this module
// posts (plugin sync verified/held lines, unlink notices, and the
// rename notices rename-watch.js sends through staffLog). This is
// its own config key on purpose: config.channels.modLog points at
// Mod-And-Notes (the known trap - notes.js reads it deliberately,
// note posts belong there) and must never be used here. Same
// precedent as config.standingWatch.logChannelId and
// config.modmail.logChannelId. (Dec 16, 2026: these notices posted
// into the notes channel until the key split.)
function staffLogChannelId() {
  return (config.pluginConnect && config.pluginConnect.logChannelId) || null;
}

// Returns true only when the post actually landed (Dec 9, 2026):
// callers that advance a cursor over posted lines need the truth,
// not a swallowed failure.
async function staffLog(client, text) {
  try {
    const channel = await client.channels.fetch(staffLogChannelId());
    if (!channel) return false;
    await channel.send(text);
    return true;
  } catch (err) {
    console.warn('Staff log post failed:', err.message);
    return false;
  }
}

// Held posts: the API refuses a sync for an RSN owned by someone else
// and appends a line to held.jsonl. Surface each new line to the staff
// log once (cursor in data/held-state.json).
async function surfaceHeldPosts(client) {
  let lines = [];
  try {
    lines = fs.readFileSync(HELD_FILE, 'utf8').split('\n').filter(Boolean);
  } catch {
    return 0;
  }
  let reported = 0;
  try {
    reported = JSON.parse(fs.readFileSync(HELD_STATE_FILE, 'utf8')).reported || 0;
  } catch { /* first run */ }
  if (reported > lines.length) reported = lines.length;
  // The cursor advances only over CONFIRMED posts (Dec 9, 2026): a
  // failed staff-log send used to be counted as reported, so the
  // held line was never surfaced again. Stop at the first failure;
  // the next run retries from there. Unparseable lines are skipped
  // permanently (they can never post).
  let posted = 0;
  let cursor = reported;
  for (const line of lines.slice(reported)) {
    let entry = null;
    try { entry = JSON.parse(line); } catch { cursor++; continue; }
    // Since Dec 16, 2026 (B-1), a held line is usually a first sync:
    // verifyFromHeldPosts has already verified the link from the
    // same line by the time this runs, so say that instead of the
    // old rival-claim wording, which is kept for genuine conflicts.
    const verifiedNow = entry.rsn && verifiedOwnerOf(entry.rsn) === entry.discordId;
    const okPost = await staffLog(client, verifiedNow
      ? `Plugin sync: <@${entry.discordId}> played **${entry.rsn}** (${entry.field}) under their own code - ` +
        'the link is verified now, so the next sync lands. The first post was held, not merged.'
      : `Plugin sync held: <@${entry.discordId}> synced **${entry.rsn}** (${entry.field}), ` +
        'but that name is claimed by another member. Nothing was merged.');
    if (!okPost) break;
    posted++;
    cursor++;
  }
  if (cursor !== reported) {
    atomicWrite(HELD_STATE_FILE, { reported: cursor });
  }
  return posted;
}

// ─── Commands ─────────────────────────────────────────────────────────
// Find the stored form of a name on a member's list. Matching folds
// case, underscores and spaces through normName, the same fold every
// other name path uses: a caller holding a folded spelling of a name
// still finds the stored one (Dec 15, 2026, deep review B1).
function storedRsn(entry, wanted) {
  const target = normName(wanted);
  if (!target) return null;
  return entry.rsns.find((r) => normName(r) === target) || null;
}

// ─── Unlink cores (Dec 14, 2026) ────────────────────────────────
// The /unlink and /force-unlink slash commands were removed in the
// Dec 14, 2026 command restructure (owner order). The work itself
// lives on here, shared by the two button doors that replaced them:
// the /profile card's "Unlink my RSN" button (showoff hub) and the
// Staff Controls Force unlink flow below. Wording is the slash
// commands' own, unchanged.

// Unlink one of the caller's own RSNs. Returns { rsn, wasVerified },
// or null when the name is not on their link list.
async function unlinkOwnRsn(client, userId, wanted) {
  const entry = getRsnEntry(userId);
  const rsn = storedRsn(entry, wanted);
  if (!rsn) return null;
  const wasVerified = entry.verified.includes(rsn);
  removeRsn(userId, rsn);
  if (wasVerified) clearRecordOwner(rsn, userId);
  await staffLog(client,
    `<@${userId}> unlinked **${rsn}**${wasVerified ? ' (was verified; record owner stamp cleared)' : ''}.`);
  return { rsn, wasVerified };
}

function unlinkResultText(res) {
  return `**${res.rsn}** is unlinked.` + (res.wasVerified ? ' The name is free for someone else to link now.' : '');
}

// Staff clear of a member's RSN link + record claim. Returns
// { hadLink, cleared }.
async function forceUnlinkRsn(client, staffId, targetId, wanted) {
  const entry = getRsnEntry(targetId);
  const rsn = storedRsn(entry, wanted);
  const hadLink = Boolean(rsn);
  if (rsn) removeRsn(targetId, rsn);
  // Clear the record claim under the STORED spelling when the link
  // was found: a folded caller spelling must not leave the claim
  // half-cleared beside a surviving link (Dec 15, 2026, B1).
  const cleared = clearRecordOwner(rsn || wanted, targetId);
  await staffLog(client,
    `Staff clear by <@${staffId}>: **${wanted}** unlinked from <@${targetId}>` +
    `${hadLink ? '' : ' (no link found)'}${cleared ? '; record owner stamp cleared' : ''}.`);
  return { hadLink, cleared };
}

function forceUnlinkResultText(targetId, wanted, res) {
  return `Cleared **${wanted}** for <@${targetId}>.${res.hadLink ? '' : ' They had no link under that name.'}${res.cleared ? ' Saved plugin data cleared.' : ''}`;
}

// ─── Force unlink flow (Staff Controls button) ──────────────────
// The gate is the slash command's own: Administrator. Steps: pick
// the member (user select, never a typed ID), pick one of their
// linked RSNs, confirm, then forceUnlinkRsn runs.
function forceUnlinkGate(interaction) {
  return !!(interaction.memberPermissions && interaction.memberPermissions.has(PermissionFlagsBits.Administrator));
}

async function openForceUnlink(interaction) {
  if (!forceUnlinkGate(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  await interaction.reply({
    content: 'Pick the member to clear an RSN link for.',
    components: [new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder().setCustomId('forceunlink:member').setPlaceholder('Pick a member').setMaxValues(1),
    )],
    ephemeral: true,
  });
}

async function handleForceUnlinkSelect(interaction) {
  if (!forceUnlinkGate(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  const target = interaction.users && interaction.users.first();
  if (!target) return;
  const entry = getRsnEntry(target.id);
  const rsns = (entry && entry.rsns) || [];
  if (!rsns.length) {
    await interaction.reply({ content: `<@${target.id}> has no linked RSNs to clear.`, ephemeral: true, allowedMentions: { parse: [] } });
    return;
  }
  await interaction.reply({
    content: `Pick the RSN to clear for <@${target.id}>.`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`forceunlink:rsn:${target.id}`)
        .setPlaceholder('Pick an RSN')
        .addOptions(rsns.slice(0, 25).map((r) => ({ label: r.slice(0, 100), value: r }))),
    )],
    ephemeral: true,
    allowedMentions: { parse: [] },
  });
}

async function handleForceUnlinkRsnSelect(interaction) {
  if (!forceUnlinkGate(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  const targetId = interaction.customId.split(':')[2];
  const rsn = interaction.values && interaction.values[0];
  if (!targetId || !rsn) return;
  // The name rides in the confirm button's customId percent-encoded,
  // so it round-trips EXACTLY. The old spaces-to-underscores swap
  // corrupted real names containing underscores (Dake_st_farm came
  // back as "Dake st farm": the link survived while the record claim
  // was cleared - a half-unlink, Dec 15, 2026, deep review B1).
  await interaction.reply(forceUnlinkConfirmPayload(targetId, rsn));
}

// The confirm card, through the layout store ("Staff Controls —
// Force Unlink Confirm"). [RSN] fills with the name as shown; a
// name that percent-encodes differently in the button id makes the
// stored layout's id differ, so the routing check posts the
// built-in card for it.
function forceUnlinkConfirmPayload(targetId, rsn) {
  const enc = encodeURIComponent(rsn);
  const payload = {
    content: `Clear **${rsn}** for <@${targetId}>? This removes the link and clears the saved record claim.`,
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`forceunlink:confirm:${targetId}:${enc}`).setLabel('Clear it').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('forceunlink:cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    )],
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
  return layouts.applyLayout('Staff Controls — Force Unlink Confirm', payload, {
    slots: { RSN: String(rsn), 'User ID': String(targetId) },
  });
}

async function handleForceUnlinkButton(interaction) {
  const parts = interaction.customId.split(':');
  if (parts[1] === 'cancel') {
    await interaction.reply({ content: 'Cancelled.', ephemeral: true });
    return;
  }
  if (parts[1] !== 'confirm') return;
  if (!forceUnlinkGate(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  const targetId = parts[2];
  let wanted = parts[3] || '';
  try { wanted = decodeURIComponent(wanted); } catch { /* keep the raw segment */ }
  if (!targetId || !wanted) return;
  const res = await forceUnlinkRsn(interaction.client, interaction.user.id, targetId, wanted);
  await interaction.reply({ content: forceUnlinkResultText(targetId, wanted, res), ephemeral: true, allowedMentions: { parse: [] } });
}

// No slash commands: /unlink moved to the /profile card and
// /force-unlink to Staff Controls in the Dec 14, 2026 restructure.
const commands = [];

// Day-7 leaver close: move each RSN's record file out of the live members dir
// into members/../archive (same filename). A missing file is fine. Returns the
// number of files moved; throws on a real fs failure so the caller keeps the case open.
function archiveRecordsFor(rsns) {
  const archiveDir = path.join(path.dirname(MEMBERS_DIR), 'archive');
  let moved = 0;
  for (const rsn of rsns || []) {
    if (typeof rsn !== 'string' || !rsn.trim()) continue;
    const src = recordPath(rsn);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.renameSync(src, path.join(archiveDir, path.basename(src)));
    moved++;
  }
  return moved;
}

module.exports = { archiveRecordsFor, commands, revokeCodeFor, reconcileVerifiedLinks, verifyFromHeldPosts, surfaceHeldPosts, publishRolesSnapshot, buildRolesSnapshot, clearRecordOwner, slugOf, readRecord, recordPath, loadFlags, staffLog, staffLogChannelId, unlinkOwnRsn, unlinkResultText, forceUnlinkRsn, forceUnlinkResultText, openForceUnlink, handleForceUnlinkSelect, handleForceUnlinkRsnSelect, handleForceUnlinkButton, forceUnlinkConfirmPayload, storedRsn, _internals: { recordHasSyncData } };
