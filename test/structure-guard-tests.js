// Structure guard (Dec 22, 2026, the owner's organization pass): the src/
// tree stays in its trunk-and-branches shape. A file may sit loose in
// src/ only if it is trunk, a shared root, or a named shared helper on
// the list below. Everything else lives in its branch folder. A new
// loose file fails this suite until its home is decided on purpose:
// folder it, or add it here with the reason.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');

// Loose in src/ on purpose: the trunk, the four shared roots, and the
// shared helpers several branches read through.
const LOOSE_OK = new Set([
  // trunk
  'index.js', 'commands.js', 'buttons.js', 'jobs.js', 'job-status.js',
  'bot-health.js', 'store.js', 'config.js',
  // shared roots (membership record, RSN link store home, CC checklist)
  'membership.js', 'rsn-links.js', 'cc-checklist.js', 'actionable.js',
  'teams.js', // holds the RSN link store until its extraction (FEATURES.md untangle 1)
  // shared helpers
  'utils.js', 'guild-cache.js', 'panel-store.js', 'join-dates.js',
  'wom-limiter.js', 'refresh.js', 'thread-keepawake.js',
  'command-usage.js', 'auto-delete.js', 'profile-warm.js', 'wom-warm.js',
  'total-roles.js',
]);

const BRANCH_FOLDERS = new Set([
  'cards', 'character', 'guide', 'applications', 'ranks', 'competitions',
  'conversations', 'leavers', 'wom-sync', 'reminders', 'staff',
  'community', 'website',
]);

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { console.error(`FAIL - ${name}: ${e.message}`); process.exitCode = 1; }
}

test('every loose file in src/ is trunk, a root, or a named shared helper', () => {
  for (const e of fs.readdirSync(SRC, { withFileTypes: true })) {
    if (e.isFile()) assert.ok(LOOSE_OK.has(e.name), `${e.name} sits loose in src/ with no decided home: folder it under its branch or list it here with a reason`);
  }
});

test('every folder in src/ is a named branch folder', () => {
  for (const e of fs.readdirSync(SRC, { withFileTypes: true })) {
    if (e.isDirectory()) assert.ok(BRANCH_FOLDERS.has(e.name), `${e.name}/ is not one of the branch folders in FEATURES.md`);
  }
});

test('no branch folder holds a second level of folders', () => {
  for (const folder of BRANCH_FOLDERS) {
    const dir = path.join(SRC, folder);
    if (!fs.existsSync(dir)) continue;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      assert.ok(e.isFile(), `${folder}/${e.name} nests deeper than one level`);
    }
  }
});

test('FEATURES.md exists and names every branch folder', () => {
  const features = fs.readFileSync(path.join(__dirname, '..', 'FEATURES.md'), 'utf8');
  for (const folder of BRANCH_FOLDERS) assert.ok(features.includes(`src/${folder}/`), `FEATURES.md never points into src/${folder}/`);
});

console.log(`structure-guard: ${passed} passed`);
