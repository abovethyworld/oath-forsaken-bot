// Seniority tests for the staff rank hold routing and the
// role-change trigger (Dec 26, 2026): the per-person pass runs
// the daily sync's decisions for one member the moment a watched
// role changes; staff are routed to the hold, never to a ladder
// entry; the trigger watches staff/Member/Guest roles only, so
// it cannot loop on the pass's own ladder role changes, and a
// burst settles into one run plus at most one follow-up.
// Harness follows test/seniority-filing-tests.js.
// Run with: node test/seniority-trigger-tests.js
const assert = require('node:assert');
const { Collection } = require('discord.js');

const config = require('../src/config');
const GID = config.guildId;
const realStore = require('../src/store');
const { MONTH_MS, staffRankOf } = require('../src/utils');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
function stubModule(rel, exports) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

const INITIATE = '1558452023790276659';
const ACOLYTE = '1558452012797136960';
const INQUISITOR = '1558578613404696596';
const WARMonger = '1558578608233119765';
const MEMBER_ROLE = config.roles.member;
const NAMES = {
  [INITIATE]: 'Initiate (Under 1 month)',
  [ACOLYTE]: 'Acolyte (1-2 months)',
  [INQUISITOR]: 'Inquisitor',
  [WARMonger]: 'Warmonger',
  [MEMBER_ROLE]: 'Member',
};

const senMembership = {};
let senAssigned = {};
let senMembers = new Collection();
const ccAdd = [];
const holdCalls = [];
const monthsById = {};

stubModule('../src/store', {
  ...realStore,
  getMembership: () => JSON.parse(JSON.stringify(senMembership)),
  getSeniorityHolds: () => new Set(),
  getSeniorityHoldRecords: () => ({}),
  getSeniorityAssigned: () => Object.fromEntries(Object.entries(senAssigned).map(([k, v]) => [k, { rank: v, at: 0 }])),
  markSeniorityAssigned: (gid, marks) => { Object.assign(senAssigned, marks); },
  loadJsonPlain: () => null,
  atomicWrite: () => {},
  setHealthClient: () => {},
});
stubModule('../src/cc-checklist', {
  addEntry: async (...args) => { ccAdd.push(args); },
  updateOpenEntryRank: async () => false,
  reconcileStaffHolds: async (guild, targets) => {
    holdCalls.push(targets);
    return { filed: [], retargeted: [], closedLadder: [], released: [], confirmed: [] };
  },
  load: () => ({ entries: [] }),
});
stubModule('../src/competitions/champions', { hasLiveTitle: () => false });
stubModule('../src/guild-cache', { getMembers: async () => senMembers });
stubModule('../src/ranks/tenure', { accruedMs: (rec) => (monthsById[rec && rec.uid] ?? 2) * MONTH_MS, getRecord: (id) => ({ uid: id }) });
stubModule('../src/leavers/leaver-cleanup', { getCase: () => null });
stubModule('../src/membership', { loadLinks: () => ({}), entryRsns: () => [] });

const seniority = require('../src/ranks/seniority');

