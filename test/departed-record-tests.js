// Tests for the real departed registry module (Dec 15, 2026, deep
// review B7 + B15):
// - A second recording must not flip a 'panel' departure to
//   'leave': a rejoin clears leave entries, so the flip would clear
//   the entry while the panel-removal case is still open.
// - A corrupt registry file is quarantined aside (and alerted)
//   through loadJsonSafe, never silently read as empty and then
//   saved over - the old raw read wiped the whole registry on the
//   next recordDeparture.
// Run with: node test/departed-record-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const dep = require('../src/leavers/departed');
const FILE = dep.DEPARTED_FILE;

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const readRaw = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const asides = () => fs.readdirSync(path.dirname(FILE)).filter((f) => f.startsWith('departed.json.corrupt-'));

test('a panel departure stays panel when a server leave re-records the person', () => {
  dep.clearDeparture('u-b15');
  dep.recordDeparture('u-b15', 'Panel Person', ['PanelRsn'], 'panel', {});
  dep.recordDeparture('u-b15', 'Panel Person', ['PanelRsn'], 'leave', {});
  const raw = readRaw();
  assert.strictEqual(raw['u-b15'].via, 'panel', 'via stays panel');
  dep.clearDeparture('u-b15');
});

test('a leave departure recorded twice stays leave, and womIds merge', () => {
  dep.clearDeparture('u-b15b');
  dep.recordDeparture('u-b15b', 'Leaver', ['LeaveRsn'], 'leave', { leaversn: 42 });
  dep.recordDeparture('u-b15b', 'Leaver', ['LeaveRsn'], 'leave', {});
  const raw = readRaw();
  assert.strictEqual(raw['u-b15b'].via, 'leave');
  assert.strictEqual(raw['u-b15b'].womIds.leaversn, 42, 'earlier ids survive the second record');
  dep.clearDeparture('u-b15b');
});

test('a corrupt registry is quarantined, not silently wiped', () => {
  dep.recordDeparture('u-b7', 'Keeper', ['KeepRsn'], 'leave', {});
  assert.ok(readRaw()['u-b7'], 'seed entry written');
  const before = asides().length;
  fs.writeFileSync(FILE, '{ this is not json');
  const loaded = dep.loadDeparted();
  assert.deepStrictEqual(loaded, {}, 'corrupt file reads as empty through the safe loader');
  assert.strictEqual(asides().length, before + 1, 'the bad file was moved aside, not overwritten');
  // The next save starts from the quarantined state, with the bad
  // bytes preserved in the aside for recovery.
  dep.recordDeparture('u-b7b', 'Fresh', ['FreshRsn'], 'leave', {});
  const raw = readRaw();
  assert.ok(raw['u-b7b'], 'new entry saved after quarantine');
  dep.clearDeparture('u-b7b');
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
