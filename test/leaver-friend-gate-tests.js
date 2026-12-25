// Tests for the leaver gate widening (Dec 23, 2026): a Friend of
// the Clan holds NO membership record by design (friend standing
// is the cleared record), so the old record-only gate in openCase
// let a departing Friend slip through with no cleanup case, no
// departed entry, and their RSN link left live (m o u z, left
// Dec 23, 2026, nothing registered). The gate now opens a case on
// any tracked presence: a member/guest record, an RSN link, or
// the Friend role on the departing member. A friend case snapshots
// priorStanding 'friend' with the link parked as usual, and its
// restore clears the record (never writes a 'friend' record) and
// puts the link back; the Friend role is not in the role snapshot,
// so it returns by hand as it does today. The reconcile discovers
// a missed friend departure from the link store. Stubs only:
// require.cache module swaps + fixtures, modelled on
// leaver-remove-rank-guard-tests.js.
// Run with: node test/leaver-friend-gate-tests.js
const assert = require('node:assert');
const { Collection } = require('discord.js');

const config = require('../src/config');
const GID = config.guildId;
const realStore = require('../src/store');
const FRIEND_ROLE = config.roles.friend;
const MEMBER_ROLE = '1576431386410221789';

let membershipFixture = {};
let casesFixture = {};
let linksFixture = {};
let departedFixture = {};
const clone = (x) => JSON.parse(JSON.stringify(x));
function stubModule(rel, exports) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

stubModule('../src/store', {
  ...realStore,
  getMembership: () => clone(membershipFixture),
  setMembershipStanding: (gid, userId, standing) => { membershipFixture[userId] = { standing, at: Date.now(), via: 'test' }; },
  clearMembershipStanding: (gid, userId) => { delete membershipFixture[userId]; },
  getSeniorityAssigned: () => ({}),
  clearSeniorityAssigned: () => {},
  loadJsonSafe: (file, fallback) => {
    const name = String(file);
    if (name.includes('cleanup-cases')) return clone(casesFixture);
    if (name.includes('cleanup-closed')) return {};
    if (name.includes('departed')) return clone(departedFixture);
    return fallback();
  },
  atomicWrite: (file, data) => {
    const name = String(file);
    if (name.includes('cleanup-cases')) { casesFixture = clone(data); return; }
    if (name.includes('departed')) { departedFixture = clone(data); }
  },
  setHealthClient: () => {},
});
const normName = (s) => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
stubModule('../src/membership', {
  loadLinks: () => clone(linksFixture),
  normName,
  entryRsns: (e) => (e && Array.isArray(e.rsns) ? e.rsns : []),
  computeOwnerMap: () => new Map(),
});
stubModule('../src/rsn-links', {
  ...require('../src/rsn-links'),
  getRsnEntry: (userId) => {
    const e = linksFixture[userId];
    return e ? clone(e) : { rsns: [], active: null, verified: [], womIds: {} };
  },
  mutateRsnLinks: (fn) => { fn(linksFixture); },
  normRsnName: normName,
});
const ccFiled = [];
stubModule('../src/cc-checklist', {
  load: () => ({ entries: [], messageId: null, page: 0 }),
  addEntry: async (g, userId, oldRank, newRank, filed) => { ccFiled.push({ userId, oldRank, newRank, filed }); },
  addRsEntry: async () => {},
  addEntriesBatch: async () => [],
  removeEntriesForUser: async () => 0,
  dropWomEntries: async () => 0,
  refreshChecklist: async () => {},
});
stubModule('../src/website/plugin-connect', { revokeCodeFor: () => {}, archiveRecordsFor: () => {} });
stubModule('../src/competitions/comp-roster', { scheduleRefresh: () => {} });
stubModule('../src/staff/role-watch', {
  ACCESS_ROLE_IDS: [],
  roleIdsOf: (member) => new Set(member && member.roles && member.roles.cache ? [...member.roles.cache.keys()] : []),
});
let presentMembers = new Map();
stubModule('../src/guild-cache', {
  getMembersStrict: async () => presentMembers,
  getLastMembersFetchError: () => null,
});

const lc = require('../src/leavers/leaver-cleanup');

const guild = {
  id: GID,
  members: { cache: new Collection(), fetch: async () => { const e = new Error('Unknown Member'); e.code = 10007; throw e; } },
  roles: { cache: new Collection() },
  channels: { cache: new Collection() },
};
const client = { guilds: { cache: new Collection([[GID, guild]]) }, channels: { fetch: async () => null } };
const memberObj = (id, displayName, roleIds) => ({
  id,
  displayName,
  user: { username: `user${id}`, bot: false },
  roles: { cache: new Collection(roleIds.map((r) => [r, { id: r }])) },
});

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
function reset() {
  membershipFixture = {};
  casesFixture = {};
  linksFixture = {};
  departedFixture = {};
  presentMembers = new Map();
  ccFiled.length = 0;
}
const removeFilings = () => ccFiled.filter((e) => e.newRank === 'Remove');
const FRIEND_LINK = { rsns: ['Friend Main', 'FriendAlt'], active: 'Friend Main', verified: [], womIds: {} };

