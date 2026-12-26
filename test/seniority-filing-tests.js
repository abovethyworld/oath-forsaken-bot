// Seniority CC filing tests for the Dec 22, 2026 rulings: staff get
// no ladder CC entry (Dec 26, 2026: their filing is the staff rank
// hold instead), rank filings are quiet (no ping),
// an open title removal absorbs the rank-up, a live winner title
// skips the entry, and a mass promotion posts ONE story message.
// Harness follows test/mustfix-dec12-tests.js.
// Run with: node test/seniority-filing-tests.js
const assert = require('node:assert');
const { Collection } = require('discord.js');

const config = require('../src/config');
const GID = config.guildId;
const GENERAL_ID = config.seniority.generalChannelId;
const realStore = require('../src/store');
const { MONTH_MS } = require('../src/utils');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
function stubModule(rel, exports) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

const INITIATE = '1558452023790276659';
const ACOLYTE = '1558452012797136960';
const STAFF_ROLE = (config.roles.staff || [])[0];

const senMembership = {};
let senAssigned = {};
let senMembers = new Collection();
const ccCalls = [];
const holdCalls = [];
let retargetResult = false;
let liveTitle = false;
const generalSends = [];

stubModule('../src/store', {
  ...realStore,
  getMembership: () => JSON.parse(JSON.stringify(senMembership)),
  getSeniorityHolds: () => new Set(),
  getSeniorityHoldRecords: () => ({}),
  getSeniorityAssigned: () => Object.fromEntries(Object.entries(senAssigned).map(([k, v]) => [k, { rank: v, at: 0 }])),
  markSeniorityAssigned: (gid, marks) => { Object.assign(senAssigned, marks); },
  atomicWrite: () => {},
  setHealthClient: () => {},
});
stubModule('../src/cc-checklist', {
  addEntry: async (...args) => { ccCalls.push(args); },
  updateOpenEntryRank: async () => retargetResult,
  reconcileStaffHolds: async (guild, targets) => {
    holdCalls.push(targets);
    return { filed: [], retargeted: [], closedLadder: [], released: [], confirmed: [] };
  },
  load: () => ({ entries: [] }),
});
stubModule('../src/competitions/champions', { hasLiveTitle: () => liveTitle });
stubModule('../src/guild-cache', { getMembers: async () => senMembers });
const monthsById = {};
stubModule('../src/ranks/tenure', { accruedMs: (rec) => (monthsById[rec && rec.uid] ?? 2) * MONTH_MS, getRecord: (id) => ({ uid: id }) });
stubModule('../src/leavers/leaver-cleanup', { getCase: () => null });
stubModule('../src/membership', { loadLinks: () => ({}), entryRsns: () => [] });

const seniority = require('../src/ranks/seniority');

function senMember(id, heldIds) {
  const cache = new Collection(heldIds.map((r) => [r, { id: r }]));
  return {
    id,
    user: { id, bot: false, tag: `user-${id}` },
    roles: {
      cache,
      add: async (roleId) => { cache.set(roleId, { id: roleId }); },
      remove: async (roleIds) => { for (const i of (Array.isArray(roleIds) ? roleIds : [roleIds])) cache.delete(i); },
    },
  };
}
function senClient() {
  const general = { id: GENERAL_ID, send: async (m) => { generalSends.push(m); return {}; } };
  const guild = {
    id: GID,
    members: { cache: senMembers },
    channels: { cache: new Collection([[GENERAL_ID, general]]) },
  };
  return { guilds: { cache: new Collection([[GID, guild]]) } };
}
function senSetup(entries) {
  ccCalls.length = 0; holdCalls.length = 0; generalSends.length = 0; retargetResult = false; liveTitle = false;
  for (const k of Object.keys(monthsById)) delete monthsById[k];
  senAssigned = {};
  for (const k of Object.keys(senMembership)) delete senMembership[k];
  senMembers = new Collection(entries.map(([id, m]) => {
    senMembership[id] = { standing: 'member', at: 1, via: 'test' };
    return [id, m];
  }));
}

test('rank-up files a quiet CC entry (ping: false)', async () => {
  const m = senMember('u-regular', [INITIATE]);
  senSetup([['u-regular', m]]);
  await seniority.syncSeniority(senClient());
  assert.ok(m.roles.cache.has(ACOLYTE), 'role swapped');
  assert.strictEqual(ccCalls.length, 1, 'one entry filed');
  const [, id, oldRank, newRank, , opts] = ccCalls[0];
  assert.deepStrictEqual([id, oldRank, newRank], ['u-regular', 'Initiate', 'Acolyte']);
  assert.deepStrictEqual(opts, { ping: false });
});

