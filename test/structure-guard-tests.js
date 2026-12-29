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
  'utils.js', 'guild-cache.js', 'panel-store.js', 'pin-door.js', 'join-dates.js',
  'pin-notice.js', // the pin door's other half: deletes the bot's own pin notices and thread-start posts on sight (owner's rules, Dec 26, 2026)
  'wom-limiter.js', 'refresh.js', 'thread-keepawake.js',
  'command-usage.js', 'auto-delete.js', 'profile-warm.js', 'wom-warm.js',
  'total-roles.js',
]);

const BRANCH_FOLDERS = new Set([
  'cards', 'character', 'guide', 'applications', 'ranks', 'competitions',
  'conversations', 'leavers', 'wom-sync', 'reminders', 'staff',
  'community', 'website',
  'layouts', // the layout store: the owner's stored menu layouts, read by every surface through one door (FEATURES.md 16)
  'forms', // the forms sweep's shared steps: name picker, number stepper, saved names (FEATURES.md 17)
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
  ['commands.js', { reason: 'owner status embed stats the file by name for a freshness line; never reads the record', expires: '2027-02-22' }],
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

// Rank-holders snapshot door (Dec 25, 2026): the file's one writer
// and one reader door both live in src/website/friends.js
// (loadRankHolders / loadRankHoldersChecked). Same shape as the
// doors above: a src file whose code names the file must be the
// owner or a named direct reader, so any new direct reader fails
// here and gets routed through the door instead.
const RANK_HOLDERS_OWNER = 'website/friends.js';
const RANK_HOLDERS_DIRECT_READERS = new Map([
  ['competitions/champions.js', 'names the file only inside the Bot Health alert text that tells staff which snapshot failed to load; its reads go through the door'],
]);

test('rank-holders.json is named in code only by its owner or a named direct reader', () => {
  for (const file of walkJs(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel === RANK_HOLDERS_OWNER || RANK_HOLDERS_DIRECT_READERS.has(rel)) continue;
    assert.ok(!codeOnly(fs.readFileSync(file, 'utf8')).includes('rank-holders.json'), `${rel} names rank-holders.json in code: read through src/website/friends.js instead`);
  }
});

// Friends list door (Dec 25, 2026, same round): data/friends.json
// is published by the same sweep as rank-holders and read only
// through loadFriends in src/website/friends.js. Same shape as the
// doors above.
const FRIENDS_OWNER = 'website/friends.js';
const FRIENDS_DIRECT_READERS = new Map([]);

test('friends.json is named in code only by its owner or a named direct reader', () => {
  for (const file of walkJs(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel === FRIENDS_OWNER || FRIENDS_DIRECT_READERS.has(rel)) continue;
    assert.ok(!codeOnly(fs.readFileSync(file, 'utf8')).includes('friends.json'), `${rel} names friends.json in code: read through src/website/friends.js instead`);
  }
});

// Shared-rule guard (Dec 24, 2026: the name-fold guard widened to
// every shared rule with one home, per the adopted drift system).
// A shared rule lives in exactly one home; a file outside the home
// that reimplements the rule grows a second copy, and copies drift
// (the case-card and card-population name folds the modular grade
// found had already lost the home's underscore and whitespace
// folding). Each rule below names its home, the shape its
// reimplementation takes in code (comments stripped), and the
// standing exceptions with an exact count, a reason, and an
// expiry. Adding a shared rule to the product means adding its
// line here. Rules whose logic genuinely lives in more than one
// place today are NOT on this list; they stay named findings in
// the reports until a pass folds them into one home. (Rank
// mapping and time handling were the widening report's two named
// findings; the Dec 24, 2026 fold pass homed both, and they are
// rules 3 and 4 below.)
//
// Rule 1: the RSN name fold. One fold decides RSN name matching,
// normRsnName in src/rsn-links.js (case, underscores, and spacing
// folded the same way for every caller). The shape scanned for is
// the fold's chain: toLowerCase and trim in one expression, in
// either order, with any replaces between them. Delegating
// wrappers (const fold = (n) => normRsnName(n); membership's
// normName, notes' foldName, rsn-lookup's fold, cc-checklist's
// rsnKey) carry no chain and never trip it, and folds of a
// different shape (a slug fold, a strip-non-letters fold, a plain
// toLowerCase comparison) are not this rule. Every standing chain
// is listed with an exact count on purpose, so adding a fold to a
// listed file, editing one of its listed lines, or writing a fold
// anywhere else fails here until the list is updated on purpose.
const NAME_FOLD_EXCEPTIONS = new Map([
  ['cards/wom.js', { count: 8, reason: 'WOM response cache keys (memberRsnKeys, the cache reads and player stores): written and read only inside this module with the same fold, so a key cannot drift against another lane. Pre-existing, cleared by the Dec 24, 2026 modular grade', expires: '2027-02-22' }],
  ['cards/runeprofile.js', { count: 8, reason: 'RuneProfile cache keys: written and read only inside this module with the same fold. Pre-existing, cleared Dec 24, 2026', expires: '2027-02-22' }],
  ['cards/showoff.js', { count: 3, reason: 'the rankedNames and isCold dedupe/seed keys inside this module\'s own derivations, plus the playerNameChoices autocomplete query: self-consistent keys and a substring query, never matched against another lane\'s fold. Cleared Dec 24, 2026', expires: '2027-02-22' }],
  ['refresh.js', { count: 2, reason: 'refresh lock and in-flight keys (peekRefresh, runRefresh): written and read only inside this module. Pre-existing, cleared Dec 24, 2026', expires: '2027-02-22' }],
  ['teams.js', { count: 1, reason: 'parseSizeInput folds a team-size input (mass or digits), not a name. Cleared Dec 24, 2026', expires: '2027-02-22' }],
  ['community/bounty.js', { count: 1, reason: 'the bounty target search query: a substring query over this module\'s own list, not identity matching. Cleared Dec 24, 2026', expires: '2027-02-22' }],
  ['community/bounty-verify.js', { count: 4, reason: 'item-name search and feed-text substring folds (itemIdsForName, findFeedHit, clogHasInPages): they search inside text and item lists and never key a store another lane reads. Cleared Dec 24, 2026', expires: '2027-02-22' }],
  ['competitions/wrapped-demo.js', { count: 1, reason: 'the demo card model\'s own lookup key, self-consistent inside the demo module. Pre-existing, cleared Dec 24, 2026', expires: '2027-02-22' }],
  ['competitions/wrapped-recap.js', { count: 1, reason: 'the recap slug fold: the chain runs on into a separator collapse ([\\s_-]+ to one space), a different rule from the name fold. Cleared Dec 24, 2026', expires: '2027-02-22' }],
]);

const NAME_FOLD_CHAIN = /\.toLowerCase\(\)(?:\s*\.replace\([^()]*\))*\s*\.trim\(\)|\.trim\(\)(?:\s*\.replace\([^()]*\))*\s*\.toLowerCase\(\)/g;

// Rule 2: the luck score (the product's points). One formula turns
// luck and dryness into the 0-100 score: scoreEntry in
// src/cards/luck.js, Math.round(((luck - dryness + 1) / 2) * 100),
// with the tuning beside it. Every consumer reads scores through
// luck.js's exports (showoff requires luckForPage, itemLuckScores,
// dryReport). The shape scanned for is the formula's signature:
// the identifiers luck and dryness combined inside one statement
// (no semicolon between them) in a file outside the home. Display
// code that carries a dryness value alone never trips it. No
// standing exceptions: the survey found no statement outside the
// home combining the two.
const LUCK_SCORE_SHAPE = /\bluck\b[^;]*\bdryness\b|\bdryness\b[^;]*\bluck\b/g;

// Rule 3: rank mapping (the precedence walk). The ladder's data
// has one home (config.seniorityRanks + config.seniority.rankIds),
// and since the Dec 24, 2026 fold the precedence rule itself lives
// in one home too: rankPrecedenceKeys and heldRankOf in
// src/utils.js, deriving the ordered keys from the ladder by
// minMonths. Before the fold, the ordered key list and the
// highest-held walk were written out in seniority.js (the website
// publish pass) and website/friends.js (heldRank). The shape
// scanned for is the precedence list itself: an array literal
// naming at least three ladder keys. Single-key reads
// (RANK_IDS.acolyte and friends) are uses, not the walk, and never
// trip it. No standing exceptions: the survey found the two
// copies, both now folded.
const RANK_PRECEDENCE_SHAPE = /\[(?:\s*'(?:godslayer|heretic|zealot|devout|acolyte|initiate)'\s*,?){3,}\]/g;

// Rule 4: time handling (the length constants and the calendar-day
// long form). The constants have one home since the Dec 24, 2026
// fold: MINUTE_MS, HOUR_MS, DAY_MS, and MONTH_MS in src/utils.js.
// Before the fold, a dozen files declared their own DAY_MS or
// HOUR_MS, champions kept the same length under the name DAY, a
// row of purpose-named durations (cache TTLs, keep windows) spelled
// the length from parts, and gains and comp-reminders divided by
// the raw literal 86400000. The shapes scanned for, all outside
// utils.js:
//   - a declaration naming one of the four length constants;
//   - a declaration whose value IS a whole hour or day spelled
//     from parts (3600 * 1000, 60 * 60 * 1000, 24 * ... * 1000),
//     optionally scaled by a leading count (30 * 24 * 3600 * 1000);
//   - the raw literals 86400000 and 3600000 anywhere in code.
// The guard's edge, stated plainly: inline duration arithmetic
// inside expressions (a setInterval period, a Math.min window)
// is not a declaration and is not this rule; minute-scale
// declarations (N * 60 * 1000) and second-scale constants are
// not hour or day lengths and stay outside it.
//   The folded formatter: fmtDayLong in src/utils.js renders a
// 'YYYY-MM-DD' day string as "October 16, 2026" (long month, UTC -
// a calendar day, not an instant). The staff card, the Reminders
// panel, and the quiet roster each carried a copy. The shape is
// the formatter's options signature: a long-month date render in
// UTC. One standing exception, activity.js, below.
const TIME_DECL_SHAPE = /\bconst\s+(?:DAY_MS|HOUR_MS|MONTH_MS|MINUTE_MS)\s*=/g;
const TIME_SPELLING_SHAPE = /\bconst\s+\w+\s*=\s*(?:\d+\s*\*\s*)*(?:3600\s*\*\s*1000|60\s*\*\s*60\s*\*\s*1000|24\s*\*\s*(?:3600|60\s*\*\s*60)\s*\*\s*1000)\s*;/g;
const TIME_RAW_SHAPE = /\b(?:86400000|3600000)\b/g;
const FMT_DAY_LONG_SHAPE = /month:\s*'long'[^}\n]*timeZone:\s*'UTC'/g;

function timeHits(text) {
  const hits = [];
  for (const shape of [TIME_DECL_SHAPE, TIME_SPELLING_SHAPE, TIME_RAW_SHAPE, FMT_DAY_LONG_SHAPE]) {
    hits.push(...shapeHits(shape)(text));
  }
  return hits.sort((a, b) => a.line - b.line);
}

const TIME_EXCEPTIONS = new Map([
  ['cards/activity.js', { count: 1, reason: 'activity fmtDate renders a Date object (not a day string) with the same long-month UTC options and a "-" fallback: a different input contract from fmtDayLong, one copy on its own surface. The constants in this file read through utils since the Dec 24, 2026 fold; only the formatter shape stands here', expires: '2027-02-22' }],
]);

function shapeHits(shape) {
  return (text) => {
    const hits = [];
    const re = new RegExp(shape.source, 'g');
    let m;
    while ((m = re.exec(text))) {
      hits.push({ line: text.slice(0, m.index).split('\n').length, text: m[0].replace(/\s+/g, ' ').slice(0, 80) });
    }
    return hits;
  };
}

const SHARED_RULES = [
  {
    id: 'rsn-name-fold',
    home: 'rsn-links.js',
    hits: shapeHits(NAME_FOLD_CHAIN),
    exceptions: NAME_FOLD_EXCEPTIONS,
    advice: 'match names through normRsnName in src/rsn-links.js instead',
  },
  {
    id: 'luck-score',
    home: 'cards/luck.js',
    hits: shapeHits(LUCK_SCORE_SHAPE),
    exceptions: new Map(),
    advice: 'read scores through the exports of src/cards/luck.js instead',
  },
  {
    id: 'rank-precedence',
    home: 'utils.js',
    hits: shapeHits(RANK_PRECEDENCE_SHAPE),
    exceptions: new Map(),
    advice: 'walk ranks through heldRankOf and rankPrecedenceKeys in src/utils.js instead',
  },
  {
    id: 'time-constants',
    home: 'utils.js',
    hits: timeHits,
    exceptions: TIME_EXCEPTIONS,
    advice: 'read the length constants and fmtDayLong through src/utils.js instead',
  },
];

function walkJsFrom(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkJsFrom(p));
    else if (e.isFile() && e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// Every shared-rule violation under a repo root (the real tree, or
// a canary's planted tree): unlisted reimplementations, and listed
// files whose standing count no longer matches the exception.
function sharedRuleViolations(root) {
  const srcDir = path.join(root, 'src');
  const out = [];
  for (const file of walkJsFrom(srcDir)) {
    const rel = path.relative(srcDir, file).split(path.sep).join('/');
    const text = codeOnly(fs.readFileSync(file, 'utf8'));
    for (const rule of SHARED_RULES) {
      if (rel === rule.home) continue;
      const hits = rule.hits(text);
      const listed = rule.exceptions.get(rel);
      if (listed) {
        if (hits.length !== listed.count) {
          out.push({ rule: rule.id, rel, problem: 'count', expected: listed.count, found: hits.length, lines: hits.map((h) => h.line), reason: listed.reason, advice: rule.advice });
        }
        continue;
      }
      for (const h of hits) out.push({ rule: rule.id, rel, problem: 'unlisted', line: h.line, text: h.text, advice: rule.advice });
    }
  }
  return out;
}

const REPO_ROOT = path.join(__dirname, '..');

test('no src file folds an RSN name outside the rsn-links door', () => {
  const bad = sharedRuleViolations(REPO_ROOT).filter((v) => v.rule === 'rsn-name-fold');
  assert.ok(bad.length === 0, bad.map((v) => (v.problem === 'count'
    ? `${v.rel} holds name fold chain(s) at line(s) ${v.lines.join(', ') || 'none'}, the guard lists ${v.expected} (${v.reason}): if a listed fold moved or a new one landed, update the list here on purpose`
    : `${v.rel}:${v.line} writes its own RSN name fold (${v.text}): ${v.advice}, or list an exception here with its reason`)).join('; '));
});

test('no src file recomputes the luck score outside the luck.js home', () => {
  const bad = sharedRuleViolations(REPO_ROOT).filter((v) => v.rule === 'luck-score');
  assert.ok(bad.length === 0, bad.map((v) => `${v.rel}:${v.line} combines luck and dryness in one statement (${v.text}): ${v.advice}, or list an exception here with its reason`).join('; '));
});

test('no src file writes its own rank precedence list outside the utils home', () => {
  const bad = sharedRuleViolations(REPO_ROOT).filter((v) => v.rule === 'rank-precedence');
  assert.ok(bad.length === 0, bad.map((v) => `${v.rel}:${v.line} writes out the rank precedence list (${v.text}): ${v.advice}, or list an exception here with its reason`).join('; '));
});

test('no src file declares its own time lengths or day formatter outside the utils home', () => {
  const bad = sharedRuleViolations(REPO_ROOT).filter((v) => v.rule === 'time-constants');
  assert.ok(bad.length === 0, bad.map((v) => (v.problem === 'count'
    ? `${v.rel} holds time-rule shape(s) at line(s) ${v.lines.join(', ') || 'none'}, the guard lists ${v.expected} (${v.reason}): if a listed shape moved or a new one landed, update the list here on purpose`
    : `${v.rel}:${v.line} writes its own time length or day formatter (${v.text}): ${v.advice}, or list an exception here with its reason`)).join('; '));
});

// Index-completeness guard (Dec 24, 2026, the adopted drift
// system): the surfaces in the code are listed from the code's own
// registrations, never a hand-kept copy here - slash commands
// from their SlashCommandBuilder names, scheduled jobs from the
// index.js scheduler table and run/runSync calls plus the
// job-status track/record names across src/, and panels from the
// panel-store keys (postOrEdit literals, PANEL_KEY constants, and
// the applications template prefix). FEATURES.md must name every
// one: a command as /name, a job or panel key by its name. A
// surface missing from the index fails the build, so a new
// feature cannot land unlisted. There is no name-mapping table:
// where the index and the code disagreed, the index was corrected
// (Dec 24, 2026: FEATURES.md now names all 35 jobs and the
// team-panel key in their branches).
//
// Own-state panels (Dec 25, 2026, fix-everything batch): five
// panels never register with the panel store - each keeps its
// panel message id in its own state file - so the panel-store
// patterns above never see them. They are enumerated from their
// own registrations instead: the STATE_FILE / DATA_FILE constant
// in each panel's own file names its panel record, and that name
// is checked against FEATURES.md like every other panel key. The
// file list below names the five own-state panels by their homes;
// the panel names themselves come from the code, never from here.
const OWN_STATE_PANEL_FILES = [
  'reminders/reminder-panel.js',
  'cc-checklist.js',
  'wom-sync/wom-sync-alerts.js',
  'staff/staff-controls.js',
  'staff/owner-controls.js',
];

function surfacesFromCode(srcDir) {
  const commands = new Set();
  const jobs = new Set();
  const panels = new Set();
  const files = walkJsFrom(srcDir);
  for (const file of files) {
    const text = codeOnly(fs.readFileSync(file, 'utf8'));
    for (const m of text.matchAll(/new SlashCommandBuilder\(\)\s*\.setName\('([a-z0-9-]+)'\)/g)) commands.add(m[1]);
    for (const m of text.matchAll(/\b(?:track|trackSync|recordOk|recordFail)\(\s*'([a-z0-9-]+)'/g)) jobs.add(m[1]);
    for (const m of text.matchAll(/postOrEdit(?:Many)?\(\s*[A-Za-z$_][\w$]*\s*,\s*'([a-z0-9-]+)'/g)) panels.add(m[1]);
    for (const m of text.matchAll(/const PANEL_KEY = '([a-z0-9-]+)'/g)) panels.add(m[1]);
    for (const m of text.matchAll(/postOrEdit(?:Many)?\(\s*[A-Za-z$_][\w$]*\s*,\s*`([a-z0-9-]+):/g)) panels.add(m[1]);
    for (const m of text.matchAll(/seedRecord\(\s*'([a-z0-9-]+)'/g)) panels.add(m[1]);
  }
  for (const rel of OWN_STATE_PANEL_FILES) {
    const file = path.join(srcDir, rel);
    if (!fs.existsSync(file)) continue;
    const text = codeOnly(fs.readFileSync(file, 'utf8'));
    for (const m of text.matchAll(/const (?:STATE_FILE|DATA_FILE) = path\.join\([^;]*'([a-z0-9-]+)\.json'\)/g)) panels.add(m[1]);
  }
  const indexFile = path.join(srcDir, 'index.js');
  if (fs.existsSync(indexFile)) {
    const text = codeOnly(fs.readFileSync(indexFile, 'utf8'));
    for (const m of text.matchAll(/\{\s*name:\s*'([a-z0-9-]+)'/g)) jobs.add(m[1]);
    for (const m of text.matchAll(/\brun(?:Sync)?\(\s*'([a-z0-9-]+)'/g)) jobs.add(m[1]);
  }
  return { commands, jobs, panels };
}

function indexGaps(root) {
  const features = fs.readFileSync(path.join(root, 'FEATURES.md'), 'utf8');
  const { commands, jobs, panels } = surfacesFromCode(path.join(root, 'src'));
  const gaps = [];
  for (const c of commands) if (!features.includes(`/${c}`)) gaps.push(`command /${c}`);
  for (const j of jobs) if (!features.includes(j)) gaps.push(`job ${j}`);
  for (const p of panels) if (!features.includes(p)) gaps.push(`panel ${p}`);
  return gaps;
}

test('every command, job, and panel surface in the code is named in FEATURES.md', () => {
  const gaps = indexGaps(REPO_ROOT);
  assert.ok(gaps.length === 0, `surface(s) in the code missing from FEATURES.md: ${gaps.join(', ')}: name each in its branch entry in FEATURES.md`);
});

// Expiring exceptions (Dec 24, 2026, the adopted drift system):
// every guard exception carries a reason and an expiry date. An
// expired exception fails the build until it is renewed (a new
// date, on purpose) or removed (the exception folded away). The
// check is a pure function so the canary below can prove it fires.
// Renewal (Dec 25, 2026): all 11 standing exceptions were re-read
// against the code after that day's drift fixes; every shape still
// stands at its listed count and every reason still names live
// code, so all 11 were renewed to 2027-02-22 and none removed.
function expiredExceptions(lists, today) {
  const out = [];
  for (const [listName, map] of lists) {
    for (const [key, entry] of map) {
      const expires = entry && entry.expires;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expires || '') || expires < today) {
        out.push(`${listName}: ${key} (expires ${expires || 'unset'})`);
      }
    }
  }
  return out;
}

const GUARD_EXCEPTION_LISTS = [
  ['membership name exceptions', MEMBERSHIP_NAME_EXCEPTIONS],
  ['name fold exceptions', NAME_FOLD_EXCEPTIONS],
  ['time exceptions', TIME_EXCEPTIONS],
  ['rsn-links direct readers', RSN_LINKS_DIRECT_READERS],
  ['wom-group direct readers', WOM_GROUP_DIRECT_READERS],
];

test('every guard exception carries an expiry that has not passed', () => {
  const today = new Date().toISOString().slice(0, 10);
  const expired = expiredExceptions(GUARD_EXCEPTION_LISTS, today);
  assert.ok(expired.length === 0, `expired guard exception(s): ${expired.join('; ')}: renew the date on purpose or remove the exception`);
});

// Canaries (Dec 24, 2026, the adopted drift system): a guard that
// stops catching its violation must fail the suite, so each guard
// is proven against a planted tree in a temp folder. The plant is
// removed with the folder; nothing is left behind in the repo.
const os = require('node:os');

function canaryRoot(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'structure-guard-canary-'));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return root;
}

test('canary: the shared-rule guard catches a planted name fold', () => {
  const root = canaryRoot({
    'src/rsn-links.js': 'module.exports = {};\n',
    'src/plant.js': "const fold = (n) => String(n || '').trim().toLowerCase();\nmodule.exports = fold;\n",
  });
  try {
    const bad = sharedRuleViolations(root).filter((v) => v.rule === 'rsn-name-fold' && v.rel === 'plant.js');
    assert.ok(bad.length === 1, `the guard did not catch the planted name fold (violations: ${JSON.stringify(sharedRuleViolations(root))})`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('canary: the shared-rule guard catches a planted luck score', () => {
  const root = canaryRoot({
    'src/cards/luck.js': 'module.exports = {};\n',
    'src/plant.js': 'function score(luck, dryness) { return Math.round(((luck - dryness + 1) / 2) * 100); }\nmodule.exports = score;\n',
  });
  try {
    const bad = sharedRuleViolations(root).filter((v) => v.rule === 'luck-score' && v.rel === 'plant.js');
    assert.ok(bad.length === 1, `the guard did not catch the planted luck score (violations: ${JSON.stringify(sharedRuleViolations(root))})`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('canary: the index guard catches planted unindexed surfaces', () => {
  const root = canaryRoot({
    'FEATURES.md': '# The Bot, Organized\n\nNothing named here yet.\n',
    'src/index.js': "const DAILY = [{ name: 'canary-job', periodMs: 1000 }];\nconst cmd = new SlashCommandBuilder().setName('canarycmd');\nmodule.exports = { DAILY, cmd };\n",
    'src/panel-plant.js': "const PANEL_KEY = 'canary-panel';\nmodule.exports = PANEL_KEY;\n",
  });
  try {
    const gaps = indexGaps(root);
    for (const want of ['command /canarycmd', 'job canary-job', 'panel canary-panel']) {
      assert.ok(gaps.includes(want), `the index guard did not catch the planted ${want} (gaps: ${gaps.join(', ') || 'none'})`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('canary: the index guard catches a planted own-state panel', () => {
  const root = canaryRoot({
    'FEATURES.md': '# The Bot, Organized\n\nNothing named here yet.\n',
    'src/staff/staff-controls.js': "const path = require('node:path');\nconst STATE_FILE = path.join(__dirname, '..', '..', 'data', 'canary-own-panel.json');\nmodule.exports = STATE_FILE;\n",
  });
  try {
    const gaps = indexGaps(root);
    assert.ok(gaps.includes('panel canary-own-panel'), `the index guard did not catch the planted own-state panel (gaps: ${gaps.join(', ') || 'none'})`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('canary: the shared-rule guard catches a planted rank precedence list', () => {
  const root = canaryRoot({
    'src/utils.js': 'module.exports = {};\n',
    'src/plant.js': "const ORDER = ['godslayer', 'heretic', 'zealot', 'devout', 'acolyte', 'initiate'];\nfunction held(member) { for (const key of ORDER) { if (member.roles.cache.has(key)) return key; } return null; }\nmodule.exports = held;\n",
  });
  try {
    const bad = sharedRuleViolations(root).filter((v) => v.rule === 'rank-precedence' && v.rel === 'plant.js');
    assert.ok(bad.length === 1, `the guard did not catch the planted rank precedence list (violations: ${JSON.stringify(sharedRuleViolations(root))})`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('canary: the shared-rule guard catches planted time lengths and a day formatter', () => {
  const root = canaryRoot({
    'src/utils.js': 'module.exports = {};\n',
    'src/plant.js': "const DAY_MS = 24 * 3600 * 1000;\nfunction fmtDayLong(day) { const dt = new Date(`${day}T00:00:00Z`); return dt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); }\nmodule.exports = { DAY_MS, fmtDayLong };\n",
  });
  try {
    const bad = sharedRuleViolations(root).filter((v) => v.rule === 'time-constants' && v.rel === 'plant.js');
    assert.ok(bad.length >= 2, `the guard did not catch the planted time shapes (violations: ${JSON.stringify(sharedRuleViolations(root))})`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('canary: the expiry check fires on an expired exception', () => {
  const lists = [['canary list', new Map([['plant.js', { reason: 'canary', expires: '2000-01-01' }]])]];
  const expired = expiredExceptions(lists, '2026-12-24');
  assert.ok(expired.length === 1 && expired[0].includes('plant.js'), `the expiry check did not fire on the planted expired exception (got: ${expired.join('; ') || 'none'})`);
});

console.log(`structure-guard: ${passed} passed`);
