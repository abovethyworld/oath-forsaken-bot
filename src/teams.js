// Team finder: button panel -> activity picker -> per-activity form ->
// listing embed with Join/Leave or role-claim buttons. Organizer gets
// Close Team (organizer or staff).
// State lives in data/teams.json, same pattern as bounties.
const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  PermissionFlagsBits,
  AttachmentBuilder,
  escapeMarkdown,
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { atomicWrite } = require('./store');
const { isStaff, ZAMORAK_RED, DAY_MS, clampDesc } = require('./utils');
const { postOrEdit } = require('./panel-store');
const { getStats, getCachedStats } = require('./cards/wom');
const { getClogPage, getCachedClogPage } = require('./cards/runeprofile');
const { RSN_SHAPE } = require('./membership');

const STATE_FILE = path.join(__dirname, '..', 'data', 'teams.json');

// Server emoji IDs used across the panel and listings. Centralized so an
// emoji rotation only needs one edit.
const EMOJI = (config.teams && config.teams.emojis) || {};
const emojiTag = (name) => `<:${name}:${EMOJI[name]}>`;
const EXPIRE_MS = 24 * 3600 * 1000; // unfilled teams and closed listings die after 24h

// BA role emojis (default Discord emojis, no server slots used).
const BA_ROLE_EMOJI = { Attacker: '⚔️', Collector: '🥚', Defender: '🛡️', Healer: '➕', Flex: '🃏' };

// ─── Activity templates ─────────────────────────────────────────────
// size: null = open/mass (no cap, never fills). {min,max} = organizer
// picks a number via buttons. {fixed:n} = fixed headcount, no input needed.
// roles: exclusive claim slots (ToB, BA) or pick-style (Yama: each
// player picks Mage or Melee, both can pick the same).
// pre: button step shown before the step flow (mode toggles).
const ACTIVITIES_BASE = {
  toa: {
    name: 'Tombs of Amascut Normal', short: 'Tombs of Amascut Normal', category: 'raids',
    size: { min: 1, max: 8 }, fillPing: true, partyHub: true,
  },
  toa_expert: {
    name: 'Tombs of Amascut Expert', short: 'Tombs of Amascut Expert', category: 'raids',
    size: { min: 1, max: 8 }, fillPing: true, partyHub: true,
  },
  cox: {
    name: 'Chambers of Xeric', short: 'CoX', category: 'raids',
    fillPing: true, partyHub: true,
  },
  cox_cm: {
    name: 'Chambers of Xeric CM', short: 'CoX CM', category: 'raids',
    fillPing: true, partyHub: true,
  },
  tob: {
    name: 'Theatre of Blood', short: 'ToB', category: 'raids',
    fillPing: true, partyHub: true, pre: 'tobScale',
    roleMode: 'exclusive',
    rolesByPre: {
      '3s': ['Mage', 'RDPS', 'MDPS'],
      '4s': ['Mage', 'North FZ', 'RDPS', 'MDPS'],
      '5s': ['Mage', 'North FZ', 'RDPS', 'MDPS 1', 'MDPS 2'],
    },
  },
  tob_hard: {
    name: 'Hard Mode Theatre of Blood', short: 'ToB Hard Mode', category: 'raids',
    fillPing: true, partyHub: true, pre: 'tobScale',
    roleMode: 'exclusive',
    rolesByPre: {
      '3s': ['Mage', 'RDPS', 'MDPS'],
      '4s': ['Mage', 'North FZ', 'RDPS', 'MDPS'],
      '5s': ['Mage', 'North FZ', 'RDPS', 'MDPS 1', 'MDPS 2'],
    },
  },
  tfa: {
    name: 'The Fractured Archive', short: 'TFA', category: 'raids',
    size: { min: 2, max: 8 }, fillPing: true, partyHub: true,
  },
  wintertodt: {
    name: 'Wintertodt', category: 'skilling',
    size: null, fillPing: false, partyHub: false,
  },
  gotr: {
    name: 'Guardians of the Rift', category: 'skilling',
    size: null, fillPing: false, partyHub: false,
  },
  tempoross: {
    name: 'Tempoross', category: 'skilling',
    size: null, fillPing: false, partyHub: false,
  },
  zalcano: {
    name: 'Zalcano', category: 'skilling',
    size: null, fillPing: false, partyHub: true,
  },
  ba: {
    name: 'Barbarian Assault', category: 'skilling',
    size: { fixed: 5 }, fillPing: true, partyHub: true,
    roleMode: 'exclusive',
    roles: ['Attacker', 'Defender', 'Collector', 'Healer', 'Flex'],
  },
  nex: {
    name: 'Nex', category: 'bosses',
    size: { min: 1, max: 100 }, fillPing: true, partyHub: true,
  },
  yama: {
    name: 'Yama', category: 'bosses',
    size: { fixed: 2 }, fillPing: false, partyHub: true,
    roleMode: 'pick',
    roles: ['Mage', 'Melee'],
  },
  huey: {
    name: 'The Hueycoatl', category: 'bosses',
    size: { min: 1, max: 20 }, fillPing: false, partyHub: true, pre: 'hueyInstance',
  },
  royals: {
    name: 'Royal Titans', category: 'bosses',
    size: { fixed: 2 }, fillPing: false, partyHub: true,
  },
  venenatis: {
    name: 'Venenatis', category: 'bosses',
    size: { min: 1, max: 100, allowMass: true }, fillPing: false, partyHub: true,
  },
  callisto: {
    name: 'Callisto', category: 'bosses',
    size: { min: 1, max: 100, allowMass: true }, fillPing: false, partyHub: true,
  },
  vetion: {
    name: "Vet'ion", category: 'bosses',
    size: { min: 1, max: 100, allowMass: true }, fillPing: false, partyHub: true,
  },
  nm: {
    name: 'Nightmare', category: 'bosses',
    size: { min: 1, max: 5 }, partyHub: true, pre: 'nmMode',
  },
  wag: {
    name: 'Wilderness Agility', category: 'skilling',
    size: null, fillPing: false, partyHub: false, pre: 'wagWorld',
  },
};

const CATEGORIES = [
  { id: 'raids', label: 'Raids', emoji: '⚔️' },
  { id: 'skilling', label: 'Skilling Minigames', emoji: '⛏️' },
  { id: 'bosses', label: 'Group Bosses', emoji: '💀' },
];

// Custom emojis matching the #roles panel buttons. The emoji IDs live
// in config (teams.activityEmojis); the emoji name per activity is fixed.
const ACTIVITY_EMOJI_IDS = (config.teams && config.teams.activityEmojis) || {};
const ACTIVITY_EMOJI_NAMES = {
  toa: 'toa', toa_expert: 'toa',
  cox: 'cox', cox_cm: 'cox',
  tob: 'tob', tob_hard: 'tob',
  tfa: 'fracturedarchive',
  wintertodt: 'wintertodt',
  gotr: 'gotr',
  tempoross: 'tempoross',
  zalcano: 'zalcano',
  ba: 'barbarianassault',
  nex: 'nex',
  yama: 'yama',
  huey: 'hueycoatl',
  royals: 'royaltitans',
  venenatis: 'venenatis',
  callisto: 'callisto',
  vetion: 'vetion',
  nm: 'nightmare',
  wag: 'wildyagility',
};
// Variant activities share the base activity's emoji.
const ACTIVITY_EMOJI_BASE_KEY = { toa_expert: 'toa', cox_cm: 'cox', tob_hard: 'tob' };
const activityEmojiId = (key) => ACTIVITY_EMOJI_IDS[ACTIVITY_EMOJI_BASE_KEY[key] || key];
const ACTIVITY_EMOJI_BASE = Object.fromEntries(
  Object.entries(ACTIVITY_EMOJI_NAMES).map(([key, name]) => [key, `<:${name}:${activityEmojiId(key)}>`])
);

// Data overrides for the activity tables above, so staff can add or
// tweak a find-a-team activity without a developer. The tables in code
// are the defaults; data/team-activities.json, when it exists, is
// merged over them per key. Shape:
//   { "activities": { "<key>": { name, short, category, size, ... } },
//     "emoji": { "<key>": "<:name:id>" } }
// An activities entry replaces matching fields of the default for that
// key (or defines a new activity); an emoji entry replaces that key's
// emoji. A missing or unreadable file means the defaults, unchanged.
// The file is re-read whenever its mtime changes (same hot-read idea
// as the bounty pool), checked on each use of the tables.
const TEAM_ACTIVITIES_FILE = path.join(__dirname, '..', 'data', 'team-activities.json');
const ACTIVITIES_DEFAULT = structuredClone(ACTIVITIES_BASE);
const ACTIVITY_EMOJI_DEFAULT = { ...ACTIVITY_EMOJI_BASE };
let activityOverridesMtime = null; // null = defaults in place, no file applied
function applyActivityOverrides() {
  let st = null;
  try { st = fs.statSync(TEAM_ACTIVITIES_FILE); } catch { st = null; }
  const stamp = st ? st.mtimeMs : null;
  if (stamp === activityOverridesMtime) return;
  let data = null;
  if (st) {
    try { data = JSON.parse(fs.readFileSync(TEAM_ACTIVITIES_FILE, 'utf8')); } catch { data = null; }
    if (!data || typeof data !== 'object') data = null; // unreadable: defaults
  }
  activityOverridesMtime = stamp;
  for (const k of Object.keys(ACTIVITIES_BASE)) delete ACTIVITIES_BASE[k];
  for (const [k, v] of Object.entries(structuredClone(ACTIVITIES_DEFAULT))) ACTIVITIES_BASE[k] = v;
  for (const k of Object.keys(ACTIVITY_EMOJI_BASE)) delete ACTIVITY_EMOJI_BASE[k];
  Object.assign(ACTIVITY_EMOJI_BASE, ACTIVITY_EMOJI_DEFAULT);
  if (!data) return;
  const acts = data.activities && typeof data.activities === 'object' ? data.activities : {};
  for (const [k, v] of Object.entries(acts)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) ACTIVITIES_BASE[k] = { ...(ACTIVITIES_BASE[k] || {}), ...v };
  }
  const emo = data.emoji && typeof data.emoji === 'object' ? data.emoji : {};
  for (const [k, v] of Object.entries(emo)) {
    if (typeof v === 'string') ACTIVITY_EMOJI_BASE[k] = v;
  }
  console.log(`Team activities overrides loaded: ${Object.keys(acts).length} activities, ${Object.keys(emo).length} emoji`);
}
// The live tables keep the old names; every read goes through a proxy
// that refreshes the overrides first (one stat call) and then reads
// the same underlying object, so call sites need no changes.
function overrideView(target) {
  const refresh = () => applyActivityOverrides();
  return new Proxy(target, {
    get(t, k, r) { refresh(); return Reflect.get(t, k, r); },
    has(t, k) { refresh(); return Reflect.has(t, k); },
    ownKeys(t) { refresh(); return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor(t, k) { refresh(); return Reflect.getOwnPropertyDescriptor(t, k); },
  });
}
const ACTIVITIES = overrideView(ACTIVITIES_BASE);
const ACTIVITY_EMOJI = overrideView(ACTIVITY_EMOJI_BASE);
applyActivityOverrides();

// For select menus: { id, name } pairs. (No tfa entry: it has no select
// menu presence, matching the table this replaced.)
const ACTIVITY_EMOJI_OBJ = Object.fromEntries(
  Object.entries(ACTIVITY_EMOJI_NAMES)
    .filter(([key]) => key !== 'tfa')
    .map(([key, name]) => [key, { id: activityEmojiId(key), name }])
);

// Pre-modal button steps. Label shown on the listing too.
const PRE_CHOICES = {
  tobScale: {
    prompt: 'ToB scale',
    options: [
      { id: '3s', label: '3s' },
      { id: '4s', label: '4s' },
      { id: '5s', label: '5s' },
    ],
  },
  nmMode: {
    prompt: 'Nightmare team or mass',
    options: [
      { id: 'team', label: 'Team of 5' },
      { id: 'mass', label: 'Mass' },
    ],
  },
  hueyInstance: {
    prompt: 'Hueycoatl instance',
    options: [
      { id: 'public', label: 'Public' },
      { id: 'private', label: 'Private' },
    ],
  },
  wagWorld: {
    prompt: 'Wilderness Agility world type',
    options: [
      { id: 'mass', label: 'Mass world' },
      { id: 'quiet', label: 'Quiet world' },
    ],
  },
};

function preLabel(activityKey, preId) {
  if (!preId) return null;
  const found = (PRE_CHOICES[ACTIVITIES[activityKey]?.pre]?.options || []).find((o) => o.id === preId);
  return found ? found.label : preId;
}

function teamsChannelId() {
  return config.teams && config.teams.channelId;
}

function teamListingsChannelId() {
  // Listings post to #open-teams; falls back to the panel channel.
  return (config.teams && config.teams.listingsChannelId) || teamsChannelId();
}

// Split raid modes ping the same 3 raid roles.
const PING_ROLE_ALIAS = { toa_expert: 'toa', cox_cm: 'cox', tob_hard: 'tob' };
function activityRoleId(activityKey) {
  const roles = config.teams && config.teams.activityRoles;
  if (!roles) return null;
  return roles[activityKey] || roles[PING_ROLE_ALIAS[activityKey]] || null;
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (err) {
    // Empty state only on first run. Anything else throws so a mutation aborts and the file stays intact.
    if (err && err.code === 'ENOENT') return { teams: {} };
    throw err;
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, state);
}

// ─── Serialized state mutations ─────────────────────────────────────
// Every teams.json read-modify-write goes through this queue. Node is
// single-threaded but awaits interleave, so without this two taps can
// read the same state and the last write wins (lost joins, overfills).
let stateQueue = Promise.resolve();
function mutateTeams(fn) {
  const run = stateQueue.then(() => {
    const state = loadState();
    const result = fn(state);
    saveState(state);
    return result;
  });
  // A failure must not break the chain for later mutations.
  stateQueue = run.catch(() => {});
  return run;
}

// ─── RSN links (Discord user -> RuneScape name, for the party board) ──
const RSN_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');

function loadRsnLinks() {
  // Shared reader (src/rsn-links.js): a corrupt links file used to
  // throw out of every teams read; now it quarantines and alerts
  // like every other reader, and only a missing file reads as {}.
  return require('./rsn-links').loadLinksSafe();
}

function saveRsnLinks(links) {
  fs.mkdirSync(path.dirname(RSN_FILE), { recursive: true });
  atomicWrite(RSN_FILE, links);
}

function getRsn(userId) {
  const entry = normalizeRsnEntry(loadRsnLinks()[userId]);
  return entry ? entry.active : null;
}

// RSN links support alts: {userId: {rsns: [...], active}}. Old single-RSN
// shape {rsn} is normalized on read. Entries also carry `verified` (RSNs
// proven by a plugin sync under the member's own code, identity redesign
// Oct 31 2026) and `womIds` ({lowercased rsn: WOM player id}) for the
// rename watcher; both survive every mutation.
function normalizeRsnEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  let base = null;
  if (Array.isArray(entry.rsns)) {
    const rsns = entry.rsns.filter((r) => typeof r === 'string' && r);
    if (!rsns.length) return null;
    base = { rsns, active: rsns.includes(entry.active) ? entry.active : rsns[0] };
  } else if (typeof entry.rsn === 'string' && entry.rsn) {
    base = { rsns: [entry.rsn], active: entry.rsn };
  }
  if (!base) return null;
  const verified = Array.isArray(entry.verified)
    ? entry.verified.filter((r) => base.rsns.includes(r))
    : [];
  const womIds = {};
  if (entry.womIds && typeof entry.womIds === 'object') {
    for (const r of base.rsns) {
      const id = entry.womIds[r.toLowerCase()];
      if (typeof id === 'number') womIds[r.toLowerCase()] = id;
    }
  }
  return { ...base, verified, womIds };
}

function getRsnEntry(userId) {
  return normalizeRsnEntry(loadRsnLinks()[userId]) || { rsns: [], active: null, verified: [], womIds: {} };
}

// ─── Serialized RSN-link mutations ──────────────────────────────────
// Same load-mutate-save discipline as mutateTeams: the whole
// read-modify-write runs as one unit against a single load, so two
// quick taps cannot build on the same stale load and have the last
// save silently win.
function mutateRsnLinks(fn) {
  const links = loadRsnLinks();
  const result = fn(links);
  saveRsnLinks(links);
  return result;
}

function addRsn(userId, rsn) {
  return mutateRsnLinks((links) => {
    const entry = normalizeRsnEntry(links[userId]) || { rsns: [], active: null };
    if (!entry.rsns.includes(rsn)) entry.rsns.push(rsn);
    entry.active = rsn;
    links[userId] = entry;
    return entry;
  });
}

// Append an RSN without moving the active name, for when another system
// (plugin connect codes) has already established the name is this member's:
// the link list catches up, the clan name stays put. Returns true when the
// name was newly linked.
function linkRsnQuiet(userId, rsn) {
  return mutateRsnLinks((links) => {
    const entry = normalizeRsnEntry(links[userId]) || { rsns: [], active: null };
    if (entry.rsns.includes(rsn)) return false;
    entry.rsns.push(rsn);
    if (!entry.active) entry.active = rsn;
    links[userId] = entry;
    return true;
  });
}

function setActiveRsn(userId, rsn) {
  const links = loadRsnLinks();
  const entry = normalizeRsnEntry(links[userId]);
  if (!entry || !entry.rsns.includes(rsn)) return false;
  links[userId] = { ...entry, active: rsn };
  saveRsnLinks(links);
  return true;
}

// The Discord user who has verified this RSN (played it under their own
// plugin code), or null. A verified name is claimed: typed links from
// anyone else are refused.
function verifiedOwnerOf(rsn) {
  const target = String(rsn).toLowerCase();
  for (const [userId, raw] of Object.entries(loadRsnLinks())) {
    const entry = normalizeRsnEntry(raw);
    if (entry && entry.verified.some((r) => r.toLowerCase() === target)) return userId;
  }
  return null;
}

// Any Discord user other than `userId` who has this RSN on their link
// list, verified or not (security fix H1). Returns the id, or null.
function otherLinkHolderOf(rsn, userId) {
  const target = String(rsn).toLowerCase();
  for (const [id, raw] of Object.entries(loadRsnLinks())) {
    if (id === userId) continue;
    const entry = normalizeRsnEntry(raw);
    if (entry && entry.rsns.some((r) => r.toLowerCase() === target)) return id;
  }
  return null;
}

// Record an RSN as verified for a member (plugin synced it under their
// code). Quiet-adds the link without moving the active name. Returns
// true when anything changed. A name already on ANOTHER member's list
// is never stamped verified here (security fix H2): the conflict is
// logged and left for staff.
function markVerified(userId, rsn, womId) {
  const rival = otherLinkHolderOf(rsn, userId);
  if (rival) {
    console.error(`markVerified: skipping ${rsn} for ${userId}: already on ${rival}'s link list`);
    return false;
  }
  return mutateRsnLinks((links) => {
    const entry = normalizeRsnEntry(links[userId]) || { rsns: [], active: null, verified: [], womIds: {} };
    let changed = false;
    if (!entry.rsns.includes(rsn)) { entry.rsns.push(rsn); changed = true; }
    if (!entry.active) entry.active = rsn;
    if (!entry.verified.includes(rsn)) { entry.verified.push(rsn); changed = true; }
    if (typeof womId === 'number' && entry.womIds[rsn.toLowerCase()] !== womId) {
      entry.womIds[rsn.toLowerCase()] = womId;
      changed = true;
    }
    links[userId] = entry;
    return changed;
  });
}