test('staff rank-up swaps the Discord role and files the hold, never a ladder entry', async () => {
  // Dec 26, 2026 supersedes the Dec 22, 2026 line this test used
  // to assert (staff got no CC entry at all): a staff holder's
  // filing is now the staff rank hold at their staff rank.
  const m = senMember('u-staff', [INITIATE, STAFF_ROLE]);
  m.roles.cache.set(STAFF_ROLE, { id: STAFF_ROLE, name: 'Lord of Chaos' });
  senSetup([['u-staff', m]]);
  await seniority.syncSeniority(senClient());
  assert.ok(m.roles.cache.has(ACOLYTE), 'Discord role still swapped');
  assert.strictEqual(ccCalls.length, 0, 'no ladder CC entry for staff');
  const hold = holdCalls.flat().find((t) => t && t.userId === 'u-staff');
  assert.ok(hold, 'the hold reconcile ran for the staff holder');
  assert.strictEqual(hold.staffRank, 'Lord of Chaos');
});

test('an open title removal absorbs the rank-up (retarget, no new entry)', async () => {
  const m = senMember('u-winner', [INITIATE]);
  senSetup([['u-winner', m]]);
  retargetResult = true;
  await seniority.syncSeniority(senClient());
  assert.strictEqual(ccCalls.length, 0, 'no separate grant entry');
});

test('a live winner title skips the entry entirely', async () => {
  const m = senMember('u-champ', [INITIATE]);
  senSetup([['u-champ', m]]);
  liveTitle = true;
  await seniority.syncSeniority(senClient());
  assert.strictEqual(ccCalls.length, 0, 'no entry while the title is live');
});

test('mass promotion: two members, ONE story message naming both', async () => {
  const a = senMember('u-a', [INITIATE]);
  const b = senMember('u-b', [INITIATE]);
  senSetup([['u-a', a], ['u-b', b]]);
  await seniority.syncSeniority(senClient());
  assert.strictEqual(generalSends.length, 1, 'one message for the whole promotion');
  const text = generalSends[0].content;
  assert.ok(text.includes('<@u-a>') && text.includes('<@u-b>'), 'both members named');
  assert.ok(text.includes('Chaos altar'), 'the rank story runs once');
  assert.strictEqual(ccCalls.length, 2, 'each member still gets their own CC entry');
});

test('mass promotion: the one promotion line tags everyone (Dec 22, 2026)', async () => {
  const a = senMember('u-a', [INITIATE]);
  const b = senMember('u-b', [INITIATE]);
  senSetup([['u-a', a], ['u-b', b]]);
  await seniority.syncSeniority(senClient());
  const text = generalSends[0].content;
  assert.ok(text.includes('<@u-a> and <@u-b> have risen to Acolyte.'), `one line tags all, got: ${text.split('\n')[2]}`);
  assert.strictEqual((text.match(/risen to Acolyte/g) || []).length, 1, 'the promotion line runs once, not once per member');
});

test('mixed ranks in one check still post ONE message pinging everyone', async () => {
  const a = senMember('u-a', [INITIATE]);
  const b = senMember('u-b', [INITIATE]);
  const c = senMember('u-c', [INITIATE]);
  senSetup([['u-a', a], ['u-b', b], ['u-c', c]]);
  monthsById['u-c'] = 4; // Devout territory while the others cross to Acolyte
  await seniority.syncSeniority(senClient());
  assert.strictEqual(generalSends.length, 1, 'one message for the whole check');
  const text = generalSends[0].content;
  assert.ok(text.includes('<@u-a> and <@u-b> have risen to Acolyte.'), 'acolyte line tags both');
  assert.ok(text.includes('<@u-c> has risen to Devout.'), 'devout line in the same message');
  assert.strictEqual(ccCalls.length, 3, 'each member still gets their own CC entry');
});

test('promotion digest: an overflow day splits instead of losing the post (deep-check F5)', async () => {
  const sends = [];
  const general = { id: GENERAL_ID, send: async (m) => { sends.push(m); return {}; } };
  const guild = { id: GID, channels: { cache: new Collection([[GENERAL_ID, general]]) } };
  const groups = [];
  for (let g = 0; g < 30; g++) {
    groups.push({ rankName: 'Acolyte (1-2 months)', members: [{ id: `x${g}a` }, { id: `x${g}b` }] });
  }
  await seniority.postPromotionDigest(guild, groups, () => true);
  assert.ok(sends.length >= 2, `digest split across ${sends.length} messages`);
  for (const s of sends) assert.ok(s.content.length <= 2000, 'every message fits Discord');
  const all = sends.map((s) => s.content).join('\n');
  for (let g = 0; g < 30; g++) {
    assert.ok(all.includes(`<@x${g}a>`) && all.includes(`<@x${g}b>`), `group ${g} still announced`);
  }
});

(async () => { for (const f of queue) await f(); console.log(`Results: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
