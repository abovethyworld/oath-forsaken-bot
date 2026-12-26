// Tests for the Dec 9, 2026 stale-state fix batch: the shared
// fire-time guard (src/actionable.js), its enforcement inside
// cc-checklist, kick classification + the missed-event reconcile +
// restore correctness in leaver-cleanup, and the WOM empty-group
// guard. Run with: node test/stale-state-batch-tests.js
// Stubs only: in-memory store, fake guild/thread. No Discord, no
// WOM, no real data/ writes (the runner's sandbox owns data/).
const assert = require('node:assert');
const { Collection } = require('discord.js');

// ---- store stub -------------------------------------------------------
// One mutable fixture world: membership records, the cc-checklist
// disk, cleanup cases. loadJsonSafe dispatches on the file name.
const GID = require('../src/config').guildId;
let membershipFixture = {};
let ccDisk = { entries: [], messageId: null, page: 0 };
let casesFixture = {};
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  getMembership: () => JSON.parse(JSON.stringify(membershipFixture)),
  setMembershipStanding: (gid, userId, standing) => { membershipFixture[userId] = { standing, at: Date.now(), via: 'test' }; },
  clearMembershipStanding: (gid, userId) => { delete membershipFixture[userId]; },
  getSeniorityAssigned: () => ({}),
  clearSeniorityAssigned: () => {},
  loadJsonSafe: (file, fallback) => {
    const name = String(file);
    if (name.includes('cc-checklist')) return JSON.parse(JSON.stringify(ccDisk));
    if (name.includes('cleanup-cases')) return JSON.parse(JSON.stringify(casesFixture));
    if (name.includes('cleanup-closed')) return {};
    return fallback();
  },
  atomicWrite: (file, data) => {
    const name = String(file);
    if (name.includes('cc-checklist')) ccDisk = JSON.parse(JSON.stringify(data));
    if (name.includes('cleanup-cases')) casesFixture = JSON.parse(JSON.stringify(data));
  },
  setHealthClient: () => {},
};

// ---- channel stub -----------------------------------------------------
const sends = [];
const thread = {
  id: 'thread-1',
  send: async (m) => { sends.push(m); return { id: `m${sends.length}`, edit: async () => {}, delete: async () => {} }; },
  messages: {
    fetch: async (id) => {
      if (ccDisk.messageId && id === ccDisk.messageId) {
        return { id, edit: async (x) => { sends.push(x); }, delete: async () => {} };
      }
      const e = new Error('Unknown Message'); e.code = 10008; throw e;
    },
  },
};
// The leaver thread door (Dec 25, 2026) finds its thread by
// name under its parent instead of borrowing the checklist
// thread id: in this fake world the one thread is its own
// parent, and its thread list holds itself under the leaver
// thread's name, so the door resolves to the same fake thread
// every other surface uses.
thread.name = 'Leaver cases';
thread.threads = {
  fetchActive: async () => ({ threads: new Map([[thread.id, thread]]) }),
  fetchArchived: async () => ({ threads: new Map() }),
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };
// Membership: the real module, with loadLinks pinned to empty.
// Since the Dec 23, 2026 gate widening, the reconcile reads the
// link store as a presence source, so these tests must own that
// input instead of inheriting the sandbox fixture links (whose
// holders are absent from every fake guild below and would read
// as a mass friend departure).
const membershipPath = require.resolve('../src/membership');
const realMembership = require('../src/membership');
require.cache[membershipPath] = {
  id: membershipPath, filename: membershipPath, loaded: true,
  exports: { ...realMembership, loadLinks: () => ({}) },
};
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = {
  id: womPath, filename: womPath, loaded: true,
  exports: { getGroupCompetitions: async () => [], getCompetition: async () => null, getGroupMembers: async () => [], getStats: async () => null },
};

const actionable = require('../src/actionable');
const cc = require('../src/cc-checklist');
const lc = require('../src/leavers/leaver-cleanup');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => { membershipFixture = {}; ccDisk = { entries: [], messageId: null, page: 0 }; casesFixture = {}; sends.length = 0; };