// Remove one RSN from a member's list entirely (links, verified claim,
// WOM id). Returns true when it was there.
function removeRsn(userId, rsn) {
  return mutateRsnLinks((links) => {
    const entry = normalizeRsnEntry(links[userId]);
    if (!entry || !entry.rsns.includes(rsn)) return false;
    entry.rsns = entry.rsns.filter((r) => r !== rsn);
    entry.verified = entry.verified.filter((r) => r !== rsn);
    delete entry.womIds[rsn.toLowerCase()];
    if (entry.active === rsn) entry.active = entry.rsns[0] || null;
    if (entry.rsns.length) links[userId] = entry;
    else delete links[userId];
    return true;
  });
}

// Move a link to a new RSN after a WOM-confirmed rename, keeping the
// verified claim, the active slot, and the WOM id.
function renameLinkedRsn(userId, oldRsn, newRsn) {
  return mutateRsnLinks((links) => {
    const entry = normalizeRsnEntry(links[userId]);
    if (!entry || !entry.rsns.includes(oldRsn)) return false;
    entry.rsns = entry.rsns.map((r) => (r === oldRsn ? newRsn : r));
    entry.verified = entry.verified.map((r) => (r === oldRsn ? newRsn : r));
    if (entry.active === oldRsn) entry.active = newRsn;
    const id = entry.womIds[oldRsn.toLowerCase()];
    delete entry.womIds[oldRsn.toLowerCase()];
    if (typeof id === 'number') entry.womIds[newRsn.toLowerCase()] = id;
    links[userId] = entry;
    return true;
  });
}

// ─── Spec weapons (special-attack weapons members own) ──
const SPECS = [
  { id: 'bgs', label: 'BGS', name: 'Bandos godsword', cat: 'def' },
  { id: 'dwh', label: 'DWH', name: 'Dragon warhammer', cat: 'def' },
  { id: 'eldermaul', label: 'Elder maul', name: 'Elder maul', cat: 'def' },
  { id: 'tonalztics', label: 'Tonalztics', name: 'Tonalztics of Ralos', cat: 'def' },
  { id: 'accursed', label: 'Accursed', name: 'Accursed sceptre', cat: 'def' },
  { id: 'emberlight', label: 'Emberlight', name: 'Emberlight', cat: 'def' },
  { id: 'crystalhalberd', label: 'Crystal halberd', name: 'Crystal halberd', cat: 'def' },
  { id: 'eyeofayak', label: 'Eye of Ayak', name: 'Eye of Ayak', cat: 'def' },
  { id: 'soulflame', label: 'Soulflame', name: 'Soulflame horn', cat: 'off' },
  { id: 'zcb', label: 'ZCB', name: 'Zaryte crossbow', cat: 'off' },
  { id: 'voidwaker', label: 'Voidwaker', name: 'Voidwaker', cat: 'off' },
  { id: 'dragonclaws', label: 'D claws', name: 'Dragon claws', cat: 'off' },
  { id: 'burningclaws', label: 'Burning claws', name: 'Burning claws', cat: 'off' },
  { id: 'webweaver', label: 'Webweaver', name: 'Webweaver bow', cat: 'off' },
  { id: 'crimsonkisten', label: 'Kisten', name: 'Crimson kisten', cat: 'off' },
  { id: 'sgs', label: 'SGS', name: 'Saradomin godsword', cat: 'util' },
  { id: 'zgs', label: 'ZGS', name: 'Zamorak godsword', cat: 'util' },
  { id: 'dinhs', label: "Dinh's", name: "Dinh's bulwark", cat: 'util' },
];
const SPEC_CATS = [
  { id: 'def', label: 'Defense Lowering' },
  { id: 'off', label: 'Offensive' },
  { id: 'util', label: 'Utility' },
];
// Which spec icons can show per activity (wiki strategy pages, 2026-10-18).
const SPEC_DISPLAY = {
  toa: ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'soulflame', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'eyeofayak'],
  toa_expert: ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'soulflame', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'eyeofayak'],
  cox: ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'zcb', 'voidwaker', 'dragonclaws', 'zgs'],
  cox_cm: ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'zcb', 'voidwaker', 'dragonclaws', 'zgs'],
  tob: ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'crystalhalberd'],
  tob_hard: ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'crystalhalberd'],
  tfa: ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'crimsonkisten', 'dinhs'],
  yama: ['bgs', 'dwh', 'eldermaul', 'accursed', 'soulflame', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'sgs', 'emberlight', 'eyeofayak'],
  nex: ['zcb', 'voidwaker', 'burningclaws'],
  huey: ['dragonclaws', 'burningclaws', 'crimsonkisten'],
  royals: ['zcb', 'voidwaker', 'dragonclaws', 'burningclaws'],
  venenatis: ['dwh', 'eldermaul', 'webweaver', 'dinhs'],
  callisto: ['dwh', 'accursed', 'zcb', 'webweaver'],
  vetion: ['eldermaul'],
  nm: ['bgs', 'dwh', 'eldermaul', 'voidwaker', 'dragonclaws', 'crimsonkisten', 'sgs'],
  ba: ['dinhs', 'dragonclaws'],
};
function specsForActivity(activity) {
  return SPEC_DISPLAY[activity] || [];
}

const SPECS_FILE = path.join(__dirname, '..', 'data', 'specs.json');

function loadSpecs() {
  // B20 policy (Dec 16, 2026, security hunt B-6): a corrupt specs
  // file is quarantined and Bot Health told, never read as empty -
  // saveSpecs would have wiped every activity spec.
  return require('./store').loadJsonSafe(SPECS_FILE, () => ({}), (raw) => raw && typeof raw === 'object');
}

function saveSpecs(specs) {
  fs.mkdirSync(path.dirname(SPECS_FILE), { recursive: true });
  atomicWrite(SPECS_FILE, specs);
}

function validSpecId(id) {
  return SPECS.some((s) => s.id === id);
}

// Entry shape: { owned: [specId], show: { activity: [specId] } }.
// Migrates the old flat { userId: [specId] } shape on read.
function specEntryFrom(specs, userId) {
  let entry = specs[userId];
  if (Array.isArray(entry)) entry = { owned: entry, show: {} };
  if (!entry || typeof entry !== 'object') entry = { owned: [], show: {} };
  if (!Array.isArray(entry.owned)) entry.owned = [];
  if (!entry.show || typeof entry.show !== 'object') entry.show = {};
  return entry;
}

function getSpecEntry(userId) {
  const specs = loadSpecs();
  return { specs, entry: specEntryFrom(specs, userId) };
}

// ─── Serialized spec mutations ──────────────────────────────────────
// Same load-mutate-save discipline as mutateTeams: the whole
// read-modify-write runs as one unit against a single load, so two
// quick taps cannot build on the same stale load and have the last
// save silently drop one of the toggles.
function mutateSpecs(fn) {
  const specs = loadSpecs();
  const result = fn(specs);
  saveSpecs(specs);
  return result;
}

function getOwnedSpecs(userId) {
  const { entry } = getSpecEntry(userId);
  return entry.owned.filter(validSpecId);
}

function toggleOwnedSpec(userId, specId) {
  if (!validSpecId(specId)) return getOwnedSpecs(userId);
  return mutateSpecs((specs) => {
    const entry = specEntryFrom(specs, userId);
    const list = entry.owned.filter(validSpecId);
    const i = list.indexOf(specId);
    if (i >= 0) list.splice(i, 1);
    else list.push(specId);
    entry.owned = list;
    // Dropping ownership also drops it from every per-boss selection.
    for (const act of Object.keys(entry.show)) {
      entry.show[act] = (entry.show[act] || []).filter((id) => list.includes(id));
    }
    specs[userId] = entry;
    return list;
  });
}

// Specs a member shows for an activity: their per-boss pick, defaulting
// to everything they own that is relevant there.
function shownSpecsFrom(entry, activity) {
  const ownedRelevant = entry.owned.filter(validSpecId).filter((id) => specsForActivity(activity).includes(id));
  const sel = entry.show[activity];
  if (!Array.isArray(sel)) return ownedRelevant;
  return sel.filter((id) => ownedRelevant.includes(id));
}

function getShownSpecs(userId, activity) {
  const { entry } = getSpecEntry(userId);
  return shownSpecsFrom(entry, activity);
}

function toggleShownSpec(userId, activity, specId) {
  const ownedRelevant = getOwnedSpecs(userId).filter((id) => specsForActivity(activity).includes(id));
  if (!ownedRelevant.includes(specId)) return getShownSpecs(userId, activity);
  return mutateSpecs((specs) => {
    const entry = specEntryFrom(specs, userId);
    const sel = shownSpecsFrom(entry, activity).slice();
    const i = sel.indexOf(specId);
    if (i >= 0) sel.splice(i, 1);
    else sel.push(specId);
    entry.show[activity] = sel;
    specs[userId] = entry;
    return sel;
  });
}

// The board renders on every team: full combat board for PvM, and a slim
// level + score board for skilling minigames (see SKILL_FOR_ACTIVITY).
function boardApplies(team) {
  return !!ACTIVITIES[team.activity];
}

// Skilling minigames show only their one relevant skill level on the board
// instead of the combat stats. BA is excluded: it keeps the combat board.
const SKILL_FOR_ACTIVITY = {
  wintertodt: 'firemaking',
  gotr: 'runecraft',
  tempoross: 'fishing',
  zalcano: 'mining',
  wag: 'agility',
};

function boardSkillForTeam(team) {
  return SKILL_FOR_ACTIVITY[team.activity] || null;
}

// RuneProfile collection-log page per minigame (tab, page), verified against
// the live API. WAG has no clog page, so no clog column there.
const CLOG_PAGE_FOR_ACTIVITY = {
  wintertodt: ['Bosses', 'Wintertodt'],
  gotr: ['Minigames', 'Guardians of the Rift'],
  tempoross: ['Bosses', 'Tempoross'],
  zalcano: ['Bosses', 'Zalcano'],
};

function clogPageForActivity(activity) {
  return CLOG_PAGE_FOR_ACTIVITY[activity] || null;
}

// WOM boss metric key for a team's KC column. Raids use the mode the
// team picked; other bosses use their WOM key (overridden where the
// activity id doesn't match).
const KC_METRIC_OVERRIDE = {
  nm: 'nightmare',
  huey: 'the_hueycoatl',
  royals: 'the_royal_titans',
  tfa: 'the_fractured_archive',
};
// KC columns for the board, left to right. Dual columns show normal + hard
// (raids), nm + phosani (nightmare), or solo + group (wildy bosses).
// Each entry: { metric } plus { icon } for a WOM boss icon or { label }
// for a text header.
function kcColumnsForTeam(team) {
  const a = team.activity;
  if (a === 'toa' || a === 'toa_expert') return [
    { metric: 'tombs_of_amascut', icon: 'tombs_of_amascut' },
    { metric: 'tombs_of_amascut_expert', icon: 'tombs_of_amascut_expert' },
  ];
  if (a === 'cox' || a === 'cox_cm') return [
    { metric: 'chambers_of_xeric', icon: 'chambers_of_xeric' },
    { metric: 'chambers_of_xeric_challenge_mode', icon: 'chambers_of_xeric_challenge_mode' },
  ];
  if (a === 'tob' || a === 'tob_hard') return [
    { metric: 'theatre_of_blood', icon: 'theatre_of_blood' },
    { metric: 'theatre_of_blood_hard_mode', icon: 'theatre_of_blood_hard_mode' },
  ];
  if (a === 'nm') return [
    { metric: 'nightmare', icon: 'nightmare' },
    { metric: 'phosanis_nightmare', icon: 'phosanis_nightmare' },
  ];
  if (a === 'callisto') return [
    { metric: 'artio', label: 'Artio' },
    { metric: 'callisto', label: 'Callisto' },
  ];
  if (a === 'venenatis') return [
    { metric: 'spindel', label: 'Spindel' },
    { metric: 'venenatis', label: 'Venenatis' },
  ];
  if (a === 'vetion') return [
    { metric: 'calvarion', label: 'Calvarion' },
    { metric: 'vetion', label: "Vet'tion" },
  ];
  // BA has no WOM KC metric — board shows stats + specs only.
  if (a === 'ba') return [];
  // Minigames show their WOM activity score under the metric icon.
  // WAG has no WOM tracker: level only, no score column.
  if (a === 'wintertodt') return [{ metric: 'wintertodt', icon: 'wintertodt' }];
  if (a === 'gotr') return [{ metric: 'guardians_of_the_rift', icon: 'guardians_of_the_rift' }];
  if (a === 'tempoross') return [{ metric: 'tempoross', icon: 'tempoross' }];
  if (a === 'zalcano') return [{ metric: 'zalcano', icon: 'zalcano' }];
  if (a === 'wag') return [];
  const metric = KC_METRIC_OVERRIDE[a] || a;
  return [{ metric, icon: metric }];
}

// ─── Team board image (card service) ────────────────────────────────
// The board is drawn by the card service in the same house style as
// the card commands; the bot sends the row data plus the board's PNG
// icons as base64. A failed call returns null and the listing posts
// with no board, the same as any other board failure.
const CARD_API = process.env.CARD_API_URL || 'https://oathforsaken.cc/api/cards';
const BOARD_ASSET_DIR = path.join(__dirname, '..', 'assets', 'party-board');
const BOARD_MAX_ROWS = 12;
const BOARD_COLUMNS = ['combat', 'attack', 'strength', 'ranged', 'magic', 'defence', 'hitpoints', 'prayer'];
const boardIconCache = new Map();

function boardIconB64(subdir, key) {
  if (!key) return null;
  const cacheKey = `${subdir}/${key}`;
  if (!boardIconCache.has(cacheKey)) {
    let b64 = null;
    try {
      b64 = fs.readFileSync(path.join(BOARD_ASSET_DIR, subdir, `${key}.png`)).toString('base64');
    } catch { /* icon missing: that slot just draws without one */ }
    boardIconCache.set(cacheKey, b64);
  }
  return boardIconCache.get(cacheKey);
}

