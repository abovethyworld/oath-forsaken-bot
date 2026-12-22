// Departed registry for the WOM sync alerts (src/wom-sync/wom-sync-alerts.js):
// a snapshot of who left the server and which RSNs they held, taken
// at the moment they leave (data/departed.json):
//   { "<discord id>": { "name": "...", "rsns": ["..."], "at": <ms>,
//                       "via": "leave" | "panel",
//                       "womIds": { "<normalized rsn>": <WOM player id> } } }
// `womIds` (Dec 10, 2026) holds the WOM player id for each snapshot
// RSN the link record had one for. A player id survives an in-game
// rename, so the removal alert can still match a departed player
// whose names no longer match the group. Entries written before
// womIds existed carry none and read as {} - name matching only,
// exactly the old behaviour.
// `via` says how the departure happened: "leave" is a Discord server
// leave, "panel" is a staff Remove-from-clan (the person may still
// be in the Discord server). Entries written before `via` existed
// carry no via and read as server leaves.
//
// Why: the removal alert ("left, still in the Wise Old Man group")
// used to read only the live membership record and RSN link. The
// leaver cleanup marks the record as left and parks the link, which
// would have silenced the alert and wiped its dedup memory. The
// registry is the durable source: the sweep flags a departed name
// until it is actually gone from the group, whatever later happens
// to the record or the link. A server-leave entry clears when
// the person rejoins (the rejoin / restore / approval paths
// clear it, and the sweep prunes an entry whose person is back
// in the guild as the backstop for a rejoin the bot never saw).
// A leave entry does NOT clear when its RSNs leave the group
// (Dec 14, 2026): that ends the removal alert, not the departure
// - the registry also feeds the departed gate, and the old
// group-match prune wiped the records of departed people who
// were never in the group at all. A panel-removal entry keeps
// its Dec 9, 2026 lifecycle: it clears when its names leave the
// group, or on restore / rejoin.
// Written only by the leave hook, the rejoin hook, and the
// sweep's prune. A missing file reads as "nobody departed"; a
// corrupt one is quarantined and alerted by loadJsonSafe, never
// silently treated as empty (Dec 15, 2026).
const fs = require('fs');
const path = require('path');
const { atomicWrite, loadJsonSafe } = require('../store');
const { normName } = require('../membership');

const DEPARTED_FILE = path.join(__dirname, '..', '..', 'data', 'departed.json');

// Only two departure kinds exist; anything else reads as unknown.
function cleanVia(via) {
  return via === 'panel' || via === 'leave' ? via : null;
}

// Validate a womIds map ({ "<normalized rsn>": <player id> }): keys
// fold through the same name normalisation as everything else, and
// only real numeric ids survive. Anything malformed reads as no ids.
function cleanWomIds(womIds) {
  const out = {};
  if (!womIds || typeof womIds !== 'object') return out;
  for (const [rsn, id] of Object.entries(womIds)) {
    const key = normName(rsn);
    if (key && typeof id === 'number') out[key] = id;
  }
  return out;
}

// The WOM player ids a link record holds for the given RSNs, keyed
// by normalized RSN. Link entries store womIds per verified RSN
// (src/teams.js normalizeRsnEntry); names without an id are simply
// absent - those keep matching by name alone.
function womIdsFromLinkEntry(entry, rsns) {
  const raw = entry && entry.womIds && typeof entry.womIds === 'object' ? entry.womIds : {};
  const byNorm = new Map();
  for (const [rsn, id] of Object.entries(raw)) {
    const key = normName(rsn);
    if (key && typeof id === 'number') byNorm.set(key, id);
  }
  const out = {};
  for (const rsn of Array.isArray(rsns) ? rsns : []) {
    const key = normName(rsn);
    if (key && byNorm.has(key)) out[key] = byNorm.get(key);
  }
  return out;
}

function loadDeparted() {
  // Read through the house corrupt-file policy (Dec 15, 2026, deep
  // review B7): a corrupt registry is quarantined aside and alerted,
  // never silently read as "nobody departed" - the old raw read did
  // exactly that, and the next recordDeparture then saved {} + one
  // entry over it, wiping the whole registry and disarming the
  // departed gate without a trace.
  const raw = loadJsonSafe(DEPARTED_FILE, () => ({}),
    (v) => v && typeof v === 'object' && !Array.isArray(v));
  const out = {};
  for (const [userId, dep] of Object.entries(raw)) {
    if (!dep || typeof dep !== 'object') continue;
    const rsns = (Array.isArray(dep.rsns) ? dep.rsns : [])
      .filter((r) => typeof r === 'string' && r.trim())
      .map((r) => r.trim());
    out[userId] = {
      name: typeof dep.name === 'string' && dep.name ? dep.name : null,
      rsns,
      at: typeof dep.at === 'number' ? dep.at : 0,
      via: cleanVia(dep.via),
      womIds: cleanWomIds(dep.womIds),
    };
  }
  return out;
}

function saveDeparted(map) {
  fs.mkdirSync(path.dirname(DEPARTED_FILE), { recursive: true });
  atomicWrite(DEPARTED_FILE, map && typeof map === 'object' ? map : {});
}

// Snapshot one departure. Called by the leave hook with the member's
// display name and the RSNs their link held at that moment, and by
// the clan-removal path with via 'panel'. The optional womIds map
// ({ normalized rsn: player id }) MERGES with any ids an earlier
// record for the same departure already captured: a departure is
// recorded twice (the cleanup opens the case, the WOM hook files
// the alert), and neither record may wipe the other's ids.
function recordDeparture(userId, name, rsns, via, womIds) {
  if (!userId) return;
  const clean = (Array.isArray(rsns) ? rsns : [])
    .filter((r) => typeof r === 'string' && r.trim())
    .map((r) => r.trim());
  if (!clean.length) return;
  const map = loadDeparted();
  const prior = map[String(userId)];
  // Once a departure is recorded as a staff panel removal, it stays
  // 'panel' (Dec 15, 2026, deep review B15): a later server leave
  // re-recording the same person must not flip the kind, or a
  // rejoin would clear the entry while the panel-removal case is
  // still open, stripping the alert's durable source.
  const priorVia = prior ? cleanVia(prior.via) : null;
  map[String(userId)] = {
    name: typeof name === 'string' && name ? name : null,
    rsns: clean,
    at: Date.now(),
    via: priorVia === 'panel' ? 'panel' : cleanVia(via),
    womIds: { ...(prior ? cleanWomIds(prior.womIds) : {}), ...cleanWomIds(womIds) },
  };
  saveDeparted(map);
}

// A rejoin ends the case. No entry, no write.
function clearDeparture(userId) {
  if (!userId) return;
  const map = loadDeparted();
  if (!Object.prototype.hasOwnProperty.call(map, String(userId))) return;
  delete map[String(userId)];
  saveDeparted(map);
}

module.exports = {
  DEPARTED_FILE,
  loadDeparted,
  saveDeparted,
  recordDeparture,
  clearDeparture,
  cleanWomIds,
  womIdsFromLinkEntry,
};
