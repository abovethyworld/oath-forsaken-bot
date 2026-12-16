// Regression tests for the January WOM Sync ping repoint (Dec 16,
// 2026): case pings resolve through config.womSync.pingRoleId
// (Inquisitor, while the owner is away) instead of always hitting
// Lord of Chaos. Removing the key falls back to the owner role -
// that fallback is the documented revert, so pin both halves.
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const config = require('../src/config');
const wom = require('../src/wom-sync-alerts');

const INQUISITOR_ID = '1558578613404696596';
const OWNER_ID = '1558578603359207555';

test('config carries the January ping target', () => {
  assert.strictEqual(config.womSync.pingRoleId, INQUISITOR_ID);
  assert.strictEqual(config.roles.owner, OWNER_ID, 'owner role unchanged - the revert target');
});

test('the module resolves the ping role from womSync.pingRoleId', () => {
  assert.strictEqual(wom.PING_ROLE_ID, INQUISITOR_ID);
});

test('a case ping mentions Inquisitor and allows only that role', () => {
  const payload = wom.buildPingPayload({ text: 'someone: add SomeName to the group.' });
  assert.ok(payload.content.startsWith(`<@&${INQUISITOR_ID}> `), `ping leads with the Inquisitor mention: ${payload.content}`);
  assert.deepStrictEqual(payload.allowedMentions, { roles: [INQUISITOR_ID] });
  assert.ok(!payload.content.includes(OWNER_ID), 'the owner is not pinged while the repoint stands');
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nwom-ping-role: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
