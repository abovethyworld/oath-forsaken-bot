// /connect: hands a member the ONE code that links the Oath Forsaken
// RuneLite plugin to their Discord account (identity redesign, Oct 31
// 2026). The code belongs to the person, not an RSN: the plugin reports
// the account being played with every sync, the API files data under
// that RSN, and playing an account is what verifies the link.
// Codes are stored hashed in data/plugin-sync/codes.json, the store the
// site plugin API reads.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { atomicWrite } = require('./store');
const config = require('./config');
const { getRsnEntry, removeRsn, markVerified } = require('./teams');
const { getPlayerIdentity } = require('./wom');

const SYNC_DIR = path.join(__dirname, '..', 'data', 'plugin-sync');
const CODES_FILE = path.join(SYNC_DIR, 'codes.json');
const MEMBERS_DIR = path.join(SYNC_DIR, 'members');
const HELD_FILE = path.join(SYNC_DIR, 'held.jsonl');
const FLAGS_FILE = path.join(__dirname, '..', 'data', 'bot-flags.json');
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
const HELD_STATE_FILE = path.join(__dirname, '..', 'data', 'held-state.json');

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

function hashCode(code) {
  return crypto.createHash('sha256').update(code).digest('hex');
}

// One live code per person: issuing a new one kills the old one.
function issueCode(discordId) {
  const code = crypto.randomBytes(24).toString('base64url');
  const codes = loadCodes();
  for (const h of Object.keys(codes)) {
    if (codes[h].discordId === discordId) delete codes[h];
  }
  codes[hashCode(code)] = { discordId, created: new Date().toISOString() };
  saveCodes(codes);
  return code;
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
  const { buildGoneIndex, goneUser } = require('./actionable');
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
        record.womId = womId;
        try {
          atomicWrite(path.join(MEMBERS_DIR, file), record);
        } catch { /* the stamp lands on a later sweep */ }
      }
    }
    if (markVerified(record.discordId, record.rsn, womId)) changed++;
  }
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
  const { getMembers } = require('./guild-cache');
  const members = await getMembers(guild, true);
  if (!members) return false; // fetch failed: keep the old file, it ages out
  atomicWrite(ROLES_SNAPSHOT_FILE, buildRolesSnapshot(guild, members));
  return true;
}

// ─── Staff log ────────────────────────────────────────────────────────
// Returns true only when the post actually landed (Dec 9, 2026):
// callers that advance a cursor over posted lines need the truth,
// not a swallowed failure.
async function staffLog(client, text) {
  try {
    const channel = await client.channels.fetch(config.channels.modLog);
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
    const okPost = await staffLog(client,
      `Plugin sync held: <@${entry.discordId}> synced **${entry.rsn}** (${entry.field}), ` +
      'but that record belongs to another member. Nothing was merged.');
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
async function connect(interaction) {
  const action = interaction.options.getString('action') || 'code';
  if (action === 'revoke') {
    const removed = revokeCodeFor(interaction.user.id);
    await interaction.reply({
      content: removed
        ? 'Your plugin code has been revoked. The plugin stops syncing until you get a new one.'
        : 'You have no active plugin code.',
      ephemeral: true,
    });
    return;
  }
  const code = issueCode(interaction.user.id);
  const entry = getRsnEntry(interaction.user.id);
  await interaction.reply({
    content:
      (loadFlags().pluginLive
        ? 'The clan plugin is live.\n\n'
        : 'The clan plugin is not live yet. This code will work when it launches.\n\n') +
      `Your plugin connect code:\n\`${code}\`\n` +
      'Paste it into the Connect Code setting in the Oath Forsaken RuneLite plugin. ' +
      'One code covers every account you play. The plugin reports the account you are ' +
      'logged into, and playing an account links it to you. ' +
      'Keep it to yourself: anyone with this code can sync as you. ' +
      'Run /connect again to replace it. The old code stops working.' +
      (entry.rsns.length ? '' : '\nNo RSN linked yet. It links itself the first time the plugin syncs.'),
    ephemeral: true,
  });
}

// Find the stored form of a name on a member's list (case-insensitive).
function storedRsn(entry, wanted) {
  const target = String(wanted || '').toLowerCase();
  return entry.rsns.find((r) => r.toLowerCase() === target) || null;
}

async function unlink(interaction) {
  const wanted = interaction.options.getString('rsn');
  const entry = getRsnEntry(interaction.user.id);
  const rsn = storedRsn(entry, wanted);
  if (!rsn) {
    await interaction.reply({ content: `**${wanted}** is not on your link list.`, ephemeral: true });
    return;
  }
  const wasVerified = entry.verified.includes(rsn);
  removeRsn(interaction.user.id, rsn);
  if (wasVerified) clearRecordOwner(rsn, interaction.user.id);
  await staffLog(interaction.client,
    `<@${interaction.user.id}> unlinked **${rsn}**${wasVerified ? ' (was verified; record owner stamp cleared)' : ''}.`);
  await interaction.reply({
    content: `**${rsn}** is unlinked.` + (wasVerified ? ' Its saved plugin data is cleared, so a new owner can claim the name.' : ''),
    ephemeral: true,
  });
}

async function forceUnlink(interaction) {
  if (!interaction.memberPermissions || !interaction.memberPermissions.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  const target = interaction.options.getUser('user');
  const wanted = interaction.options.getString('rsn');
  const entry = getRsnEntry(target.id);
  const rsn = storedRsn(entry, wanted);
  const hadLink = Boolean(rsn);
  if (rsn) removeRsn(target.id, rsn);
  const cleared = clearRecordOwner(wanted, target.id);
  await staffLog(interaction.client,
    `Staff clear by <@${interaction.user.id}>: **${wanted}** unlinked from <@${target.id}>` +
    `${hadLink ? '' : ' (no link found)'}${cleared ? '; record owner stamp cleared' : ''}.`);
  await interaction.reply({
    content: `Cleared **${wanted}** for <@${target.id}>.${hadLink ? '' : ' They had no link under that name.'}${cleared ? ' Saved plugin data cleared.' : ''}`,
    ephemeral: true,
  });
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('connect')
      .setDescription('Get the code that links the clan RuneLite plugin to your Discord')
      .addStringOption((o) =>
        o
          .setName('action')
          .setDescription('Get a code, or revoke your current one')
          .addChoices({ name: 'Get a code', value: 'code' }, { name: 'Revoke my code', value: 'revoke' })
      ),
    run: connect,
  },
  {
    data: new SlashCommandBuilder()
      .setName('unlink')
      .setDescription('Remove an RSN from your link list')
      .addStringOption((o) => o.setName('rsn').setDescription('The RSN to remove').setRequired(true)),
    run: unlink,
  },
  {
    data: new SlashCommandBuilder()
      .setName('force-unlink')
      .setDescription('Clear an RSN link and record claim for a member (Admin only)')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addUserOption((o) => o.setName('user').setDescription('The member').setRequired(true))
      .addStringOption((o) => o.setName('rsn').setDescription('The RSN to clear').setRequired(true)),
    run: forceUnlink,
  },
];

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

module.exports = { archiveRecordsFor, commands, issueCode, revokeCodeFor, reconcileVerifiedLinks, surfaceHeldPosts, publishRolesSnapshot, buildRolesSnapshot, clearRecordOwner, slugOf, readRecord, recordPath, loadFlags, staffLog };
