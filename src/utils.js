// Shared utilities — consolidates duplicated helpers from across the codebase.
// Use these instead of copy-pasting. If you need a new shared helper, put it here.
const { PermissionFlagsBits, MessageType, LabelBuilder, MessageFlags } = require('discord.js');
const config = require('./config');

// ─── Modal labels ─────────────────────────────────────────────────
// The current modal pattern (Dec 25, 2026, fix-everything batch):
// a text input rides inside a Label component that carries its
// label; the old ActionRow-wrapped input, whose label sat on the
// input itself, is the deprecated pattern. labelForTextInput wraps
// one built TextInputBuilder in its Label, moving the input's own
// label onto the Label and clearing it from the input, so every
// form keeps the exact label it had. Modals then take the wrapped
// inputs through addLabelComponents.
function labelForTextInput(input) {
  const data = input && typeof input.toJSON === 'function' ? input.toJSON() : {};
  const label = typeof data.label === 'string' ? data.label : '';
  if (input && input.data) input.data.label = undefined;
  return new LabelBuilder().setLabel(label).setTextInputComponent(input);
}

// ─── Theme ──────────────────────────────────────────────────────────
const ZAMORAK_RED = 0x6b0e0e;

// ─── Time constants ─────────────────────────────────────────────────
// The one home for the length constants (Dec 24, 2026 fold): every
// file reads these through here; a local re-declaration of a minute,
// hour, day, or month length anywhere else fails the structure
// guard's time rule.
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONTH_MS = 30.44 * DAY_MS;

