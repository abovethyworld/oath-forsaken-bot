// Regression tests for the watchdog fixes (session 2, classes 4/23):
// staleJobs skipped any job with no lastOk, so a job failing since
// its first deploy was never flagged; and the watchdog's period map
// still carried the retired countdown job. A failed bump-panel edit
// was likewise recorded as rendered. Run with:
// node test/watchdog-fixes-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const jobs = require('../src/jobs');

let passed = 0; let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`FAIL - ${name}: ${e.message}`); }
}

const H = 3600 * 1000;
const NOW = Date.parse('2026-12-18T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const PERIODS = { hourly: H, daily: 24 * H };

test('a job failing since deploy (no lastOk) goes stale off its failure streak', () => {
  const status = { hourly: { firstFail: iso(NOW - 3 * H), lastFail: iso(NOW - 5 * 60000), fails: 12 } };
  assert.deepStrictEqual(jobs.staleJobs(status, PERIODS, NOW), ['hourly']);
});

test('a never-succeeded job inside its grace window is not stale yet', () => {
  const status = { hourly: { firstFail: iso(NOW - 30 * 60000), lastFail: iso(NOW - 60000), fails: 2 } };
  assert.deepStrictEqual(jobs.staleJobs(status, PERIODS, NOW), []);
});

test('a job with no record at all is not stale (not yet run since boot)', () => {
  assert.deepStrictEqual(jobs.staleJobs({}, PERIODS, NOW), []);
  assert.deepStrictEqual(jobs.staleJobs({ hourly: {} }, PERIODS, NOW), []);
});

test('the classic path still works: old lastOk is stale, fresh lastOk is not', () => {
  assert.deepStrictEqual(jobs.staleJobs({ hourly: { lastOk: iso(NOW - 3 * H) } }, PERIODS, NOW), ['hourly']);
  assert.deepStrictEqual(jobs.staleJobs({ hourly: { lastOk: iso(NOW - 30 * 60000) } }, PERIODS, NOW), []);
});

test('a success after failures clears the streak (record shape the watchdog reads)', () => {
  const status = { hourly: { lastOk: iso(NOW - 60000), firstFail: null, fails: 0, lastFail: iso(NOW - 3 * H) } };
  assert.deepStrictEqual(jobs.staleJobs(status, PERIODS, NOW), []);
});

test('the watchdog period map names no retired job', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  const block = src.slice(src.indexOf('const PERIODS'), src.indexOf('const watchdog'));
  assert.ok(!block.includes('countdown'), 'the retired countdown job is out of the watchdog map');
});

test('a failed bump panel edit is not stamped as rendered', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'bump-tool.js'), 'utf8');
  assert.ok(src.includes('if (!edited) return;'), 'the rendered stamp is gated on a confirmed edit');
  assert.ok(!src.includes("refreshPublicPanel(client, loadState()).catch(() => {})"), 'the job path no longer swallows the refresh');
});

console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
