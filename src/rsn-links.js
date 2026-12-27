// The one home for data/rsn-links.json: reader, writer, and entry
// logic, plus the shared RSN
// helpers every module used to copy (session 2, classes 6/12).
// Before this module the file was loaded seven-plus ways: most read
// a corrupt file as "nobody is linked" with no alert, one threw,
// one renamed the file away. loadLinksSafe is the B20 policy
// everywhere: the store loader quarantines a corrupt or
// wrong-shaped file and alerts Bot Health, and only a genuinely
// absent file reads as an empty link map.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const LINKS_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');

function loadLinksSafe() {
  return loadLinksOrNull() || {};
}

// The strict twin for callers that must tell "no readable store"
// apart from "a store with nobody linked" (the character pet sync
// throws on the first, so its job records the failure instead of a
// false OK): null when the file is absent or could not be read,
// the link map otherwise.
function loadLinksOrNull() {
  const raw = store.loadJsonSafe(LINKS_FILE, () => null, (v) => !!v && typeof v === 'object' && !Array.isArray(v));
  return raw && typeof raw === 'object' ? raw : null;
}

// Active RSN of one links entry: entry.active when it is one of
// entry.rsns, else rsns[0], else the legacy entry.rsn.
function activeRsnOfEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const rsns = Array.isArray(entry.rsns) ? entry.rsns.filter((r) => typeof r === 'string' && r.trim()) : [];
  let rsn = null;
  if (entry.active && rsns.includes(entry.active)) rsn = entry.active;
  else if (rsns.length) rsn = rsns[0];
  else if (typeof entry.rsn === 'string') rsn = entry.rsn;
  rsn = rsn ? rsn.trim() : '';
  return rsn || null;
}

function activeRsnOf(userId, links) {
  return activeRsnOfEntry(links && links[userId]);
}

// RSNs from one rsn-links entry, current { rsns: [...] } shape or the
// legacy single-name { rsn } shape.
function entryRsns(entry) {
  if (!entry || typeof entry !== 'object') return [];
  if (Array.isArray(entry.rsns)) return entry.rsns.filter((r) => typeof r === 'string' && r);
  if (typeof entry.rsn === 'string' && entry.rsn) return [entry.rsn];
  return [];
}

// The full linked-name list of one entry: every RSN on the record,
// active first, each item flagged. The one home for "which accounts
// does this person have" - staff surfaces that name a person for
// action (the CC checklist above all) render THIS list, never the
// active name alone: a rank change, a removal or a check-in applies
// to every in-game account the person has, and an active-only
// render hid the alts from the staff member doing the work (Dec 23,
// 2026: Marc's checklist entry showed Forma ultima and hid
// Hoadraeus and imHCIMmortal). Surfaces that act on ONE account by
// design (a per-account stat card, the character look keyed to the
// active name) keep activeRsnOf; the line is whether staff are
// being shown a person's accounts to act on them.
function rsnListOfEntry(entry) {
  const e = normalizeRsnEntry(entry);
  if (!e) return [];
  const ordered = [e.active, ...e.rsns.filter((r) => r !== e.active)].filter(Boolean);
  return ordered.map((rsn) => ({ rsn, active: rsn === e.active }));
}

function rsnListOf(userId, links) {
  return rsnListOfEntry(links && links[userId]);
}

// One-line render of a full list: the active name first carrying
// the "(active)" tag member-360 already tags it with (plain text,
// so the card renderer's font draws it like any other word - a
// check-mark glyph renders as a missing-glyph box there), the
// rest in link order, comma-joined ("Forma ultima (active),
// Hoadraeus, imHCIMmortal"). A single name renders bare, exactly
// as the active-only render always showed it, so a one-account
// person sees no change. Null when the list is empty.
function formatRsnList(list) {
  const items = (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x.rsn === 'string' && x.rsn.trim());
  if (!items.length) return null;
  if (items.length === 1) return items[0].rsn.trim();
  return items.map((x) => (x.active ? `${x.rsn.trim()} (active)` : x.rsn.trim())).join(', ');
}

// The name a row prints when the RSN list bracket follows it.
// Server display names often carry a bracket of their own - the
// approval auto-nickname is "Nickname [RSN]" - and a row that
// appends the full list after such a name prints two bracket
// groups ("Casval [casval8] [casval8 (active), Casval7]"). The
// rule (Dec 23, 2026): a row carries exactly one bracket group,
// the full list, so when a list follows, the name's own trailing
// bracket groups come off. Callers apply this only when a list
// actually follows; a name with no list keeps its brackets.
function nameForList(name) {
  let n = typeof name === 'string' ? name.trim() : '';
  for (;;) {
    const m = / \[([^\]]+)\]$/.exec(n);
    if (!m) break;
    n = n.slice(0, -m[0].length).trim();
  }
  return n;
}

function rsnListTextOf(userId, links) {
  return formatRsnList(rsnListOf(userId, links));
}

// OSRS names compare loosely: case, underscores, and spacing vary
// between the WOM group list and the link records. One fold for
// every matching path (copies lived in membership, cc-checklist,
// comp-roster, notes and rsn-lookup).
function normRsnName(name) {
  return String(name || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

// ─── RSN links (Discord user -> RuneScape name) ──
// The writer and entry logic moved here from src/teams.js so this
// store has exactly one home: reader,
// writer, and entry shape all live in this module. teams.js
// re-exports these names for one release so no caller changed.

function loadRsnLinks() {
  // Shared reader (src/rsn-links.js): a corrupt links file used to
  // throw out of every teams read; now it quarantines and alerts
  // like every other reader, and only a missing file reads as {}.
  return loadLinksSafe();
}

function saveRsnLinks(links) {
  fs.mkdirSync(path.dirname(LINKS_FILE), { recursive: true });
  store.atomicWrite(LINKS_FILE, links);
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

module.exports = {
  LINKS_FILE, loadLinksSafe, loadLinksOrNull, activeRsnOf, activeRsnOfEntry, entryRsns, normRsnName,
  rsnListOfEntry, rsnListOf, formatRsnList, rsnListTextOf, nameForList,
  loadRsnLinks, saveRsnLinks, getRsn, normalizeRsnEntry, getRsnEntry,
  mutateRsnLinks, addRsn, linkRsnQuiet, setActiveRsn, verifiedOwnerOf,
  otherLinkHolderOf, markVerified, removeRsn, renameLinkedRsn,
};
