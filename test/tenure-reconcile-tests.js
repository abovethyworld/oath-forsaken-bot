// Tenure reconcile tests (Dec 22, 2026): the ledger starved every clock
// but the owner's because reconcileAll tested membership with the
// verified-only RSN check while production link records carry no
// verified RSNs (1 of 53 did). Tenure membership is the linked-RSN
// check: links are made by the bot at approval or by staff, and a name
// on the WOM group list is the clan chat roster (the owner, Dec 22, 2026:
// tenure goes off the moment they become members; left WOM = not in
// the CC). A new clock starts at the member's recorded membership date.
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

// Keep every write away from data/: stub the store before tenure loads.
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
let membershipRecords = {};
require.cache[storePath].exports = {
  ...realStore,
  atomicWrite: () => {},
  setHealthClient: () => {},
  getMembership: () => membershipRecords,
};

// Production-shaped links: rsns + active, no verified array.
const membership = require('../src/membership');
const membershipPath = require.resolve('../src/membership');
let linksRead = {};
require.cache[membershipPath].exports = { ...membership, loadLinks: () => linksRead };

const tenure = require('../src/ranks/tenure');

const T0 = Date.parse('2026-11-23T05:51:08.875Z');
const DAY = 86400000;

test('linked-RSN check matches production-shaped links; verified-only does not', () => {
  const links = { '1001': { rsns: ['Sim Alpha', 'Sim Beta'], active: 'Sim Alpha' } };
  assert.strictEqual(membership.computeLinkedMemberIds(links, ['Sim Alpha', 'Sim Beta']).has('1001'), true);
  assert.strictEqual(membership.computeLinkedMemberIds(links, ['Sim Beta']).has('1001'), true, 'still a member while any linked RSN is in the group');
  assert.strictEqual(membership.computeLinkedMemberIds(links, ['sim_alpha']).has('1001'), true, 'loose name match');
  assert.strictEqual(membership.computeLinkedMemberIds(links, []).has('1001'), false);
  assert.strictEqual(membership.computeLinkedMemberIds(links, ['Someone Else']).has('1001'), false);
  assert.strictEqual(membership.computeMemberIds(links, ['Sim Alpha']).has('1001'), false, 'verified-only check stays verified-only');
});

test('reconcile: an in-group member with production-shaped links keeps their clock (the Nov 24 case)', () => {
  linksRead = { '2001': { rsns: ['Kyle Alt'], active: 'Kyle Alt' } };
  membershipRecords = {};
  tenure.startStretch('2001', T0);
  const changed = tenure.reconcileAll(['Kyle Alt'], T0 + DAY);
  assert.strictEqual(changed, 0, 'no stretch move for a member still in the group');
  assert.ok(tenure.getRecord('2001').stretchStart, 'clock still running');
  assert.strictEqual(tenure.accruedMs(tenure.getRecord('2001'), T0 + 2 * DAY), 2 * DAY);
});

test('reconcile: a member off the group list has their clock stopped (left WOM = not in the CC)', () => {
  linksRead = { '2002': { rsns: ['Gone Guy'], active: 'Gone Guy' } };
  tenure.startStretch('2002', T0);
  tenure.reconcileAll(['Someone Else'], T0 + DAY);
  const rec = tenure.getRecord('2002');
  assert.strictEqual(rec.stretchStart, null, 'clock stopped');
  assert.strictEqual(rec.bankedMs, DAY, 'time banked, not lost');
});

test('reconcile: a new member clock starts at their membership date, not the refresh date', () => {
  linksRead = { '2003': { rsns: ['New Member'], active: 'New Member' } };
  membershipRecords = { '2003': { standing: 'member', at: T0, via: 'approval' } };
  tenure.reconcileAll(['New Member'], T0 + 10 * DAY);
  const rec = tenure.getRecord('2003');
  assert.ok(rec && rec.stretchStart, 'record created with a running clock');
  assert.strictEqual(Date.parse(rec.stretchStart), T0, 'clock starts the moment they became a member');
  membershipRecords = {};
});

(async () => { for (const f of queue) await f(); console.log(`Results: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
