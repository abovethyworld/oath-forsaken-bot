// Tests for the bounty claim visibility wiring (Dec 16, 2026, full
// audit finding 3, carried onto the conversations engine Dec 26,
// 2026): a claim used to add only the claimer and the owner to its
// proof thread, and the failsafe ping named only the owner - a
// claim could sit unseen while he was away. On the old road every
// staff-role holder was added at creation and the Inquisitor role
// pinged alongside the owner. On the engine road the claim thread
// is a conversation thread, so the engine's own staff-ensure pass
// adds every staff holder at the open, and the claim ping (owner
// plus Inquisitor) rides as the conversation's opening ping
// instead of the engine's staff-role ping. The engine's ensure
// pass itself is covered by the conversations tests; this file
// pins the bounty-side wiring. Run with:
// node test/bounty-claim-ping-tests.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const bounty = require('../src/community/bounty');
const config = require('../src/config');

function main() {
  // The claim ping role comes from the bounty's own config key and
  // is the Inquisitor role.
  assert.strictEqual(bounty._internals.claimPingRoleId(), '1558578613404696596');
  assert.strictEqual(bounty._internals.claimPingRoleId(), config.bounty.claimPingRoleId,
    'the bounty claim ping role matches its own config key');

  // The claim ping payload names the owner and the role, and only
  // them, with both carried in allowedMentions (or Discord renders
  // the mentions without notifying anyone).
  process.env.FAILSAFE_PING_USER_ID = '100000000000000007';
  const ping = bounty._internals.claimPingPayload();
  assert.ok(ping, 'the claim ping payload builds');
  assert.ok(ping.content.includes('<@100000000000000007> New bounty claim.'), 'the claim ping names the owner');
  assert.ok(ping.content.includes('<@&1558578613404696596>'), 'the claim ping names the Inquisitor role');
  assert.deepStrictEqual(ping.allowedMentions.users, ['100000000000000007'], 'allowedMentions carries the owner');
  assert.deepStrictEqual(ping.allowedMentions.roles, ['1558578613404696596'], 'allowedMentions carries the role');

  // The test account's claim builds NO ping payload (owner
  // ruling, Dec 26, 2026, after a test claim pinged the owner and
  // the Inquisitor for real): the exclusion is the conversation
  // engine's one door. A real member's claim payload is unchanged,
  // and a caller that names no claimer gets the payload as before.
  const CANARY_ID = '200000000000000099';
  const savedCanary = process.env.AUDIT_CANARY_USER_ID;
  process.env.AUDIT_CANARY_USER_ID = CANARY_ID;
  try {
    assert.strictEqual(bounty._internals.claimPingPayload(CANARY_ID), null, 'a test-account claim builds no claim ping');
    const realPing = bounty._internals.claimPingPayload('200000000000000001');
    assert.ok(realPing && realPing.content.includes('New bounty claim.'), 'a real member claim still builds the claim ping');
    assert.ok(bounty._internals.claimPingPayload(), 'a claimer-less call still builds the payload');
  } finally {
    if (savedCanary === undefined) delete process.env.AUDIT_CANARY_USER_ID; else process.env.AUDIT_CANARY_USER_ID = savedCanary;
  }

  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'bounty.js'), 'utf8');
  // The claim opens on the conversations engine, and the claim
  // ping rides as the opening-ping override (so the engine's
  // staff-role opening ping never fires beside it).
  assert.ok(src.includes('conversations().openConversation('), 'the claim flow opens on the conversations engine');
  assert.ok(src.includes('openingPing: pingPayload ||'), 'the claim ping rides as the opening ping override');
  // A claim joining a standing conversation posts the same ping
  // itself.
  assert.ok(src.includes('if (!res.fresh && pingPayload)'), 'a joined claim posts the claim ping itself');
  // The proof-check ping still mentions the role, with
  // allowedMentions carrying it.
  assert.ok(src.includes('<@&${pingRoleId}>'), 'the proof-check ping mentions the role');
  assert.ok((src.match(/roles: .*pingRoleId/gi) || []).length >= 2, 'allowedMentions carries the role on the claim pings');

  // The engine's open runs its staff-ensure pass, so every staff
  // holder is in the claim thread from the start.
  const convSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations', 'conversations.js'), 'utf8');
  assert.ok(convSrc.includes('await ensureStaffInThread(guild, thread, user.id)'),
    'the engine open runs the staff ensure pass');

  console.log('bounty-claim-ping-tests: all passed');
}

main();
