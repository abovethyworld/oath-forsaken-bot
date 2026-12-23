// Original join date tracking for seniority.
// Discord's member.joinedAt resets when someone leaves and rejoins.
// This module persists each user's FIRST-EVER join date so seniority
// ranks survive leave/rejoin cycles.
const fs = require('fs');
const path = require('path');
const { atomicWrite } = require('./store');
const db = require('./db');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'join-dates.json');

let cache = null;
let recoveredFromCorrupt = false;

function load() {
  if (cache) return cache;
  // Stage 5: in sqlite mode the cache seeds from the database; in
  // verify mode the file read below is compared against it.
  if (db.backendMode() === 'sqlite') {
    try {
      const res = db.readStore('join-dates');
      cache = res.found && res.value && typeof res.value === 'object' ? res.value : {};
    } catch (err) {
      console.error(`Join dates: failed to read the database copy (${err.message}); starting empty`);
      recoveredFromCorrupt = true;
      cache = {};
    }
    return cache;
  }
  try {
    if (fs.existsSync(DATA_FILE)) {
      cache = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (db.backendMode() === 'verify') db.verifyRead('join-dates', cache);
    } else {
      cache = {};
    }
  } catch (err) {
    console.error(`Join dates: failed to parse ${DATA_FILE} (${err.message}); moving it aside and starting empty`);
    recoveredFromCorrupt = true;
    try {
      fs.renameSync(DATA_FILE, `${DATA_FILE}.corrupt-${Date.now()}`);
    } catch {}
    cache = {};
  }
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
    const members = preFetchedMembers || await guild.members.fetch().catch(() => null);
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
