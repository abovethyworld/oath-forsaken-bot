// The one reader home for data/wom-group.json: the published Wise
// Old Man group list. The one writer stays src/website/friends.js
// (syncWomGroup, via store.atomicWrite); every reader goes through
// here (Dec 23, 2026, fix-all round 2: the direct readers in
// membership, comp-roster, profile-warm and showoff were routed
// through this door and the structure guard's allow-list emptied).
//
// Read policy is the B20 policy (Dec 16, 2026, security hunt B-6):
// the store loader quarantines a corrupt or wrong-shaped file and
// alerts Bot Health, and only a genuinely absent file reads as
// "no list" - so loadGroupNames returns null then, and callers can
// fail closed instead of treating everyone as a non-member.
const path = require('path');
const store = require('./store');

const GROUP_FILE = path.join(__dirname, '..', 'data', 'wom-group.json');

// The raw published list ([{ rsn }, ...]), or null when the file
// cannot be read.
function loadGroupList() {
  const raw = store.loadJsonSafe(GROUP_FILE, () => null, (v) => Array.isArray(v));
  return Array.isArray(raw) ? raw : null;
}

// Published WOM group names, or null when the list cannot be read.
function loadGroupNames() {
  const raw = loadGroupList();
  if (!raw) return null;
  return raw.map((x) => (x && typeof x.rsn === 'string' ? x.rsn : null)).filter(Boolean);
}

module.exports = { GROUP_FILE, loadGroupList, loadGroupNames };
