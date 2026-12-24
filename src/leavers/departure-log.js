'use strict';

// Departure log (Dec 24, 2026, leaver tracking design): one line
// for every departure the bot sees, written by the leave path
// itself - the person, the date, and the outcome: a case opened,
// or no case and the reason the gate read. Before this log, a
// departure the gate skipped left no mark anywhere: a Friend of
// the Clan held no record for the old gate to read, so m o u z
// left on Dec 23, 2026 and nothing registered; Ttato left and
// returned the same night and the leaver store held no trace of
// either move, so the records could not say why no case opened.
// The log closes that silence for every design the tracking
// takes: a skipped leave shows in a record on the same day, and
// the log can be checked against open cases and tombstones.
//
// Stored as { entries: [...] } in data/departure-log.json through
// the store's doors, newest last, capped so the file stays a
// working record rather than an archive (the cap keeps the most
// recent MAX_ENTRIES lines). Writing never throws: a departure
// must never fail because its log line did.
const fs = require('fs');
const path = require('path');
const store = require('../store');

const LOG_FILE = path.join(__dirname, '..', '..', 'data', 'departure-log.json');
const MAX_ENTRIES = 500;

function loadLog() {
  const raw = store.loadJsonSafe(LOG_FILE, () => ({}),
    (v) => v && typeof v === 'object' && !Array.isArray(v));
  return raw && Array.isArray(raw.entries) ? raw.entries : [];
}

function saveLog(entries) {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  store.atomicWrite(LOG_FILE, { entries: (entries || []).slice(-MAX_ENTRIES) });
}

// One departure, as the leave path decided it. Fields:
//   userId, name (best known display name, may be null),
//   via ('leave' | 'panel' | 'reconcile'), leaveKind
//   ('voluntary' | 'kick' | 'ban' | 'unknown' | null),
//   outcome ('case-opened' | 'no-case' | 'already-open' |
//            'skipped-returned' | 'error'),
//   reason (the gate's own words for a no-case outcome).
function logDeparture(entry) {
  try {
    if (!entry || !entry.userId) return false;
    const entries = loadLog();
    entries.push({
      at: typeof entry.at === 'number' ? entry.at : Date.now(),
      userId: String(entry.userId),
      name: typeof entry.name === 'string' && entry.name ? entry.name : null,
      via: entry.via || null,
      leaveKind: entry.leaveKind || null,
      outcome: entry.outcome || null,
      reason: typeof entry.reason === 'string' && entry.reason ? entry.reason : null,
    });
    saveLog(entries);
    return true;
  } catch (e) {
    console.error('[departure-log] write failed:', e.message);
    return false;
  }
}

module.exports = { LOG_FILE, MAX_ENTRIES, loadLog, logDeparture };
