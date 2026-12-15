// Tests for the per-command usage counters (Dec 15, 2026, deep
// review I1): record() accumulates per command with since/lastAt,
// snapshot() ranks most-used first. Writes land in the sandbox
// data/ under tools/run-suites.sh.
// Run with: node test/command-usage-tests.js
const assert = require('node:assert');
const fs = require('node:fs');

const usage = require('../src/command-usage');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

test('record accumulates and snapshot ranks by count', () => {
  if (fs.existsSync(usage.FILE)) fs.unlinkSync(usage.FILE);
  usage.record('profile');
  usage.record('profile');
  usage.record('kc');
  const snap = usage.snapshot();
  assert.strictEqual(snap[0].name, 'profile');
  assert.strictEqual(snap[0].count, 2);
  assert.strictEqual(snap[1].name, 'kc');
  assert.strictEqual(snap[1].count, 1);
  const raw = JSON.parse(fs.readFileSync(usage.FILE, 'utf8'));
  assert.ok(raw.commands.profile.since && raw.commands.profile.lastAt, 'since/lastAt recorded');
  usage.record('');
  usage.record(null);
  assert.strictEqual(usage.snapshot().length, 2, 'empty names are ignored');
  fs.unlinkSync(usage.FILE);
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
