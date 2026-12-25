// Tests for the leaver Remove-filing guard (Dec 22, 2026):
// openCase filed a "Remove CC rank" checklist entry for EVERY
// departure, including guests - who never hold a CC rank, so
// there was nothing for the CC Updaters to remove (haaqo's live
// entry: guest, priorRank null, "New -> Remove CC rank"). The
// filing must happen only when the case snapshot recorded a real
// prior rank. Stubs only: require.cache module swaps + fixtures,
// modelled on leaver-filing-snapshot-tests.js.
// Run with: node test/leaver-remove-rank-guard-tests.js
const assert = require('node:assert');
const { Collection } = require('discord.js');

const config = require('../src/config');
const GID = config.guildId;
const realStore = require('../src/store');
const INITIATE = '1558452023790276659';
const MEMBER_ROLE = '1576431386410221789';
const GUEST_ROLE = '1558540445611728997';
const IRON_SWORN = '1558540424048803860';
const STANDARD_IRON = '1558469085287682088'; // mode role, NOT a rank

let membershipFixture = {};
let casesFixture = {};
let linksFixture = {};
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
    return fallback();
  },
  atomicWrite: (file, data) => {
    const name = String(file);
    if (name.includes('cleanup-cases')) { casesFixture = clone(data); }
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
function reset(uid, standing, rsn) {
  membershipFixture = { [uid]: { standing, at: 1, via: 'test' } };
  casesFixture = {};
  linksFixture = { [uid]: { rsns: [rsn], active: rsn, verified: [], womIds: {} } };
  ccFiled.length = 0;
}
const removeFilings = () => ccFiled.filter((e) => e.newRank === 'Remove');

test('a guest departure files NO Remove entry (guests hold no CC rank)', async () => {
  reset('u-guest', 'guest', 'haaqo');
  const opened = await lc.openCase(client, guild, {
    userId: 'u-guest', via: 'leave',
    member: memberObj('u-guest', 'haaqo [haaqo]', [GUEST_ROLE, IRON_SWORN, STANDARD_IRON]),
    leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  assert.strictEqual(opened.priorStanding, 'guest');
  assert.strictEqual(opened.priorRank, null);
  assert.strictEqual(removeFilings().length, 0, 'no Remove entry for a guest');
});

test('a member departure with no rank role files NO Remove entry', async () => {
  reset('u-norank', 'member', 'NoRank');
  const opened = await lc.openCase(client, guild, {
    userId: 'u-norank', via: 'leave',
    member: memberObj('u-norank', 'NoRank [NoRank]', [MEMBER_ROLE, IRON_SWORN, STANDARD_IRON]),
    leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  assert.strictEqual(opened.priorRank, null);
  assert.strictEqual(removeFilings().length, 0, 'no Remove entry without a held rank');
});

test('a member departure holding a rank role still files the Remove entry', async () => {
  reset('u-ranked', 'member', 'Ranked');
  const opened = await lc.openCase(client, guild, {
    userId: 'u-ranked', via: 'leave',
    member: memberObj('u-ranked', 'Ranked [Ranked]', [MEMBER_ROLE, IRON_SWORN, INITIATE]),
    leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  assert.strictEqual(opened.priorRank, 'Initiate');
  const filings = removeFilings();
  assert.strictEqual(filings.length, 1, 'Remove entry filed for a ranked member');
  assert.strictEqual(filings[0].oldRank, 'Initiate');
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
