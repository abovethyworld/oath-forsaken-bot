// Staff bundle tests (Dec 26, 2026): Doorman and CC Updater ride
// with the bot's one staff list. A staff landing grants both; a
// hand removal while staff is recorded as the person's choice and
// never re-granted; the last staff role leaving removes both and
// clears the record; a return to staff grants both fresh.
// Run with: node test/staff-bundle-tests.js
const assert = require('node:assert');
const { Collection } = require('discord.js');

const config = require('../src/config');
const realStore = require('../src/store');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
function stubModule(rel, exports) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

const STAFF = config.roles.staff[3]; // Inquisitor
const DOORMAN = config.tickets.applyPingRoleId;
const CC_UPDATER = config.ccChecklist.ccUpdaterRoleId;
const NAMES = { [STAFF]: 'Inquisitor', [DOORMAN]: 'Doorman', [CC_UPDATER]: 'CC Updater' };

let savedState = null;
let stateWrites = 0;
const alerts = [];
stubModule('../src/store', {
  ...realStore,
  loadJsonPlain: () => (savedState ? JSON.parse(JSON.stringify(savedState)) : null),
  atomicWrite: (file, data) => { stateWrites++; savedState = JSON.parse(JSON.stringify(data)); },
});
stubModule('../src/bot-health', {
  alertHealth: async (client, key, text) => { alerts.push({ key, text }); return true; },
});

const bundle = require('../src/staff/staff-bundle');

function mkMember(id, roleIds, failOn = {}) {
  const cache = new Collection(roleIds.map((r) => [r, { id: r, name: NAMES[r] || r }]));
  const calls = { add: [], remove: [] };
  return {
    id,
    user: { id, bot: false, tag: `user-${id}` },
    calls,
    roles: {
      cache,
      add: async (rid) => {
        calls.add.push(rid);
        if (failOn[rid]) throw new Error(`add failed for ${rid}`);
        cache.set(rid, { id: rid, name: NAMES[rid] || rid });
      },
      remove: async (rid) => {
        calls.remove.push(rid);
        if (failOn[rid]) throw new Error(`remove failed for ${rid}`);
        cache.delete(rid);
      },
    },
  };
}
const client = { user: { id: 'bot' } };
function reset(state = null) {
  savedState = state ? JSON.parse(JSON.stringify(state)) : null;
  stateWrites = 0;
  alerts.length = 0;
}
const recordWith = (userId, removedRoles) => ({ version: 1, members: { [userId]: { removedRoles, updatedAt: 1 } } });

test('a staff landing grants Doorman and CC Updater in the same pass', async () => {
  reset();
  const before = mkMember('u-new', []);
  const after = mkMember('u-new', [STAFF]);
  const s = await bundle.reconcileStaffBundle(client, after, { oldMember: before });
  assert.deepStrictEqual([...s.granted].sort(), ['ccUpdater', 'doorman']);
  assert.ok(after.roles.cache.has(DOORMAN) && after.roles.cache.has(CC_UPDATER));
  assert.strictEqual(bundle.getChoiceRecord('u-new'), null, 'no choice record for a clean grant');
});

test('a hand removal while staff is recorded and never re-granted', async () => {
  reset();
  const before = mkMember('u-staff', [STAFF, DOORMAN, CC_UPDATER]);
  const after = mkMember('u-staff', [STAFF, CC_UPDATER]);
  const seen = bundle.observeStaffBundleChange(before, after, { now: 1234 });
  assert.deepStrictEqual(seen.recorded, ['doorman']);
  const record = bundle.getChoiceRecord('u-staff');
  assert.ok(record && record.removedRoles.doorman, 'the removal stands on the record');
  assert.strictEqual(record.removedRoles.doorman.at, 1234);
  // A later pass for the same person must not put Doorman back.
  const current = mkMember('u-staff', [STAFF, CC_UPDATER]);
  const s = await bundle.reconcileStaffBundle(client, current, { oldMember: before });
  assert.deepStrictEqual(s.declined, ['doorman']);
  assert.ok(!current.calls.add.includes(DOORMAN), 'Doorman was not re-granted');
  assert.ok(!current.roles.cache.has(DOORMAN));
});