const EMPTY_GONE = () => ({ userIds: new Set(), rsns: new Set() });

// ---- A. the guard itself ------------------------------------------------
test('guard: departed user is blocked even when present', async () => {
  const r = await actionable.isActionable(null, { userId: 'u1' }, {
    gone: { userIds: new Set(['u1']), rsns: new Set() }, membership: {}, present: async () => true,
  });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, 'departed');
});

test('guard: standing left is blocked; member/guest pass; unknown presence passes', async () => {
  const base = { gone: EMPTY_GONE(), present: async () => true };
  assert.strictEqual((await actionable.isActionable(null, { userId: 'u2' }, { ...base, membership: { u2: { standing: 'left' } } })).ok, false);
  assert.strictEqual((await actionable.isActionable(null, { userId: 'u3' }, { ...base, membership: { u3: { standing: 'member' } } })).ok, true);
  assert.strictEqual((await actionable.isActionable(null, { userId: 'u4' }, { ...base, membership: { u4: { standing: 'guest' } } })).ok, true);
  assert.strictEqual((await actionable.isActionable(null, { userId: 'u5' }, { gone: EMPTY_GONE(), membership: {}, present: async () => null })).ok, true);
  assert.strictEqual((await actionable.isActionable(null, { userId: 'u6' }, { gone: EMPTY_GONE(), membership: {}, present: async () => false })).ok, false);
});

test('guard: an unlinked RSN is judged by the departed index; a re-linked RSN by its holder', async () => {
  const gone = { userIds: new Set(), rsns: new Set(['parked name']) };
  const unlinked = await actionable.isActionable(null, { rsn: 'Parked Name' }, { gone, membership: {}, owners: new Map(), present: async () => true });
  assert.strictEqual(unlinked.ok, false); assert.strictEqual(unlinked.reason, 'rsn-departed');
  const relinked = await actionable.isActionable(null, { rsn: 'Parked Name' }, {
    gone, membership: { u9: { standing: 'member' } }, owners: new Map([['parked name', 'u9']]), present: async () => true,
  });
  assert.strictEqual(relinked.ok, true);
});

// ---- A. enforcement in cc-checklist --------------------------------------
function fakeGuild(presentIds) {
  const cache = new Collection(presentIds.map((id) => [id, { id }]));
  return {
    id: GID, client: {},
    members: {
      cache,
      fetch: async (id) => {
        if (presentIds.includes(id)) return { id };
        const e = new Error('Unknown Member'); e.code = 10007; throw e;
      },
    },
    channels: { cache: new Collection() },
    roles: { cache: new Collection() },
  };
}

test('cc guard: a left record gets no entry, a Remove entry is exempt, a present member files', async () => {
  reset();
  membershipFixture = { '7001': { standing: 'left' }, '7002': { standing: 'member' } };
  const guild = fakeGuild(['7001', '7002']);
  await cc.addEntry(guild, '7001', 'None', 'Initiate');
  assert.strictEqual(ccDisk.entries.length, 0, 'no entry for the departed member');
  await cc.addEntry(guild, '7001', 'Initiate', 'Remove');
  assert.strictEqual(ccDisk.entries.length, 1, 'Remove entries are exempt by design');
  await cc.addEntry(guild, '7002', 'None', 'Initiate');
  assert.strictEqual(ccDisk.entries.length, 2, 'present member files normally');
});