async function fetchBoardCard(body) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const res = await fetch(CARD_API + '/team-board', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'OathForsaken-Bot/1.0 (https://oathforsaken.cc)' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

// The card-service request body for a team's board. Pure apart from
// the cached icon reads, so tests can assert the shape directly.
function buildTeamBoardBody(team, rows, opts = {}) {
  const kcCols = opts.kcColumns || [];
  const columns = opts.skill ? [opts.skill] : BOARD_COLUMNS;
  const shown = rows.slice(0, BOARD_MAX_ROWS);
  const statIcons = {};
  for (const c of columns) statIcons[c] = boardIconB64('icons', c);
  const specIcons = {};
  if (!opts.compact) {
    for (const r of shown) {
      for (const id of r.specs || []) {
        if (!(id in specIcons)) specIcons[id] = boardIconB64('spec-icons', id);
      }
    }
  }
  const act = ACTIVITIES[team.activity] || {};
  const pre = preLabel(team.activity, team.pre);
  let title = act.name || act.short || 'Team';
  if (pre) title += ` (${pre})`;
  if (team.status === 'closed') title += ' (Closed)';
  return {
    title,
    memberCount: rows.length,
    compact: !!opts.compact,
    columns,
    statIcons,
    kcColumns: kcCols.map((c) => ({
      label: c.label || null,
      icon: c.icon ? boardIconB64('boss-icons', c.icon) : null,
    })),
    clogColumn: !!opts.clogColumn,
    specIcons,
    rows: shown.map((r) => ({
      name: r.name,
      badge: r.badge ? boardIconB64('badge-icons', r.badge) : null,
      stats: r.stats || null,
      kc: Array.isArray(r.kc) ? r.kc : [r.kc],
      clog: r.clog || null,
      specs: opts.compact ? [] : (r.specs || []),
    })),
    extraCount: Math.max(0, rows.length - BOARD_MAX_ROWS),
  };
}

// Builds the party-board image for a team, or null when it shouldn't show
// (not a board team, or nobody has linked an RSN yet).
async function partyBoardFile(team, client) {
  if (!boardApplies(team)) return null;
  const ids = Object.keys(team.members || {});
  if (!ids.length) return null;
  const links = loadRsnLinks();
  // Cache-first: fresh entries draw instantly, stale entries draw with the
  // saved numbers and are reported back so the caller can revalidate in the
  // background. Only never-cached names wait on a live lookup.
  const staleRsns = [];
  const statsList = await Promise.all(
    ids.map((id) => {
      const rsnEntry = normalizeRsnEntry(links[id]);
      const rsn = rsnEntry ? rsnEntry.active : null;
      if (!rsn) return Promise.resolve(null);
      const cached = getCachedStats(rsn);
      if (cached) {
        if (!cached.fresh) staleRsns.push(rsn);
        return Promise.resolve(cached.stats);
      }
      return getStats(rsn).catch(() => null);
    })
  );
  // Guild members for role-based badge fallback. Only fetched when needed.
  let membersById = null;
  const needRoles = ids.some((id, i) => {
    const st = statsList[i];
    const e = normalizeRsnEntry(links[id]);
    return !(e && e.active && getStatedBadge(id, e.active)) && !(st && !st.notFound && WOM_BADGE[st.accountType]);
  });
  if (needRoles && client) {
    try {
      const guild = client.guilds.cache.get(config.guildId) || await client.guilds.fetch(config.guildId).catch(() => null);
      if (guild) {
        const fetched = await guild.members.fetch({ user: ids }).catch(() => null);
        if (fetched) {
          membersById = {};
          for (const [mid, m] of fetched) membersById[mid] = m;
        }
      }
    } catch {
      // role fallback unavailable; badges just won't show for these members
    }
  }
  const kcCols = kcColumnsForTeam(team);
  const skill = boardSkillForTeam(team);
  const clogPage = clogPageForActivity(team.activity);
  // Clog values draw from the RuneProfile cache only (instant); missing or
  // expired entries are collected for a background refresh, same pattern as
  // the WOM stats above.
  const clogRsns = [];
  const rows = ids.map((id, i) => {
    const st = statsList[i];
    // Minigames: single skill level column; no combat stats, no spec rows.
    const stats = st && !st.notFound
      ? (skill ? [st[skill]] : [st.combat, st.attack, st.strength, st.ranged, st.magic, st.defence, st.hitpoints, st.prayer])
      : null;
    const rsnEntry = normalizeRsnEntry(links[id]);
    const rsn = rsnEntry ? rsnEntry.active : null;
    const specs = skill ? [] : getShownSpecs(id, team.activity);
    const kc = kcCols.map((c) => {
      const kills = st && !st.notFound && st.kc ? st.kc[c.metric] : null;
      return typeof kills === 'number' ? kills : null;
    });
    let clog = null;
    if (clogPage && rsn) {
      const c = getCachedClogPage(rsn, clogPage[0], clogPage[1]);
      if (c && !c.notFound) clog = { obtained: c.obtained, total: c.total };
      if (!c || !c.fresh) clogRsns.push(rsn);
    }
    const badge = getBadge(id, membersById && membersById[id], st && !st.notFound ? st : null, rsn);
    return { name: rsn || (team.memberNames || {})[id] || 'member', stats, specs, kc, badge, clog };
  });
  if (!rows.some((r) => r.stats)) return null;
  const compact = getUserDefaults(team.organizerId).boardMode === 'compact';
  const body = buildTeamBoardBody(team, rows, { kcColumns: kcCols, compact, skill, clogColumn: !!clogPage });
  const buf = await fetchBoardCard(body);
  if (!buf) return null;
  return { file: new AttachmentBuilder(buf, { name: 'party-board.png' }), staleRsns, clogRsns };
}

// Stale-while-revalidate: a board drawn with expired cache kicks off a
// background stat refresh. If any numbers moved, the listing re-renders once
// with the fresh stats. A failed refresh backs off for 10 minutes so we don't
// hammer WOM when it's already struggling.
const staleRefreshBackoff = new Map(); // lowercased rsn -> timestamp
const STALE_BACKOFF_MS = 10 * 60 * 1000;

// Same stale-while-revalidate pattern for the RuneProfile clog column:
// refresh the listed members' clog pages in the background and re-render
// once if any count moved. Failed lookups back off like the stats refresh.
const clogRefreshBackoff = new Map(); // lowercased rsn -> timestamp

async function refreshClogColumns(client, team, clogRsns) {
  const clogPage = clogPageForActivity(team.activity);
  if (!clogPage || !clogRsns.length) return;
  try {
    const now = Date.now();
    const todo = clogRsns.filter((rsn) => (clogRefreshBackoff.get(rsn.toLowerCase()) || 0) <= now);
    if (!todo.length) return;
    const snap = (rsn) => {
      const c = getCachedClogPage(rsn, clogPage[0], clogPage[1]);
      return JSON.stringify(c && !c.notFound ? [c.obtained, c.total] : null);
    };
    const before = todo.map(snap);
    const results = await Promise.all(todo.map((rsn) => getClogPage(rsn, clogPage[0], clogPage[1]).catch(() => null)));
    todo.forEach((rsn, i) => {
      if (!results[i]) clogRefreshBackoff.set(rsn.toLowerCase(), Date.now() + STALE_BACKOFF_MS);
      else clogRefreshBackoff.delete(rsn.toLowerCase());
    });
    const after = todo.map(snap);
    if (!after.some((a, i) => a !== before[i])) return;
    const fresh = loadState().teams[team.messageId];
    if (fresh && fresh.status === 'open') await refreshListing(client, fresh);
  } catch (err) {
    console.warn('Clog refresh failed:', err.message);
  }
}

async function refreshStaleStats(client, team, staleRsns) {
  try {
    const now = Date.now();
    const todo = staleRsns.filter((rsn) => (staleRefreshBackoff.get(rsn.toLowerCase()) || 0) <= now);
    if (!todo.length) return;
    const snap = (rsn) => {
      const c = getCachedStats(rsn);
      return JSON.stringify((c && c.stats) || null);
    };
    const before = todo.map(snap);
    await Promise.all(todo.map((rsn) => getStats(rsn).catch(() => null)));
    todo.forEach((rsn) => {
      const c = getCachedStats(rsn);
      if (!c || !c.fresh) staleRefreshBackoff.set(rsn.toLowerCase(), Date.now() + STALE_BACKOFF_MS);
      else staleRefreshBackoff.delete(rsn.toLowerCase());
    });
    const after = todo.map(snap);
    if (!after.some((a, i) => a !== before[i])) return;
    const fresh = loadState().teams[team.messageId];
    if (fresh && fresh.status === 'open') await refreshListing(client, fresh);
  } catch (err) {
    console.warn('Stale stats refresh failed:', err.message);
  }
}

// ─── Pure helpers (unit-tested) ─────────────────────────────────────

// ToA raid level -> mode, per the OSRS wiki.
function toaModeForLevel(n) {
  if (n < 150) return 'Entry';
  if (n < 300) return 'Normal';
  if (n < 350) return 'Expert';
  return 'High Invo';
}

// "3+2" -> { raiders: 3, scalers: 2 }. "5" -> { raiders: 5, scalers: 0 }.
function parseCoxScale(str) {
  const m = /^\s*(\d{1,3})\s*(?:\+\s*(\d{1,3})\s*)?$/.exec(str || '');
  if (!m) return null;
  const raiders = parseInt(m[1], 10);
  const scalers = m[2] ? parseInt(m[2], 10) : 0;
  if (raiders < 1 || raiders > 100 || scalers < 0 || scalers > 99) return null;
  return { raiders, scalers };
}

function validateWorld(str) {
  return /^\d{3}$/.test((str || '').trim());
}

// Returns { size } where size is a number or null (open/mass),
// or { error } when the input is invalid.
function parseSizeInput(activityKey, str) {
  const act = ACTIVITIES[activityKey];
  const sizeCfg = act && act.size;
  if (!sizeCfg) return { size: null };
  if (sizeCfg.fixed) return { size: sizeCfg.fixed };
  const t = (str || '').trim().toLowerCase();
  if (sizeCfg.allowMass && t === 'mass') return { size: null };
  if (!/^\d{1,3}$/.test(t)) return { error: 'Team size must be a number.' };
  const n = parseInt(t, 10);
  if (n < sizeCfg.min || n > sizeCfg.max) {
    return { error: `Team size must be between ${sizeCfg.min} and ${sizeCfg.max}.` };
  }
  return { size: n };
}

function parseRaidLevel(str) {
  const t = (str || '').trim();
  if (!/^\d{1,4}$/.test(t)) return null;
  return parseInt(t, 10);
}

function rolesFor(activityKey, preId) {
  const act = ACTIVITIES[activityKey];
  if (!act || !act.roleMode) return null;
  if (act.rolesByPre) return act.rolesByPre[preId] || null;
  return act.roles || null;
}

function roleModeFor(activityKey) {
  const act = ACTIVITIES[activityKey];
  return (act && act.roleMode) || null;
}

// Nightmare: team mode fills at 5 with a ping, mass mode is open.
function nmSizeAndPing(preId) {
  if (preId === 'mass') return { size: null, fillPing: false };
  return { size: 5, fillPing: true };
}

function memberCount(team) {
  return Object.keys(team.members || {}).length;
}

function isTeamFull(team) {
  if (team.status !== 'open') return false;
  const mode = team.roleMode;
  if (mode === 'exclusive') {
    const roles = team.roles || [];
    return roles.length > 0 && roles.every((r) => Object.values(team.members || {}).includes(r));
  }
  if (team.size == null) return false;
  return memberCount(team) >= team.size;
}

// ─── Pure state transitions (unit-tested, no Discord needed) ────────

function applyJoin(team, userId) {
  if (team.status !== 'open') return { ok: false, error: 'This team is no longer open.' };
  if (team.roleMode) return { ok: false, error: 'Pick a role button to join this team.' };
  if (team.members[userId]) return { ok: false, error: 'You are already in.' };
  if (team.size != null && memberCount(team) >= team.size) return { ok: false, error: 'Team is full.' };
  team.members[userId] = true;
  return { ok: true, filled: isTeamFull(team) };
}

function applyLeave(team, userId) {
  if (team.status !== 'open') return { ok: false, error: 'This team is no longer open.' };
  if (!team.members[userId]) return { ok: false, error: 'You are not in this team.' };
  delete team.members[userId];
  if (team.memberNames) delete team.memberNames[userId];
  return { ok: true };
}

// Exclusive (ToB, BA): one player per role, tap again to release, tap
// another role to switch. Pick (Yama): each player picks a style, tap
// again to leave.
function applyRoleClaim(team, userId, roleIdx) {
  if (team.status !== 'open') return { ok: false, error: 'This team is no longer open.' };
  const roles = team.roles || [];
  const role = roles[roleIdx];
  if (!role) return { ok: false, error: 'That role does not exist.' };
  const mode = team.roleMode;
  const current = team.members[userId];
  if (current === role) {
    delete team.members[userId];
    return { ok: true, action: 'released', filled: false };
  }
  if (mode === 'exclusive') {
    const taken = Object.entries(team.members).some(([id, r]) => id !== userId && r === role);
    if (taken) return { ok: false, error: 'That role is taken.' };
    team.members[userId] = role;
    return { ok: true, action: 'claimed', filled: isTeamFull(team) };
  }
  // pick mode
  if (!current && team.size != null && memberCount(team) >= team.size) {
    return { ok: false, error: 'Team is full.' };
  }
  team.members[userId] = role;
  return { ok: true, action: 'claimed', filled: isTeamFull(team) };
}

// ─── Embed + components (pure, unit-tested) ─────────────────────────

// The spots count ("3/4", or "Mass") for a team, or null when
// the team has no size to fill. Carried in the listing title so
// a scanning reader sees it first (audit fix, Nov 7, 2026).
function sizeStrFor(team) {
  const count = memberCount(team);
  const denom = team.size != null ? team.size : (team.roleMode === 'exclusive' ? (team.roles || []).length : null);
  return team.mass ? 'Mass' : (denom ? `${count}/${denom}` : null);
}

function teamTitle(team) {
  const act = ACTIVITIES[team.activity] || {};
  const emoji = ACTIVITY_EMOJI[team.activity] ? `${ACTIVITY_EMOJI[team.activity]} ` : '';
  const base = `${act.short || act.name || 'Team'} - Find a Team`;
  const pre = preLabel(team.activity, team.pre);
  if (team.status === 'closed') return `${emoji}${base} (Closed)`;
  const sizeStr = sizeStrFor(team);
  return `${emoji}${base}${pre ? ` (${pre})` : ''}${sizeStr ? ` · ${sizeStr}` : ''}`;
}

function buildTeamEmbed(team, opts) {
  const act = ACTIVITIES[team.activity] || {};
  const lines = [];
  const hideSignedUp = !!(opts && opts.hideSignedUp);

  if (team.activity === 'toa_expert' && team.raidLevel) {
    const tierLabels = { 'Expert': 'Expert (300-349)', 'High Invo': 'High Invo (350+)' };
    lines.push(`Raid level: ${tierLabels[team.raidLevel] || team.raidLevel}`);
  }
  if ((team.activity === 'cox' || team.activity === 'cox_cm') && team.scale && team.scale.raiders) {
    const s = team.scale;
    lines.push(`Scale ${s.raiders}${s.scalers ? `+${s.scalers}` : ''}`);
  }
  if (team.activity === 'cox' && team.layout) {
    lines.push(`Layout: ${team.layout}`);
  }

  // Roles / members block
  const names = team.memberNames || {};
  if (team.roleMode === 'exclusive') {
    for (const role of team.roles || []) {
      const holder = Object.entries(team.members || {}).find(([, r]) => r === role);
      const roleEmoji = team.activity === 'ba' && BA_ROLE_EMOJI[role] ? `${BA_ROLE_EMOJI[role]} ` : '';
      lines.push(`${roleEmoji}**${role}:** ${holder ? names[holder[0]] || 'claimed' : 'open'}`);
    }
  } else if (team.roleMode === 'pick') {
    for (const style of team.roles || []) {
      const holders = Object.entries(team.members || {})
        .filter(([, r]) => r === style)
        .map(([id]) => names[id] || 'claimed');
      lines.push(`**${style}:** ${holders.length ? holders.join(', ') : 'open'}`);
    }
  } else if (!hideSignedUp) {
    const memberIds = Object.keys(team.members || {});
    lines.push(`**Signed up:** ${memberIds.length ? memberIds.map((id) => names[id] || 'claimed').join(', ') : 'no one yet'}`);
  }

  lines.push('');
  if (team.world && team.region) lines.push(`🌍 **World:** ${team.world} (${team.region})`);
  else if (team.world) lines.push(`🌍 **World:** ${team.world}`);
  else if (team.region) lines.push(`🌍 **Region:** ${team.region}`);
  if (team.hub) lines.push(`${emojiTag('partyhub')} **Party hub:** ${escapeMarkdown(String(team.hub))}`);
  if (team.fc && (team.activity === 'cox' || team.activity === 'cox_cm')) lines.push(`${emojiTag('fcchat')} **FC:** ${escapeMarkdown(String(team.fc))}`);
  if (team.contract && contractLabel(team.contract)) lines.push(`📜 **Contract:** ${contractLabel(team.contract)}`);
  if (team.note) lines.push(`📝 **Note:** ${escapeMarkdown(String(team.note))}`);

  lines.push('');
  lines.push(`Posted by ${names[team.organizerId] || 'organizer'}`);
  if (team.status === 'closed') lines.push('**Closed.**');

  return new EmbedBuilder().setColor(ZAMORAK_RED).setTitle(teamTitle(team)).setDescription(clampDesc(lines.join('\n'))).setTimestamp();
}

function shortName(name, max = 24) {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

function buildListingComponents(team) {
  const rows = [];
  if (team.status === 'closed') return rows;
  const messageId = team.messageId;

  if (team.roleMode) {
    const names = team.memberNames || {};
    // Discord allows max 5 buttons per row; chunk the roles across rows.
    let roleRow = new ActionRowBuilder();
    (team.roles || []).forEach((role, idx) => {
      const holder = Object.entries(team.members || {}).find(([, r]) => r === role);
      const label = holder ? `${role}: ${shortName(names[holder[0]] || 'taken')}` : role;
      const btn = new ButtonBuilder().setCustomId(`team:role:${messageId}:${idx}`).setLabel(label.slice(0, 80)).setStyle(ButtonStyle.Danger);
      if (team.activity === 'ba' && BA_ROLE_EMOJI[role]) btn.setEmoji(BA_ROLE_EMOJI[role]);
      if (roleRow.components.length >= 5) {
        rows.push(roleRow);
        roleRow = new ActionRowBuilder();
      }
      roleRow.addComponents(btn);
    });
    if (roleRow.components.length) rows.push(roleRow);
  } else {
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`team:join:${messageId}`).setLabel('Join').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`team:leave:${messageId}`).setLabel('Leave').setStyle(ButtonStyle.Danger)
      )
    );
  }

  const closeRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`team:close:${messageId}`).setLabel('Close Team').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`team:delete:${messageId}`).setLabel('Delete').setStyle(ButtonStyle.Danger)
  );
  if (specsForActivity(team.activity).length) {
    closeRow.addComponents(
      new ButtonBuilder().setCustomId(`team:specshow:${messageId}`).setLabel('Show Specs').setStyle(ButtonStyle.Danger).setEmoji(emojiTag('myspecs'))
    );
  }
  rows.push(closeRow);
  // Organizer/staff management row. Permission is checked on tap.
  const manageRow = new ActionRowBuilder();
  if (sizeOptionsFor(team.activity)) {
    manageRow.addComponents(
      new ButtonBuilder().setCustomId(`team:teamsize:${messageId}`).setLabel('Set Size').setStyle(ButtonStyle.Secondary)
    );
  }
  manageRow.addComponents(
    new ButtonBuilder().setCustomId(`team:teamworld:${messageId}`).setLabel('Set World').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`team:teamregion:${messageId}`).setLabel('Set Region').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`team:teamhub:${messageId}`).setLabel('Set Hub').setStyle(ButtonStyle.Secondary)
  );
  if (team.activity === 'yama') {
    manageRow.addComponents(
      new ButtonBuilder().setCustomId(`team:teamcontract:${messageId}`).setLabel('Set Contract').setStyle(ButtonStyle.Secondary)
    );
  }
  rows.push(manageRow);

  // CoX/CM get their own rows: size/scalers/layout together, Set FC below.
  if (team.activity === 'cox' || team.activity === 'cox_cm') {
    const coxRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`team:coxraiders:${messageId}`).setLabel('Set Size').setStyle(ButtonStyle.Secondary)
    );
    if (team.activity === 'cox') {
      coxRow.addComponents(
        new ButtonBuilder().setCustomId(`team:coxscalers:${messageId}`).setLabel('Set Scalers').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`team:coxlayout:${messageId}`).setLabel('Set Layout').setStyle(ButtonStyle.Secondary)
      );
    }
    rows.push(coxRow);
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`team:teamfc:${messageId}`).setLabel('Set FC').setStyle(ButtonStyle.Secondary).setEmoji(emojiTag('fcchat'))
      )
    );
  }
  return rows;
}

// Yama contracts (no emojis — saving server emoji space).
const YAMA_CONTRACTS = [
  { id: 'catalyst', label: 'Contract of Catalyst Acquisition' },
  { id: 'worm', label: 'Contract of Worm Acquisition' },
  { id: 'shard', label: 'Contract of Shard Acquisition' },
  { id: 'familiar', label: 'Contract of Familiar Acquisition' },
];
function contractLabel(id) {
  return (YAMA_CONTRACTS.find((c) => c.id === id) || {}).label || null;
}

// Size-lock options per activity for the post-creation Size button.
// Null means size is fixed or not applicable (no button).
function sizeOptionsFor(activity) {
  if (activity === 'toa' || activity === 'toa_expert') {
    return [...numOptions(2, 8), { id: 'any', label: 'Any size' }];
  }
  if (activity === 'nex') {
    return [
      { id: '2', label: '2' }, { id: '3', label: '3' }, { id: '5', label: '5' },
      { id: '8', label: '8' }, { id: 'mass', label: 'Mass (10+)' }, { id: 'any', label: 'Any size' },
    ];
  }
  if (activity === 'huey') {
    return [
      ...numOptions(3, 5), { id: 'mass', label: 'Mass' }, { id: 'any', label: 'Any size' },
    ];
  }
  if (['venenatis', 'callisto', 'vetion'].includes(activity)) {
    return [{ id: 'mass', label: 'Mass' }, { id: 'any', label: 'Any size' }];
  }
  return null;
}

function teamPanelPayload() {
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(ZAMORAK_RED)
        .setTitle('⛧ Find a Team ⛧')
        .setDescription(
          'Press Create Team, pick an activity, set it up, post it. Teams show up in <#' + teamListingsChannelId() + '>.\n\n' +
          '⛧ Link RSN ⛧\n' +
          'Link your RSN once. Your stats show on the team board, pulled from Wise Old Man.\n\n' +
          '⛧ My Spec Weapons ⛧\n' +
          'Press the spec weapons you own, so teams can see what you bring.\n\n' +
          '⛧ Settings ⛧\n' +
          'Your defaults: Region, Party Hub, FC, World, Board Style.\n\n' +
          '⛧ My Teams ⛧\n' +
          'See your open teams and jump back to them.'
        ),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('team:create').setLabel('Create Team').setStyle(ButtonStyle.Danger).setEmoji(emojiTag('teamparty')),
        new ButtonBuilder().setCustomId('team:rsn').setLabel('Link RSN').setStyle(ButtonStyle.Danger).setEmoji(emojiTag('rsnlink')),
        new ButtonBuilder().setCustomId('team:specs').setLabel('My Spec Weapons').setStyle(ButtonStyle.Danger).setEmoji(emojiTag('myspecs')),
        new ButtonBuilder().setCustomId('team:settings').setLabel('Settings').setStyle(ButtonStyle.Danger).setEmoji(emojiTag('teamsettings')),
        new ButtonBuilder().setCustomId('team:myteams').setLabel('My Teams').setStyle(ButtonStyle.Secondary).setEmoji('📋')
      ),
    ],
  };
}

// ─── Settings popup: per-user defaults (region, hub, world, board style) ──
// B39: Clear All uses the same staff definition as everything else
// (config.roles.staff or Administrator, via utils.isStaff).
function hasTeamStaffRole(interactionOrMember) {
  return isStaff(interactionOrMember);
}