test('the last staff role leaving removes both bundle roles and clears the record', async () => {
  reset(recordWith('u-leaving', { ccUpdater: { roleId: CC_UPDATER, at: 5 } }));
  const before = mkMember('u-leaving', [STAFF, DOORMAN, CC_UPDATER]);
  const after = mkMember('u-leaving', [DOORMAN, CC_UPDATER]);
  const s = await bundle.reconcileStaffBundle(client, after, { oldMember: before });
  assert.deepStrictEqual([...s.removed].sort(), ['ccUpdater', 'doorman']);
  assert.ok(!after.roles.cache.has(DOORMAN) && !after.roles.cache.has(CC_UPDATER));
  assert.strictEqual(s.clearedRecord, true);
  assert.strictEqual(bundle.getChoiceRecord('u-leaving'), null, 'the choice record cleared with the staff role');
});

test('a return to staff grants both roles fresh, even one turned down before', async () => {
  reset(recordWith('u-return', { doorman: { roleId: DOORMAN, at: 5 } }));
  const before = mkMember('u-return', []);
  const after = mkMember('u-return', [STAFF]);
  const s = await bundle.reconcileStaffBundle(client, after, { oldMember: before });
  assert.deepStrictEqual([...s.granted].sort(), ['ccUpdater', 'doorman']);
  assert.ok(after.roles.cache.has(DOORMAN), 'the turned-down role granted fresh on return');
  assert.strictEqual(bundle.getChoiceRecord('u-return'), null, 'the old record is gone');
});

test('a staff holder already carrying both roles is left exactly as they stand', async () => {
  reset();
  const before = mkMember('u-set', [STAFF, DOORMAN, CC_UPDATER]);
  const after = mkMember('u-set', [STAFF, DOORMAN, CC_UPDATER]);
  const s = await bundle.reconcileStaffBundle(client, after, { oldMember: before });
  assert.deepStrictEqual(s.granted, []);
  assert.deepStrictEqual(s.removed, []);
  assert.strictEqual(after.calls.add.length, 0, 'no grants attempted');
  assert.strictEqual(after.calls.remove.length, 0, 'no removals attempted');
  assert.strictEqual(stateWrites, 0, 'no record written');
  assert.strictEqual(bundle.getChoiceRecord('u-set'), null, 'no choice record created');
});

test('a failed grant reports to Bot Health and records nothing', async () => {
  reset();
  const before = mkMember('u-fail', []);
  const after = mkMember('u-fail', [STAFF], { [DOORMAN]: true });
  const s = await bundle.reconcileStaffBundle(client, after, { oldMember: before });
  assert.deepStrictEqual(s.granted, ['ccUpdater'], 'the other grant still landed');
  assert.strictEqual(s.failures.length, 1);
  assert.strictEqual(s.failures[0].roleKey, 'doorman');
  assert.strictEqual(alerts.length, 1, 'one Bot Health alert');
  assert.ok(alerts[0].key.includes('staff-bundle:u-fail:doorman:grant'));
  assert.strictEqual(bundle.getChoiceRecord('u-fail'), null, 'a failure is never recorded as a choice');
});

test('a hand return of a removed role clears that choice', async () => {
  reset(recordWith('u-back', { doorman: { roleId: DOORMAN, at: 5 } }));
  const before = mkMember('u-back', [STAFF, CC_UPDATER]);
  const after = mkMember('u-back', [STAFF, DOORMAN, CC_UPDATER]);
  const seen = bundle.observeStaffBundleChange(before, after, { now: 2000 });
  assert.deepStrictEqual(seen.restored, ['doorman']);
  assert.strictEqual(bundle.getChoiceRecord('u-back'), null, 'the record cleared when the role came back by hand');
});

test('the observer records nothing when the staff role is already gone', async () => {
  reset();
  const before = mkMember('u-gone', [STAFF, DOORMAN, CC_UPDATER]);
  const after = mkMember('u-gone', [CC_UPDATER]);
  const seen = bundle.observeStaffBundleChange(before, after);
  assert.deepStrictEqual(seen.recorded, [], 'exit removals are the bundle own work, not a choice');
  assert.strictEqual(bundle.getChoiceRecord('u-gone'), null);
});

(async () => { for (const f of queue) await f(); console.log(`Results: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
