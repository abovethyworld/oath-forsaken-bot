// Tests for the Reminders panel change refresh (Dec 23, 2026):
// a removal used to reach the panel only at the next hourly
// sweep. Now every membership write notifies the store's change
// listener, the armed panel answers with a debounced sweep, and
// the departure handler pokes the same door for the departure
// that writes no record. Run with: node test/reminder-refresh-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// bot-health is stubbed before anything loads it: the fake
// client's channel fetches all fail, and needChannel's
// missing-channel alert must stay a no-op in this process.
const bhPath = require.resolve('../src/bot-health');
require.cache[bhPath] = {
  id: bhPath, filename: bhPath, loaded: true,
  exports: { alertHealth: async () => true, setHealthClient: () => {} },
};

const store = require('../src/store');
const panel = require('../src/reminders/reminder-panel');

const STATE_FILE = path.join(__dirname, '..', 'data', 'reminder-panel.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

test('every membership write notifies the change listener after it lands', async () => {
  const calls = [];
  store.setMembershipChangeListener((g, u) => calls.push([g, u]));
  try {
    store.setMembershipStanding('g-refresh', 'u-one', 'guest', 'test');
    assert.deepStrictEqual(calls, [['g-refresh', 'u-one']], 'a standing write notifies');
    store.clearMembershipStanding('g-refresh', 'u-one');
    assert.strictEqual(calls.length, 2, 'a clear notifies');
    // The promotion rollback pair: a restore that lands notifies
    // too, so the panel never keeps the intermediate state.
    store.setMembershipStanding('g-refresh', 'u-two', 'guest', 'test');
    const snap = store.snapshotMembershipRecord('g-refresh', 'u-two');
    store.setMembershipStanding('g-refresh', 'u-two', 'member', 'test');
    const written = store.getMembership('g-refresh')['u-two'];
    const before = calls.length;
    assert.strictEqual(store.restoreMembershipRecord('g-refresh', 'u-two', snap, written), true);
    assert.strictEqual(calls.length, before + 1, 'a landed restore notifies');
  } finally {
    store.setMembershipChangeListener(null);
    store.clearMembershipStanding('g-refresh', 'u-one');
    store.clearMembershipStanding('g-refresh', 'u-two');
  }
});

test('an armed panel answers a membership write with a sweep', async () => {
  const client = {
    channels: {
      fetch: async () => { const e = new Error('Unknown Channel'); e.code = 10003; throw e; },
    },
    guilds: { cache: new Map() },
  };
  try { fs.unlinkSync(STATE_FILE); } catch { /* not there */ }
  panel.armPanelRefresh(client);
  // The fake client has no panel thread to find, so the sweep
  // takes its skip path - which still saves the panel state.
  // The state file appearing is the sweep having run.
  store.setMembershipStanding('g-refresh', 'u-poke', 'guest', 'test');
  await sleep(2500);
  assert.ok(fs.existsSync(STATE_FILE), 'a sweep ran after the write (state saved on the skip path)');
  store.clearMembershipStanding('g-refresh', 'u-poke');
  store.setMembershipChangeListener(null);
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