function settingsPanelPayload(userId, isStaffUser = false) {
  const d = getUserDefaults(userId);
  const regionLabel = (REGIONS.find((r) => r.id === d.region) || {}).label || 'not set';
  const boardLabel = d.boardMode === 'compact' ? 'Compact' : 'Complex';
  const rsnEntry = getRsnEntry(userId);
  const altCount = Math.max(0, rsnEntry.rsns.length - 1);
  const rsnLabel = rsnEntry.active ? rsnEntry.active + (altCount ? ` (+${altCount} alt${altCount > 1 ? 's' : ''})` : '') : 'not set';
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(ZAMORAK_RED)
        .setTitle('⛧ Team Settings ⛧')
        .setDescription(
          'Your defaults. New teams you post use these.\n\n' +
          `🌍 Region: ${regionLabel}\n` +
          `${emojiTag('partyhub')} Party Hub: ${d.partyHub || 'not set'}\n` +
          `${emojiTag('fcchat')} FC: ${d.fc || 'not set'}\n` +
          `🌐 World: ${d.world || 'not set'}\n` +
          `📊 Board: ${boardLabel}\n` +
          `⚔️ RSN: ${rsnLabel}`
        ),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('team:defregion').setLabel('Set Region').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('team:defhub').setLabel('Party Hub').setStyle(ButtonStyle.Danger).setEmoji(emojiTag('partyhub')),
        new ButtonBuilder().setCustomId('team:deffc').setLabel('Set FC').setStyle(ButtonStyle.Danger).setEmoji(emojiTag('fcchat')),
        new ButtonBuilder().setCustomId('team:defworld').setLabel('Set World').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('team:boardmode').setLabel(`Board: ${boardLabel}`).setStyle(ButtonStyle.Danger)
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('team:rsnswitch').setLabel('Switch RSN').setStyle(ButtonStyle.Danger).setEmoji('⚔️'),
        ...(isStaffUser ? [new ButtonBuilder().setCustomId('team:clearall').setLabel('Clear All Teams').setStyle(ButtonStyle.Danger).setEmoji('🗑️')] : [])
      ),
    ],
  };
}

// ─── RSN switching: link alts, pick the active name for team boards ──
function rsnSwitchPayload(userId) {
  const entry = getRsnEntry(userId);
  const rows = [];
  let row = new ActionRowBuilder();
  for (const rsn of entry.rsns) {
    if (row.components.length >= 5) {
      rows.push(row);
      row = new ActionRowBuilder();
    }
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`team:rsnset:${encodeURIComponent(rsn)}`)
        .setLabel(rsn === entry.active ? `✓ ${rsn}` : rsn)
        .setStyle(ButtonStyle.Danger)
    );
  }
  if (row.components.length >= 5) {
    rows.push(row);
    row = new ActionRowBuilder();
  }
  row.addComponents(
    new ButtonBuilder().setCustomId('team:rsnadd').setLabel('Link new').setStyle(ButtonStyle.Danger).setEmoji('➕')
  );
  rows.push(row);
  return {
    content: entry.rsns.length
      ? 'Press a name to show it on team boards.'
      : 'No names linked yet. Link one to show your stats on team boards.',
    components: rows,
    ephemeral: true,
  };
}

async function handleRsnSwitchButton(interaction) {
  await interaction.reply(rsnSwitchPayload(interaction.user.id)).catch((err) => console.warn('RSN switch failed:', err.message));
}

async function handleRsnSet(interaction, rsn) {
  const name = decodeURIComponent(rsn || '');
  if (!setActiveRsn(interaction.user.id, name)) return;
  const payload = rsnSwitchPayload(interaction.user.id);
  delete payload.ephemeral;
  await interaction.update(payload).catch((err) => console.warn('RSN set failed:', err.message));
  await refreshUserTeams(interaction.client, interaction.user.id);
}

async function handleRsnAddButton(interaction) {
  const modal = new ModalBuilder()
    .setCustomId('team:rsnaddmodal')
    .setTitle('Link another RuneScape name')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:rsnvalue')
          .setLabel('RuneScape name')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(12)
          .setPlaceholder('Zezima')
      )
    );
  await interaction.showModal(modal).catch((err) => console.warn('RSN add modal failed:', err.message));
}

async function readRsnFromModal(interaction) {
  await interaction.deferReply({ ephemeral: true }).catch(() => {});
  let rsn;
  try {
    rsn = interaction.fields.getTextInputValue('team:rsnvalue').trim().replace(/\s+/g, ' ');
  } catch {
    rsn = '';
  }
  if (!RSN_SHAPE.test(rsn)) return { error: 'That name has characters RuneScape does not allow. Try again.' };
  const owner = verifiedOwnerOf(rsn);
  if (owner && owner !== interaction.user.id) {
    return { error: 'That name is already linked and verified to another member. If it is yours, ask staff to clear it.' };
  }
  const stats = await getStats(rsn).catch(() => null);
  if (stats && stats.notFound) return { error: 'Could not find that RuneScape name. Check the spelling and try again.' };
  if (!stats) return { error: 'Could not reach the stats service right now. Your name was not linked, try again in a bit.' };
  return { rsn, stats };
}

async function handleRsnAddModal(interaction) {
  const res = await readRsnFromModal(interaction);
  if (res.error) {
    await interaction.editReply(res.error).catch(() => {});
    return;
  }
  addRsn(interaction.user.id, res.rsn);
  await interaction
    .editReply({ content: `Linked **${res.rsn}** (combat ${res.stats.combat}). Now showing on team boards.`, components: [] })
    .catch((err) => console.warn('RSN add confirm failed:', err.message));
  await refreshUserTeams(interaction.client, interaction.user.id);
}

async function handleSettingsButton(interaction) {
  await interaction.reply({ ...settingsPanelPayload(interaction.user.id, hasTeamStaffRole(interaction)), ephemeral: true }).catch((err) => console.warn('Settings popup failed:', err.message));
}

async function handleClearAllTeams(interaction) {
  if (!hasTeamStaffRole(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true }).catch(() => {});
    return;
  }
  // Ask first (ruling 2026-11-21): one tap used to wipe every team post.
  // Same confirm shape as the CC checklist's Clear All.
  const count = Object.keys(loadState().teams || {}).length;
  if (count === 0) {
    await interaction.reply({ content: 'No teams to clear.', ephemeral: true }).catch(() => {});
    return;
  }
  const confirmRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('team:clearallconfirm')
      .setLabel(`Yes, clear all ${count}`)
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('team:clearallcancel')
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );
  await interaction.reply({
    content: `Clear all ${count} team${count === 1 ? '' : 's'}? This deletes every team post and cannot be undone.`,
    components: [confirmRow],
    ephemeral: true,
  }).catch(() => {});
}

async function handleClearAllCancel(interaction) {
  await interaction.update({ content: 'Cancelled.', components: [] }).catch(() => {});
}

async function handleClearAllTeamsConfirm(interaction) {
  if (!hasTeamStaffRole(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true }).catch(() => {});
    return;
  }
  await interaction.update({ content: 'Clearing...', components: [] }).catch(() => {});
  const res = await mutateTeams((state) => {
    const ids = Object.values(state.teams || {}).map((t) => ({
      messageId: t.messageId,
      channelId: t.channelId,
      fillPingMsgId: t.fillPingMsgId,
    }));
    state.teams = {};
    return { ok: true, ids };
  }).catch(() => ({ ok: false }));
  if (!res.ok) {
    await interaction.editReply({ content: 'Something went wrong.' }).catch(() => {});
    return;
  }
  // Delete the listing messages and their fill pings.
  for (const { messageId, channelId, fillPingMsgId } of res.ids) {
    try {
      const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
      if (channel && channel.isTextBased()) {
        await channel.messages.delete(messageId).catch(() => {});
        if (fillPingMsgId) await channel.messages.delete(fillPingMsgId).catch(() => {});
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  await interaction.editReply({ content: `Cleared ${res.ids.length} team${res.ids.length === 1 ? '' : 's'}.` }).catch(() => {});
}

async function handleMyTeamsButton(interaction) {
  const userId = interaction.user.id;
  const state = loadState();
  const mine = Object.values(state.teams || {}).filter(
    (t) => t.status === 'open' && (t.organizerId === userId || (t.members || {})[userId])
  );
  if (!mine.length) {
    await interaction.reply({ content: 'You have no open teams. Hit Create Team to start one.', ephemeral: true }).catch(() => {});
    return;
  }
  const lines = mine.map((t) => {
    const act = (ACTIVITIES[t.activity] || {}).name || t.activity;
    const url = `https://discord.com/channels/${config.guildId}/${t.channelId}/${t.messageId}`;
    const role = t.organizerId === userId ? 'organizer' : 'member';
    return `• [${act}](${url}) (${role})`;
  });
  await interaction.reply({
    content: `⛧ Your Teams ⛧\n${lines.join('\n')}`,
    ephemeral: true,
  }).catch((err) => console.warn('My teams popup failed:', err.message));
}

async function handleBoardModeToggle(interaction) {
  const next = getUserDefaults(interaction.user.id).boardMode === 'compact' ? 'complex' : 'compact';
  setUserDefault(interaction.user.id, 'boardMode', next);
  await interaction.update(settingsPanelPayload(interaction.user.id, hasTeamStaffRole(interaction))).catch((err) => console.warn('Board mode toggle failed:', err.message));
}

async function handleDefWorldButton(interaction) {
  const current = getUserDefaults(interaction.user.id).world;
  const modal = new ModalBuilder()
    .setCustomId('team:defworldmodal')
    .setTitle('Default world')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:defworldvalue')
          .setLabel('World number')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(3)
          .setPlaceholder('302')
          .setValue(current ? String(current) : '')
      )
    );
  await interaction.showModal(modal).catch((err) => console.warn('Default world modal failed:', err.message));
}

async function handleDefWorldModal(interaction) {
  let world;
  try {
    world = interaction.fields.getTextInputValue('team:defworldvalue').trim();
  } catch {
    world = '';
  }
  const worldNum = validateWorld(world) ? parseInt(world, 10) : null;
  if (world && !worldNum) {
    await interaction.reply({ content: 'World must be a 3-digit number.', ephemeral: true })
      .catch((err) => console.warn('Default world reply failed:', err.message));
    return;
  }
  setUserDefault(interaction.user.id, 'world', worldNum);
  await interaction
    .reply({
      content: worldNum ? `Your default world is **${worldNum}**. New teams you post use it.` : 'Default world cleared.',
      ephemeral: true,
    })
    .catch((err) => console.warn('Default world confirm failed:', err.message));
}

// ─── Account Type: the account manager ───────────────────────────────
// One account goes straight to its mode picker; several accounts get the
// list first (find-a-team's Switch RSN shape), each account stating its
// own mode from its own row.
function badgePickerText(rsn) {
  return (
    `Account type for **${rsn}**.\n` +
    'AUTO reads the account on Wise Old Man and picks its type for you. ' +
    'Press one below to set it by hand. (Group iron modes can\'t be detected automatically.)'
  );
}

function badgePickerRows(userId, rsn) {
  const current = getStatedBadge(userId, rsn);
  const rows = [];
  let row = new ActionRowBuilder();
  for (const b of BADGES) {
    if (row.components.length >= 5) {
      rows.push(row);
      row = new ActionRowBuilder();
    }
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`team:badgeset:${b.id}:${encodeURIComponent(rsn)}`)
        .setLabel(b.id === current ? `✓ ${b.label}` : b.label)
        .setStyle(b.id === current ? ButtonStyle.Danger : ButtonStyle.Secondary)
    );
  }
  if (row.components.length) rows.push(row);
  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`team:badgeset:none:${encodeURIComponent(rsn)}`)
        .setLabel(current ? 'clear (use AUTO)' : 'AUTO')
        .setStyle(ButtonStyle.Secondary)
    )
  );
  return rows;
}

function badgeAccountRows(userId) {
  const entry = getRsnEntry(userId);
  const rows = [];
  let row = new ActionRowBuilder();
  const push = (btn) => {
    if (row.components.length >= 5) {
      rows.push(row);
      row = new ActionRowBuilder();
    }
    row.addComponents(btn);
  };
  for (const rsn of entry.rsns) {
    const stated = getStatedBadge(userId, rsn);
    const mark = rsn === entry.active ? '✓ ' : '';
    const label = `${mark}${rsn} - ${stated ? badgeLabel(stated) : 'not set'}`.slice(0, 80);
    push(
      new ButtonBuilder()
        .setCustomId(`team:badgeacct:${encodeURIComponent(rsn)}`)
        .setLabel(label)
        .setStyle(ButtonStyle.Danger)
    );
  }
  push(
    new ButtonBuilder().setCustomId('team:rsnadd').setLabel('Link new').setStyle(ButtonStyle.Danger).setEmoji('➕')
  );
  if (row.components.length) rows.push(row);
  return rows;
}

const BADGE_MANAGER_TEXT =
  'Pick an account to set its type.\n' +
  'AUTO reads the account on Wise Old Man. Group iron modes can\'t be detected, pick those by hand.';

async function handleBadgeButton(interaction) {
  await maybeSyncModeRoles(interaction.client, interaction.user.id);
  const entry = getRsnEntry(interaction.user.id);
  if (!entry.rsns.length) {
    await interaction
      .reply({
        content: 'Link your RuneScape name first, then set its account type.',
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('team:rsn')
              .setLabel('Link RSN')
              .setStyle(ButtonStyle.Danger)
              .setEmoji(emojiTag('rsnlink'))
          ),
        ],
        ephemeral: true,
      })
      .catch(() => {});
    return;
  }
  if (entry.rsns.length === 1) {
    await interaction
      .reply({
        content: badgePickerText(entry.active),
        components: badgePickerRows(interaction.user.id, entry.active),
        ephemeral: true,
      })
      .catch(() => {});
    return;
  }
  await interaction
    .reply({ content: BADGE_MANAGER_TEXT, components: badgeAccountRows(interaction.user.id), ephemeral: true })
    .catch(() => {});
}

async function handleBadgeAccountButton(interaction, enc) {
  const rsn = decodeURIComponent(enc || '');
  await interaction
    .update({ content: badgePickerText(rsn), components: badgePickerRows(interaction.user.id, rsn) })
    .catch(() => {});
}

async function handleBadgeSet(interaction, badgeId, enc) {
  const entry = getRsnEntry(interaction.user.id);
  const rsn = enc ? decodeURIComponent(enc) : entry.active;
  if (!rsn) return;
  // The name baked into a button must be one of the presser's own
  // linked accounts. Without this check a forged button press could
  // save a mode statement (and its role) for an account the presser
  // does not hold.
  if (!entry.rsns.some((r) => r.toLowerCase() === String(rsn).toLowerCase())) return;
  const picked = badgeId === 'none' ? null : badgeId;
  if (picked && badgeValid(picked)) {
    // Cross-check: refuse a pick that contradicts a type WOM can see.
    const st = await getStats(rsn).catch(() => null);
    const womBadge = st && !st.notFound ? WOM_BADGE[st.accountType] : null;
    if (womBadge && ['ironman', 'hc', 'ult'].includes(womBadge) && picked !== womBadge) {
      await interaction
        .reply({
          content: `**${rsn}** shows as ${BADGE_WORDS[womBadge]} on Wise Old Man, so it can't be set to ${badgeLabel(picked)}.`,
          ephemeral: true,
        })
        .catch(() => {});
      return;
    }
  }
  setStatedBadge(interaction.user.id, rsn, picked);
  await syncModeRoles(interaction.client, interaction.user.id);
  const setLine = `**${rsn}** set to **${picked ? badgeLabel(picked) : 'AUTO'}**.`;
  if (entry.rsns.length > 1) {
    await interaction
      .update({ content: `${setLine}\n${BADGE_MANAGER_TEXT}`, components: badgeAccountRows(interaction.user.id) })
      .catch(() => {});
  } else {
    await interaction
      .update({
        content: `${badgePickerText(rsn)}\n\n${setLine}`,
        components: badgePickerRows(interaction.user.id, rsn),
      })
      .catch(() => {});
  }
  // Refresh open teams so the board picks up the badge now.
  await refreshUserTeams(interaction.client, interaction.user.id, boardApplies);
}

// Refresh every open team a user is in, optionally filtered (e.g. only
// teams where the board or specs apply). Serial, so it paces itself.
async function refreshUserTeams(client, userId, filter) {
  const state = loadState();
  for (const team of Object.values(state.teams)) {
    if (team.status !== 'open' || !team.members || !team.members[userId]) continue;
    if (filter && !filter(team)) continue;
    await refreshListing(client, team).catch((err) => console.warn('User team refresh failed:', err.message));
  }
}

// ─── Creation flow ──────────────────────────────────────────────────

function categorySelectRow(catId) {
  const options = Object.entries(ACTIVITIES)
    .filter(([, a]) => a.category === catId)
    .map(([key, a]) => {
      const opt = { label: a.name, value: key };
      if (ACTIVITY_EMOJI_OBJ[key]) opt.emoji = ACTIVITY_EMOJI_OBJ[key];
      return opt;
    });
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('team:pick').setPlaceholder('Pick an activity').addOptions(options)
    ),
  ];
}

function preChoiceRow(activityKey) {
  const act = ACTIVITIES[activityKey];
  const pre = PRE_CHOICES[act.pre];
  const row = new ActionRowBuilder();
  for (const o of pre.options) {
    row.addComponents(
      new ButtonBuilder().setCustomId(`team:pre:${activityKey}:${o.id}`).setLabel(o.label).setStyle(ButtonStyle.Danger)
    );
  }
  return { content: `**${act.name}:** ${pre.prompt}`, components: [row] };
}

const REGIONS = [
  { id: 'US-East', label: 'US East', emoji: '🇺🇸' },
  { id: 'US-West', label: 'US West', emoji: '🇺🇸' },
  { id: 'UK', label: 'United Kingdom', emoji: '🇬🇧' },
  { id: 'DE', label: 'Germany', emoji: '🇩🇪' },
  { id: 'AU', label: 'Australia', emoji: '🇦🇺' },
  { id: 'SG', label: 'Singapore', emoji: '🇸🇬' },
  { id: 'JP', label: 'Japan', emoji: '🇯🇵' },
];

// Step-by-step creation state. userId -> { activity, pre, steps, idx, data, expiresAt }.
const CREATION_EXPIRE_MS = 5 * 60 * 1000;
const pendingCreations = new Map();
// Per-organizer create cooldown (in-memory), same pattern as suggestions.
const TEAM_CREATE_COOLDOWN_MS = 2 * 60 * 1000;
const teamCreateCooldowns = new Map(); // userId -> timestamp
const TEAM_COOLDOWN_NOTE = 'Slow down. One team post every 2 minutes.';
function teamCreateOnCooldown(userId) {
  const nowMs = Date.now();
  if (teamCreateCooldowns.size >= 1000) {
    for (const [k, at] of teamCreateCooldowns) {
      if (nowMs - at > TEAM_CREATE_COOLDOWN_MS) teamCreateCooldowns.delete(k);
    }
  }
  return nowMs - (teamCreateCooldowns.get(userId) || 0) < TEAM_CREATE_COOLDOWN_MS;
}

// Periodic sweep for abandoned creations (expiry is also enforced lazily on access).
setInterval(() => {
  const now = Date.now();
  for (const [userId, c] of pendingCreations) {
    if (now > c.expiresAt) pendingCreations.delete(userId);
  }
}, CREATION_EXPIRE_MS).unref();

