// Original join date tracking for seniority.
// Discord's member.joinedAt resets when someone leaves and rejoins.
// This module persists each user's FIRST-EVER join date so seniority
// ranks survive leave/rejoin cycles.
const path = require('path');
const store = require('./store');
const { atomicWrite } = store;

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'join-dates.json');

let cache = null;
let recoveredFromCorrupt = false;

function load() {
  if (cache) return cache;
  // Through the store like every other data file (Stage 5 backend
  // dispatch included): loadJsonSafe serves the file or the database
  // copy, and a corrupt or wrong-shaped store is quarantined aside
  // with a Bot Health alert instead of being read here directly.
  // The cache and the corrupt flag are this module's own: existence
  // is checked before the load, so a store that existed but came
  // back empty is the quarantined case, and backfill stays blocked
  // for it exactly as before (see backfill below).
  const existed = store.storeExists(DATA_FILE);
  const raw = store.loadJsonSafe(DATA_FILE, () => null,
    (v) => !!v && typeof v === 'object' && !Array.isArray(v));
  if (raw) {
    cache = raw;
    return cache;
  }
  if (existed) {
    console.error(`Join dates: failed to parse ${DATA_FILE}; the store moved it aside and started empty`);
    recoveredFromCorrupt = true;
  }
  cache = {};
  return cache;
}

function save() {
  try {
    atomicWrite(DATA_FILE, cache);
  } catch (err) {
    console.error('Join dates save failed:', err.message);
  }
}

// Record a join. Only the FIRST join date is kept — rejoins don't overwrite.
function recordJoin(userId, joinedAt) {
  const dates = load();
  if (!dates[userId] && joinedAt) {
    dates[userId] = new Date(joinedAt).toISOString();
    save();
    return true; // newly recorded
  }
  return false; // already known
}

// Get the original join date, or null if never recorded.
function getOriginalJoinDate(userId) {
  const dates = load();
  const iso = dates[userId];
  return iso ? new Date(iso) : null;
}

// Backfill all current members. Only fills gaps — never overwrites.
// Accepts pre-fetched members to avoid redundant API calls.
async function backfill(guild, preFetchedMembers = null) {
  const dates = load();
  if (recoveredFromCorrupt) {
    console.error('Join dates: skipping backfill because the stored file was corrupt; backfilling from current join dates would reset seniority for members who left and rejoined.');
    return 0;
  }
  let added = 0;
  try {
    // No pre-fetched list: the shared member cache carries the
    // fetch, never a direct fetch-everyone here (Dec 25, 2026).
    const members = preFetchedMembers || await require('./guild-cache').getMembers(guild).catch(() => null);
    if (!members) return added;
    for (const m of members.values()) {
      if (m.user.bot || !m.joinedAt) continue;
      if (!dates[m.id]) {
        dates[m.id] = m.joinedAt.toISOString();
        added++;
      }
    }
    if (added) save();
  } catch (err) {
    console.error('Join dates backfill failed:', err.message);
  }
  return added;
}

module.exports = { recordJoin, getOriginalJoinDate, backfill };
