// Tests for the bounty claim visibility fix (Dec 16, 2026, full
// audit finding 3): a proof thread used to add only the claimer and
// the owner, and the failsafe ping named only the owner - a claim
// could sit unseen while he was away. Now every staff-role holder
// is added at creation (the tickets/modmail ensure pass) and the
// Inquisitor role is pinged alongside the owner. The ensure pass
// itself is covered by test/tickets-thread-add-tests.js; this file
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

  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'bounty.js'), 'utf8');
  // Staff are added to the proof thread at creation.
  assert.ok(src.includes("require('../conversations/tickets').ensureStaffInTicketThread(interaction.guild, thread, interaction.user.id)"),
    'the claim flow runs the staff ensure pass');
  // The role is mentioned in the claim message and the proof-check ping.
  assert.ok(src.includes('`<@&${pingRoleId}>`') || src.includes('<@&${pingRoleId}>'),
    'the claim message mentions the role');
  assert.ok(src.includes('<@&${donePingRoleId}>'), 'the proof-check ping mentions the role');
  // Both pings carry the role in allowedMentions, or Discord would
  // render the mention without notifying anyone.
  assert.ok((src.match(/roles: .*pingRoleId/gi) || []).length >= 2, 'allowedMentions carries the role on both pings');

  console.log('bounty-claim-ping-tests: all passed');
}

main();