function getCreation(userId) {
  const c = pendingCreations.get(userId);
  if (!c) return null;
  if (Date.now() > c.expiresAt) {
    pendingCreations.delete(userId);
    return null;
  }
  return c;
}

function numOptions(min, max) {
  const opts = [];
  for (let i = min; i <= max; i++) opts.push({ id: String(i), label: String(i) });
  return opts;
}

// Ordered step list for an activity (after any pre-choice). Each step:
// { id, kind: 'buttons'|'select'|'optionalText', prompt, ... }
function creationStepsFor(activityKey, preId) {
  const act = ACTIVITIES[activityKey];
  const steps = [];

  // Size, world, region, and hub are post-creation now (listing buttons
  // + panel defaults). Creation only asks activity-specific questions.
  if (activityKey === 'toa_expert') {
    steps.push({
      id: 'invo', kind: 'buttons', prompt: 'What invocation level?', options: [
        { id: 'Expert', label: 'Expert (300-349)' },
        { id: 'High Invo', label: 'High Invo (350+)' },
      ],
    });
  } else if (activityKey === 'cox') {
    // Raiders/scalers are post-creation buttons now. Creation only asks layout.
    steps.push({
      id: 'layout', kind: 'buttons', prompt: 'Which raid layout?', options: [
        { id: 'Normal', label: 'Normal' },
        { id: 'Large', label: 'Large' },
        { id: 'Full', label: 'Full' },
      ],
    });
  } else if (activityKey === 'cox_cm') {
    // No creation questions for CM — raiders/scalers are post-creation buttons.
  }
  // BA (5), Yama (2), Royal Titans (2) are fixed. ToB size comes from
  // roles. Everything else starts open; the organizer locks size after.
  // Wintertodt, GotR, Tempoross: mass world or small team?
  if (['wintertodt', 'gotr', 'tempoross'].includes(activityKey)) {
    steps.push({
      id: 'worldType', kind: 'buttons', prompt: 'Mass world or small team?',
      options: [{ id: 'mass', label: 'Mass world' }, { id: 'team', label: 'Small team' }],
    });
  }

  // Skilling minigames and Zalcano skip the note.
  if (!['wintertodt', 'gotr', 'tempoross', 'zalcano'].includes(activityKey)) {
    steps.push({
      id: 'note', kind: 'optionalText', prompt: 'Add a note?',
      typeLabel: 'note', modalTitle: 'Note', modalLabel: 'Note',
      modalPlaceholder: 'Learners welcome', paragraph: true,
    });
  }

  return steps;
}

function stepButtonsRows(stepId, options) {
  const rows = [];
  let row = new ActionRowBuilder();
  for (const o of options) {
    if (row.components.length >= 5) {
      rows.push(row);
      row = new ActionRowBuilder();
    }
    const btn = new ButtonBuilder()
      .setCustomId(`team:mk:${stepId}:${o.id}`)
      .setLabel(o.label)
      .setStyle(ButtonStyle.Danger);
    if (o.emoji) btn.setEmoji(o.emoji);
    row.addComponents(btn);
  }
  if (row.components.length) rows.push(row);
  return rows;
}

function renderCreationStep(creation) {
  const step = creation.steps[creation.idx];
  const act = ACTIVITIES[creation.activity];
  const title = `${ACTIVITY_EMOJI[creation.activity] || ''} ${act.name}`.trim();
  const content = `**${title}** (${creation.idx + 1}/${creation.steps.length})\n${step.prompt}`;
  let components;
  if (step.kind === 'buttons') {
    components = stepButtonsRows(step.id, step.options);
  } else if (step.kind === 'select') {
    components = [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`team:mksel:${step.id}`)
          .setPlaceholder(step.placeholder || 'Pick one')
          .addOptions(step.options.map((o) => ({ label: o.label, value: o.id })))
      ),
    ];
  } else {
    components = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`team:mktype:${step.id}`).setLabel(`Type ${step.typeLabel}`).setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`team:mkskip:${step.id}`).setLabel('Skip').setStyle(ButtonStyle.Danger)
      ),
    ];
  }
  return { content, components };
}

async function startCreation(interaction, activityKey, preId) {
  if (teamCreateOnCooldown(interaction.user.id)) {
    await interaction.reply({ content: TEAM_COOLDOWN_NOTE, ephemeral: true }).catch(() => {});
    return;
  }
  const steps = creationStepsFor(activityKey, preId);
  const creation = {
    activity: activityKey,
    pre: preId || null,
    steps,
    idx: 0,
    data: {},
    expiresAt: Date.now() + CREATION_EXPIRE_MS,
  };
  pendingCreations.set(interaction.user.id, creation);
  const { content, components } = renderCreationStep(creation);
  await interaction.update({ content, components }).catch(() => {});
}

async function advanceCreation(interaction, creation) {
  creation.idx += 1;
  creation.expiresAt = Date.now() + CREATION_EXPIRE_MS;
  if (creation.idx >= creation.steps.length) {
    await finalizeCreation(interaction, creation);
    return;
  }
  const { content, components } = renderCreationStep(creation);
  await interaction.update({ content, components }).catch(() => {});
}

function buildTeamFromData(activityKey, preId, data, organizer) {
  // Returns { team } or { error }. Pure.
  const act = ACTIVITIES[activityKey];
  if (!act) return { error: 'That is not a valid choice.' };

  // Region, hub, and world come from the organizer's settings.
  // Size is set after posting via the listing buttons.
  // Skilling activities with world-type choices (mass/quiet) don't take a numeric world.
  const defaults = getUserDefaults(organizer.id);
  const takesWorld = !['wintertodt', 'gotr', 'tempoross', 'wag'].includes(activityKey);
  const team = {
    activity: activityKey,
    organizerId: organizer.id,
    memberNames: { [organizer.id]: organizer.displayName },
    members: {},
    roles: rolesFor(activityKey, preId),
    roleMode: roleModeFor(activityKey),
    pre: preId || null,
    world: takesWorld ? defaults.world || null : null,
    region: defaults.region || null,
    hub: defaults.partyHub || null,
    fc: defaults.fc || null,
    note: data.note || null,
    contract: null,
    scale: null,
    raidLevel: null,
    layout: null,
    size: null,
    mass: false,
    fillPing: !!act.fillPing,
    fillPingMsgId: null,
    status: 'open',
    createdAt: Date.now(),
    closedAt: null,
    messageId: null,
    channelId: null,
  };

  // Organizer is in from the start on headcount teams. Role-based teams
  // (ToB, BA, Yama) join by claiming a role button instead.
  if (!team.roleMode) team.members[organizer.id] = true;

  // Size: fixed sizes and NM modes are set here; everything else starts
  // open and the organizer locks it from the listing.
  if (activityKey === 'nm') {
    const nmCfg = nmSizeAndPing(preId);
    team.fillPing = nmCfg.fillPing;
    if (preId === 'mass') {
      team.mass = true;
    } else if (preId === 'team') {
      team.size = 5;
    }
  } else if (act.size && act.size.fixed) {
    team.size = act.size.fixed;
  }

  if (activityKey === 'toa_expert') {
    if (!data.invo) return { error: 'Pick an invocation level.' };
    team.raidLevel = data.invo;
  }
  if (activityKey === 'cox' || activityKey === 'cox_cm') {
    // Raiders/scalers set post-creation via listing buttons. Leave open until set.
    team.scale = { raiders: null, scalers: 0 };
    team.size = null;
  }
  if (activityKey === 'cox') team.layout = data.layout || null;
  if ((activityKey === 'tob' || activityKey === 'tob_hard') && !team.roles) {
    return { error: 'Pick 4s or 5s first.' };
  }

  return { team };
}

async function finalizeCreation(interaction, creation) {
  pendingCreations.delete(interaction.user.id);
  // Claim the cooldown before the first await so a double tap cannot post twice.
  const cdUser = interaction.user.id;
  const prevCd = teamCreateCooldowns.get(cdUser);
  if (teamCreateOnCooldown(cdUser)) {
    await interaction.update({ content: TEAM_COOLDOWN_NOTE, components: [] }).catch(() => {});
    return;
  }
  teamCreateCooldowns.set(cdUser, Date.now());
  const releaseCd = () => {
    if (prevCd === undefined) teamCreateCooldowns.delete(cdUser);
    else teamCreateCooldowns.set(cdUser, prevCd);
  };
  const { team, error } = buildTeamFromData(creation.activity, creation.pre, creation.data, interaction.user);
  if (error || !team) {
    await interaction.update({ content: error || 'Could not build that team.', components: [] }).catch(() => {});
    releaseCd();
    return;
  }

  const channelId = teamListingsChannelId();
  if (!channelId) {
    await interaction.update({ content: 'Team finder is not set up yet. Tell staff.', components: [] }).catch(() => {});
    releaseCd();
    return;
  }
  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    await interaction.update({ content: 'Could not find the team listings channel. Tell staff.', components: [] }).catch(() => {});
    releaseCd();
    return;
  }

  await interaction.update({ content: 'Posting your team...', components: [] }).catch(() => {});

  const roleId = activityRoleId(creation.activity);
  const content = roleId ? `<@&${roleId}>` : null;
  let msg;
  let board = null;
  try {
    team.channelId = channel.id;
    board = await partyBoardFile(team, interaction.client).catch(() => null);
    const file = board ? board.file : null;
    const embed = buildTeamEmbed(team, { hideSignedUp: !!file });
    if (file) embed.setImage('attachment://party-board.png');
    msg = await channel.send({
      content,
      allowedMentions: roleId ? { roles: [roleId] } : { parse: [] },
      embeds: [embed],
      components: buildListingComponents({ ...team, messageId: 'pending' }),
      files: file ? [file] : [],
    });
  } catch (err) {
    console.error('Team post failed:', err.message);
    await interaction.followUp({ content: 'Could not post that team. Tell staff.', ephemeral: true }).catch(() => {});
    releaseCd();
    return;
  }

  team.messageId = msg.id;
  const saved = await mutateTeams((state) => {
    state.teams[msg.id] = team;
  }).then(() => true).catch((err) => {
    console.warn('Team creation save failed:', err.message);
    return false;
  });
  if (!saved) {
    // No state behind the listing: every button on it would answer 'That
    // team is gone.' Delete the post instead of leaving an orphan behind.
    await msg.delete().catch(() => {});
    await interaction.followUp({ content: 'Could not save that team. Tell staff.', ephemeral: true }).catch(() => {});
    releaseCd();
    return;
  }

  // Patch the buttons with the real message id now that we have it.
  await msg.edit({ components: buildListingComponents(team) }).catch((err) => console.warn('Team button patch failed:', err.message));

  if (board && board.staleRsns.length) {
    // Board drew with expired stats; refresh behind it without blocking.
    refreshStaleStats(interaction.client, team, board.staleRsns).catch(() => {});
  }
  if (board && board.clogRsns && board.clogRsns.length) {
    refreshClogColumns(interaction.client, team, board.clogRsns).catch(() => {});
  }

  const teamUrl = `https://discord.com/channels/${config.guildId}/${team.channelId}/${msg.id}`;
  await interaction.followUp({ content: `Team posted. [Jump to it](${teamUrl})`, ephemeral: true }).catch(() => {});
  await maybeNudgeRsn(interaction, interaction.user.id);
}

// ─── Step interaction handlers ──────────────────────────────────────

