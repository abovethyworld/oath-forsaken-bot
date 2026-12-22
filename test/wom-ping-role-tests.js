// Regression tests for the WOM Sync ping target: case pings go to
// the owner role (Lord of Chaos). A config.womSync.pingRoleId
// override pointed them at Inquisitor on Dec 16, 2026; the owner
// removed it on Dec 17, 2026 ("don't ping them for wom sync"), so
// the fallback to the owner role is the live state - pin it.
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const config = require('../src/config');
const wom = require('../src/wom-sync/wom-sync-alerts');

const INQUISITOR_ID = '1558578613404696596';
const OWNER_ID = '1558578603359207555';

test('config carries no ping override for wom sync', () => {
  assert.ok(!config.womSync.pingRoleId, 'no womSync.pingRoleId is configured');
  assert.strictEqual(config.roles.owner, OWNER_ID, 'owner role unchanged - the ping target');
});

test('the module falls back to the owner role', () => {
  assert.strictEqual(wom.PING_ROLE_ID, OWNER_ID);
});

test('a case ping mentions the owner role and allows only that role', () => {
  const payload = wom.buildPingPayload({ text: 'someone: add SomeName to the group.' });
  assert.ok(payload.content.startsWith(`<@&${OWNER_ID}> `), `ping leads with the owner mention: ${payload.content}`);
  assert.deepStrictEqual(payload.allowedMentions, { roles: [OWNER_ID] });
  assert.ok(!payload.content.includes(INQUISITOR_ID), 'Inquisitor is not pinged for wom sync');
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nwom-ping-role: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
