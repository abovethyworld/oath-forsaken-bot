// Tests for the leaver cleanup's checklist filing snapshot
// (Dec 14, 2026): openCase files its "Remove CC rank" entry with
// the identity it snapshot into the case ({ name, rsn }), because
// by filing time the member no longer resolves and their link is
// parked - an unsnapshotted entry rendered on the panel as a bare
// user ID. Stubs only: require.cache module swaps + fixtures.
// Run with: node test/leaver-filing-snapshot-tests.js
const assert = require('node:assert');
const { Collection } = require('discord.js');

// The published rank-holders list (data/rank-holders.json) is the
// fallback heldRankName reads when no member object is at hand.
// Serve it from a fixture so the member-null case below is a
// recorded rank holder - since the Dec 22, 2026 guard, openCase
// files its Remove entry only when a rank is on record.
const fs = require('node:fs');
const realReadFileSync = fs.readFileSync;
let ranksFixture = [];
fs.readFileSync = (p, ...a) => (String(p).includes('rank-holders') ? JSON.stringify(ranksFixture) : realReadFileSync(p, ...a));

const config = require('../src/config');
const GID = config.guildId;
const realStore = require('../src/store');
const INITIATE = '1558452023790276659';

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
    // Everything else (departed.json included) is swallowed: the
    // snapshot assertions read the cc stub and the fixtures.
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
const memberObj = (id, displayName) => ({
  id,
  displayName,
  user: { username: `user${id}`, bot: false },
  roles: { cache: new Collection([[INITIATE, { id: INITIATE }]]) },
});

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
function reset(uid) {
  membershipFixture = { [uid]: { standing: 'member', at: 1, via: 'test' } };
  casesFixture = {};
  linksFixture = { [uid]: { rsns: ['Not Niko'], active: 'Not Niko', verified: [], womIds: {} } };
  ccFiled.length = 0;
}

test('openCase files the Remove entry with the case snapshot (name + active RSN)', async () => {
  reset('u-nick');
  const opened = await lc.openCase(client, guild, {
    userId: 'u-nick', via: 'leave', member: memberObj('u-nick', 'Not Niko [Not Niko]'), leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  const filing = ccFiled.find((e) => e.newRank === 'Remove');
  assert.ok(filing, 'Remove entry filed');
  assert.deepStrictEqual(filing.filed, { name: 'Not Niko [Not Niko]', rsn: 'Not Niko' });
});

test('openCase without a member object passes no name, but still passes the RSN', async () => {
  reset('u-late');
  // No member object: the rank on record comes from the published
  // rank-holders list, which is what lets the filing through the
  // Dec 22, 2026 rank guard.
  ranksFixture = [{ discordId: 'u-late', rank: 'Initiate' }];
  const opened = await lc.openCase(client, guild, {
    userId: 'u-late', via: 'leave', member: null, leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  assert.strictEqual(opened.priorRank, 'Initiate');
  const filing = ccFiled.find((e) => e.newRank === 'Remove');
  assert.ok(filing, 'Remove entry filed');
  assert.strictEqual(filing.filed.name, null, 'the `user <id>` placeholder is not passed as a name');
  assert.strictEqual(filing.filed.rsn, 'Not Niko');
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