async function handleStepButton(interaction, stepId, value) {
  const creation = getCreation(interaction.user.id);
  if (!creation) {
    await interaction.reply({ content: 'That creation expired. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  const step = creation.steps[creation.idx];
  if (!step || step.id !== stepId || step.kind !== 'buttons') {
    await interaction.reply({ content: 'That team setup is out of date. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  const valid = (step.options || []).some((o) => o.id === value);
  if (!valid) {
    await interaction.reply({ content: 'That is not a valid choice.', ephemeral: true }).catch(() => {});
    return;
  }
  // Store numbers as numbers, keep ids like 'mass' as strings.
  creation.data[stepId] = /^\d+$/.test(value) ? parseInt(value, 10) : value;
  await advanceCreation(interaction, creation);
}

async function handleStepSelect(interaction) {
  // customId 'team:mksel:<stepId>', values[0] = choice
  const stepId = interaction.customId.split(':')[2];
  const value = interaction.values && interaction.values[0];
  const creation = getCreation(interaction.user.id);
  if (!creation) {
    await interaction.reply({ content: 'That creation expired. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  const step = creation.steps[creation.idx];
  if (!step || step.id !== stepId || step.kind !== 'select' || !value) {
    await interaction.reply({ content: 'That team setup is out of date. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  const valid = (step.options || []).some((o) => o.id === value);
  if (!valid) {
    await interaction.reply({ content: 'That is not a valid choice.', ephemeral: true }).catch(() => {});
    return;
  }
  creation.data[stepId] = /^\d+$/.test(value) ? parseInt(value, 10) : value;
  await advanceCreation(interaction, creation);
}

async function handleStepTypeOpen(interaction, stepId) {
  const creation = getCreation(interaction.user.id);
  if (!creation) {
    await interaction.reply({ content: 'That creation expired. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  const step = creation.steps[creation.idx];
  if (!step || step.id !== stepId || step.kind !== 'optionalText') {
    await interaction.reply({ content: 'That team setup is out of date. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId(`team:mkmodal:${stepId}`)
    .setTitle((step.modalTitle || 'Note').slice(0, 45))
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:mkvalue')
          .setLabel((step.modalLabel || 'Note').slice(0, 45))
          .setStyle(step.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(stepId === 'note' ? 200 : 50)
          .setPlaceholder(step.modalPlaceholder || '')
      )
    );
  await interaction.showModal(modal).catch(() => {});
}

async function handleStepSkip(interaction, stepId) {
  const creation = getCreation(interaction.user.id);
  if (!creation) {
    await interaction.reply({ content: 'That creation expired. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  const step = creation.steps[creation.idx];
  if (!step || step.id !== stepId || step.kind !== 'optionalText') {
    await interaction.reply({ content: 'That team setup is out of date. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  creation.data[stepId] = null;
  await advanceCreation(interaction, creation);
}

async function handleStepModal(interaction) {
  // customId 'team:mkmodal:<stepId>'
  const stepId = interaction.customId.split(':')[2];
  const creation = getCreation(interaction.user.id);
  if (!creation) {
    await interaction.reply({ content: 'That creation expired. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  const step = creation.steps[creation.idx];
  if (!step || step.id !== stepId || step.kind !== 'optionalText') {
    await interaction.reply({ content: 'That team setup is out of date. Start over with Create Team.', ephemeral: true }).catch(() => {});
    return;
  }
  let value;
  try {
    value = interaction.fields.getTextInputValue('team:mkvalue').trim();
  } catch {
    value = '';
  }
  if (!value) {
    await interaction.reply({ content: 'That was blank. Try again or hit Skip.', ephemeral: true }).catch(() => {});
    return;
  }
  if (stepId === 'world' && !validateWorld(value)) {
    await interaction.reply({ content: 'World must be a 3-digit number.', ephemeral: true }).catch(() => {});
    return;
  }
  creation.data[stepId] = value;
  await advanceCreation(interaction, creation);
}

// ─── RSN linking (party board) ──────────────────────────────────────

function rsnLinkRow() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('team:rsn').setLabel('Link RSN').setStyle(ButtonStyle.Danger).setEmoji('🔗')
    ),
  ];
}

async function handleRsnButton(interaction) {
  const modal = new ModalBuilder()
    .setCustomId('team:rsnmodal')
    .setTitle('Link your RuneScape name')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:rsnvalue')
          .setLabel('RuneScape name')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(12)
          .setPlaceholder('Zezima')
      )
    );
  await interaction.showModal(modal).catch(() => {});
}

// ─── Account game-mode badges: per-account statements on find-a-team's bones ──
// Each linked account carries its own stated mode in data/badges.json (v2).
// Resolution everywhere: the account's stated mode, then WOM's type, then
// (team boards only) the Discord role fallback. A statement keys to the
// account's WOM player id once known (ids survive name changes), else to
// the lowercase RSN; rename-watch moves RSN-keyed statements on a rename.
const BADGES_FILE = path.join(__dirname, '..', 'data', 'badges.json');
// Badge ids match assets/party-board/badge-icons/<id>.png.
const BADGES = [
  { id: 'ironman', label: 'IM' },
  { id: 'hc', label: 'HCIM' },
  { id: 'ult', label: 'UIM' },
  { id: 'gim', label: 'GIM' },
  { id: 'ugim', label: 'UGIM' },
  { id: 'hcgim', label: 'HCGIM' },
  { id: 'main', label: 'MAIN' },
];
const BADGE_WORDS = {
  ironman: 'Ironman', hc: 'Hardcore Ironman', ult: 'Ultimate Ironman',
  gim: 'Group Ironman', ugim: 'Unranked Group Ironman',
  hcgim: 'Hardcore Group Ironman', main: 'Main', ironsworn: 'Iron Sworn',
};
// Game mode roles (the TYPE OF IRON set). Stating a mode grants its role;
// main has no role in the set.
const MODE_ROLES = {
  ...((config.teams && config.teams.modeRoles) || {}),
  main: null,
};
const IRON_SWORN_ROLE = config.roles && config.roles.iron;
const UNBOUND_ROLE = config.roles && config.roles.main;

// WOM account types -> badge ids. Regular covers mains AND group irons
// (WOM can't tell them apart), so regular maps to the main badge and
// group badges are manual-only.
const WOM_BADGE = { ironman: 'ironman', hardcore: 'hc', ultimate: 'ult', regular: 'main' };

// Badge id for a WOM account type, or null when WOM cannot settle it
// (the group-ironman family has no automatic badge).
function womBadgeFor(accountType) {
  return accountType && WOM_BADGE[accountType] ? WOM_BADGE[accountType] : null;
}

function badgeValid(id) {
  return BADGES.some((b) => b.id === id);
}

function badgeLabel(id) {
  const b = BADGES.find((x) => x.id === id);
  return b ? b.label : id;
}

function loadBadges() {
  // B20 policy (Dec 16, 2026, security hunt B-6): a corrupt badges
  // file is quarantined and Bot Health told, never read as empty -
  // saveBadges would have wiped every earned badge.
  const raw = require('./store').loadJsonSafe(BADGES_FILE, () => null, (v) => v && typeof v === 'object');
  if (!raw) return { users: {} };
  if (raw.users && typeof raw.users === 'object') return raw;
  // v1 migration: { userId: badgeId } becomes a statement on the member's
  // active account. Runs once; the file is v2 from then on.
  const users = {};
  for (const [userId, badgeId] of Object.entries(raw)) {
    if (!badgeValid(badgeId)) continue;
    const rec = { accounts: {}, granted: [], pendingRoles: false };
    const entry = getRsnEntry(userId);
    if (entry && entry.active) {
      const wid = entry.womIds ? entry.womIds[entry.active.toLowerCase()] : null;
      rec.accounts[typeof wid === 'number' ? `w:${wid}` : `r:${entry.active.toLowerCase()}`] = badgeId;
    }
    users[userId] = rec;
  }
  const migrated = { users };
  saveBadges(migrated);
  return migrated;
}

function saveBadges(badges) {
  fs.mkdirSync(path.dirname(BADGES_FILE), { recursive: true });
  atomicWrite(BADGES_FILE, badges);
}

function badgeRec(all, userId, create) {
  let rec = all.users[userId];
  if (!rec && create) {
    rec = { accounts: {}, granted: [], pendingRoles: false };
    all.users[userId] = rec;
  }
  if (rec && !rec.accounts) rec.accounts = {};
  if (rec && !Array.isArray(rec.granted)) rec.granted = [];
  return rec || null;
}

function acctWomId(userId, rsn) {
  const entry = getRsnEntry(userId);
  const wid = entry && entry.womIds ? entry.womIds[String(rsn).toLowerCase()] : null;
  return typeof wid === 'number' ? wid : null;
}

function getStatedBadge(userId, rsn) {
  if (!userId || !rsn) return null;
  const rec = badgeRec(loadBadges(), userId, false);
  if (!rec) return null;
  const wid = acctWomId(userId, rsn);
  if (wid !== null && badgeValid(rec.accounts[`w:${wid}`])) return rec.accounts[`w:${wid}`];
  const byRsn = rec.accounts[`r:${String(rsn).toLowerCase()}`];
  return badgeValid(byRsn) ? byRsn : null;
}

function setStatedBadge(userId, rsn, badgeId) {
  const all = loadBadges();
  const rec = badgeRec(all, userId, true);
  const wid = acctWomId(userId, rsn);
  delete rec.accounts[`r:${String(rsn).toLowerCase()}`];
  if (wid !== null) delete rec.accounts[`w:${wid}`];
  if (badgeId && badgeValid(badgeId)) {
    rec.accounts[wid !== null ? `w:${wid}` : `r:${String(rsn).toLowerCase()}`] = badgeId;
  }
  saveBadges(all);
}

// Called by rename-watch right after renameLinkedRsn moves a link (and its
// WOM id): carry the account's statement to the new name.
function moveBadgeStatement(userId, oldRsn, newRsn) {
  const badge = getStatedBadge(userId, oldRsn);
  if (!badge) return;
  const all = loadBadges();
  const rec = badgeRec(all, userId, false);
  if (rec) {
    delete rec.accounts[`r:${String(oldRsn).toLowerCase()}`];
    saveBadges(all);
  }
  setStatedBadge(userId, newRsn, badge);
}

function hasAnyStatement(userId) {
  const rec = badgeRec(loadBadges(), userId, false);
  return !!(rec && Object.values(rec.accounts).some(badgeValid));
}

function linkOwnerOf(rsn) {
  if (!rsn) return null;
  const want = String(rsn).toLowerCase();
  const links = loadRsnLinks();
  for (const [userId, raw] of Object.entries(links)) {
    const entry = normalizeRsnEntry(raw);
    if (entry && entry.rsns.some((r) => r.toLowerCase() === want)) return userId;
  }
  return null;
}

// The one badge chain for cards and pages: the account's stated mode, else
// WOM's type for the account. No role fallback (no member context there).
function badgeForAccount(rsn, accountType) {
  const owner = linkOwnerOf(rsn);
  if (owner) {
    const stated = getStatedBadge(owner, rsn);
    if (stated) return stated;
  }
  return accountType && WOM_BADGE[accountType] ? WOM_BADGE[accountType] : null;
}

// Team boards: statement for the row's account, then WOM, then roles.
function getBadge(userId, member, stats, rsn) {
  if (rsn) {
    const stated = getStatedBadge(userId, rsn);
    if (stated) return stated;
  } else if (hasAnyStatement(userId)) {
    // Legacy callers without an account: a lone statement wins.
    const rec = badgeRec(loadBadges(), userId, false);
    const vals = rec ? Object.values(rec.accounts).filter(badgeValid) : [];
    if (vals.length === 1) return vals[0];
  }
  if (stats && WOM_BADGE[stats.accountType]) return WOM_BADGE[stats.accountType];
  const roles = (member && member.roles && member.roles.cache) || null;
  if (roles) {
    if (roles.has(IRON_SWORN_ROLE)) return 'ironsworn';
    if (roles.has(UNBOUND_ROLE)) return 'main';
  }
  return null;
}

// Legacy wrappers (active account) so older callers keep working.
function getManualBadge(userId) {
  const entry = getRsnEntry(userId);
  return entry && entry.active ? getStatedBadge(userId, entry.active) : null;
}

function setManualBadge(userId, badgeId) {
  const entry = getRsnEntry(userId);
  if (entry && entry.active) setStatedBadge(userId, entry.active, badgeId);
}

// ─── Game mode role sync ─────────────────────────────────────────────
// A member's mode roles are the union across their stated accounts. The
// bot only removes roles it granted itself (tracked per member); roles
// taken by hand on the #roles panel are never touched.
function wantedModeRoles(userId) {
  const rec = badgeRec(loadBadges(), userId, false);
  if (!rec) return [];
  const out = new Set();
  for (const badgeId of Object.values(rec.accounts)) {
    const role = MODE_ROLES[badgeId];
    if (role) out.add(role);
  }
  return [...out];
}

async function syncModeRoles(client, userId) {
  const all = loadBadges();
  const rec = badgeRec(all, userId, false);
  if (!rec) return;
  const finish = (pending) => {
    rec.pendingRoles = pending;
    saveBadges(all);
  };
  try {
    const guild = client && client.guilds
      ? (client.guilds.cache.get(config.guildId) || (await client.guilds.fetch(config.guildId).catch(() => null)))
      : null;
    if (!guild) return finish(true);
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) return finish(true);
    // Guests keep the cosmetic type-of-iron roles (Correction 2): the
    // sync never grants Member or a label, approval does that.
    const wanted = wantedModeRoles(userId);
    const granted = new Set(rec.granted);
    // A failed add or remove stays pending, so the next interaction
    // retries it instead of the grant silently going missing.
    let failed = false;
    for (const roleId of wanted) {
      if (member.roles.cache.has(roleId)) continue;
      const updated = await member.roles.add(roleId).catch(() => null);
      if (updated) granted.add(roleId);
      else failed = true;
    }
    for (const roleId of [...granted]) {
      if (wanted.includes(roleId)) continue;
      const updated = await member.roles.remove(roleId).catch(() => null);
      if (updated) granted.delete(roleId);
      else failed = true;
    }
    rec.granted = [...granted];
    finish(failed);
  } catch {
    finish(true);
  }
}

// Retry a role sync that could not run (e.g. the pick happened in a DM).
async function maybeSyncModeRoles(client, userId) {
  const rec = badgeRec(loadBadges(), userId, false);
  if (rec && rec.pendingRoles) await syncModeRoles(client, userId);
}

// ─── User defaults: region + party hub, set from the panel ──
const DEFAULTS_FILE = path.join(__dirname, '..', 'data', 'user-defaults.json');

function loadDefaults() {
  // B20: corrupt defaults file is moved aside and reported, not read as empty.
  return require('./store').loadJsonSafe(DEFAULTS_FILE, () => ({}), (raw) => raw && typeof raw === 'object');
}

function saveDefaults(defaults) {
  fs.mkdirSync(path.dirname(DEFAULTS_FILE), { recursive: true });
  atomicWrite(DEFAULTS_FILE, defaults);
}

function getUserDefaults(userId) {
  const d = loadDefaults()[userId];
  if (!d || typeof d !== 'object') return {};
  return {
    region: d.region || null,
    partyHub: d.partyHub || null,
    fc: d.fc || null,
    world: d.world || null,
    boardMode: d.boardMode === 'compact' ? 'compact' : 'complex',
  };
}

function setUserDefault(userId, key, value) {
  const defaults = loadDefaults();
  const entry = (defaults[userId] && typeof defaults[userId] === 'object') ? defaults[userId] : {};
  if (value) entry[key] = value;
  else delete entry[key];
  defaults[userId] = entry;
  saveDefaults(defaults);
  return getUserDefaults(userId);
}

// ─── My Spec Weapons: one-time toggle of owned spec weapons ──
function mySpecsRows(userId) {
  const owned = getOwnedSpecs(userId);
  const rows = [];
  for (const cat of SPEC_CATS) {
    let row = new ActionRowBuilder();
    for (const spec of SPECS.filter((s) => s.cat === cat.id)) {
      if (row.components.length >= 5) {
        rows.push(row);
        row = new ActionRowBuilder();
      }
      const has = owned.includes(spec.id);
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`team:spectoggle:${spec.id}`)
          .setLabel(has ? `✓ ${spec.label}` : spec.label)
          .setStyle(has ? ButtonStyle.Danger : ButtonStyle.Secondary)
      );
    }
    if (row.components.length) rows.push(row);
  }
  return rows;
}

function mySpecsText(userId) {
  const owned = getOwnedSpecs(userId);
  const names = owned.map((id) => SPECS.find((s) => s.id === id).label);
  const line = names.length ? `Your spec weapons: **${names.join(', ')}**.` : 'You have no spec weapons set.';
  return `${line}\nDefense lowering first, then offensive, then utility.\nTap to add or remove. They show on team boards where they're useful.`;
}

async function handleMySpecsButton(interaction) {
  await interaction
    .reply({
      content: mySpecsText(interaction.user.id),
      components: mySpecsRows(interaction.user.id),
      ephemeral: true,
    })
    .catch(() => {});
}

async function handleMySpecsToggle(interaction, specId) {
  toggleOwnedSpec(interaction.user.id, specId);
  await interaction
    .update({
      content: mySpecsText(interaction.user.id),
      components: mySpecsRows(interaction.user.id),
    })
    .catch(() => {});
  // Refresh open raid teams so the board picks up the change now.
  await refreshUserTeams(interaction.client, interaction.user.id, (team) => specsForActivity(team.activity).length > 0);
}

// ─── Per-team Specs button: pick which owned specs show for that boss ──
function teamSpecsRows(userId, team, messageId) {
  const showing = getShownSpecs(userId, team.activity);
  const owned = getOwnedSpecs(userId).filter((id) => specsForActivity(team.activity).includes(id));
  const rows = [];
  let row = new ActionRowBuilder();
  for (const spec of SPECS.filter((s) => owned.includes(s.id))) {
    if (row.components.length >= 5) {
      rows.push(row);
      row = new ActionRowBuilder();
    }
    const on = showing.includes(spec.id);
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`team:specshowtoggle:${messageId}:${spec.id}`)
        .setLabel(on ? `✓ ${spec.label}` : spec.label)
        .setStyle(on ? ButtonStyle.Danger : ButtonStyle.Secondary)
    );
  }
  if (row.components.length) rows.push(row);
  return rows;
}

function teamSpecsText(userId, team) {
  const act = ACTIVITIES[team.activity] || {};
  return `Specs you'll show on this ${act.short || act.name || 'team'} team:\nTap to add or remove. Change it anytime.`;
}

function findTeamByMessage(messageId) {
  const state = loadState();
  const team = state.teams[messageId];
  return team && team.status === 'open' ? team : undefined;
}

// Shared reply for taps on a listing whose team is closed or swept. The
// interaction must be acknowledged or Discord reports it as failed.
async function replyTeamGone(interaction) {
  await interaction.reply({ content: 'That team is closed or gone.', ephemeral: true }).catch(() => {});
}

async function handleTeamSpecsButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  const userId = interaction.user.id;
  if (!team.members || !team.members[userId]) {
    await interaction.reply({ content: 'Join the team first.', ephemeral: true }).catch(() => {});
    return;
  }
  const owned = getOwnedSpecs(userId).filter((id) => specsForActivity(team.activity).includes(id));
  if (!owned.length) {
    const act = ACTIVITIES[team.activity] || {};
    await interaction
      .reply({ content: `You don't own any spec weapons useful for ${act.short || act.name || 'this'}. Set them with My Spec Weapons first.`, ephemeral: true })
      .catch(() => {});
    return;
  }
  await interaction
    .reply({
      content: teamSpecsText(userId, team),
      components: teamSpecsRows(userId, team, messageId),
      ephemeral: true,
    })
    .catch(() => {});
}

async function handleTeamSpecsToggle(interaction, messageId, specId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!team.members || !team.members[interaction.user.id]) {
    await interaction.reply({ content: 'Join the team first.', ephemeral: true })
      .catch((err) => console.warn('Spec show toggle reply failed:', err.message));
    return;
  }
  toggleShownSpec(interaction.user.id, team.activity, specId);
  await interaction
    .update({
      content: teamSpecsText(interaction.user.id, team),
      components: teamSpecsRows(interaction.user.id, team, messageId),
    })
    .catch(() => {});
  await refreshListing(interaction.client, team).catch(() => {});
}

// ─── Panel defaults: region + party hub ──
function defRegionRows(userId) {
  const current = getUserDefaults(userId).region;
  const rows = [];
  let row = new ActionRowBuilder();
  for (const r of REGIONS) {
    if (row.components.length >= 5) {
      rows.push(row);
      row = new ActionRowBuilder();
    }
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`team:defregionset:${r.id}`)
        .setLabel(r.id === current ? `✓ ${r.label}` : r.label)
        .setStyle(r.id === current ? ButtonStyle.Danger : ButtonStyle.Secondary)
        .setEmoji(r.emoji)
    );
  }
  if (row.components.length) rows.push(row);
  return rows;
}

function defRegionText(userId) {
  const current = getUserDefaults(userId).region;
  const label = REGIONS.find((r) => r.id === current)?.label;
  return `${label ? `Your default region is **${label}**.` : 'You have no default region set.'}\nNew teams you post use it automatically.`;
}

async function handleDefRegionButton(interaction) {
  await interaction
    .reply({
      content: defRegionText(interaction.user.id),
      components: defRegionRows(interaction.user.id),
      ephemeral: true,
    })
    .catch(() => {});
}

async function handleDefRegionSet(interaction, regionId) {
  if (!REGIONS.some((r) => r.id === regionId)) return;
  setUserDefault(interaction.user.id, 'region', regionId);
  await interaction
    .update({
      content: defRegionText(interaction.user.id),
      components: defRegionRows(interaction.user.id),
    })
    .catch(() => {});
}

async function handleDefHubButton(interaction) {
  const current = getUserDefaults(interaction.user.id).partyHub;
  const modal = new ModalBuilder()
    .setCustomId('team:defhubmodal')
    .setTitle('Party hub')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:defhubvalue')
          .setLabel('Party hub name (RuneLite Party plugin)')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(32)
          .setPlaceholder('oath1')
          .setValue(current || '')
      )
    );
  await interaction.showModal(modal).catch(() => {});
}

async function handleDefHubModal(interaction) {
  let hub;
  try {
    hub = interaction.fields.getTextInputValue('team:defhubvalue').trim();
  } catch {
    hub = '';
  }
  setUserDefault(interaction.user.id, 'partyHub', hub || null);
  await interaction
    .reply({
      content: hub ? `Your default party hub is **${hub}**. New teams you post use it.` : 'Default party hub cleared.',
      ephemeral: true,
    })
    .catch(() => {});
}

async function handleDeffcButton(interaction) {
  const current = getUserDefaults(interaction.user.id).fc;
  const modal = new ModalBuilder()
    .setCustomId('team:deffcmodal')
    .setTitle('Friends chat')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:deffcvalue')
          .setLabel('Friends chat name')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(32)
          .setPlaceholder('Oath Forsaken')
          .setValue(current || '')
      )
    );
  await interaction.showModal(modal).catch(() => {});
}

async function handleDeffcModal(interaction) {
  let fc;
  try {
    fc = interaction.fields.getTextInputValue('team:deffcvalue').trim();
  } catch {
    fc = '';
  }
  setUserDefault(interaction.user.id, 'fc', fc || null);
  await interaction
    .reply({
      content: fc ? `Your default friends chat is **${fc}**. New teams you post use it.` : 'Default friends chat cleared.',
      ephemeral: true,
    })
    .catch(() => {});
}

// ─── Per-listing management: size lock, world, region, hub (organizer/staff) ──
function canManageTeam(interaction, team) {
  return interaction.user.id === team.organizerId || isStaff(interaction);
}

async function denyManage(interaction) {
  await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
}

function teamSizeRows(team, messageId) {
  const rows = [];
  let row = new ActionRowBuilder();
  for (const o of sizeOptionsFor(team.activity) || []) {
    if (row.components.length >= 5) {
      rows.push(row);
      row = new ActionRowBuilder();
    }
    const active = (o.id === 'mass' && team.mass) || (o.id !== 'mass' && o.id !== 'any' && team.size === parseInt(o.id, 10)) || (o.id === 'any' && team.size == null && !team.mass);
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`team:teamsizeset:${messageId}:${o.id}`)
        .setLabel(active ? `✓ ${o.label}` : o.label)
        .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Secondary)
    );
  }
  if (row.components.length) rows.push(row);
  return rows;
}

async function handleTeamSizeButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
    return;
  }
  await interaction
    .reply({
      content: 'Lock this team to a size, or leave it open.',
      components: teamSizeRows(team, messageId),
      ephemeral: true,
    })
    .catch(() => {});
}

// CoX/CM: Set Size (raiders), Set Scalers, Set Layout — post-creation buttons.
function coxButtonRows(prefix, messageId, options, current) {
  const rows = [];
  let row = new ActionRowBuilder();
  for (const o of options) {
    if (row.components.length >= 5) {
      rows.push(row);
      row = new ActionRowBuilder();
    }
    const active = current === o.id;
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`team:${prefix}:${messageId}:${o.id}`)
        .setLabel(active ? `✓ ${o.label}` : o.label)
        .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Secondary)
    );
  }
  if (row.components.length) rows.push(row);
  return rows;
}

const COX_RAIDER_PRESETS = ['2', '3', '4', '5', '6', '7', '8', '9', '10'];
const COX_SCALER_PRESETS = ['0', '1', '2', '3', '4', '5', '12', '16', '21'];

function coxPresetRows(prefix, messageId, presets, current, customId) {
  const options = presets.map((p) => ({ id: p, label: p === '0' ? 'None' : p }));
  const rows = coxButtonRows(prefix, messageId, options, current);
  // Add a Custom button on its own row.
  const customBtn = new ButtonBuilder()
    .setCustomId(`team:${customId}:${messageId}`)
    .setLabel('Custom number')
    .setStyle(ButtonStyle.Secondary);
  const lastRow = rows[rows.length - 1];
  if (lastRow && lastRow.components.length < 5) lastRow.addComponents(customBtn);
  else rows.push(new ActionRowBuilder().addComponents(customBtn));
  return rows;
}

async function handleCoxRaidersButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
    return;
  }
  const current = team.scale && team.scale.raiders ? String(team.scale.raiders) : (team.size != null ? String(team.size) : null);
  await interaction.reply({
    content: 'How many raiders? (This caps how many can join.)',
    components: coxPresetRows('coxraidersset', messageId, COX_RAIDER_PRESETS, current, 'coxraiderscustom'),
    ephemeral: true,
  }).catch(() => {});
}

async function handleCoxRaidersCustomButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId(`team:coxraiderscustommodal:${messageId}`)
    .setTitle('Raiders')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:raidersvalue')
          .setLabel('Number of raiders (1-100)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(3)
          .setPlaceholder('15')
      )
    );
  await interaction.showModal(modal).catch(() => {});
}

async function handleCoxRaidersCustomModal(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  const n = parseInt(interaction.fields.getTextInputValue('team:raidersvalue'), 10);
  if (!n || n < 1 || n > 100) {
    await interaction.reply({ content: 'Enter a number from 1 to 100.', ephemeral: true }).catch(() => {});
    return;
  }
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return;
    t.scale = { raiders: n, scalers: (t.scale && t.scale.scalers) || 0 };
    t.size = n;
    return { team: JSON.parse(JSON.stringify(t)) };
  });
  await interaction.reply({ content: `Raiders set to ${n}.`, ephemeral: true }).catch(() => {});
  if (res && res.team) await refreshListing(interaction.client, res.team);
}

