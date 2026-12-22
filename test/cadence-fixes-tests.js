// Regression tests for the cadence fixes (session 2, class 1):
// jobs whose schedule ignored the event they serve.
// - competitions ran daily while built for a 3-hour standings
//   snapshot cadence (the site's live page and momentum view lagged
//   up to a day).
// - bounty expiry was enforced only by the 6-hour sweep, so the
//   claim path accepted claims hours past a bounty's posted close.
// - the WOM sync pass armed itself for the NEXT 14:00 UTC slot, so
//   a boot after 14:00 skipped a full day even when that day's pass
//   had never run.
// Run with: node test/cadence-fixes-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

// ---- bounty expiry on the claim path ----
const bounty = require('../src/community/bounty');
const { bountyExpiresAt, bountyExpired } = bounty._internals;
const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-12-18T12:00:00Z');

test('bountyExpired: stamped expiry rules, boundary inclusive', () => {
  assert.strictEqual(bountyExpired({ expiresAt: NOW + 1 }, NOW), false);
  assert.strictEqual(bountyExpired({ expiresAt: NOW }, NOW), true);
  assert.strictEqual(bountyExpired({ expiresAt: NOW - 1 }, NOW), true);
});

test('bountyExpired: createdAt + days fallback matches the sweep math', () => {
  const b = { createdAt: NOW - 10 * DAY, days: 14 };
  assert.strictEqual(bountyExpiresAt(b), NOW + 4 * DAY);
  assert.strictEqual(bountyExpired(b, NOW), false);
  assert.strictEqual(bountyExpired(b, NOW + 4 * DAY), true);
  const noDays = { createdAt: NOW - 15 * DAY };
  assert.strictEqual(bountyExpired(noDays, NOW), true, 'missing days defaults to 14 like the sweep');
});

test('the claim path itself checks expiry (not only the sweep)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'bounty.js'), 'utf8');
  const claims = src.match(/bountyExpired\(bounty\)/g) || [];
  assert.strictEqual(claims.length, 2, 'fast path and the authoritative in-queue check both test expiry');
});

// ---- competitions cadence ----
test('competitions is scheduled on its designed 3-hour cadence', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  const line = src.split('\n').find((l) => l.includes("name: 'competitions'"));
  assert.ok(line && line.includes('periodMs: 3 * jobs.HOUR_MS'), `competitions entry carries the 3h period: ${line}`);
  const champ = src.split('\n').find((l) => l.includes("name: 'champions'"));
  assert.ok(champ && champ.includes('jobs.HOUR_MS'), 'champions hourly period still in place');
});

test('calendar and leaver-close run on their tightened periods (Dec 18 rulings)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  const cal = src.split('\n').find((l) => l.includes("name: 'calendar'"));
  assert.ok(cal && cal.includes('periodMs: 3 * jobs.HOUR_MS'), `calendar on 3h: ${cal}`);
  const lc = src.split('\n').find((l) => l.includes("name: 'leaver-close'"));
  assert.ok(lc && lc.includes('periodMs: 6 * jobs.HOUR_MS'), `leaver-close on 6h: ${lc}`);
});

// ---- wom-sync catch-up ----
let statusStub = {};
const jsPath = require.resolve('../src/job-status');
const realJs = require('../src/job-status');
require.cache[jsPath].exports = { ...realJs, readStatus: () => statusStub };
const wsa = require('../src/wom-sync/wom-sync-alerts');

test('lastSlotMs: before the slot it is yesterday, after it is today', () => {
  const before = new Date('2026-12-18T10:00:00Z');
  const after = new Date('2026-12-18T15:00:00Z');
  assert.strictEqual(wsa.lastSlotMs(before), Date.parse('2026-12-17T14:00:00Z'));
  assert.strictEqual(wsa.lastSlotMs(after), Date.parse('2026-12-18T14:00:00Z'));
});

test('sweepDue: a boot after the slot with no run today is due', () => {
  const after = new Date('2026-12-18T15:00:00Z');
  statusStub = { 'wom-sync-sweep': { lastOk: '2026-12-17T14:00:05.000Z' } };
  assert.strictEqual(wsa.sweepDue(after), true, 'yesterday ran, today has not');
  statusStub = { 'wom-sync-sweep': { lastOk: '2026-12-18T14:00:05.000Z' } };
  assert.strictEqual(wsa.sweepDue(after), false, 'today already ran');
  statusStub = {};
  assert.strictEqual(wsa.sweepDue(after), true, 'never ran is due');
});

(async () => { for (const t of queue) await t(); console.log(`Results: ${passed} passed, ${failed} failed`); if (failed) process.exit(1); })();