function mkMember(id, roleIds) {
  const cache = new Collection(roleIds.map((r) => [r, { id: r, name: NAMES[r] || r }]));
  return {
    id,
    user: { id, bot: false, tag: `user-${id}` },
    roles: {
      cache,
      add: async (rid) => { cache.set(rid, { id: rid, name: NAMES[rid] || rid }); },
      remove: async (rids) => { for (const i of (Array.isArray(rids) ? rids : [rids])) cache.delete(i); },
    },
  };
}
function setup(members, assigned = {}) {
  ccAdd.length = 0; holdCalls.length = 0;
  for (const k of Object.keys(monthsById)) delete monthsById[k];
  for (const k of Object.keys(senMembership)) delete senMembership[k];
  senAssigned = { ...assigned };
  senMembers = new Collection(members.map((m) => {
    senMembership[m.id] = { standing: 'member', at: 1, via: 'test' };
    return [m.id, m];
  }));
  const guild = { id: GID, members: { cache: senMembers }, channels: { cache: new Collection() } };
  for (const m of members) m.guild = guild;
  return { guilds: { cache: new Collection([[GID, guild]]) }, user: { id: 'bot' } };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('staffRankOf reads the held staff role name, config order wins', async () => {
  const both = mkMember('x', [INQUISITOR, WARMonger]);
  assert.strictEqual(staffRankOf(both), 'Warmonger');
  const one = mkMember('y', [ACOLYTE, INQUISITOR]);
  assert.strictEqual(staffRankOf(one), 'Inquisitor');
  const none = mkMember('z', [ACOLYTE]);
  assert.strictEqual(staffRankOf(none), null);
});

test('per-person pass: a staff holder is routed to the hold, no ladder entry', async () => {
  const m = mkMember('u-staff', [ACOLYTE, INQUISITOR]);
  const client = setup([m], { 'u-staff': 'Acolyte' });
  await seniority.syncMemberSeniority(client, m);
  assert.strictEqual(holdCalls.length, 1);
  assert.strictEqual(holdCalls[0][0].staffRank, 'Inquisitor');
  assert.strictEqual(ccAdd.length, 0);
});

test('per-person pass: staff due a Discord swap still swap, and file only the hold', async () => {
  const m = mkMember('u-staff', [INITIATE, INQUISITOR]);
  const client = setup([m], { 'u-staff': 'Initiate' });
  await seniority.syncMemberSeniority(client, m);
  assert.ok(m.roles.cache.has(ACOLYTE), 'Discord role swapped');
  assert.ok(!m.roles.cache.has(INITIATE), 'old ladder role removed');
  assert.strictEqual(ccAdd.length, 0, 'no ladder entry');
  assert.ok(holdCalls.length >= 1 && holdCalls.every((t) => t[0].staffRank === 'Inquisitor'), 'every filing was the hold');
});

test('per-person pass: a former staff holder reconciles with no staff rank', async () => {
  const m = mkMember('u-ex', [ACOLYTE]);
  const client = setup([m], { 'u-ex': 'Acolyte' });
  await seniority.syncMemberSeniority(client, m);
  assert.strictEqual(holdCalls.length, 1);
  assert.strictEqual(holdCalls[0][0].staffRank, null);
});

test('per-person pass: a regular member gets the ladder swap and the quiet entry', async () => {
  const m = mkMember('u-reg', [INITIATE]);
  const client = setup([m], { 'u-reg': 'Initiate' });
  await seniority.syncMemberSeniority(client, m);
  assert.ok(m.roles.cache.has(ACOLYTE));
  assert.strictEqual(ccAdd.length, 1);
  const [, id, oldRank, newRank, , opts] = ccAdd[0];
  assert.deepStrictEqual([id, oldRank, newRank], ['u-reg', 'Initiate', 'Acolyte']);
  assert.deepStrictEqual(opts, { ping: false });
});

test('trigger: a staff role landing runs the pass for that person', async () => {
  const before = mkMember('u-staff', [ACOLYTE]);
  const after = mkMember('u-staff', [ACOLYTE, INQUISITOR]);
  const client = setup([after], { 'u-staff': 'Acolyte' });
  const fired = await seniority.onSeniorityRoleChange(client, before, after, { settleMs: 0 });
  assert.strictEqual(fired, true);
  await sleep(60);
  assert.ok(holdCalls.some((t) => t[0].staffRank === 'Inquisitor'), 'the pass reconciled the hold');
});

test('trigger: a staff landing also grants the staff bundle roles', async () => {
  const before = mkMember('u-bundle', [ACOLYTE]);
  const after = mkMember('u-bundle', [ACOLYTE, INQUISITOR]);
  const client = setup([after], { 'u-bundle': 'Acolyte' });
  const fired = await seniority.onSeniorityRoleChange(client, before, after, { settleMs: 0 });
  assert.strictEqual(fired, true);
  await sleep(60);
  assert.ok(after.roles.cache.has(config.tickets.applyPingRoleId), 'Doorman granted with the staff role');
  assert.ok(after.roles.cache.has(config.ccChecklist.ccUpdaterRoleId), 'CC Updater granted with the staff role');
});

test('trigger: a bundle-role-only change does not fire (the bundle cannot loop the pass)', async () => {
  const doorman = config.tickets.applyPingRoleId;
  const before = mkMember('u-bundle', [ACOLYTE, INQUISITOR, doorman]);
  const after = mkMember('u-bundle', [ACOLYTE, INQUISITOR]);
  const client = setup([after], { 'u-bundle': 'Acolyte' });
  const fired = await seniority.onSeniorityRoleChange(client, before, after, { settleMs: 0 });
  assert.strictEqual(fired, false);
  await sleep(60);
  assert.strictEqual(holdCalls.length, 0, 'no seniority pass ran');
  assert.ok(!after.roles.cache.has(doorman), 'the hand removal stood: no re-grant');
});

test('trigger: a ladder-role-only change does not fire (no loop on the pass itself)', async () => {
  const before = mkMember('u-reg', [INITIATE]);
  const after = mkMember('u-reg', [INITIATE, ACOLYTE]);
  const client = setup([after], { 'u-reg': 'Initiate' });
  const fired = await seniority.onSeniorityRoleChange(client, before, after, { settleMs: 0 });
  assert.strictEqual(fired, false);
  await sleep(60);
  assert.strictEqual(holdCalls.length, 0);
});

test('trigger: a burst of watched changes settles into one run plus one follow-up', async () => {
  const before = mkMember('u-staff', [ACOLYTE]);
  const after = mkMember('u-staff', [ACOLYTE, INQUISITOR]);
  const client = setup([after], { 'u-staff': 'Acolyte' });
  await seniority.onSeniorityRoleChange(client, before, after, { settleMs: 5 });
  await seniority.onSeniorityRoleChange(client, before, after, { settleMs: 5 });
  await seniority.onSeniorityRoleChange(client, before, after, { settleMs: 5 });
  await sleep(250);
  assert.strictEqual(holdCalls.length, 2, `burst landed as ${holdCalls.length} runs, not a storm`);
});

test('daily sync: the sweep reconciles a staff holder with no rank change', async () => {
  const m = mkMember('u-staff', [ACOLYTE, INQUISITOR]);
  const client = setup([m], { 'u-staff': 'Acolyte' });
  await seniority.syncSeniority(client);
  assert.strictEqual(ccAdd.length, 0);
  const sweep = holdCalls.find((t) => Array.isArray(t) && t.some((x) => x.userId === 'u-staff'));
  assert.ok(sweep, 'the sweep ran');
  assert.strictEqual(sweep.find((x) => x.userId === 'u-staff').staffRank, 'Inquisitor');
});

(async () => { for (const f of queue) await f(); console.log(`Results: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
