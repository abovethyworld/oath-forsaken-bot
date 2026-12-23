// Regression tests for the shared RSN links reader (session 2,
// classes 6/12): rsn-links.json used to be loaded seven-plus ways —
// most read a corrupt file as "nobody is linked" with no alert, one
// threw, one renamed it away. src/rsn-links.js is now the only
// reader, on the store loader's quarantine-and-alert policy, and
// the active-RSN rule and name fold live there too.
// Run with: node test/rsn-links-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

let stored = null; // what the fake disk holds for rsn-links.json
let quarantined = 0;
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (file, fallback, validate) => {
    // Mirror the real loader's contract: a bad shape quarantines
    // and falls back; a missing file just falls back.
    if (stored === undefined) return fallback();
    if (validate && !validate(stored)) { quarantined++; return fallback(); }
    return stored;
  },
};
const rl = require('../src/rsn-links');

let passed = 0; let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`FAIL - ${name}: ${e.message}`); }
}

test('a corrupt (wrong-shaped) links file reads as empty ONLY through the quarantine path', () => {
  quarantined = 0;
  stored = ['not', 'a', 'link', 'map'];
  assert.deepStrictEqual(rl.loadLinksSafe(), {});
  assert.strictEqual(quarantined, 1, 'the bad file was quarantined, not silently trusted');
  stored = 'garbage';
  assert.deepStrictEqual(rl.loadLinksSafe(), {});
  assert.strictEqual(quarantined, 2);
});

test('a missing links file is a legitimately empty map, no quarantine', () => {
  quarantined = 0;
  stored = undefined;
  assert.deepStrictEqual(rl.loadLinksSafe(), {});
  assert.strictEqual(quarantined, 0);
});

test('a valid links file comes through whole', () => {
  stored = { u1: { rsns: ['Foo Bar', 'Foo_Alt'], active: 'Foo_Alt' } };
  assert.deepStrictEqual(rl.loadLinksSafe(), stored);
});

test('activeRsnOf: active wins, then first, then legacy, else null', () => {
  const links = {
    a: { rsns: ['One', 'Two'], active: 'Two' },
    b: { rsns: ['Solo'] },
    c: { rsn: 'Legacy' },
    d: { rsns: [], active: 'Ghost' },
    e: { rsns: ['Real'], active: 'Not In List' },
  };
  assert.strictEqual(rl.activeRsnOf('a', links), 'Two');
  assert.strictEqual(rl.activeRsnOf('b', links), 'Solo');
  assert.strictEqual(rl.activeRsnOf('c', links), 'Legacy');
  assert.strictEqual(rl.activeRsnOf('d', links), null);
  assert.strictEqual(rl.activeRsnOf('e', links), 'Real', 'an active name outside rsns falls back to the first RSN');
  assert.strictEqual(rl.activeRsnOf('nobody', links), null);
  assert.strictEqual(rl.activeRsnOfEntry(links.a), 'Two');
});

test('normRsnName folds case, underscores and spacing the same for every caller', () => {
  assert.strictEqual(rl.normRsnName('Dake_st  FARM'), 'dake st farm');
  assert.strictEqual(rl.normRsnName('  InventedIron '), 'inventediron');
  assert.strictEqual(rl.normRsnName(null), '');
});

test('the converted modules all read through the shared module', () => {
  for (const f of ['membership.js', 'cc-checklist.js', 'reminders/reminder-panel.js', 'staff/rsn-lookup.js', 'competitions/comp-roster.js', 'staff/notes.js', 'teams.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    assert.ok(src.includes("require('./rsn-links')") || src.includes("require('../rsn-links')"), `${f} does not use the shared reader`);
  }
  const teams = fs.readFileSync(path.join(__dirname, '..', 'src', 'teams.js'), 'utf8');
  assert.ok(!teams.includes('JSON.parse(fs.readFileSync(RSN_FILE'), 'teams no longer raw-parses the links file');
});

console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