async function handleCoxRaidersSet(interaction, messageId, value) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  const n = parseInt(value, 10);
  if (!n || n < 1 || n > 10) return;
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return;
    t.scale = { raiders: n, scalers: (t.scale && t.scale.scalers) || 0 };
    t.size = n;
    return { team: JSON.parse(JSON.stringify(t)) };
  });
  await interaction.update({
    content: `Raiders set to ${n}.`,
    components: [],
  }).catch(() => {});
  if (res && res.team) await refreshListing(interaction.client, res.team);
}

async function handleCoxScalersButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
    return;
  }
  const current = team.scale ? String(team.scale.scalers) : '0';
  await interaction.reply({
    content: 'How many scaler alts?',
    components: coxPresetRows('coxscalersset', messageId, COX_SCALER_PRESETS, current, 'coxscalerscustom'),
    ephemeral: true,
  }).catch(() => {});
}

async function handleCoxScalersCustomButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId(`team:coxscalerscustommodal:${messageId}`)
    .setTitle('Scaler alts')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:scalersvalue')
          .setLabel('Number of scaler alts (0-99)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(2)
          .setPlaceholder('8')
      )
    );
  await interaction.showModal(modal).catch(() => {});
}

async function handleCoxScalersCustomModal(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  const n = parseInt(interaction.fields.getTextInputValue('team:scalersvalue'), 10);
  if (isNaN(n) || n < 0 || n > 99) {
    await interaction.reply({ content: 'Enter a number from 0 to 99.', ephemeral: true }).catch(() => {});
    return;
  }
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return;
    t.scale = { raiders: (t.scale && t.scale.raiders) || t.size || 1, scalers: n };
    return { team: JSON.parse(JSON.stringify(t)) };
  });
  await interaction.reply({ content: `Scaler alts set to ${n === 0 ? 'none' : n}.`, ephemeral: true }).catch(() => {});
  if (res && res.team) await refreshListing(interaction.client, res.team);
}

async function handleCoxScalersSet(interaction, messageId, value) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  const n = parseInt(value, 10);
  if (isNaN(n) || n < 0 || n > 99) return;
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return;
    t.scale = { raiders: (t.scale && t.scale.raiders) || t.size || 1, scalers: n };
    return { team: JSON.parse(JSON.stringify(t)) };
  });
  await interaction.update({
    content: `Scaler alts set to ${n === 0 ? 'none' : n}.`,
    components: [],
  }).catch(() => {});
  if (res && res.team) await refreshListing(interaction.client, res.team);
}

async function handleCoxLayoutButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
    return;
  }
  const options = [
    { id: 'Normal', label: 'Normal' },
    { id: 'Large', label: 'Large' },
    { id: 'Full', label: 'Full' },
  ];
  await interaction.reply({
    content: 'Which raid layout?',
    components: coxButtonRows('coxlayoutset', messageId, options, team.layout),
    ephemeral: true,
  }).catch(() => {});
}

async function handleCoxLayoutSet(interaction, messageId, value) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  if (!['Normal', 'Large', 'Full'].includes(value)) return;
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return;
    t.layout = value;
    return { team: JSON.parse(JSON.stringify(t)) };
  });
  const options = [
    { id: 'Normal', label: 'Normal' },
    { id: 'Large', label: 'Large' },
    { id: 'Full', label: 'Full' },
  ];
  await interaction.update({
    content: `Layout set to ${value}.`,
    components: [],
  }).catch(() => {});
  if (res && res.team) await refreshListing(interaction.client, res.team);
}

async function handleTeamSizeSet(interaction, messageId, value) {
  let team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  if (!['any', 'mass'].includes(value) && !/^\d+$/.test(value || '')) return;
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return { error: 'That team is gone.' };
    if (value === 'any') {
      t.size = null;
      t.mass = false;
    } else if (value === 'mass') {
      t.size = null;
      t.mass = true;
    } else {
      const n = Math.min(parseInt(value, 10), 100);
      const members = Object.keys(t.members || {}).length;
      if (n < members) return { error: `Can't shrink below ${members} - ${members} already signed up.` };
      t.size = n;
      t.mass = false;
    }
    return { ok: true, team: JSON.parse(JSON.stringify(t)) };
  }).catch((err) => {
    console.warn('Team size mutation failed:', err.message);
    return { error: true };
  });
  if (res.error) {
    if (typeof res.error === 'string') {
      await interaction.reply({ content: res.error, ephemeral: true }).catch(() => {});
    }
    return;
  }
  await interaction.update({ content: 'Size updated.', components: [] })
    .catch((err) => console.warn('Team size update failed:', err.message));
  team = res.team || null;
  if (team) await refreshListing(interaction.client, team).catch((err) => console.warn('Team size refresh failed:', err.message));
}

async function handleTeamWorldButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId(`team:teamworldmodal:${messageId}`)
    .setTitle('Team world')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:worldvalue')
          .setLabel('World number (blank to clear)')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(6)
          .setPlaceholder('420')
          .setValue(team.world ? String(team.world) : '')
      )
    );
  await interaction.showModal(modal).catch(() => {});
}

async function handleTeamWorldModal(interaction, messageId) {
  let team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  let world;
  try {
    world = interaction.fields.getTextInputValue('team:worldvalue').trim();
  } catch {
    world = '';
  }
  const worldNum = validateWorld(world) ? parseInt(world, 10) : null;
  if (world && !worldNum) {
    await interaction.reply({ content: 'World must be a 3-digit number.', ephemeral: true })
      .catch((err) => console.warn('Team world reply failed:', err.message));
    return;
  }
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return { error: 'That team is gone.' };
    t.world = worldNum;
    return { ok: true, world: worldNum, team: JSON.parse(JSON.stringify(t)) };
  }).catch((err) => {
    console.warn('Team world mutation failed:', err.message);
    return { error: true };
  });
  if (res.error) {
    if (typeof res.error === 'string') {
      await interaction.reply({ content: res.error, ephemeral: true }).catch(() => {});
    }
    return;
  }
  await interaction.reply({ content: res.world ? `World set to ${res.world}.` : 'World cleared.', ephemeral: true })
    .catch((err) => console.warn('Team world reply failed:', err.message));
  team = res.team || null;
  if (team) await refreshListing(interaction.client, team).catch((err) => console.warn('Team world refresh failed:', err.message));
}

function teamRegionRows(team, messageId) {
  const rows = [];
  let row = new ActionRowBuilder();
  const opts = [...REGIONS.map((r) => ({ id: r.id, label: r.label, emoji: r.emoji })), { id: 'none', label: 'No region' }];
  for (const o of opts) {
    if (row.components.length >= 4) {
      rows.push(row);
      row = new ActionRowBuilder();
    }
    const active = (o.id === 'none' && !team.region) || team.region === o.id;
    const btn = new ButtonBuilder()
      .setCustomId(`team:teamregionset:${messageId}:${o.id}`)
      .setLabel(active ? `✓ ${o.label}` : o.label)
      .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Secondary);
    if (o.emoji) btn.setEmoji(o.emoji);
    row.addComponents(btn);
  }
  if (row.components.length) rows.push(row);
  return rows;
}

async function handleTeamRegionButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
    return;
  }
  await interaction
    .reply({
      content: 'Region for this team:',
      components: teamRegionRows(team, messageId),
      ephemeral: true,
    })
    .catch(() => {});
}

async function handleTeamRegionSet(interaction, messageId, regionId) {
  let team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  const validRegion = regionId === 'none' || REGIONS.some((r) => r.id === regionId);
  if (!validRegion) return;
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return { error: 'That team is gone.' };
    t.region = regionId === 'none' ? null : regionId;
    return { ok: true, team: JSON.parse(JSON.stringify(t)) };
  }).catch((err) => {
    console.warn('Team region mutation failed:', err.message);
    return { error: true };
  });
  if (res.error) {
    if (typeof res.error === 'string') {
      await interaction.reply({ content: res.error, ephemeral: true }).catch(() => {});
    }
    return;
  }
  await interaction.update({ content: 'Region updated.', components: [] })
    .catch((err) => console.warn('Team region update failed:', err.message));
  team = res.team || null;
  if (team) await refreshListing(interaction.client, team).catch((err) => console.warn('Team region refresh failed:', err.message));
}

async function handleTeamHubButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId(`team:teamhubmodal:${messageId}`)
    .setTitle('Party hub')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:hubvalue')
          .setLabel('Hub name (RuneLite Party plugin)')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(32)
          .setPlaceholder('oath1')
          .setValue(team.hub || '')
      )
    );
  await interaction.showModal(modal).catch(() => {});
}

async function handleTeamContractButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (team.activity !== 'yama') return;
  if (!canManageTeam(interaction, team)) {
    await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
    return;
  }
  const options = YAMA_CONTRACTS.map((c) => ({
    label: c.label.slice(0, 100),
    value: c.id,
    default: team.contract === c.id,
  }));
  options.unshift({ label: 'No contract', value: 'none', default: !team.contract });
  await interaction.reply({
    content: 'Pick a contract for this Yama team:',
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`team:teamcontractsel:${messageId}`)
          .setPlaceholder('Pick a contract')
          .addOptions(options)
      ),
    ],
    ephemeral: true,
  }).catch(() => {});
}

async function handleTeamContractSelect(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (team.activity !== 'yama') return;
  if (!canManageTeam(interaction, team)) {
    await interaction.reply({ content: 'Only the organizer or staff can change this.', ephemeral: true }).catch(() => {});
    return;
  }
  const choice = interaction.values[0];
  if (choice !== 'none' && !YAMA_CONTRACTS.some((c) => c.id === choice)) {
    await interaction.update({ content: 'Unknown contract.', components: [] }).catch(() => {});
    return;
  }
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t) return;
    t.contract = choice === 'none' ? null : choice;
    return { team: JSON.parse(JSON.stringify(t)) };
  });
  await interaction.update({ content: `Contract set: ${choice === 'none' ? 'none' : contractLabel(choice)}.`, components: [] }).catch(() => {});
  if (res && res.team) await refreshListing(interaction.client, res.team);
}

async function handleTeamHubModal(interaction, messageId) {
  let team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  let hub;
  try {
    hub = interaction.fields.getTextInputValue('team:hubvalue').trim();
  } catch {
    hub = '';
  }
  const hubVal = hub || null;
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return { error: 'That team is gone.' };
    t.hub = hubVal;
    return { ok: true, team: JSON.parse(JSON.stringify(t)) };
  }).catch((err) => {
    console.warn('Team hub mutation failed:', err.message);
    return { error: true };
  });
  if (res.error) {
    if (typeof res.error === 'string') {
      await interaction.reply({ content: res.error, ephemeral: true }).catch(() => {});
    }
    return;
  }
  await interaction.reply({ content: hubVal ? `Party hub set to ${hubVal}.` : 'Party hub cleared.', ephemeral: true })
    .catch((err) => console.warn('Team hub reply failed:', err.message));
  team = res.team || null;
  if (team) await refreshListing(interaction.client, team).catch((err) => console.warn('Team hub refresh failed:', err.message));
}

async function handleTeamFcButton(interaction, messageId) {
  const team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) return denyManage(interaction);
  const modal = new ModalBuilder()
    .setCustomId(`team:teamfcmodal:${messageId}`)
    .setTitle('Friends chat')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('team:fcvalue')
          .setLabel('Friends chat name')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(32)
          .setPlaceholder('Oath Forsaken')
          .setValue(team.fc || '')
      )
    );
  await interaction.showModal(modal).catch(() => {});
}

async function handleTeamFcModal(interaction, messageId) {
  let team = findTeamByMessage(messageId);
  if (!team) return replyTeamGone(interaction);
  if (!canManageTeam(interaction, team)) {
    await denyManage(interaction);
    return;
  }
  let fc;
  try {
    fc = interaction.fields.getTextInputValue('team:fcvalue').trim();
  } catch {
    fc = '';
  }
  const fcVal = fc || null;
  const res = await mutateTeams((state) => {
    const t = state.teams[messageId];
    if (!t || t.status !== 'open') return { error: 'That team is gone.' };
    t.fc = fcVal;
    return { ok: true, team: JSON.parse(JSON.stringify(t)) };
  }).catch((err) => {
    console.warn('Team fc mutation failed:', err.message);
    return { error: true };
  });
  if (res.error) {
    if (typeof res.error === 'string') {
      await interaction.reply({ content: res.error, ephemeral: true }).catch(() => {});
    }
    return;
  }
  await interaction.reply({ content: fcVal ? `Friends chat set to ${fcVal}.` : 'Friends chat cleared.', ephemeral: true })
    .catch((err) => console.warn('Team fc reply failed:', err.message));
  team = res.team || null;
  if (team) await refreshListing(interaction.client, team).catch((err) => console.warn('Team fc refresh failed:', err.message));
}

async function handleRsnModal(interaction) {
  // customId 'team:rsnmodal'
  const res = await readRsnFromModal(interaction);
  if (res.error) {
    await interaction.editReply(res.error).catch(() => {});
    return;
  }
  const { rsn, stats } = res;
  addRsn(interaction.user.id, rsn);
  await interaction
    .editReply({
      content: `Linked **${rsn}** (combat ${stats.combat}). Your stats will show on team boards.`,
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('team:badge').setLabel('Account Type').setStyle(ButtonStyle.Danger).setEmoji(emojiTag('accounttype'))
        ),
      ],
    })
    .catch((err) => console.warn('RSN link confirmation failed:', err.message));
  // Refresh any open teams they're in so the board picks them up now.
  await refreshUserTeams(interaction.client, interaction.user.id);
}

// One-time nudge after joining/creating without a linked RSN. Never blocks.
async function maybeNudgeRsn(interaction, userId) {
  if (getRsn(userId)) return;
  await interaction
    .followUp({
      content: 'Want your combat stats on the team board? Link your RuneScape name.',
      components: rsnLinkRow(),
      ephemeral: true,
    })
    .catch(() => {});
}

async function handleTeamModal(interaction) {
  if (interaction.customId === 'team:rsnmodal') return handleRsnModal(interaction);
  if (interaction.customId === 'team:rsnaddmodal') return handleRsnAddModal(interaction);
  if (interaction.customId === 'team:defhubmodal') return handleDefHubModal(interaction);
  if (interaction.customId === 'team:deffcmodal') return handleDeffcModal(interaction);
  if (interaction.customId === 'team:defworldmodal') return handleDefWorldModal(interaction);
  const parts = interaction.customId.split(':');
  if (parts[0] === 'team' && parts[1] === 'teamhubmodal') return handleTeamHubModal(interaction, parts[2]);
  if (parts[0] === 'team' && parts[1] === 'teamfcmodal') return handleTeamFcModal(interaction, parts[2]);
  if (parts[0] === 'team' && parts[1] === 'teamworldmodal') return handleTeamWorldModal(interaction, parts[2]);
  if (parts[0] === 'team' && parts[1] === 'coxraiderscustommodal') return handleCoxRaidersCustomModal(interaction, parts[2]);
  if (parts[0] === 'team' && parts[1] === 'coxscalerscustommodal') return handleCoxScalersCustomModal(interaction, parts[2]);
  return handleStepModal(interaction);
}

async function handleCreate(interaction) {
  const row = new ActionRowBuilder();
  for (const c of CATEGORIES) {
    row.addComponents(
      new ButtonBuilder().setCustomId(`team:cat:${c.id}`).setLabel(c.label).setStyle(ButtonStyle.Danger).setEmoji(c.emoji)
    );
  }
  await interaction
    .reply({ content: 'Pick a category.', components: [row], ephemeral: true })
    .catch(() => {});
}

async function handleCategory(interaction, catId) {
  await interaction.update({ content: 'Pick an activity.', components: categorySelectRow(catId) }).catch(() => {});
}

async function handleTeamSelect(interaction) {
  // customId 'team:pick', values[0] = activity key
  const activityKey = interaction.values && interaction.values[0];
  const act = ACTIVITIES[activityKey];
  if (!act) {
    await interaction.reply({ content: 'That is not a valid choice.', ephemeral: true }).catch(() => {});
    return;
  }
  if (act.pre) {
    const { content, components } = preChoiceRow(activityKey);
    await interaction.update({ content, components }).catch(() => {});
    return;
  }
  await startCreation(interaction, activityKey, null);
}

async function handlePreChoice(interaction, activityKey, preId) {
  if (!ACTIVITIES[activityKey] || !PRE_CHOICES[ACTIVITIES[activityKey].pre]) {
    await interaction.reply({ content: 'That is not a valid choice.', ephemeral: true }).catch(() => {});
    return;
  }
  const pre = PRE_CHOICES[ACTIVITIES[activityKey].pre];
  if (!pre.options.some((o) => o.id === preId)) {
    await interaction.reply({ content: 'That is not a valid choice.', ephemeral: true }).catch(() => {});
    return;
  }
  await startCreation(interaction, activityKey, preId);
}

// ─── Listing interactions ───────────────────────────────────────────

// Coalesce renders per message: one in flight, at most one queued behind it.
// Callers that arrive while one is already queued share that queued render,
// which uses the newest team snapshot passed in.
const listingRefresh = new Map(); // messageId -> { queued: { client, team, promise } | null }

function refreshListing(client, team) {
  const key = team.messageId;
  let st = listingRefresh.get(key);
  if (!st) {
    st = { queued: null };
    listingRefresh.set(key, st);
    return runListingRefresh(key, st, client, team);
  }
  if (st.queued) {
    st.queued.client = client;
    st.queued.team = team;
    return st.queued.promise;
  }
  const q = { client, team, promise: null };
  q.promise = new Promise((resolve) => { q.resolve = resolve; });
  st.queued = q;
  return q.promise;
}

async function runListingRefresh(key, st, client, team) {
  let result = null;
  try {
    result = await renderListing(client, team);
  } catch (err) {
    console.warn('Team refresh failed:', err.message);
  }
  const q = st.queued;
  if (q) {
    st.queued = null;
    runListingRefresh(key, st, q.client, q.team).then(q.resolve, () => q.resolve(null));
  } else {
    listingRefresh.delete(key);
  }
  return result;
}

async function renderListing(client, team) {
  const channel = await client.channels.fetch(team.channelId).catch(() => null);
  const msg = channel && channel.isTextBased() ? await channel.messages.fetch(team.messageId).catch(() => null) : null;
  if (!msg) {
    // Listing was deleted out from under us. Drop the state.
    await mutateTeams((state) => {
      delete state.teams[team.messageId];
    }).catch((err) => console.warn('Team state cleanup failed:', err.message));
    return null;
  }
  const board = await partyBoardFile(team, client).catch((err) => {
    console.warn('Party board failed:', err.message);
    return null;
  });
  const file = board ? board.file : null;
  const embed = buildTeamEmbed(team, { hideSignedUp: !!file });
  const payload = { embeds: [embed], components: buildListingComponents(team), files: file ? [file] : [] };
  // No board this time: clear attachments so a stale board image from a
  // previous refresh does not stay under the new embed.
  if (!file) payload.attachments = [];
  if (file) embed.setImage('attachment://party-board.png');
  await msg.edit(payload).catch((err) => console.warn('Team refresh failed:', err.message));
  if (board && board.staleRsns.length) {
    // Board drew with expired stats; refresh behind it without blocking.
    refreshStaleStats(client, team, board.staleRsns).catch(() => {});
  }
  if (board && board.clogRsns && board.clogRsns.length) {
    refreshClogColumns(client, team, board.clogRsns).catch(() => {});
  }
  return msg;
}

