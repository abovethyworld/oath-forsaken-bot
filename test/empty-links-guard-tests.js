// Regression tests for the B-12 empty-read guard (Dec 16, 2026):
// an RSN links read that comes back empty is a FAILED read, never a
// roster of zero. Before the guard, a corrupt/quarantined links file
// read as {} and the champions sweep treated every winner as
// unlinked (stripping every winner role), the title pushes filed
// against a phantom roster, and the tenure reconcile ended every
// open stretch at once. The sweeps must now skip untouched.
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const config = require('../src/config');

// Keep every write away from data/: stub the store's atomicWrite.
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = { ...realStore, atomicWrite: () => {}, setHealthClient: () => {} };

// Stub the WOM module before champions loads (it is only reached
// through syncChampions, but keep the load hermetic).
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = {
  id: womPath, filename: womPath, loaded: true,
  exports: { getGroupCompetitions: async () => [], getCompetition: async () => null },
};

// Membership stub with a switchable links read: the whole point is
// the same sweep code running against an empty vs a healthy read.
const membershipPath = require.resolve('../src/membership');
const realMembership = require('../src/membership');
let linksRead = {};
let memberIdsRead = new Set();
require.cache[membershipPath].exports = {
  ...realMembership,
  loadLinks: () => linksRead,
  computeMemberIds: () => memberIdsRead,
  computeOwnerMap: (links) => realMembership.computeOwnerMap(links || {}),
};

const champions = require('../src/competitions/champions');
const tenure = require('../src/ranks/tenure');

// ---- champions role sync (harness mirrors champions-tests.js) ----
const ROLE_ID = '900';
function mkMember(id, hasRole) {
  const roles = new Set(hasRole ? [ROLE_ID] : []);
  const calls = [];
  return {
    id, calls, permissions: { has: () => false },
    roles: {
      cache: { has: (r) => roles.has(r), some: (f) => [...roles].some((r) => f({ id: r })) },
      add: async (r) => { roles.add(r); calls.push('add'); },
      remove: async (r) => { roles.delete(r); calls.push('remove'); },
    },
  };
}
function setup(holders, ids) {
  const members = new Map(ids.map((id) => [id, mkMember(id, holders.includes(id))]));
  const guild = { id: 'g', roles: { cache: { get: (id) => (id === ROLE_ID ? { id, name: 'SOTW Winner' } : null) } } };
  const client = { guilds: { cache: { get: () => guild } } };
  const sent = [];
  const deps = {
    getMembers: async () => members,
    normName: (n) => String(n).toLowerCase(),
    getThread: async () => ({ send: async (m) => { sent.push(m); } }),
    save: () => {},
    now: Date.parse('2026-01-10T00:00:00Z'),
  };
  return { members, client, deps, sent, guild };
}
const entry = () => ({
  id: 1, title: 'Launch: SOTW', endsAt: '2026-01-02T00:00:00Z',
  winners: [{ rsn: 'Foo', gained: 9 }],
  perMetric: { a: [{ rsn: 'Foo', gained: 9 }] },
});
function withWinnerRoles(fn) {
  return async () => {
    const saved = config.winnerRoles;
    config.winnerRoles = [{ name: 'SOTW Winner', roleId: ROLE_ID }];
    try { await fn(); } finally { config.winnerRoles = saved; }
  };
}

test('empty links read: winner role sync strips and grants nothing', withWinnerRoles(async () => {
  linksRead = {};
  const { members, client, deps, sent } = setup(['3'], ['1', '3']);
  await champions.syncWinnerRoles(client, [entry()], deps);
  assert.deepStrictEqual(members.get('1').calls, [], 'no grant on a failed read');
  assert.deepStrictEqual(members.get('3').calls, [], 'no strip on a failed read');
  assert.strictEqual(sent.length, 0, 'no staff notice on a failed read');
}));

test('empty links read: title set and title off file nothing', withWinnerRoles(async () => {
  linksRead = {};
  const { client, deps } = setup([], ['1']);
  const filed = [];
  const d = { ...deps, addBatch: async (g, items) => { filed.push(...items); return items; } };
  assert.strictEqual(await champions.fileTitleSets(client, [entry()], d), false);
  assert.strictEqual(await champions.fileTitleOffs(client, [entry()], d), false);
  assert.strictEqual(filed.length, 0);
}));

test('healthy links read: the same sweep still strips a non-winner (control)', withWinnerRoles(async () => {
  linksRead = { 1: { rsn: 'Foo' } };
  const { members, client, deps } = setup(['3'], ['1', '3']);
  await champions.syncWinnerRoles(client, [entry()], deps);
  assert.deepStrictEqual(members.get('1').calls, ['add'], 'winner granted');
  assert.deepStrictEqual(members.get('3').calls, ['remove'], 'non-winner stripped');
}));

// ---- tenure reconcile ----
test('empty links read: tenure reconcile ends no stretch', () => {
  linksRead = {};
  memberIdsRead = new Set();
  const t0 = Date.parse('2026-01-01T00:00:00Z');
  tenure.startStretch('guard-user', t0);
  assert.ok(tenure.getRecord('guard-user').stretchStart, 'stretch open before the sweep');
  const changed = tenure.reconcileAll(['Foo'], t0 + 86400000);
  assert.strictEqual(changed, 0, 'guard reports no changes');
  assert.ok(tenure.getRecord('guard-user').stretchStart, 'stretch still open after the sweep');
});

test('healthy links read: tenure reconcile still runs (control)', () => {
  linksRead = { 'guard-user': { rsn: 'Foo' } };
  memberIdsRead = new Set(['guard-user']);
  const t1 = Date.parse('2026-01-02T00:00:00Z');
  const changed = tenure.reconcileAll(['Foo'], t1);
  assert.strictEqual(changed, 0, 'member in group: nothing to change');
  assert.ok(tenure.getRecord('guard-user').stretchStart, 'stretch survives a healthy read');
  memberIdsRead = new Set();
  const changed2 = tenure.reconcileAll(['SomeoneElse'], t1 + 86400000);
  assert.strictEqual(changed2, 1, 'member out of group: stretch ends on a healthy read');
  assert.ok(!tenure.getRecord('guard-user').stretchStart, 'stretch ended');
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nempty-links-guard: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
