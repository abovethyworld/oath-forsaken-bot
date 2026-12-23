// Settled cases for the membership sync alerts (src/wom-sync/wom-sync-alerts.js
// and src/staff/role-watch.js): people and RSNs staff have ruled as known
// good, so the daily sweep stops flagging them. The file is edited
// by hand, data/sync-settled.json:
//   { "userIds": ["<discord id>", ...], "rsns": ["<rsn>", ...] }
//
// userIds settle a person's staff-call flags: their role norecord /
// demotion lines and their WOM missing alerts. rsns settle
// individual names: a settled RSN missing from the Wise Old Man
// group is not drift (an alt kept out on purpose), and a settled
// name in the group that matches no member is not a rename mystery.
//
// The file is still hand-editable. The one writer is settleRsns, used
// by the WOM Sync panel's check buttons (src/wom-sync/wom-sync-alerts.js): it
// only ever appends to "rsns" and never touches "userIds", because
// that list also mutes the role watch flags.
//
// Settling never mutes a removal - a departed member whose RSNs are
// still in the group always alerts - and never blocks a promotion
// repair. A missing or corrupt file reads as "nothing settled".
const fs = require('fs');
const path = require('path');
const { normName } = require('../membership');
const { atomicWrite } = require('../store');

const SETTLED_FILE = path.join(__dirname, '..', '..', 'data', 'sync-settled.json');

function loadSettled() {
  const out = { userIds: new Set(), rsns: new Set() };
  try {
    // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
    const raw = require('../store').loadJsonPlain(SETTLED_FILE, () => null);
    if (raw && typeof raw === 'object') {
      for (const id of Array.isArray(raw.userIds) ? raw.userIds : []) {
        if (typeof id === 'string' && id) out.userIds.add(id);
      }
      for (const rsn of Array.isArray(raw.rsns) ? raw.rsns : []) {
        const key = normName(rsn);
        if (key) out.rsns.add(key);
      }
    }
  } catch { /* no settled file yet: nothing is settled */ }
  return out;
}

function isUserSettled(settled, userId) {
  return !!(settled && settled.userIds && settled.userIds.has(String(userId)));
}

function isRsnSettled(settled, rsn) {
  return !!(settled && settled.rsns && settled.rsns.has(normName(rsn)));
}

// Append names to "rsns" (deduped by normalized name). Everything else
// in the file is preserved as read, hand edits and userIds included;
// a missing file is created, a corrupt one is NOT overwritten (null
// comes back so the caller can say the settle did not happen).
// Returns how many names were newly added, or null on that refusal.
function settleRsns(rsns) {
  let raw = {};
  let exists = true;
  // Stage 5: the strict read through the backend — a missing store
  // is the create case, an unreadable one still refuses (null), in
  // every mode.
  const db = require('../db');
  if (db.backendMode() === 'sqlite') {
    let res;
    try { res = db.readStore('sync-settled'); } catch { return null; }
    if (res.found) raw = res.value;
    else exists = false;
  } else {
    try {
      raw = JSON.parse(fs.readFileSync(SETTLED_FILE, 'utf8'));
      if (db.backendMode() === 'verify') db.verifyRead('sync-settled', raw);
    } catch (err) {
      if (err && err.code === 'ENOENT') exists = false;
      else return null;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (exists) return null;
    raw = {};
  }
  const list = Array.isArray(raw.rsns) ? raw.rsns : [];
  const have = new Set(list.map(normName));
  let added = 0;
  for (const rsn of Array.isArray(rsns) ? rsns : []) {
    const key = normName(rsn);
    if (!key || have.has(key)) continue;
    have.add(key);
    list.push(key);
    added += 1;
  }
  if (!Array.isArray(raw.userIds)) raw.userIds = [];
  raw.rsns = list;
  if (added || !exists) {
    fs.mkdirSync(path.dirname(SETTLED_FILE), { recursive: true });
    atomicWrite(SETTLED_FILE, raw);
  }
  return added;
}

module.exports = { SETTLED_FILE, loadSettled, isUserSettled, isRsnSettled, settleRsns };
