// Tests for the hardened WOM group shrink guard (Dec 15, 2026,
// deep review B3). The old guard only rejected a collapse below
// half the baseline, so a partial 31-of-60 list passed, filed ~29
// false "missing" cases, and ratcheted the baseline down. Now:
// drops beyond max(5, 10%) are refused, the baseline only follows
// accepted reads, and a shrunk list is accepted only after a
// second agreeing read at least 10 minutes later (or an owner
// acceptSize override in the baseline file).
// Run with: node test/wom-shrink-guard-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const wom = require('../src/cards/wom');
const FILE = path.join(__dirname, '..', 'data', 'wom-group-size.json');
const list = (n) => Array.from({ length: n }, (_, i) => ({ player: { displayName: `p${i}` } }));

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

function seedBaseline(obj) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(obj));
  wom._testGroupGuard.reloadBaseline();
}

test('a partial 31-of-60 read is refused and the baseline does not move', () => {
  seedBaseline({ size: 60, at: Date.now() });
  assert.strictEqual(wom.groupListOrNull(list(31), 't'), null, 'partial list refused');
  assert.strictEqual(wom._testGroupGuard.state().lastGroupSize, 60, 'baseline unmoved');
  assert.deepStrictEqual(wom._testGroupGuard.state().pendingShrink.size, 31, 'shrink recorded as pending');
});

test('a second agreeing read too soon is still refused; after the confirm window it is accepted', () => {
  seedBaseline({ size: 60, at: Date.now() });
  assert.strictEqual(wom.groupListOrNull(list(31), 't'), null);
  assert.strictEqual(wom.groupListOrNull(list(31), 't'), null, 'immediate repeat still refused');
  // Age the pending record past the confirm window, as a later
  // sweep's read would see it.
  const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  raw.pendingAt = Date.now() - 11 * 60 * 1000;
  fs.writeFileSync(FILE, JSON.stringify(raw));
  wom._testGroupGuard.reloadBaseline();
  const accepted = wom.groupListOrNull(list(31), 't');
  assert.ok(Array.isArray(accepted), 'two agreeing reads accept the smaller size');
  assert.strictEqual(wom._testGroupGuard.state().lastGroupSize, 31, 'baseline follows the confirmed read');
});

test('small drops and growth pass and ratchet; empty and non-list reads fail', () => {
  seedBaseline({ size: 60, at: Date.now() });
  assert.ok(Array.isArray(wom.groupListOrNull(list(56), 't')), 'drop of 4 inside tolerance passes');
  assert.strictEqual(wom._testGroupGuard.state().lastGroupSize, 56);
  assert.ok(Array.isArray(wom.groupListOrNull(list(70), 't')), 'growth passes');
  assert.strictEqual(wom.groupListOrNull(list(0), 't'), null, 'empty refused');
  assert.strictEqual(wom.groupListOrNull(null, 't'), null, 'non-list refused');
});

test('the owner override (acceptSize in the baseline file) accepts a shrink at once', () => {
  seedBaseline({ size: 60, at: Date.now(), acceptSize: 31 });
  const accepted = wom.groupListOrNull(list(31), 't');
  assert.ok(Array.isArray(accepted), 'override accepts immediately');
  assert.strictEqual(wom._testGroupGuard.state().lastGroupSize, 31);
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
