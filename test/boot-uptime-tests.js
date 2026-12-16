// Tests for the Dec 16, 2026 boot-post change: the Bot-Health "The bot
// is up" post now reports the PREVIOUS run's uptime, measured from the
// data/boot-state.json stamps ({ startedAt, lastSeenAt }) the old run
// left behind — its own uptime at post time was always 0m/1m and said
// nothing. lastSeenAt rides the gateway heartbeat, so a crashed run
// still leaves an honest end stamp.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const health = require('../src/bot-health');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const NOW = Date.parse('2026-12-16T12:00:00Z');
const H = 60 * 60 * 1000;
const M = 60 * 1000;

test('previous run: a normal long run measures start to last heartbeat', () => {
  const state = { startedAt: NOW - 15 * H, lastSeenAt: NOW - 15 * H + (14 * H + 22 * M) };
  assert.strictEqual(health.previousRunSeconds(state, NOW), 14 * 3600 + 22 * 60);
  assert.strictEqual(health.formatUptime(14 * 3600 + 22 * 60), '14h 22m');
});

test('previous run: a crashed run measures only up to its last heartbeat', () => {
  // Run came up, heartbeated for 7 minutes, then died without a clean
  // shutdown; the next boot an hour later must still read 7m, not 1h.
  const state = { startedAt: NOW - H, lastSeenAt: NOW - H + 7 * M };
  assert.strictEqual(health.previousRunSeconds(state, NOW), 7 * 60);
});

test('previous run: no prior state reads as no data', () => {
  assert.strictEqual(health.previousRunSeconds(null, NOW), null);
  assert.strictEqual(health.previousRunSeconds(undefined, NOW), null);
  assert.strictEqual(health.previousRunSeconds({}, NOW), null);
  assert.strictEqual(health.previousRunSeconds({ startedAt: NOW - H }, NOW), null);
  assert.strictEqual(health.previousRunSeconds({ startedAt: 'x', lastSeenAt: NOW }, NOW), null);
  assert.strictEqual(health.previousRunSeconds('junk', NOW), null);
});

test('previous run: skewed stamps read as no data, never a bogus figure', () => {
  assert.strictEqual(health.previousRunSeconds({ startedAt: NOW - H, lastSeenAt: NOW - 2 * H }, NOW), null, 'lastSeen before start');
  assert.strictEqual(health.previousRunSeconds({ startedAt: NOW + H, lastSeenAt: NOW + 2 * H }, NOW), null, 'stamps from a future clock');
  assert.strictEqual(health.previousRunSeconds({ startedAt: NOW - 2 * H, lastSeenAt: NOW + H }, NOW), null, 'lastSeen ahead of now');
});

test('session: begin measures the stored run, then starts fresh stamps', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'boot-state-')), 'boot-state.json');
  fs.writeFileSync(file, JSON.stringify({ startedAt: NOW - H, lastSeenAt: NOW - M }));
  health._resetBootSessionForTest(file);
  assert.strictEqual(health.beginBootSession(NOW), 59 * 60, 'prior run measured before overwrite');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { startedAt: NOW, lastSeenAt: NOW }, 'new session stamps written');
  health.touchBootSession(NOW + 30 * 1000);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { startedAt: NOW, lastSeenAt: NOW + 30 * 1000 }, 'heartbeat advances lastSeenAt only');
  assert.strictEqual(health.beginBootSession(NOW + H), 59 * 60, 'a second begin in the same process is a no-op');
  health._resetBootSessionForTest(null);
});

test('session: first-ever boot has no previous run but still starts stamps', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'boot-state-')), 'boot-state.json');
  health._resetBootSessionForTest(file);
  assert.strictEqual(health.beginBootSession(NOW), null);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { startedAt: NOW, lastSeenAt: NOW });
  health._resetBootSessionForTest(null);
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