test('a record-less Friend with a link leaving opens a friend case', async () => {
  reset();
  linksFixture = { 'u-friend': clone(FRIEND_LINK) };
  const opened = await lc.openCase(client, guild, {
    userId: 'u-friend', via: 'leave',
    member: memberObj('u-friend', 'Friendly', [FRIEND_ROLE]),
    leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  assert.strictEqual(opened.priorStanding, 'friend');
  assert.strictEqual(opened.priorRank, null);
  assert.deepStrictEqual(opened.priorLink, FRIEND_LINK, 'the link rides in the snapshot');
  assert.deepStrictEqual(opened.rsns, ['Friend Main', 'FriendAlt']);
  assert.strictEqual(linksFixture['u-friend'], undefined, 'the link is parked out of the live store');
  assert.strictEqual(membershipFixture['u-friend'].standing, 'left', 'the departure is marked left while the case is open');
  const dep = departedFixture['u-friend'];
  assert.ok(dep, 'departed registry entry written');
  assert.deepStrictEqual(dep.rsns, ['Friend Main', 'FriendAlt']);
  assert.strictEqual(dep.via, 'leave');
  assert.strictEqual(removeFilings().length, 0, 'no Remove CC rank entry for a friend (no rank held)');
});

test('a record-less Friend with the role but no link still opens a case', async () => {
  reset();
  const opened = await lc.openCase(client, guild, {
    userId: 'u-rolefriend', via: 'leave',
    member: memberObj('u-rolefriend', 'Role Friend', [FRIEND_ROLE]),
    leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened on the Friend role alone');
  assert.strictEqual(opened.priorStanding, 'friend');
  assert.strictEqual(opened.priorLink, null);
  assert.strictEqual(departedFixture['u-rolefriend'], undefined, 'no RSNs, no registry entry - the same as any RSN-less departure');
});

test('a stranger with no record, link, or Friend role gets no case', async () => {
  reset();
  const opened = await lc.openCase(client, guild, {
    userId: 'u-stranger', via: 'leave',
    member: memberObj('u-stranger', 'Passing Through', []),
    leaveKind: 'voluntary',
  });
  assert.strictEqual(opened, null, 'no case for an untracked departure');
  assert.deepStrictEqual(casesFixture, {}, 'no case written');
  assert.deepStrictEqual(membershipFixture, {}, 'no record written');
  assert.deepStrictEqual(departedFixture, {}, 'no departed entry written');
});

test('restoring a friend case clears the record and puts the link back', async () => {
  reset();
  linksFixture = { 'u-friend': clone(FRIEND_LINK) };
  const opened = await lc.openCase(client, guild, {
    userId: 'u-friend', via: 'leave',
    member: memberObj('u-friend', 'Friendly', [FRIEND_ROLE]),
    leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  const roleAdds = [];
  const back = {
    id: 'u-friend',
    displayName: 'Friendly',
    user: { username: 'friendly', bot: false },
    roles: { cache: new Collection(), add: async (roleId) => { roleAdds.push(roleId); } },
  };
  const restored = await lc.restoreCase(client, guild, 'u-friend', back);
  assert.strictEqual(restored, true, 'restore ran');
  assert.strictEqual(membershipFixture['u-friend'], undefined, 'the record is cleared, not set to a friend standing');
  assert.deepStrictEqual(linksFixture['u-friend'], FRIEND_LINK, 'the parked link is restored');
  assert.strictEqual(departedFixture['u-friend'], undefined, 'the departed entry is cleared');
  assert.strictEqual(lc.getCase('u-friend'), null, 'the case is closed');
  assert.deepStrictEqual(roleAdds, [], 'no roles auto-granted - the Friend role returns by hand, as today');
});

test('reconcile discovers a missed friend departure from the link store', async () => {
  reset();
  membershipFixture = {
    'm-stay-1': { standing: 'member', at: 1, via: 'test' },
    'm-stay-2': { standing: 'member', at: 1, via: 'test' },
  };
  linksFixture = { 'u-friend': clone(FRIEND_LINK) };
  presentMembers = new Map([
    ['m-stay-1', memberObj('m-stay-1', 'Stayer One', [MEMBER_ROLE])],
    ['m-stay-2', memberObj('m-stay-2', 'Stayer Two', [MEMBER_ROLE])],
  ]);
  const out = await lc.reconcileMembership(client, guild, {});
  assert.strictEqual(out.aborted, false, 'the run did not brake');
  assert.deepStrictEqual(out.leftProcessed, ['u-friend'], 'the missed friend departure was processed');
  const theCase = lc.getCase('u-friend');
  assert.ok(theCase, 'friend case opened by the reconcile');
  assert.strictEqual(theCase.priorStanding, 'friend');
  assert.deepStrictEqual(theCase.priorLink, FRIEND_LINK);
  assert.strictEqual(linksFixture['u-friend'], undefined, 'the link is parked');
  assert.ok(departedFixture['u-friend'], 'departed entry written');
  assert.strictEqual(membershipFixture['m-stay-1'].standing, 'member', 'present members untouched');
  assert.strictEqual(lc.getCase('m-stay-1'), null, 'no case for a present member');
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