test('cc guard: provably absent (fetch says unknown member) blocks; batch excludes the departed from handled', async () => {
  reset();
  membershipFixture = { '7002': { standing: 'member' } };
  const guild = fakeGuild(['7002']);
  await cc.addEntry(guild, '7003', 'None', 'Initiate'); // no record, not in guild
  assert.strictEqual(ccDisk.entries.length, 0, 'absent user gets no entry');
  const handled = await cc.addEntriesBatch(guild, [
    { userId: '7002', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set' },
    { userId: '7003', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set' },
  ]);
  assert.deepStrictEqual(handled.map((h) => h.userId), ['7002'], 'only the present member is handled');
  assert.strictEqual(ccDisk.entries.length, 1);
});

// ---- I. kick classification ----------------------------------------------
function leaveMember(id, fetchAuditLogs) {
  const guild = { id: GID, channels: { cache: new Collection() }, roles: { cache: new Collection() } };
  if (fetchAuditLogs) guild.fetchAuditLogs = fetchAuditLogs;
  return { id, displayName: 'Leaver', user: { username: 'leaver', bot: false }, guild, roles: { cache: new Collection() } };
}

test('kick classification: kick entry in the audit log reads as kick', async () => {
  const member = leaveMember('8001', async () => ({
    entries: new Collection([['a', { target: { id: '8001' }, createdTimestamp: Date.now() }]]),
  }));
  assert.strictEqual(await lc.classifyLeave(member, { auditDelayMs: 0 }), 'kick');
});

test('kick classification: no kick entry reads voluntary; unreadable log reads unknown; no surface reads voluntary', async () => {
  const empty = leaveMember('8002', async () => ({ entries: new Collection() }));
  assert.strictEqual(await lc.classifyLeave(empty, { auditDelayMs: 0 }), 'voluntary');
  const broken = leaveMember('8003', async () => { throw new Error('Missing Permissions'); });
  assert.strictEqual(await lc.classifyLeave(broken, { auditDelayMs: 0 }), 'unknown');
  const noSurface = leaveMember('8004', null);
  assert.strictEqual(await lc.classifyLeave(noSurface, { auditDelayMs: 0 }), 'voluntary');
});

test('kick case: rejoin posts the staff offer instead of auto-restoring', async () => {
  reset();
  membershipFixture = { '8005': { standing: 'member' } };
  const member = leaveMember('8005', async () => ({
    entries: new Collection([['a', { target: { id: '8005' }, createdTimestamp: Date.now() }]]),
  }));
  member.roles = { cache: new Collection() };
  const client = { guilds: { cache: new Collection([[GID, member.guild]]) }, channels: { fetch: async () => thread } };
  member.guild.client = client;
  const opened = await lc.onMemberLeave(client, member, { auditDelayMs: 0 });
  assert.strictEqual(opened, true);
  const theCase = lc.getCase('8005');
  assert.ok(theCase && theCase.leaveKind === 'kick', 'case carries the kick classification');
  const rejoin = { id: '8005', displayName: 'Leaver', user: { username: 'leaver', bot: false }, guild: member.guild, roles: { cache: new Collection(), add: async () => {} } };
  const offered = await lc.onMemberRejoin(client, rejoin);
  assert.strictEqual(offered, true);
  assert.ok(lc.getCase('8005'), 'case stays open for a staff tap');
  assert.strictEqual(membershipFixture['8005'].standing, 'left', 'standing was not auto-restored');
  assert.ok(sends.some((m) => typeof m.content === 'string' && m.content.includes('back in the server')), 'the offer posted');
});

// ---- B. reconcile ----------------------------------------------------------
test('reconcile: a recorded member missing from a fresh fetch gets full leave processing', async () => {
  reset();
  membershipFixture = { '9001': { standing: 'member' }, '9002': { standing: 'member' } };
  const present = { id: '9002', displayName: 'Stayer', user: { username: 'stayer', bot: false }, roles: { cache: new Collection() } };
  const guild = {
    id: GID, client: {},
    members: {
      cache: new Collection([['9002', present]]),
      fetch: async (id) => {
        if (id === undefined) return new Collection([['9002', present]]);
        if (id === '9002') return present;
        const e = new Error('Unknown Member'); e.code = 10007; throw e;
      },
    },
    channels: { cache: new Collection() },
    roles: { cache: new Collection() },
  };
  const client = { guilds: { cache: new Collection([[GID, guild]]) }, channels: { fetch: async () => thread } };
  guild.client = client;
  const out = await lc.reconcileMembership(client, guild, {});
  assert.deepStrictEqual(out.leftProcessed, ['9001']);
  assert.strictEqual(membershipFixture['9001'].standing, 'left');
  assert.ok(lc.getCase('9001'), 'a case opened for the missed departure');
  assert.strictEqual(membershipFixture['9002'].standing, 'member', 'the present member is untouched');
});

// ---- B. day-7 close presence ----------------------------------------------
test('day-7 close: a leave case never closes under someone sitting in the server', async () => {
  reset();
  const now = Date.now();
  casesFixture = {
    '9101': { openedAt: now - 8 * 24 * 3600 * 1000, openedBy: 'leave', by: null, name: 'Back', rsns: [], priorStanding: 'member', priorLink: null, priorRank: null, priorRoleIds: [] },
  };
  lc.saveCases(casesFixture);
  const member = { id: '9101', displayName: 'Back', user: { username: 'back', bot: false }, roles: { cache: new Collection(), add: async () => {} } };
  const guild = {
    id: GID, client: {},
    members: { cache: new Collection([['9101', member]]), fetch: async () => member },
    channels: { cache: new Collection() },
    roles: { cache: new Collection() },
  };
  const client = { guilds: { cache: new Collection([[GID, guild]]) }, channels: { fetch: async () => thread } };
  guild.client = client;
  membershipFixture = { '9101': { standing: 'left' } };
  const closed = await lc.closeExpiredCases(client, guild, now);
  assert.deepStrictEqual(closed, [], 'nothing closed under a present member');
  assert.strictEqual(membershipFixture['9101'].standing, 'member', 'the present member was restored instead');
  assert.ok(!lc.getCase('9101'), 'the case closed by restoring, not by the day-7 sweep');
});

// ---- C. cleanup notices with nothing for staff to do (Dec 21, 2026) -------
test('cleanup notices: the day-7 close and a finished restore post nothing; a rejoin that needs a person still offers Restore', async () => {
  reset();
  const now = Date.now();
  const mk = (over) => ({ openedAt: now - 8 * 24 * 3600 * 1000, openedBy: 'leave', by: null, name: 'Gone', rsns: [], priorStanding: 'member', priorLink: null, priorRank: null, priorRoleIds: [], ...over });
  casesFixture = { '9201': mk(), '9202': mk({ openedAt: now }), '9203': mk({ openedAt: now, openedBy: 'panel' }) };
  lc.saveCases(casesFixture);
  membershipFixture = { '9201': { standing: 'left' }, '9202': { standing: 'left' }, '9203': { standing: 'left' } };
  const guild = {
    id: GID, client: {},
    members: { cache: new Collection(), fetch: async () => { throw Object.assign(new Error('Unknown Member'), { code: 10007 }); } },
    channels: { cache: new Collection() }, roles: { cache: new Collection() },
  };
  const client = { guilds: { cache: new Collection([[GID, guild]]) }, channels: { fetch: async () => thread } };
  guild.client = client;
  const person = (id) => ({ id, guild, displayName: 'Gone', user: { username: 'gone', bot: false }, roles: { cache: new Collection(), add: async () => {} } });
  assert.deepStrictEqual(await lc.closeExpiredCases(client, guild, now), ['9201']);
  assert.strictEqual(await lc.onMemberRejoin(client, person('9202')), true, 'restored');
  // The assertion covers cleanup NOTICES (the Dec 21, 2026 rule).
  // Case-card renders are a separate surface since Dec 24, 2026
  // (leaver tracking design B): the leg gate gives a cardless
  // case its card, and the card's own tests pin its posts. Filter
  // the card renders out; every other post stays covered.
  const notices = sends.filter((p) => !/^\*\*Leaver case —|^\*\*[^\n]+\nLeft <t:/.test(p.content || ''));
  assert.ok(!notices.some((p) => /Gone/.test(p.content || '')), `no post for either: ${JSON.stringify(notices)}`);
  sends.length = 0;
  await lc.onMemberRejoin(client, person('9203'));
  assert.strictEqual(sends.length, 1);
  assert.ok(JSON.stringify(sends[0].components).includes('cleanup:restore:9203'));
});

(async () => {
  for (const fn of queue) await fn();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