async function sendFillPing(client, team) {
  try {
    // Re-check fullness against fresh state: a leave may have landed
    // between the join mutation and this ping.
    const fresh = loadState().teams[team.messageId];
    if (!fresh || fresh.status !== 'open' || !isTeamFull(fresh)) return;
    const channel = await client.channels.fetch(team.channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;
    // Refill after a leave: delete the previous fill ping so it is not
    // orphaned when the new ping's id overwrites the stored one.
    if (fresh.fillPingMsgId) {
      const oldPing = await channel.messages.fetch(fresh.fillPingMsgId).catch(() => null);
      if (oldPing) await oldPing.delete().catch(() => {});
    }
    const mentions = Object.keys(team.members)
      .map((id) => `<@${id}>`)
      .join(' ');
    const whereParts = [];
    if (team.world) whereParts.push(`World ${team.world}`);
    if (team.hub) whereParts.push(`hub ${team.hub}`);
    const where = whereParts.length ? `${whereParts.join(', ')}. ` : '';
    const msg = await channel.send({
      content: `${mentions} Team's full. ${where}`.trimEnd(),
      allowedMentions: { users: Object.keys(team.members) },
    }).catch((err) => {
      console.warn('Fill ping send failed:', err.message);
      return null;
    });
    if (msg) {
      // Store the ping id through the mutex so a concurrent join/leave
      // can't be clobbered by this save.
      await mutateTeams((state) => {
        const t = state.teams[team.messageId];
        if (t) t.fillPingMsgId = msg.id;
      }).catch((err) => console.warn('Fill ping id save failed:', err.message));
    }
  } catch (err) {
    console.warn('Team fill ping failed:', err.message);
  }
}

async function handleJoin(interaction, messageId) {
  const userId = interaction.user.id;
  const res = await mutateTeams((state) => {
    const team = state.teams[messageId];
    if (!team) return { error: 'That team is gone.' };
    const r = applyJoin(team, userId);
    if (!r.ok) return { error: r.error };
    team.memberNames[userId] = interaction.user.displayName;
    return { ok: true, filled: r.filled, fillPing: team.fillPing, messageId: team.messageId, team: JSON.parse(JSON.stringify(team)) };
  }).catch((err) => {
    console.warn('Team join mutation failed:', err.message);
    return { error: 'Something went wrong. Try again.' };
  });
  if (res.error || !res.ok) {
    await interaction.reply({ content: res.error || 'Something went wrong.', ephemeral: true })
      .catch((err) => console.warn('Team join reply failed:', err.message));
    return;
  }
  await interaction.deferUpdate().catch((err) => console.warn('Team join defer failed:', err.message));
  const team = res.team || null;
  if (team) {
    await refreshListing(interaction.client, team);
    if (res.filled && res.fillPing) await sendFillPing(interaction.client, team);
  }
  await maybeNudgeRsn(interaction, userId);
}

async function handleLeave(interaction, messageId) {
  const userId = interaction.user.id;
  const res = await mutateTeams((state) => {
    const team = state.teams[messageId];
    if (!team) return { error: 'That team is gone.' };
    const r = applyLeave(team, userId);
    if (!r.ok) return { error: r.error };
    return { ok: true, messageId: team.messageId, team: JSON.parse(JSON.stringify(team)) };
  }).catch((err) => {
    console.warn('Team leave mutation failed:', err.message);
    return { error: 'Something went wrong. Try again.' };
  });
  if (res.error || !res.ok) {
    await interaction.reply({ content: res.error || 'Something went wrong.', ephemeral: true })
      .catch((err) => console.warn('Team leave reply failed:', err.message));
    return;
  }
  await interaction.deferUpdate().catch((err) => console.warn('Team leave defer failed:', err.message));
  const team = res.team || null;
  if (team) await refreshListing(interaction.client, team);
}

async function handleRoleClaim(interaction, messageId, roleIdx) {
  const userId = interaction.user.id;
  const res = await mutateTeams((state) => {
    const team = state.teams[messageId];
    if (!team) return { error: 'That team is gone.' };
    const r = applyRoleClaim(team, userId, roleIdx);
    if (!r.ok) return { error: r.error };
    if (r.action === 'released') {
      // Released the role: drop the name too, so memberNames stays a
      // true roster of who currently holds a spot.
      if (team.memberNames) delete team.memberNames[userId];
    } else {
      team.memberNames[userId] = interaction.user.displayName;
    }
    return { ok: true, filled: r.filled, fillPing: team.fillPing, messageId: team.messageId, team: JSON.parse(JSON.stringify(team)) };
  }).catch((err) => {
    console.warn('Team role claim mutation failed:', err.message);
    return { error: 'Something went wrong. Try again.' };
  });
  if (res.error || !res.ok) {
    await interaction.reply({ content: res.error || 'Something went wrong.', ephemeral: true })
      .catch((err) => console.warn('Team role claim reply failed:', err.message));
    return;
  }
  await interaction.deferUpdate().catch((err) => console.warn('Team role claim defer failed:', err.message));
  const team = res.team || null;
  if (team) {
    await refreshListing(interaction.client, team);
    if (res.filled && res.fillPing) await sendFillPing(interaction.client, team);
  }
  await maybeNudgeRsn(interaction, userId);
}

async function handleClose(interaction, messageId) {
  const res = await mutateTeams((state) => {
    const team = state.teams[messageId];
    if (!team || team.status !== 'open') return { error: 'That team is already closed.' };
    if (!canManageTeam(interaction, team)) {
      return { error: 'Only the organizer or staff can close this.' };
    }
    team.status = 'closed';
    team.closedAt = Date.now();
    return { ok: true, messageId: team.messageId, team: JSON.parse(JSON.stringify(team)) };
  }).catch((err) => {
    console.warn('Team close mutation failed:', err.message);
    return { error: 'Something went wrong. Try again.' };
  });
  if (res.error || !res.ok) {
    await interaction.reply({ content: res.error || 'Something went wrong.', ephemeral: true })
      .catch((err) => console.warn('Team close reply failed:', err.message));
    return;
  }
  await interaction.deferUpdate().catch((err) => console.warn('Team close defer failed:', err.message));
  const team = res.team || null;
  if (team) await refreshListing(interaction.client, team);
}

async function handleDelete(interaction, messageId) {
  const res = await mutateTeams((state) => {
    const team = state.teams[messageId];
    if (!team) return { error: 'That team is already gone.' };
    if (!canManageTeam(interaction, team)) {
      return { error: 'Only the organizer or staff can delete this.' };
    }
    delete state.teams[messageId];
    return { ok: true, channelId: team.channelId, fillPingMsgId: team.fillPingMsgId };
  }).catch((err) => {
    console.warn('Team delete mutation failed:', err.message);
    return { error: 'Something went wrong. Try again.' };
  });
  if (res.error || !res.ok) {
    await interaction.reply({ content: res.error || 'Something went wrong.', ephemeral: true })
      .catch((err) => console.warn('Team delete reply failed:', err.message));
    return;
  }
  // Delete the listing message and the fill ping if there is one.
  const channel = await interaction.client.channels.fetch(res.channelId).catch(() => null);
  if (channel && channel.isTextBased()) {
    await channel.messages.delete(messageId).catch((err) => console.warn('Team listing delete failed:', err.message));
    if (res.fillPingMsgId) {
      await channel.messages.delete(res.fillPingMsgId).catch((err) => console.warn('Fill ping delete failed:', err.message));
    }
  }
  await interaction.reply({ content: 'Team deleted.', ephemeral: true })
    .catch((err) => console.warn('Team delete reply failed:', err.message));
}

async function handleTeamButton(interaction) {
  // customId: team:create | team:cat:<id> | team:pre:<act>:<pre> |
  // team:mk:<step>:<value> | team:mktype:<step> | team:mkskip:<step> |
  // team:join:<msg> | team:leave:<msg> | team:role:<msg>:<idx> |
  // team:close:<msg> | team:delete:<msg> | team:rsn | team:specs |
  // team:spectoggle:<specId> | team:specshow:<msg> |
  // team:specshowtoggle:<msg>:<specId>
  const parts = interaction.customId.split(':');
  const action = parts[1];
  if (action === 'create') return handleCreate(interaction);
  if (action === 'cat') return handleCategory(interaction, parts[2]);
  if (action === 'pre') return handlePreChoice(interaction, parts[2], parts.slice(3).join(':'));
  if (action === 'mk') return handleStepButton(interaction, parts[2], parts.slice(3).join(':'));
  if (action === 'mktype') return handleStepTypeOpen(interaction, parts[2]);
  if (action === 'mkskip') return handleStepSkip(interaction, parts[2]);
  if (action === 'join') return handleJoin(interaction, parts[2]);
  if (action === 'leave') return handleLeave(interaction, parts[2]);
  if (action === 'role') return handleRoleClaim(interaction, parts[2], parseInt(parts[3], 10));
  if (action === 'close') return handleClose(interaction, parts[2]);
  if (action === 'delete') return handleDelete(interaction, parts[2]);
  if (action === 'rsn') return handleRsnButton(interaction);
  if (action === 'specs') return handleMySpecsButton(interaction);
  if (action === 'spectoggle') return handleMySpecsToggle(interaction, parts[2]);
  if (action === 'specshow') return handleTeamSpecsButton(interaction, parts[2]);
  if (action === 'specshowtoggle') return handleTeamSpecsToggle(interaction, parts[2], parts[3]);
  if (action === 'defregion') return handleDefRegionButton(interaction);
  if (action === 'defregionset') return handleDefRegionSet(interaction, parts[2]);
  if (action === 'defhub') return handleDefHubButton(interaction);
  if (action === 'deffc') return handleDeffcButton(interaction);
  if (action === 'defworld') return handleDefWorldButton(interaction);
  if (action === 'boardmode') return handleBoardModeToggle(interaction);
  if (action === 'settings') return handleSettingsButton(interaction);
  if (action === 'myteams') return handleMyTeamsButton(interaction);
  if (action === 'clearall') return handleClearAllTeams(interaction);
  if (action === 'clearallconfirm') return handleClearAllTeamsConfirm(interaction);
  if (action === 'clearallcancel') return handleClearAllCancel(interaction);
  if (action === 'rsnswitch') return handleRsnSwitchButton(interaction);
  if (action === 'rsnset') return handleRsnSet(interaction, parts[2]);
  if (action === 'rsnadd') return handleRsnAddButton(interaction);
  if (action === 'badge') return handleBadgeButton(interaction);
  if (action === 'badgeset') return handleBadgeSet(interaction, parts[2], parts[3]);
  if (action === 'badgeacct') return handleBadgeAccountButton(interaction, parts[2]);
  if (action === 'teamsize') return handleTeamSizeButton(interaction, parts[2]);
  if (action === 'teamsizeset') return handleTeamSizeSet(interaction, parts[2], parts[3]);
  if (action === 'teamworld') return handleTeamWorldButton(interaction, parts[2]);
  if (action === 'teamregion') return handleTeamRegionButton(interaction, parts[2]);
  if (action === 'teamregionset') return handleTeamRegionSet(interaction, parts[2], parts[3]);
  if (action === 'teamhub') return handleTeamHubButton(interaction, parts[2]);
  if (action === 'teamfc') return handleTeamFcButton(interaction, parts[2]);
  if (action === 'teamcontract') return handleTeamContractButton(interaction, parts[2]);
  if (action === 'coxraiders') return handleCoxRaidersButton(interaction, parts[2]);
  if (action === 'coxraidersset') return handleCoxRaidersSet(interaction, parts[2], parts[3]);
  if (action === 'coxraiderscustom') return handleCoxRaidersCustomButton(interaction, parts[2]);
  if (action === 'coxscalers') return handleCoxScalersButton(interaction, parts[2]);
  if (action === 'coxscalersset') return handleCoxScalersSet(interaction, parts[2], parts[3]);
  if (action === 'coxscalerscustom') return handleCoxScalersCustomButton(interaction, parts[2]);
  if (action === 'coxlayout') return handleCoxLayoutButton(interaction, parts[2]);
  if (action === 'coxlayoutset') return handleCoxLayoutSet(interaction, parts[2], parts[3]);
  console.warn('Unknown team button action:', interaction.customId);
}

// ─── Expiry sweep ───────────────────────────────────────────────────
// Unfilled open teams expire after 24h. Filled open teams auto-close
// after 24h (no ping). Closed listings are deleted 24h after closing.
// Idempotent across restarts; missing messages just drop their state.
function shouldSweepTeam(team, now) {
  if (team.status === 'closed') {
    return !!(team.closedAt && now - team.closedAt > EXPIRE_MS);
  }
  if (isTeamFull(team)) return false;
  return now - (team.createdAt || 0) > EXPIRE_MS;
}

function shouldAutoClose(team, now) {
  return team.status === 'open' && isTeamFull(team) && now - (team.createdAt || 0) > EXPIRE_MS;
}

// Re-patch any listings whose buttons still have the "pending" placeholder.
// This happens if the bot restarted between posting and the button patch.
async function sweepPendingButtons(client) {
  const state = loadState();
  let fixed = 0;
  for (const [id, team] of Object.entries(state.teams || {})) {
    if (team.status !== 'open' || !team.messageId || !team.channelId) continue;
    try {
      const channel = await client.channels.fetch(team.channelId).catch(() => null);
      if (!channel || !channel.isTextBased()) continue;
      const msg = await channel.messages.fetch(team.messageId).catch(() => null);
      if (!msg) continue;
      const hasPending = msg.components.some((row) =>
        row.components.some((b) => {
          const cid = b.customId || '';
          // Placeholder ids put 'pending' where the message id goes:
          // 'team:join:pending', or 'team:role:pending:<idx>'.
          return cid.includes(':pending:') || cid.split(':')[2] === 'pending';
        })
      );
      if (hasPending) {
        await msg.edit({ components: buildListingComponents(team) }).catch(() => {});
        fixed++;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  if (fixed) console.log(`Fixed ${fixed} listing(s) with pending buttons.`);
}

async function sweepExpiredTeams(client) {
  const now = Date.now();
  // Decide what to sweep first (read-only), then mutate through the queue
  // so a sweep can't clobber a concurrent join.
  const state = loadState();
  const toClose = [];
  const toDelete = [];
  for (const [id, team] of Object.entries(state.teams)) {
    if (shouldAutoClose(team, now)) toClose.push(id);
    else if (shouldSweepTeam(team, now)) toDelete.push(id);
  }
  if (!toClose.length && !toDelete.length) return;
  // Delete expired teams' messages before dropping their state (same
  // order as handleDelete). If a delete fails, the state entry survives
  // and the next sweep retries instead of orphaning the message.
  const deleted = new Set();
  for (const id of toDelete) {
    const team = state.teams[id];
    if (!team) continue;
    // One message delete: true only when the message is gone (deleted
    // here, or Discord says it is already gone). Any other failure
    // keeps the team's state, per the rule above.
    const del = async (channel, mid, label) => channel.messages.delete(mid)
      .then(() => true)
      .catch((err) => {
        if (err && err.code === 10008) return true; // Unknown Message: already gone
        console.warn(`${label}:`, err.message);
        return false;
      });
    try {
      const channel = await client.channels.fetch(team.channelId).catch((err) => {
        if (err && err.code === 10003) deleted.add(id); // Unknown Channel: the listing went with it
        else console.warn('Team sweep delete failed:', err.message);
        return null;
      });
      if (channel && channel.isTextBased()) {
        let ok = await del(channel, id, 'Team sweep delete failed');
        if (ok && team.fillPingMsgId) ok = await del(channel, team.fillPingMsgId, 'Fill ping sweep delete failed');
        if (ok) deleted.add(id);
      }
    } catch (err) {
      console.warn('Team sweep delete failed:', err.message);
    }
  }
  await mutateTeams((s) => {
    for (const id of toClose) {
      const t = s.teams[id];
      if (t && t.status === 'open') {
        t.status = 'closed';
        t.closedAt = now;
      }
    }
    for (const id of toDelete) if (deleted.has(id)) delete s.teams[id];
  }).catch((err) => console.warn('Team sweep mutation failed:', err.message));
  const fresh = loadState();
  for (const id of toClose) {
    const team = fresh.teams[id];
    if (team) await refreshListing(client, team).catch((err) => console.warn('Team auto-close refresh failed:', err.message));
  }
}

// ─── Admin: post the panel ──────────────────────────────────────────

async function postTeamPanel(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const channelId = teamsChannelId();
  if (!channelId) {
    await interaction.editReply('Team finder is not set up yet. Tell staff.');
    return;
  }
  const channel = interaction.guild.channels.cache.get(channelId);
  if (!channel) {
    await interaction.editReply('Could not find the team listings channel. Tell staff.');
    return;
  }
  await postOrEdit(channel, 'team-panel', teamPanelPayload());
  await interaction.editReply(`Team panel posted/refreshed in ${channel}.`);
}

// No slash commands: /setup-team-panel was retired in the
// Dec 10, 2026 command cleanup - the panel posts through the single
// /setup command, which dispatches to postTeamPanel (exported below).
const commands = [];

module.exports = {
  postTeamPanel,
  ACTIVITIES,
  CATEGORIES,
  PRE_CHOICES,
  toaModeForLevel,
  parseCoxScale,
  parseSizeInput,
  parseRaidLevel,
  validateWorld,
  rolesFor,
  roleModeFor,
  nmSizeAndPing,
  memberCount,
  isTeamFull,
  applyJoin,
  applyLeave,
  applyRoleClaim,
  buildTeamBoardBody,
  partyBoardFile,
  mutateTeams,
  buildTeamFromData,
  creationStepsFor,
  activityRoleId,
  REGIONS,
  buildTeamEmbed,
  buildListingComponents,
  teamPanelPayload,
  settingsPanelPayload,
  rsnSwitchPayload,
  rsnLinkRow,
  teamsChannelId,
  normalizeRsnEntry,
  getRsnEntry,
  mutateRsnLinks,
  addRsn,
  linkRsnQuiet,
  verifiedOwnerOf,
  otherLinkHolderOf,
  markVerified,
  removeRsn,
  renameLinkedRsn,
  setActiveRsn,
  handleTeamButton,
  handleTeamSelect,
  handleStepSelect,
  handleTeamStepSelect: handleStepSelect,
  handleTeamModal,
  boardApplies,
  boardSkillForTeam,
  clogPageForActivity,
  loadRsnLinks,
  getRsn,
  SPECS,
  SPEC_CATS,
  specsForActivity,
  loadSpecs,
  getOwnedSpecs,
  toggleOwnedSpec,
  getShownSpecs,
  toggleShownSpec,
  kcColumnsForTeam,
  getUserDefaults,
  setUserDefault,
  sizeOptionsFor,
  getBadge,
  getManualBadge,
  setManualBadge,
  getStatedBadge,
  setStatedBadge,
  womBadgeFor,
  moveBadgeStatement,
  badgeForAccount,
  linkOwnerOf,
  syncModeRoles,
  maybeSyncModeRoles,
  BADGE_WORDS,
  BADGES,
  shouldSweepTeam,
  shouldAutoClose,
  sweepExpiredTeams,
  sweepPendingButtons,
  handleTeamContractSelect,
  YAMA_CONTRACTS,
  contractLabel,
  commands,
};
