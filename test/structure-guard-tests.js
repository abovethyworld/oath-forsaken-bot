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
  'db.js', // the Stage 5 SQLite backend under store.js: storage only, every door stays in store.js
  'events.js', // the Stage 6 trunk event bus: branches announce, subscribers are wired only in this file
  // shared roots (membership record, RSN link store home, CC checklist)
  'membership.js', 'rsn-links.js', 'cc-checklist.js', 'actionable.js',
  'teams.js', // the team finder itself; the RSN link store already moved to src/rsn-links.js (the re-export shim inside teams.js is the leftover bridge)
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

// Service homes under services/: standalone services that live in
// this repo but run elsewhere (the card renderer runs on the bot
// VM). Each home is named here on purpose, with the files it
// promises to hold, the same way loose src/ files are listed above.
const SERVICE_HOMES = new Map([
  ['card-service', ['card_service.py', 'README.md', 'deploy-card-service.sh', 'board_card_handler.py', 'panel/render_total.py', 'panel/index.json', 'panel/template.png']],
]);

const SERVICES = path.join(__dirname, '..', 'services');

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

// Membership door closure (Stage 3, Dec 22, 2026): the recorded
// standing file is named only by the two files that own it:
// src/store.js (the door every reader and writer goes through)
// and src/membership.js (the membership service). Any other src
// file that needs standing reads it through store.getMembership
// and writes it through store.setMembershipStanding, so the file
// keeps exactly one home. One named exception, with its reason:
// src/commands.js stats the file by name for the owner status
// embed's freshness line; it never reads the record.
const MEMBERSHIP_DOOR_FILES = new Set(['store.js', 'membership.js']);
const MEMBERSHIP_NAME_EXCEPTIONS = new Map([
  ['commands.js', 'owner status embed stats the file by name for a freshness line; never reads the record'],
]);

function walkJs(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkJs(p));
    else if (e.isFile() && e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('the membership file is named only by the files that own it', () => {
  for (const file of walkJs(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (MEMBERSHIP_DOOR_FILES.has(rel) || MEMBERSHIP_NAME_EXCEPTIONS.has(rel)) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes('membership.json'), `${rel} names the membership file: read standing through store.getMembership instead, or list an exception here with its reason`);
  }
});

// The smoke sandbox copies only src/, tools/, and test/, so the
// services/ checks below stand down there and bite in the real tree.
test('every folder in services/ is a named service home', () => {
  if (!fs.existsSync(SERVICES)) return;
  for (const e of fs.readdirSync(SERVICES, { withFileTypes: true })) {
    if (e.isDirectory()) assert.ok(SERVICE_HOMES.has(e.name), `${e.name}/ sits in services/ with no decided home: name it in the guard with the files it promises`);
  }
});

test('every service home holds the files it promises', () => {
  if (!fs.existsSync(SERVICES)) return;
  for (const [home, files] of SERVICE_HOMES) {
    for (const f of files) assert.ok(fs.existsSync(path.join(SERVICES, home, f)), `services/${home}/${f} is missing from its repo home`);
  }
});

test('FEATURES.md names every service home', () => {
  const features = fs.readFileSync(path.join(__dirname, '..', 'FEATURES.md'), 'utf8');
  for (const home of SERVICE_HOMES.keys()) assert.ok(features.includes(`services/${home}/`), `FEATURES.md never points into services/${home}/`);
});

// RSN link store and WOM group list doors (Dec 23, 2026): both
// records have exactly one writer each (src/rsn-links.js and
// src/website/friends.js), but direct readers exist and are named
// in FEATURES.md. This guard holds that list: a src file whose code
// (comments stripped) names either data file must be the owner or
// on the explicit allow-list below, so a NEW direct reader fails
// here until it is named in the guard and in FEATURES.md. Routing
// the listed readers through the doors is held work, not done work.
const RSN_LINKS_OWNER = 'rsn-links.js';
const RSN_LINKS_DIRECT_READERS = new Map([
  ['membership.js', 'names the file for its membership check'],
  ['character/character.js', 'pet sync reads the link store directly'],
  ['competitions/comp-roster.js', 'names the file for the comp roster build'],
  ['staff/rsn-lookup.js', 'the RSN lookup panel reads the link store directly'],
  ['profile-warm.js', 'the warm-up sweep reads the link store directly'],
  ['cards/showoff.js', 'leaderboard extras read the link store directly'],
]);
const WOM_GROUP_OWNER = 'website/friends.js';
const WOM_GROUP_DIRECT_READERS = new Map([
  ['membership.js', 'the membership test reads the group list directly'],
  ['competitions/comp-roster.js', 'the comp roster build reads the group list directly'],
  ['profile-warm.js', 'the warm-up sweep reads the group list directly'],
  ['cards/showoff.js', 'ranked names read the group list directly'],
]);

function codeOnly(text) {
  return text.split('\n').map((line) => line.split('//')[0]).join('\n');
}

test('rsn-links.json is named in code only by its owner or a named direct reader', () => {
  for (const file of walkJs(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel === RSN_LINKS_OWNER || RSN_LINKS_DIRECT_READERS.has(rel)) continue;
    assert.ok(!codeOnly(fs.readFileSync(file, 'utf8')).includes('rsn-links.json'), `${rel} names rsn-links.json in code: read through src/rsn-links.js instead, or name it as a direct reader here and in FEATURES.md`);
  }
});

test('wom-group.json is named in code only by its owner or a named direct reader', () => {
  for (const file of walkJs(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel === WOM_GROUP_OWNER || WOM_GROUP_DIRECT_READERS.has(rel)) continue;
    assert.ok(!codeOnly(fs.readFileSync(file, 'utf8')).includes('wom-group.json'), `${rel} names wom-group.json in code: read through the named readers instead, or name it as a direct reader here and in FEATURES.md`);
  }
});

console.log(`structure-guard: ${passed} passed`);
