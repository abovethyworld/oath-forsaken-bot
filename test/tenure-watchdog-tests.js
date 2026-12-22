// Tenure watchdog tests (Dec 22, 2026): after a WOM refresh, a
// standing member who is in the group but holds no running tenure
// clock queues a Bot Health alert - the Nov 24, 2026 starvation must
// never again pass silently. The firing case is a reconcile that
// failed to run (its throw is caught by the refresh, the clocks stay
// stopped, the watchdog reports). A running clock queues nothing.
// Run with: node test/tenure-watchdog-tests.js
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
function stubModule(rel, exports) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

const realStore = require('../src/store');
realStore._pendingHealthAlerts.length = 0;
stubModule('../src/store', {
  ...realStore,
  atomicWrite: () => {},
  setHealthClient: () => {},
  flushHealthAlerts: () => {},
  getMembership: () => ({ u1: { standing: 'member', at: 1, via: 'test' } }),
});
const realMembership = require('../src/membership');
stubModule('../src/membership', {
  ...realMembership,
  loadLinks: () => ({ u1: { rsns: ['In Name'], active: 'In Name' } }),
});
stubModule('../src/cards/wom', {
  getGroupMembers: async () => ['In Name'],
  getGroupMemberships: async () => [{ name: 'In Name', createdAt: '2026-11-07T00:00:00Z', clientSyncJoinedAt: null }],
});
let recordFixture = { bankedMs: 5, stretchStart: null, stretches: [] };
stubModule('../src/ranks/tenure', {
  isSeeded: () => true,
  seedFromMemberships: () => 0,
  reconcileAll: () => { throw new Error('reconcile unavailable'); },
  getRecord: () => recordFixture,
});

const friends = require('../src/website/friends');
const watchdogAlerts = () => realStore._pendingHealthAlerts.filter((a) => a.key === 'tenure-watchdog');

test('a stalled clock after a failed reconcile queues one watchdog alert', async () => {
  await friends.syncWomGroup();
  assert.strictEqual(watchdogAlerts().length, 1, 'one alert queued');
  assert.ok(watchdogAlerts()[0].text.includes('<@u1>'), 'names the stalled member');
  assert.ok(watchdogAlerts()[0].text.includes('no running tenure clock'));
});

test('the same stalled set does not queue a second alert', async () => {
  await friends.syncWomGroup();
  assert.strictEqual(watchdogAlerts().length, 1, 'still one alert');
});

test('a running clock queues nothing', async () => {
  recordFixture = { bankedMs: 0, stretchStart: '2026-11-07T00:00:00.000Z', stretches: [] };
  await friends.syncWomGroup();
  assert.strictEqual(watchdogAlerts().length, 1, 'no new alert once the clock runs');
});

(async () => { for (const f of queue) await f(); console.log(`Results: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
