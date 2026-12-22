// Tests for the Dec 12, 2026 audit must-fix batch, part 1:
//   1. Seniority: a failed rank-up strips nobody (add-before-remove,
//      rollback on a failed remove, the mark only follows a
//      confirmed swap, and the next sync retries).
//   4. Leaver cleanup: a rejoin restore landing mid-openCase stops
//      the "Remove CC rank" filing.
// (Part 2 - modmail + the panel class fix - lives in
// mustfix-dec12-panels-tests.js; the two files stub the shared
// store differently, so they run as separate processes.)
// Run with: node test/mustfix-dec12-tests.js
// Stubs only: require.cache module swaps + fake guilds/channels.
// State files written here land in the runner sandbox's data/.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Collection } = require('discord.js');

const config = require('../src/config');
const GID = config.guildId;
const realStore = require('../src/store');
const { MONTH_MS } = require('../src/utils');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); }
  catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); }
});
const cachePath = (rel) => require.resolve(rel);
function stubModule(rel, exports) {
  const p = cachePath(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}
function restoreModule(rel) {
  const p = cachePath(rel);
  delete require.cache[p];
  require.cache[p] = { id: p, filename: p, loaded: true, exports: require(rel) };
}
const errWith = (code, msg) => { const e = new Error(msg || `error ${code}`); e.code = code; return e; };

// =====================================================================
// 1. Seniority
// =====================================================================
const INITIATE = '1558452023790276659';
const ACOLYTE = '1558452012797136960';

const senMembership = {};
let senAssigned = {}; // userId -> rank short name, as the store holds it
let senMembers = new Collection();
stubModule('../src/store', {
  ...realStore,
  getMembership: () => JSON.parse(JSON.stringify(senMembership)),
  getSeniorityHolds: () => new Set(),
  getSeniorityAssigned: () => Object.fromEntries(
    Object.entries(senAssigned).map(([k, v]) => [k, { rank: v, at: 0 }]),
  ),
  markSeniorityAssigned: (gid, marks) => { Object.assign(senAssigned, marks); },
  atomicWrite: () => {},
});
stubModule('../src/cc-checklist', { addEntry: async () => {}, addRsEntry: async () => {}, load: () => ({ entries: [] }) });
stubModule('../src/guild-cache', { getMembers: async () => senMembers });
stubModule('../src/ranks/tenure', { accruedMs: () => 2 * MONTH_MS, getRecord: () => ({}) });
stubModule('../src/leavers/leaver-cleanup', { getCase: () => null });

const seniority = require('../src/ranks/seniority');

function senMember(id, heldIds, hooks) {
  const cache = new Collection(heldIds.map((r) => [r, { id: r }]));
  const calls = [];
  return {
    id, calls,
    user: { id, bot: false, tag: `user-${id}` },
    roles: {
      cache,
      add: async (roleId) => {
        calls.push(['add', roleId]);
        if (hooks.failAdd) throw new Error('Missing Permissions');
        cache.set(roleId, { id: roleId });
      },
      remove: async (roleIds) => {
        const ids = Array.isArray(roleIds) ? roleIds : [roleIds];
        calls.push(['remove', ids]);
        if (hooks.failRemoveOthers && ids.includes(INITIATE)) throw new Error('Missing Permissions');
        for (const i of ids) cache.delete(i);
      },
    },
  };
}
function senClient() {
  const guild = {
    id: GID,
    members: { cache: senMembers },
    channels: { cache: new Collection() },
  };
  return { guilds: { cache: new Collection([[GID, guild]]) } };
}
function senSetup(id, member) {
  senMembership[id] = { standing: 'member', at: 1, via: 'test' };
  senMembers = new Collection([[id, member]]);
}

test('seniority: a failed role ADD removes nothing, marks nothing new, and the next sync retries', async () => {
  const hooks = { failAdd: true };
  const m = senMember('sen-fail', [INITIATE], hooks);
  senSetup('sen-fail', m);
  await seniority.syncSeniority(senClient());
  assert.deepStrictEqual(m.calls, [['add', ACOLYTE]], 'add attempted first, remove never called');
  assert.ok(m.roles.cache.has(INITIATE), 'member keeps the old rank');
  assert.ok(!m.roles.cache.has(ACOLYTE), 'new rank not held');
  assert.notStrictEqual(senAssigned['sen-fail'], 'Acolyte', 'no mark for the unconfirmed rank');
  // The retry: same member, add now works - the sync must try again
  // from the real state instead of reading the slot as staff-removed.
  hooks.failAdd = false;
  m.calls.length = 0;
  await seniority.syncSeniority(senClient());
  assert.ok(m.roles.cache.has(ACOLYTE), 'retry grants the new rank');
  assert.ok(!m.roles.cache.has(INITIATE), 'retry removes the old rank');
  assert.strictEqual(senAssigned['sen-fail'], 'Acolyte', 'mark follows the confirmed swap');
});

test('seniority: a failed REMOVE after the add rolls the add back', async () => {
  const hooks = { failRemoveOthers: true };
  const m = senMember('sen-rb', [INITIATE], hooks);
  senSetup('sen-rb', m);
  await seniority.syncSeniority(senClient());
  assert.deepStrictEqual(
    m.calls.map((c) => c[0]),
    ['add', 'remove', 'remove'],
    'add, failed remove, rollback remove',
  );
  assert.deepStrictEqual(m.calls[2][1], [ACOLYTE], 'rollback removes the just-added rank');
  assert.ok(m.roles.cache.has(INITIATE), 'member keeps exactly the old rank');
  assert.ok(!m.roles.cache.has(ACOLYTE), 'new rank rolled back');
  assert.notStrictEqual(senAssigned['sen-rb'], 'Acolyte', 'no mark for the unconfirmed rank');
});

// =====================================================================
// 4. Leaver cleanup (stub set installed before the module loads)
// =====================================================================
let membershipFixture = {};
let casesFixture = {};
stubModule('../src/store', {
  ...realStore,
  getMembership: () => JSON.parse(JSON.stringify(membershipFixture)),
  setMembershipStanding: (gid, userId, standing) => { membershipFixture[userId] = { standing, at: Date.now(), via: 'test' }; },
  clearMembershipStanding: (gid, userId) => { delete membershipFixture[userId]; },
  getSeniorityAssigned: () => ({}),
  clearSeniorityAssigned: () => {},
  loadJsonSafe: (file, fallback) => {
    const name = String(file);
    if (name.includes('cleanup-cases')) return JSON.parse(JSON.stringify(casesFixture));
    if (name.includes('cleanup-closed')) return {};
    return fallback();
  },
  atomicWrite: (file, data) => {
    const name = String(file);
    if (name.includes('cleanup-cases')) { casesFixture = JSON.parse(JSON.stringify(data)); return; }
    if (name.includes('cleanup-closed')) return;
    return realStore.atomicWrite(file, data);
  },
  setHealthClient: () => {},
});
let ccRemoveHook = null;
const ccFiled = [];
stubModule('../src/cc-checklist', {
  load: () => ({ entries: [], messageId: null, page: 0 }),
  addEntry: async (g, userId, oldRank, newRank) => { ccFiled.push({ userId, oldRank, newRank }); },
  addRsEntry: async () => {},
  addEntriesBatch: async () => [],
  removeEntriesForUser: async () => { if (ccRemoveHook) ccRemoveHook(); },
  dropWomEntries: async () => 0,
  refreshChecklist: async () => {},
});
const realChampions = require('../src/competitions/champions');
stubModule('../src/competitions/champions', { ...realChampions, clearFiledGuardsForRemoved: () => 0 });
stubModule('../src/website/plugin-connect', { revokeCodeFor: () => {}, archiveRecordsFor: () => {} });
stubModule('../src/competitions/comp-roster', { scheduleRefresh: () => {} });
stubModule('../src/cards/wom', {
  getGroupCompetitions: async () => [], getCompetition: async () => null,
  getGroupMembers: async () => [], getStats: async () => null,
});
restoreModule('../src/leavers/leaver-cleanup');
const lc = require('../src/leavers/leaver-cleanup');

const lcGuild = {
  id: GID,
  members: { cache: new Collection(), fetch: async () => { throw errWith(10007, 'Unknown Member'); } },
  roles: { cache: new Collection() },
  channels: { cache: new Collection() },
};
const lcClient = { guilds: { cache: new Collection([[GID, lcGuild]]) }, channels: { fetch: async () => null } };
const lcMember = (id) => ({
  id,
  displayName: `User ${id}`,
  user: { username: `user${id}`, bot: false },
  roles: { cache: new Collection([[INITIATE, { id: INITIATE }]]) },
});
function lcReset(uid) {
  membershipFixture = { [uid]: { standing: 'member', at: 1, via: 'test' } };
  casesFixture = {};
  ccFiled.length = 0;
  ccRemoveHook = null;
}

test('leaver: a normal leave still files the Remove CC rank entry', async () => {
  lcReset('lc-normal');
  const opened = await lc.openCase(lcClient, lcGuild, {
    userId: 'lc-normal', via: 'leave', member: lcMember('lc-normal'), leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  assert.ok(
    ccFiled.some((e) => e.userId === 'lc-normal' && e.newRank === 'Remove'),
    'Remove entry filed',
  );
});

test('leaver: a rejoin restore landing mid-open stops the Remove filing', async () => {
  lcReset('lc-race');
  // The restore lands while openCase is sweeping the checklist:
  // standing goes back to member and the case closes behind it.
  ccRemoveHook = () => {
    membershipFixture['lc-race'] = { standing: 'member', at: Date.now(), via: 'cleanup-restore' };
    delete casesFixture['lc-race'];
  };
  const opened = await lc.openCase(lcClient, lcGuild, {
    userId: 'lc-race', via: 'leave', member: lcMember('lc-race'), leaveKind: 'voluntary',
  });
  assert.ok(opened, 'the open itself still ran');
  assert.ok(
    !ccFiled.some((e) => e.userId === 'lc-race' && e.newRank === 'Remove'),
    'no Remove entry filed against the restored member',
  );
  assert.strictEqual(casesFixture['lc-race'], undefined, 'the restore-closed case stays closed');
});
// =====================================================================
(async () => {
  for (const fn of queue) await fn();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
