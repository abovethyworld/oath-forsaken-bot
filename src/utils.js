// Shared utilities — consolidates duplicated helpers from across the codebase.
// Use these instead of copy-pasting. If you need a new shared helper, put it here.
const { PermissionFlagsBits } = require('discord.js');
const config = require('./config');

// ─── Theme ──────────────────────────────────────────────────────────
const ZAMORAK_RED = 0x6b0e0e;

// ─── Time constants ─────────────────────────────────────────────────
const DAY_MS = 24 * 3600 * 1000;
const MONTH_MS = 30.44 * DAY_MS;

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

// ─── Oath Forsakers ping role ───────────────────────────────────────
// Auto-assigned on join and approval. ID from config, not name.
function getPingRole(guild) {
  const roleId = config.roles?.oathForsakersId;
  return getRoleById(guild, roleId, 'Oath Forsakers');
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
  const botGuideId = config.channels?.botGuide;
  const staffId = config.roles?.staff?.[0];
  const initiateId = config.seniorityRanks?.find((r) => r.minMonths === 0)?.roleId;
  // Pre-linked applicants (application flow, Nov 5, 2026) already have
  // their names on file: telling them to hit Link RSN would be wrong.
  const linkBullet = linkedNames && linkedNames.length
    ? `• **Your RSN is already linked:** **${linkedNames.join(', ')}**`
    : `• Hit **Link RSN** in <#${botGuideId}> so the clan bot knows your name`;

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
    `• **Ping <@&${staffId}>** when you're ready for a clan chat invite`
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

module.exports = {
  fetchChannelById,
  needChannel,
  clampDesc,
  ZAMORAK_RED,
  DAY_MS,
  MONTH_MS,
  isStaff,
  isOwner,
  getRoleById,
  getPingRole,
  buildInitiateWelcome,
  buildPromotionWelcome,
  buildGuestWelcome,
  safeRoleAdd,
  safeRoleRemove,
  safeFetch,
  safeFetchResult,
};