// ─── Date formatting ────────────────────────────────────────────────
// The calendar-day long form (Dec 24, 2026 fold): a 'YYYY-MM-DD'
// day string rendered as "October 16, 2026". The day is a calendar
// day, not an instant, so it renders in UTC on purpose (the rule
// the Dec 24 Reminders fix pinned: instants render in
// America/New_York, calendar days in UTC). The staff card, the
// Reminders panel, and the quiet roster each carried a copy of
// this exact function; a fourth copy fails the structure guard's
// time rule.
function fmtDayLong(day) {
  if (!day) return null;
  const dt = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

// The display name to record for a member object, or null when the
// object carries none. Markdown bold markers are stripped: a stray
// ** in a nickname would corrupt every line the name appears on.
// The one home (Dec 27, 2026, overnight deep look): the CC checklist
// and the reminder panel each carried a byte-identical copy.
function displayNameOf(member) {
  if (!member) return null;
  const raw = member.displayName || (member.user && member.user.username) || member.username || null;
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/[*`]/g, '').trim();
  return name || null;
}

// The one home for the small Discord-shape helpers that panels kept
// copying (Dec 27, 2026, overnight deep look). Each stood identical
// in two or three modules; the copies now read through here.

// A Discord snowflake's creation time, or null for a non-snowflake.
const DISCORD_EPOCH = 1420070400000n;
function idTime(id) {
  if (typeof id !== 'string' || !/^\d{15,22}$/.test(id)) return null;
  try {
    return Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
  } catch {
    return null;
  }
}

// The set of role ids a member object carries, across the cache and
// plain-array shapes.
function roleIdsOf(member) {
  if (!member) return new Set();
  const cache = member.roles && member.roles.cache;
  if (cache && typeof cache.keys === 'function') return new Set([...cache.keys()]);
  if (Array.isArray(member.roles)) return new Set(member.roles);
  return new Set();
}

// True when a message's component tree carries a picture (a media
// gallery item, type 12, at any depth).
function messageHasPicture(message) {
  const walk = (list) => (Array.isArray(list) ? list : []).some(
    (c) => c && (c.type === 12 || walk(c.components)),
  );
  return walk(message && message.components);
}

// True when a message stands in the Components V2 card style.
function isCardStyle(message) {
  const flags = message && message.flags;
  if (!flags) return false;
  if (typeof flags.has === 'function') return flags.has(MessageFlags.IsComponentsV2);
  return (Number(flags) & MessageFlags.IsComponentsV2) !== 0;
}

// Fetch a panel's stored thread: { thread } when it stands, { gone }
// only on a proven Unknown Channel / Unknown Message answer, and
// { unknown } on any other failure (logged under the caller's tag).
// The proven-gone split matters: a transient blip must never fall
// through to a caller's search-and-create, which is how a briefly
// unreachable panel thread once got a duplicate.
async function fetchStoredThread(guild, id, tag) {
  const cached = guild.channels.cache.get(id);
  if (cached) return { thread: cached };
  try {
    return { thread: await guild.channels.fetch(id) };
  } catch (err) {
    if (err && (err.code === 10003 || err.code === 10008)) return { gone: true };
    console.error(`${tag} stored thread fetch failed:`, err.message);
    return { unknown: true };
  }
}

// ─── Staff check ────────────────────────────────────────────────────
// Single source of truth. Was duplicated in recruit.js and tickets.js.
function isStaff(interactionOrMember) {
  const member = interactionOrMember.member || interactionOrMember;
  const staffIds = config.roles?.staff || [];
  return (
    member.roles.cache.some((r) => staffIds.includes(r.id)) ||
    member.permissions?.has(PermissionFlagsBits.Administrator)
  );
}

// The staff rank a member holds, by name (Dec 26, 2026): the
// name of the highest staff role on them, priority in the order
// config.roles.staff lists them, read off the live role. This is
// the rank the clan chat holds them at while they hold the role
// (the CC checklist's staff rank hold keys off it). Null when
// they hold no staff role: an Administrator-only holder passes
// isStaff but has no staff rank name, so no hold can be named
// for them. Never throws.
function staffRankOf(interactionOrMember) {
  try {
    const member = (interactionOrMember && interactionOrMember.member) || interactionOrMember;
    if (!member || !member.roles || !member.roles.cache
      || typeof member.roles.cache.has !== 'function'
      || typeof member.roles.cache.get !== 'function') return null;
    const staffIds = (config.roles && config.roles.staff) || [];
    for (const id of staffIds) {
      if (!member.roles.cache.has(id)) continue;
      const role = member.roles.cache.get(id);
      const name = role && typeof role.name === 'string' ? role.name.trim() : '';
      if (name) return name;
    }
    return null;
  } catch {
    return null;
  }
}

// Owner only: the role config.roles.owner and nothing else. No
// Administrator bypass (isStaff has one on purpose; this does not).
function isOwner(interactionOrMember) {
  const member = interactionOrMember.member || interactionOrMember;
  const ownerId = config.roles?.owner;
  if (!ownerId || !member || !member.roles || !member.roles.cache) return false;
  return member.roles.cache.some((r) => r.id === ownerId);
}

// ─── Role lookup ────────────────────────────────────────────────────
// Find a role by ID from config. Falls back to name lookup with a warning
// (name lookups break silently on rename — prefer IDs).
function getRoleById(guild, roleId, fallbackName) {
  if (roleId) {
    const role = guild.roles.cache.get(roleId);
    if (role) return role;
  }
  if (fallbackName) {
    console.error(`Role ID ${roleId} not found, falling back to name lookup: "${fallbackName}"`);
    return guild.roles.cache.find((r) => r.name === fallbackName) || null;
  }
  return null;
}

// ─── The Forsaken ping role ───────────────────────────────────────
// Auto-assigned on join and approval. ID from config, not name.
// (Role renamed from "Oath Forsakers" to "The Forsaken", Dec 26, 2026.)
function getPingRole(guild) {
  const roleId = config.roles?.oathForsakersId;
  return getRoleById(guild, roleId, 'The Forsaken');
}

// ─── Initiate welcome message ───────────────────────────────────────
// Single source of truth. Was triple-duplicated in seniority.js,
// recruit.js, and tickets.js.
// Short welcome for a guest who has just become a member (already in
// the server, so no "joined" line or intro bullets). Emoji comes from the
// minMonths === 0 seniority entry; the label is the literal word Initiate.
function buildPromotionWelcome(userId) {
  const entry = config.seniorityRanks?.find((r) => r.minMonths === 0);
  const emoji = entry?.emoji;
  const emojiStr = emoji?.id ? `<:${emoji.name}:${emoji.id}>` : '';
  return (
    `${emojiStr} Initiate\n`.trimStart() +
    `⛧ ━━━━━━━━━━ ⛧\n\n` +
    `<@${userId}> has now become a member of Oath Forsaken.\n\n` +
    `⛧ Welcome officially to the Forsaken ⛧`
  );
}

function buildInitiateWelcome(userId, linkedNames) {
  const introduceId = config.channels?.introduceYourself;
  const introGuideId = config.channels?.introduceGuideMessage;
  // Link straight to the pinned intro guide post when its ID is configured.
  const introLink = introGuideId
    ? `https://discord.com/channels/${config.guildId}/${introduceId}/${introGuideId}`
    : null;
  const rolesId = config.channels?.roles;
  // The clan chat invite ping goes to Doorman, the door-duty role
  // (its config home is the application flow's ping role), not to
  // Lord of Chaos (owner's word, Dec 25, 2026).
  const doormanId = config.tickets?.applyPingRoleId;
  const initiateId = config.seniorityRanks?.find((r) => r.minMonths === 0)?.roleId;
  // Pre-linked applicants (application flow, Nov 5, 2026) already have
  // their names on file: telling them to hit Link RSN would be wrong.
  const linkBullet = linkedNames && linkedNames.length
    ? `• **Your RSN is already linked:** **${linkedNames.join(', ')}**`
    : '• Run /profile and hit **Link RSN** so the clan bot knows your name';

  return (
    `⛧ Welcome ⛧\n` +
    `⛧ ━━━━━━━━━━━━━━━━━━━━━━━━ ⛧\n` +
    `<@${userId}> has joined Oath Forsaken.\n\n` +
    `Welcome to Oath Forsaken! Glad you're here. Take a look around and make yourself at home.\n\n` +
    (introLink
      ? `• [**Drop an intro**](${introLink}) so we can get to meet you\n`
      : `• **Drop an intro** in <#${introduceId}> so we can get to meet you\n`) +
    `• **Pick what you would like to be pinged for** in <#${rolesId}>\n` +
    `${linkBullet}\n` +
    `• **Ping <@&${doormanId}>** when you're ready for a clan chat invite`
  );
}

// ─── Guest welcome message ────────────────────────────────────────
// Single source of truth for the guest welcome posted in #general.
function buildGuestWelcome(userId, linkedNames) {
  const guestId = config.roles?.guest;
  const introduceId = config.channels?.introduceYourself;
  const introGuideId = config.channels?.introduceGuideMessage;
  const introLink = introGuideId
    ? `https://discord.com/channels/${config.guildId}/${introduceId}/${introGuideId}`
    : null;
  const rolesId = config.channels?.roles;
  const contactId = config.recruit?.contactStaffChannelId;
  // The guest post carries no link bullet today; pre-linked guests
  // (application flow, Nov 5, 2026) get one line saying so.
  const linkedLine = linkedNames && linkedNames.length
    ? `• **Your RSN is already linked:** **${linkedNames.join(', ')}**\n`
    : '';

  return (
    `Welcome, <@${userId}>\n` +
    `⛧ ━━━━━━━━━━━━━━━━ ⛧\n` +
    `\n` +
    `The door's open. Come see what the forsaken built.\n\n` +
    (introLink
      ? `• [**Drop an intro**](${introLink})\n`
      : `• **Drop an intro** in <#${introduceId}>\n`) +
    `• **Pick what you would like to be pinged for** in <#${rolesId}>\n` +
    `${linkedLine}` +
    `• Join the clan chat as a guest any time: type **OathForsaken** in the guest tab\n` +
    `• Like what you see? To become an official member, hit Become a Member in <#${contactId}>`
  );
}
// The approval "what happens next" message (Dec 25, 2026,
// fix-everything batch): one message to the new member at approval
// carrying only the welcome post's own step lines, so a new member
// holds the first steps in one place instead of reading them out
// of the public welcome. Built FROM the welcome builders, line by
// line: every line here is a line the welcome already posts, word
// for word, and no wording exists here that the welcome does not
// carry. The member welcome gives the intro ask, the Roles pick,
// the Link RSN line (or the already-linked line), and the Doorman
// clan chat invite line; the guest welcome gives its own steps.
function buildApprovalNextSteps(userId, linkedNames, isGuest) {
  const welcome = isGuest
    ? buildGuestWelcome(userId, linkedNames)
    : buildInitiateWelcome(userId, linkedNames);
  return welcome.split('\n').filter((l) => l.startsWith('• ')).join('\n');
}

// Wraps role changes with hierarchy check and error logging.
// Returns true on success, false on failure.
async function safeRoleAdd(member, roleId, reason) {
  try {
    const role = member.guild.roles.cache.get(roleId);
    if (!role) {
      console.error(`safeRoleAdd: role ${roleId} not found`);
      return false;
    }
    const botMember = member.guild.members.me;
    if (botMember && role.position >= botMember.roles.highest.position) {
      console.error(`safeRoleAdd: cannot assign ${role.name} — bot role is below it`);
      return false;
    }
    await member.roles.add(roleId, reason);
    return true;
  } catch (err) {
    console.error(`safeRoleAdd failed for ${roleId}:`, err.message);
    return false;
  }
}

async function safeRoleRemove(member, roleId, reason) {
  try {
    await member.roles.remove(roleId, reason);
    return true;
  } catch (err) {
    console.error(`safeRoleRemove failed for ${roleId}:`, err.message);
    return false;
  }
}

// For .fetch() calls where null is a valid "not found" result.
// Only error code 10008 (Unknown Message) means "gone". Any other error
// (rate limit, 5xx, permissions, other unknown-* codes) is logged and
// returns null; callers that must not act on a transient failure use
// safeFetchResult to tell the two apart.
async function safeFetchResult(promise, label) {
  try {
    return { value: await promise, gone: false, error: null };
  } catch (err) {
    const gone = err.code === 10008;
    if (!gone) {
      console.error(`[safeFetch] ${label}:`, err.message);
    }
    return { value: null, gone, error: err };
  }
}

async function safeFetch(promise, label) {
  return (await safeFetchResult(promise, label)).value;
}

// Discord caps an embed description at 4096 characters; an over-long
// build fails the whole send. Builders clamp through here instead of
// discovering the limit in production.
const EMBED_DESC_MAX = 4096;
function clampDesc(text) {
  if (typeof text !== 'string' || text.length <= EMBED_DESC_MAX) return text;
  return text.slice(0, EMBED_DESC_MAX - 1) + '…';
}

// Fetch a channel or thread by id, cache first, or null when it
// cannot be fetched. Shared by the standing control panels
// (owner-controls, staff-controls) for their parent channel lookup;
// needChannel below is the variant that also unarchives and alerts.
async function fetchChannelById(guild, id) {
  let ch = null;
  if (id && guild && guild.channels) {
    ch = guild.channels.cache.get(id) || null;
    if (!ch) {
      try { ch = await guild.channels.fetch(id); } catch { ch = null; }
    }
  }
  return ch;
}

// B35: fetch a channel or thread the jobs depend on. Unarchives threads,
// and tells Bot Health (throttled per label) when it is missing, so a
// job never "succeeds" silently on a deleted or unreachable target.
// Returns the channel, or null when absent.
async function needChannel(client, id, label) {
  const { alertHealth } = require('./bot-health');
  let ch = null;
  if (id && client && client.channels) {
    try { ch = await client.channels.fetch(id); } catch { ch = null; }
  }
  if (!ch) {
    await alertHealth(client, `missing:${label}`, `Missing channel or thread for "${label}" (id ${id || 'not configured'}). The job skipped its post.`);
    return null;
  }
  if (typeof ch.isThread === 'function' && ch.isThread() && ch.archived) {
    try { await ch.setArchived(false); } catch (e) {
      await alertHealth(client, `missing:${label}`, `Thread for "${label}" is archived and could not be reopened: ${e.message}`);
      return null;
    }
  }
  return ch;
}

// ─── Thread-created notifications ───────────────────────────────────
// Standing rule (Dec 10, 2026): every time the bot creates a
// thread, delete the "started a thread" system message Discord drops
// in the parent channel, so parent channels stay clean. That message
// is type ThreadCreated (18) and its id equals the thread's id.
// Private threads and threads started from a message never produce a
// deletable one (the starter message is a real user message), so the
// strict type+id check below is what makes this safe to call at every
// thread site unconditionally.
const THREAD_CREATED_TYPE = MessageType.ThreadCreated; // 18

function isThreadCreatedMessage(message, threadId) {
  if (!message || threadId == null) return false;
  if (message.type !== THREAD_CREATED_TYPE) return false;
  if (String(message.id) === String(threadId)) return true;
  // Belt and braces: the system message also carries the thread.
  return !!(message.thread && String(message.thread.id) === String(threadId));
}

// Delete the thread-created system message for `thread` from its
// parent channel. Call as deleteThreadNotification(parent, thread) or
// deleteThreadNotification(thread) (parent resolved from the thread).
// Best-effort: any failure is logged and swallowed (returns false);
// a 429 is retried once after the retry delay. Never throws.
async function deleteThreadNotification(parent, thread, opts = {}) {
  const warn = opts.warn || ((m) => console.warn(m));
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let channel = parent;
  let threadId = thread && typeof thread === 'object' ? thread.id : thread;
  if (thread == null && parent && typeof parent === 'object') {
    // Single-argument form: the argument is the thread itself.
    threadId = parent.id;
    channel = parent.parent || null;
    if (!channel && parent.parentId && parent.client && parent.client.channels) {
      try { channel = await parent.client.channels.fetch(parent.parentId); } catch { channel = null; }
    }
  }
  if (!channel || !channel.messages || typeof channel.messages.fetch !== 'function' || threadId == null) {
    return false;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const msg = await channel.messages.fetch(String(threadId));
      if (!isThreadCreatedMessage(msg, threadId)) return false;
      await msg.delete();
      return true;
    } catch (err) {
      if (err && err.code === 10008) return false; // already gone
      const retryAfter = typeof (err && err.retryAfter) === 'number' ? err.retryAfter : null;
      const is429 = (err && (err.code === 429 || err.status === 429)) || retryAfter != null;
      if (is429 && attempt === 0) {
        const waitMs = retryAfter == null ? 1000 : (retryAfter > 100 ? retryAfter : retryAfter * 1000);
        await sleep(waitMs);
        continue;
      }
      warn(`[thread-notify] could not delete the thread notification for ${threadId}: ${err && err.message}`);
      return false;
    }
  }
  return false;
}

// One-time cleanup: delete every thread-created system message in a
// channel's recent history (boot sweep for the panel parents). Only
// type-18 messages are touched; panel and user messages never match.
// Returns the number deleted. Never throws.
async function sweepThreadNotifications(channel, opts = {}) {
  const warn = opts.warn || ((m) => console.warn(m));
  if (!channel || !channel.messages || typeof channel.messages.fetch !== 'function') return 0;
  let messages;
  try {
    messages = await channel.messages.fetch({ limit: opts.limit || 100 });
  } catch (err) {
    warn(`[thread-notify] sweep fetch failed in channel ${channel.id}: ${err && err.message}`);
    return 0;
  }
  const list = messages && typeof messages.values === 'function' ? [...messages.values()] : [];
  let deleted = 0;
  for (const msg of list) {
    if (!msg || msg.type !== THREAD_CREATED_TYPE) continue;
    try {
      await msg.delete();
      deleted += 1;
    } catch (err) {
      warn(`[thread-notify] sweep could not delete message ${msg.id}: ${err && err.message}`);
    }
  }
  return deleted;
}

// The bottom rung of the tenure ladder (config.seniorityRanks): the
// rank every new member starts at. Null when the ladder is missing
// or has no zero-month rung.
function bottomRankEntry() {
  const ladder = Array.isArray(config.seniorityRanks) ? config.seniorityRanks : [];
  return ladder.find((r) => r && r.minMonths === 0) || null;
}

// The short form of a ladder rank name ("Initiate", not the
// config's "Initiate (Under 1 month)"): the form rank-holders.json,
// the CC checklist and the in-game ranks use.
function rankShortName(name) {
  return name ? String(name).split(' ')[0] : null;
}

// The rank precedence list: the ladder keys, highest first, derived
// from config.seniorityRanks by minMonths and keyed through a
// rank-id map (config.seniority.rankIds). The one home for the
// precedence rule (Dec 24, 2026 fold): the seniority publish pass
// and the website friends sweep used to each carry their own copy
// of the ordered key list; a third copy anywhere fails the
// structure guard's rank rule.
function rankPrecedenceKeys(rankIdMap) {
  const ids = rankIdMap || (config.seniority || {}).rankIds || {};
  const keyByRoleId = new Map(Object.entries(ids).map(([k, id]) => [id, k]));
  const ladder = Array.isArray(config.seniorityRanks) ? [...config.seniorityRanks] : [];
  return ladder
    .filter((r) => r && r.roleId && keyByRoleId.has(r.roleId))
    .sort((a, b) => (b.minMonths || 0) - (a.minMonths || 0))
    .map((r) => keyByRoleId.get(r.roleId));
}

// The highest ladder rank a guild member holds right now, from
// their roles, as the capitalized key name ("Acolyte"): the form
// the website roster publishes (seniority.json, rank-holders.json).
// rankIdMap maps ladder keys to role ids (config.seniority.rankIds).
// Null when they hold none or the member's roles cannot be read.
function heldRankOf(member, rankIdMap) {
  try {
    if (!member || !member.roles || !member.roles.cache || typeof member.roles.cache.has !== 'function') return null;
    const ids = rankIdMap || (config.seniority || {}).rankIds || {};
    for (const key of rankPrecedenceKeys(ids)) {
      if (ids[key] && member.roles.cache.has(ids[key])) {
        return key.charAt(0).toUpperCase() + key.slice(1);
      }
    }
    return null;
  } catch {
    return null;
  }
}

// The ladder rank a guild member holds right now, from their roles,
// in short form. Highest rung held wins. Null when they hold none
// or the member's roles cannot be read.
function heldRankShortOf(member) {
  try {
    if (!member || !member.roles || !member.roles.cache || typeof member.roles.cache.has !== 'function') return null;
    const ladder = Array.isArray(config.seniorityRanks) ? config.seniorityRanks : [];
    let best = null;
    for (const r of ladder) {
      if (r && r.roleId && member.roles.cache.has(r.roleId) && (!best || (r.minMonths || 0) > (best.minMonths || 0))) best = r;
    }
    return best ? rankShortName(best.name) : null;
  } catch {
    return null;
  }
}

module.exports = {
  bottomRankEntry,
  rankShortName,
  rankPrecedenceKeys,
  heldRankOf,
  heldRankShortOf,
  fmtDayLong,
  displayNameOf,
  idTime,
  roleIdsOf,
  messageHasPicture,
  isCardStyle,
  fetchStoredThread,
  fetchChannelById,
  needChannel,
  THREAD_CREATED_TYPE,
  isThreadCreatedMessage,
  deleteThreadNotification,
  sweepThreadNotifications,
  clampDesc,
  ZAMORAK_RED,
  MINUTE_MS,
  HOUR_MS,
  DAY_MS,
  MONTH_MS,
  isStaff,
  staffRankOf,
  isOwner,
  getRoleById,
  getPingRole,
  labelForTextInput,
  buildInitiateWelcome,
  buildPromotionWelcome,
  buildGuestWelcome,
  buildApprovalNextSteps,
  safeRoleAdd,
  safeRoleRemove,
  safeFetch,
  safeFetchResult,
};
