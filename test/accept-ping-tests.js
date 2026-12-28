// Regression tests for the decision log ping (owner order,
// Dec 28, 2026): a decision log post pings no role, on any decision.
// Member approvals (iron and main) used to lead with the Inquisitor
// role from config.tickets.acceptPingRoleId under the owner's
// Dec 17, 2026 ruling; the owner reversed that ruling after his own
// approval pinged the role in Joins-And-Leaves, and the ping, the
// config key, and its reader came out together. Guest approvals and
// denials never pinged a role.
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const config = require('../src/config');
const recruit = require('../src/applications/recruit');

const USER = '424242424242424242';

test('the acceptance ping config key and its reader are gone', () => {
  assert.ok(!('acceptPingRoleId' in (config.tickets || {})), 'tickets.acceptPingRoleId removed from config');
  assert.strictEqual(recruit.acceptPingRoleId, undefined, 'recruit no longer exports a ping reader');
});

test('a member approval (iron) pings no role', () => {
  const p = recruit.decisionLogPayload({ decision: 'approve', type: 'iron', label: 'Ironman', userId: USER, decidedByTag: 'staffer' });
  assert.ok(!p.content.includes('<@&'), `no role mention: ${p.content}`);
  assert.deepStrictEqual(p.allowedMentions, { users: [USER] });
  assert.ok(p.content.includes(`<@${USER}>`), 'the new member is still named in the post');
  assert.strictEqual(p.content, `Application **approved** (Ironman): <@${USER}> by staffer`, 'the post line itself is unchanged');
});

test('a member approval (main) pings no role either', () => {
  const p = recruit.decisionLogPayload({ decision: 'approve', type: 'main', label: 'Main', userId: USER, decidedByTag: 'staffer' });
  assert.ok(!p.content.includes('<@&'), `no role mention: ${p.content}`);
  assert.deepStrictEqual(p.allowedMentions, { users: [USER] });
});

test('a guest approval pings no role', () => {
  const p = recruit.decisionLogPayload({ decision: 'approve', type: 'guest', label: 'Guest', userId: USER, decidedByTag: 'staffer' });
  assert.ok(!p.content.includes('<@&'), `no role mention: ${p.content}`);
  assert.deepStrictEqual(p.allowedMentions, { users: [USER] });
});

test('a denial pings no role, even for a member application', () => {
  const p = recruit.decisionLogPayload({ decision: 'deny', type: 'iron', label: 'Ironman', userId: USER, decidedByTag: 'staffer' });
  assert.ok(!p.content.includes('<@&'), `no role mention: ${p.content}`);
  assert.deepStrictEqual(p.allowedMentions, { users: [USER] });
});

test('a test account approval pings nobody at all (Dec 26, 2026)', () => {
  const CANARY = '200000000000000099';
  const saved = process.env.AUDIT_CANARY_USER_ID;
  process.env.AUDIT_CANARY_USER_ID = CANARY;
  try {
    const p = recruit.decisionLogPayload({ decision: 'approve', type: 'iron', label: 'Ironman', userId: CANARY, decidedByTag: 'staffer' });
    assert.ok(!p.content.includes('<@&'), `no role mention stands: ${p.content}`);
    assert.deepStrictEqual(p.allowedMentions, { parse: [] }, 'the decision post mentions nobody');
    assert.ok(p.content.includes(`<@${CANARY}>`), 'the account is still named in the post');
  } finally {
    if (saved === undefined) delete process.env.AUDIT_CANARY_USER_ID; else process.env.AUDIT_CANARY_USER_ID = saved;
  }
});

(async () => {
  for (const f of queue) await f();
  console.log(`\naccept-ping: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
