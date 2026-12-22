// Tests for the standing-swap propagation (Dec 11, 2026):
// src/cc-checklist.js closeGrantEntriesForUser /
// closeRemoveEntriesForUser, and src/leavers/standing-reconcile.js
// reconcileStandingSwap - a Set standing swap closes the checklist
// work and WOM cases the new standing makes stale, in the same
// action. Run with: node test/standing-reconcile-tests.js
// Stubs only: in-memory store, fake thread/guild, stubbed sibling
// modules for the orchestrator. No Discord, no data/ writes.
const assert = require('node:assert');

// =====================================================================
// Part A: the real cc-checklist close-outs, on a stubbed store.
// =====================================================================
let disk = { entries: [], messageId: null, page: 0 };
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: () => JSON.parse(JSON.stringify(disk)),
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) disk = JSON.parse(JSON.stringify(d)); },
  setHealthClient: () => {},
};

const posted = new Map();
const thread = {
  send: async () => {
    const id = `m${posted.size + 1}`;
    const msg = { id, edit: async () => {}, delete: async () => {} };
    posted.set(id, msg);
    return msg;
  },
  messages: { fetch: async (id) => posted.get(id) || { edit: async () => {} } },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };

const cc = require('../src/cc-checklist');
const guildA = { client: {} };

function seed() {
  disk = {
    entries: [
      { userId: 'u1', oldRank: 'None', newRank: 'Initiate', at: 1 },
      { userId: 'u1', oldRank: 'Initiate', newRank: 'Remove', at: 2 },
      { rsn: 'Some Name', rsnKey: 'some name', oldRank: 'None', newRank: 'Zealot', at: 3 },
      { userId: 'u2', oldRank: 'None', newRank: 'Initiate', at: 4 },
    ],
    messageId: null,
    page: 0,
  };
}

async function partA() {
  // Grant close: u1's grant + the RSN-keyed grant go; the Remove
  // entry (the remaining work) and the other member's entry stay.
  seed();
  const closed = await cc.closeGrantEntriesForUser(guildA, 'u1', ['Some Name']);
  assert.strictEqual(closed.length, 2, 'grant close returns the two grant entries');
  assert.ok(closed.every((e) => e.newRank !== 'Remove'), 'grant close never closes a Remove entry');
  let left = cc.load().entries;
  assert.strictEqual(left.length, 2, 'two entries remain');
  assert.ok(left.some((e) => e.userId === 'u1' && e.newRank === 'Remove'), 'the Remove entry stays');
  assert.ok(left.some((e) => e.userId === 'u2'), "the other member's entry stays");

  // Remove close: only the Remove entry goes.
  const closedR = await cc.closeRemoveEntriesForUser(guildA, 'u1', []);
  assert.strictEqual(closedR.length, 1, 'remove close returns the one Remove entry');
  assert.strictEqual(closedR[0].newRank, 'Remove');
  left = cc.load().entries;
  assert.strictEqual(left.length, 1, 'only the other member remains');
  assert.strictEqual(left[0].userId, 'u2');

  // The shared body still backs removeEntriesForUser (count, all
  // of a member's entries) exactly as the leaver cleanup expects.
  seed();
  const n = await cc.removeEntriesForUser(guildA, 'u1', ['Some Name']);
  assert.strictEqual(n, 3, 'removeEntriesForUser closes all three of u1\'s entries');
  assert.strictEqual(cc.load().entries.length, 1, 'only u2 remains after the full close');

  // Nothing open for the member: both closes are quiet no-ops.
  assert.deepStrictEqual(await cc.closeGrantEntriesForUser(guildA, 'u1', []), []);
  assert.deepStrictEqual(await cc.closeRemoveEntriesForUser(guildA, 'u1', []), []);
  console.log('part A (cc-checklist close-outs): ok');
}

