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
  'membership.js', 'rsn-links.js', 'wom-group.js', 'cc-checklist.js', 'actionable.js',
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

// RSN link store and WOM group list doors (Dec 23, 2026; routing
// completed the same day, fix-all round 2): every reader goes
// through the door - src/rsn-links.js for the link store,
// src/wom-group.js for the group list (whose one writer stays
// src/website/friends.js). The direct-reader allow-lists are
// EMPTY on purpose: a src file whose code (comments stripped)
// names either data file must be an owner below, so any new
// direct reader fails here and must be routed through the door
// instead.
const RSN_LINKS_OWNER = 'rsn-links.js';
const RSN_LINKS_DIRECT_READERS = new Map([]);
const WOM_GROUP_OWNERS = new Set(['wom-group.js', 'website/friends.js']);
const WOM_GROUP_DIRECT_READERS = new Map([]);

function codeOnly(text) {
  return text.split('\n').map((line) => line.split('//')[0]).join('\n');
}

test('rsn-links.json is named in code only by its owner or a named direct reader', () => {
  for (const file of walkJs(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel === RSN_LINKS_OWNER || RSN_LINKS_DIRECT_READERS.has(rel)) continue;
    assert.ok(!codeOnly(fs.readFileSync(file, 'utf8')).includes('rsn-links.json'), `${rel} names rsn-links.json in code: read through src/rsn-links.js instead`);
  }
});

test('wom-group.json is named in code only by its owners', () => {
  for (const file of walkJs(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (WOM_GROUP_OWNERS.has(rel) || WOM_GROUP_DIRECT_READERS.has(rel)) continue;
    assert.ok(!codeOnly(fs.readFileSync(file, 'utf8')).includes('wom-group.json'), `${rel} names wom-group.json in code: read through src/wom-group.js instead`);
  }
});

// RSN name fold door (Dec 24, 2026, the owner's "don't let this
// happen again" after the fresh-eyes modular grade): one fold
// decides RSN name matching, normRsnName in src/rsn-links.js
// (case, underscores, and spacing folded the same way for every
// caller). A src file that writes its own trim/lowercase fold
// chain over a name grows a second copy of that rule, and copies
// drift: the case-card and card-population copies the grade found
// had already lost the underscore and whitespace folding. The
// chain this scans for is the fold's shape in code (comments
// stripped): toLowerCase and trim in one expression, in either
// order, with any replaces between them. Delegating wrappers
// (const fold = (n) => normRsnName(n); membership's normName,
// notes' foldName, rsn-lookup's fold, cc-checklist's rsnKey)
// carry no chain and never trip it, and folds of a different
// shape (a slug fold, a strip-non-letters fold, a plain
// toLowerCase comparison) are not this rule. The door's own
// file is skipped. Every standing chain is listed below with an
// exact count and its reason; the count is exact on purpose, so
// adding a fold to a listed file, editing one of its listed
// lines, or writing a fold anywhere else fails here until the
// list is updated on purpose.
const NAME_FOLD_OWNER = 'rsn-links.js';
const NAME_FOLD_EXCEPTIONS = new Map([
  ['staff/role-watch.js', { count: 1, reason: 'linkedRsns keys its RSN merge on rsn.trim().toLowerCase(): a pre-existing twin of leaver-cleanup\'s rsnsOf merge, named and deferred by the Dec 24, 2026 modular grade. A later pass folds linkedRsns into normRsnName and deletes this entry' }],
  ['cards/wom.js', { count: 8, reason: 'WOM response cache keys (memberRsnKeys, the cache reads and player stores): written and read only inside this module with the same fold, so a key cannot drift against another lane. Pre-existing, cleared by the Dec 24, 2026 modular grade' }],
  ['cards/runeprofile.js', { count: 8, reason: 'RuneProfile cache keys: written and read only inside this module with the same fold. Pre-existing, cleared Dec 24, 2026' }],
  ['cards/showoff.js', { count: 3, reason: 'the rankedNames and isCold dedupe/seed keys inside this module\'s own derivations, plus the playerNameChoices autocomplete query: self-consistent keys and a substring query, never matched against another lane\'s fold. Cleared Dec 24, 2026' }],
  ['refresh.js', { count: 2, reason: 'refresh lock and in-flight keys (peekRefresh, runRefresh): written and read only inside this module. Pre-existing, cleared Dec 24, 2026' }],
  ['teams.js', { count: 1, reason: 'parseSizeInput folds a team-size input (mass or digits), not a name. Cleared Dec 24, 2026' }],
  ['community/bounty.js', { count: 1, reason: 'the bounty target search query: a substring query over this module\'s own list, not identity matching. Cleared Dec 24, 2026' }],
  ['community/bounty-verify.js', { count: 4, reason: 'item-name search and feed-text substring folds (itemIdsForName, findFeedHit, clogHasInPages): they search inside text and item lists and never key a store another lane reads. Cleared Dec 24, 2026' }],
  ['competitions/wrapped-demo.js', { count: 1, reason: 'the demo card model\'s own lookup key, self-consistent inside the demo module. Pre-existing, cleared Dec 24, 2026' }],
  ['competitions/wrapped-recap.js', { count: 1, reason: 'the recap slug fold: the chain runs on into a separator collapse ([\\s_-]+ to one space), a different rule from the name fold. Cleared Dec 24, 2026' }],
]);

const NAME_FOLD_CHAIN = /\.toLowerCase\(\)(?:\s*\.replace\([^()]*\))*\s*\.trim\(\)|\.trim\(\)(?:\s*\.replace\([^()]*\))*\s*\.toLowerCase\(\)/g;

function nameFoldHits(text) {
  const hits = [];
  const re = new RegExp(NAME_FOLD_CHAIN.source, 'g');
  let m;
  while ((m = re.exec(text))) {
    hits.push({ line: text.slice(0, m.index).split('\n').length, text: m[0].replace(/\s+/g, ' ') });
  }
  return hits;
}

test('no src file folds an RSN name outside the rsn-links door', () => {
  for (const file of walkJs(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel === NAME_FOLD_OWNER) continue;
    const hits = nameFoldHits(codeOnly(fs.readFileSync(file, 'utf8')));
    const listed = NAME_FOLD_EXCEPTIONS.get(rel);
    if (listed) {
      assert.strictEqual(hits.length, listed.count, `${rel} holds name fold chain(s) at line(s) ${hits.map((h) => h.line).join(', ') || 'none'}, the guard lists ${listed.count} (${listed.reason}): if a listed fold moved or a new one landed, update the list here on purpose`);
      continue;
    }
    assert.ok(hits.length === 0, `${rel}:${hits.length ? hits[0].line : '?'} writes its own RSN name fold (${hits.length ? hits[0].text : ''}): match names through normRsnName in src/rsn-links.js instead, or list an exception here with its reason`);
  }
});

console.log(`structure-guard: ${passed} passed`);
