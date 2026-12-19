// The one reader for data/rsn-links.json, plus the shared RSN
// helpers every module used to copy (session 2, classes 6/12).
// Before this module the file was loaded seven-plus ways: most read
// a corrupt file as "nobody is linked" with no alert, one threw,
// one renamed the file away. loadLinksSafe is the B20 policy
// everywhere: the store loader quarantines a corrupt or
// wrong-shaped file and alerts Bot Health, and only a genuinely
// absent file reads as an empty link map.
const path = require('path');
const store = require('./store');

const LINKS_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');

function loadLinksSafe() {
  const raw = store.loadJsonSafe(LINKS_FILE, () => null, (v) => !!v && typeof v === 'object' && !Array.isArray(v));
  return raw && typeof raw === 'object' ? raw : {};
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

// OSRS names compare loosely: case, underscores, and spacing vary
// between the WOM group list and the link records. One fold for
// every matching path (copies lived in membership, cc-checklist,
// comp-roster, notes and rsn-lookup).
function normRsnName(name) {
  return String(name || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

module.exports = { LINKS_FILE, loadLinksSafe, activeRsnOf, activeRsnOfEntry, normRsnName };