// =====================================================================
// Part B: the orchestrator, on stubbed sibling modules.
// =====================================================================
const calls = [];
let ccBehavior = {};
function ccFake() {
  return {
    closeGrantEntriesForUser: async () => {
      calls.push('closeGrants');
      if (ccBehavior.grantThrows) throw new Error('boom');
      return ccBehavior.grants || [];
    },
    closeRemoveEntriesForUser: async () => {
      calls.push('closeRemoves');
      return ccBehavior.removes || [];
    },
    load: () => ({ entries: ccBehavior.openEntries || [] }),
    addEntry: async (g, id, oldRank, newRank) => { calls.push(`addEntry:${oldRank}->${newRank}`); },
  };
}
let heldRank = null;
const siblingStubs = {
  '../src/cc-checklist': () => ccFake(),
  '../src/leavers/leaver-cleanup': () => ({
    rsnsOf: () => ['Some Name'],
    heldRankName: () => heldRank,
  }),
  '../src/wom-sync/wom-sync-alerts': () => ({
    refreshPanel: async () => { calls.push('refreshPanel'); return true; },
    clearApplicantNameCase: async () => { calls.push('clearApplicant'); return true; },
  }),
  '../src/competitions/champions': () => ({
    clearFiledGuardsForRemoved: (removed) => { calls.push(`championsClear:${removed.length}`); },
  }),
};
for (const [rel, make] of Object.entries(siblingStubs)) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: make() };
}
delete require.cache[require.resolve('../src/leavers/standing-reconcile')];
const reconcile = require('../src/leavers/standing-reconcile');
const guildB = { members: { fetch: async (id) => ({ id }) } };
const clientB = { user: { id: 'bot' } };

async function partB() {
  // 1. Member -> guest, still ranked, grants open, no Remove open:
  // grants close, guards clear, one Remove entry is filed.
  calls.length = 0; heldRank = 'Initiate';
  ccBehavior = { grants: [{ newRank: 'Zealot' }, { newRank: 'Initiate' }], openEntries: [] };
  let s = await reconcile.reconcileStandingSwap(clientB, guildB, 'u1', 'guest');
  assert.strictEqual(s.closedGrants, 2);
  assert.strictEqual(s.filedRemove, true, 'a ranked non-member gets a Remove entry');
  assert.ok(calls.includes('championsClear:2'), 'swept title guards cleared');
  assert.ok(calls.includes('addEntry:Initiate->Remove'), 'Remove filed from the held rank');
  assert.ok(calls.includes('refreshPanel'), 'WOM panel recomputed');
  assert.ok(!calls.includes('clearApplicant'), 'no applicant clear on an away swap');
  assert.ok(reconcile.summaryLine(s).includes('Remove CC rank'), 'summary names the filing');

  // 2. Member -> friend, no rank held: grants close, nothing filed.
  calls.length = 0; heldRank = null;
  ccBehavior = { grants: [{ newRank: 'Initiate' }], openEntries: [] };
  s = await reconcile.reconcileStandingSwap(clientB, guildB, 'u1', 'friend');
  assert.strictEqual(s.closedGrants, 1);
  assert.strictEqual(s.filedRemove, false, 'no rank, no Remove entry');
  assert.ok(!calls.some((c) => c.startsWith('addEntry')), 'nothing filed');
  assert.ok(calls.includes('refreshPanel'));

  // 3. Member -> guest with a Remove entry already open: no dup.
  calls.length = 0; heldRank = 'Zealot';
  ccBehavior = { grants: [], openEntries: [{ userId: 'u1', newRank: 'Remove' }] };
  s = await reconcile.reconcileStandingSwap(clientB, guildB, 'u1', 'guest');
  assert.strictEqual(s.filedRemove, false, 'an open Remove entry is never duplicated');
  assert.ok(!calls.some((c) => c.startsWith('addEntry')));

  // 4. Guest -> member: the stale Remove entry closes, the
  // applicant case clears, grants are NOT touched (no resurrection
  // machinery runs the other way), panel recomputes.
  calls.length = 0; heldRank = 'Initiate';
  ccBehavior = { removes: [{ newRank: 'Remove' }] };
  s = await reconcile.reconcileStandingSwap(clientB, guildB, 'u1', 'member');
  assert.strictEqual(s.closedRemoves, 1);
  assert.strictEqual(s.applicantCleared, true);
  assert.ok(!calls.includes('closeGrants'), 'grant close never runs on a swap to member');
  assert.ok(calls.includes('refreshPanel'));

  // 5. A failing leg never blocks the rest, and never throws.
  calls.length = 0; heldRank = null;
  ccBehavior = { grantThrows: true, openEntries: [] };
  s = await reconcile.reconcileStandingSwap(clientB, guildB, 'u1', 'guest');
  assert.strictEqual(s.closedGrants, 0, 'the failed close reports zero');
  assert.ok(calls.includes('refreshPanel'), 'the WOM recompute still ran');

  // 6. Summary line is empty when nothing happened.
  assert.strictEqual(reconcile.summaryLine({ closedGrants: 0, closedRemoves: 0, filedRemove: false, applicantCleared: false }), '');
  console.log('part B (standing reconcile): ok');
}

(async () => {
  await partA();
  await partB();
  console.log('standing-reconcile-tests: all ok');
})().catch((e) => { console.error(e); process.exit(1); });
