// Tests for the Dec 9, 2026 fix pass over the stale-state batch:
// the reconcile brake (N1), offer-once (N2), failure surfacing,
// downtime kick classification, the restore/rejoin race narrowings
// (N5/N6), the champions guard-clear narrowing (N3), the scheduler
// running-set sharing, the WOM settle freshness check, and the bump
// panel re-creation. Run with: node test/stale-state-fix-pass-tests.js
// Stubs only: in-memory store, fake guilds/channels. No Discord, no
// WOM, no real data/ writes (the runner's sandbox owns data/).
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Collection } = require('discord.js');

const GID = require('../src/config').guildId;
let membershipFixture = {};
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
};

// ---- channel / module stubs --------------------------------------------
const sends = [];
const thread = {
  id: 'thread-1',
  send: async (m) => { sends.push(m); return { id: `m${sends.length}`, edit: async () => {}, delete: async () => {} }; },
  messages: { fetch: async () => { const e = new Error('Unknown Message'); e.code = 10008; throw e; } },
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
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = {
  id: womPath, filename: womPath, loaded: true,
  exports: { getGroupCompetitions: async () => [], getCompetition: async () => null, getGroupMembers: async () => [], getStats: async () => null },
};
// cc-checklist stub: load() reads a test-owned panel, addEntry
// records filings, and removeEntriesForUser carries a hook so a
// test can land a "newer case" in the middle of a restore (N5).
let ccRemoveHook = null;
let ccPanel = { entries: [], messageId: null, page: 0 };
const ccFiledEntries = [];
const ccPath = require.resolve('../src/cc-checklist');
require.cache[ccPath] = {
  id: ccPath, filename: ccPath, loaded: true,
  exports: {
    load: () => JSON.parse(JSON.stringify(ccPanel)),
    addEntry: async (g, userId, oldRank, newRank) => { ccFiledEntries.push({ userId, oldRank, newRank }); },
    addRsEntry: async () => {},
    addEntriesBatch: async () => [],
    removeEntriesForUser: async () => { if (ccRemoveHook) ccRemoveHook(); },
    dropWomEntries: async () => {},
    refreshChecklist: async () => {},
  },
};
const champPath = require.resolve('../src/competitions/champions');
const realChampions = require('../src/competitions/champions');
require.cache[champPath].exports = { ...realChampions, clearFiledGuardsForRemoved: () => 0 };
const pluginPath = require.resolve('../src/website/plugin-connect');
require.cache[pluginPath] = {
  id: pluginPath, filename: pluginPath, loaded: true,
  exports: { revokeCodeFor: () => {}, archiveRecordsFor: () => {} },
};
const rosterPath = require.resolve('../src/competitions/comp-roster');
require.cache[rosterPath] = {
  id: rosterPath, filename: rosterPath, loaded: true,
  exports: { scheduleRefresh: () => {} },
};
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

const lc = require('../src/leavers/leaver-cleanup');
const jobs = require('../src/jobs');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => {
  membershipFixture = {}; casesFixture = {}; sends.length = 0; ccRemoveHook = null;
  ccPanel = { entries: [], messageId: null, page: 0 }; ccFiledEntries.length = 0;
};

function fakeGuild({ present = [], fetchImpl = null, auditLogs = null } = {}) {
  const cache = new Collection(present.map((m) => [m.id, m]));
  const guild = {
    id: GID,
    members: {
      cache,
      fetch: fetchImpl || (async (id) => {
        if (id === undefined) return new Collection(present.map((m) => [m.id, m]));
        const m = present.find((x) => x.id === id);
        if (m) return m;
        const e = new Error('Unknown Member'); e.code = 10007; throw e;
      }),
    },
    channels: { cache: new Collection() },
    roles: { cache: new Collection() },
  };
  if (auditLogs) guild.fetchAuditLogs = auditLogs;
  return guild;
}
const fakeClient = (guild) => ({ guilds: { cache: new Collection(guild ? [[GID, guild]] : []) }, channels: { fetch: async () => thread } });
const memberObj = (id) => ({ id, displayName: `User ${id}`, user: { username: `user${id}`, bot: false }, roles: { cache: new Collection(), add: async () => {} } });

// ---- N1: the reconcile brake ---------------------------------------------
test('reconcile brake: a bad member list processes nothing and alerts', async () => {
  reset();
  for (let i = 0; i < 12; i++) membershipFixture[`b${i}`] = { standing: 'member', at: Date.now() };
  const stayer = memberObj('b0');
  const guild = fakeGuild({ present: [stayer, memberObj('b1')] });
  const out = await lc.reconcileMembership(fakeClient(guild), guild, {});
  assert.strictEqual(out.aborted, true, 'the run aborted');
  assert.deepStrictEqual(out.leftProcessed, [], 'no leaves processed');
  assert.strictEqual(Object.keys(casesFixture).length, 0, 'no cases opened');
  assert.strictEqual(membershipFixture.b5.standing, 'member', 'standings untouched');
});

test('reconcile brake: a mass-leave count over the cap aborts even with a full list', async () => {
  reset();
  for (let i = 0; i < 8; i++) membershipFixture[`c${i}`] = { standing: 'member', at: Date.now() };
  // 20 present members (coverage fine) but 6 recorded members gone.
  const present = [];
  for (let i = 0; i < 20; i++) present.push(memberObj(`x${i}`));
  present.push(memberObj('c0'), memberObj('c1'));
  const guild = fakeGuild({ present });
  const out = await lc.reconcileMembership(fakeClient(guild), guild, {});
  assert.strictEqual(out.aborted, true);
  assert.strictEqual(Object.keys(casesFixture).length, 0, 'no cases opened');
});

test('reconcile: a failed member fetch throws instead of acting on a stale list', async () => {
  reset();
  membershipFixture = { d1: { standing: 'member', at: Date.now() } };
  const guild = fakeGuild({ fetchImpl: async () => { throw new Error('gateway down'); } });
  await assert.rejects(() => lc.reconcileMembership(fakeClient(guild), guild, { retryDelaysMs: [] }), /member fetch failed/);
  assert.strictEqual(Object.keys(casesFixture).length, 0, 'nothing processed');
});

test('reconcile: transient fetch failures are retried with fresh fetches', async () => {
  reset();
  membershipFixture = { d1: { standing: 'member', at: Date.now() } };
  let fullFetches = 0;
  const guild = fakeGuild({
    fetchImpl: async (id) => {
      if (id !== undefined) return memberObj(id);
      fullFetches += 1;
      if (fullFetches <= 2) throw new Error('gateway resuming');
      return new Collection([['d1', memberObj('d1')]]);
    },
  });
  const out = await lc.reconcileMembership(fakeClient(guild), guild, { retryDelaysMs: [0, 0] });
  assert.strictEqual(fullFetches, 3, 'two retries fetched again');
  assert.deepStrictEqual(out.leftProcessed, [], 'nothing processed for a present member');
});

// ---- Downtime kick classification -----------------------------------------
test('reconcile: a downtime kick is classified from the audit log, not auto-restorable', async () => {
  reset();
  membershipFixture = { e1: { standing: 'member', at: Date.now() - 1000 } };
  const auditLogs = async () => ({
    entries: new Collection([['a', { target: { id: 'e1' }, createdTimestamp: Date.now() }]]),
  });
  const guild = fakeGuild({ present: [], auditLogs });
  const out = await lc.reconcileMembership(fakeClient(guild), guild, {});
  assert.deepStrictEqual(out.leftProcessed, ['e1']);
  const theCase = lc.getCase('e1');
  assert.ok(theCase, 'case opened');
  assert.strictEqual(theCase.leaveKind, 'kick', 'the downtime departure carries the kick classification');
});

// ---- N2: offers post once ---------------------------------------------------
test('reconcile: a panel-case restore offer posts once, never per boot', async () => {
  reset();
  const now = Date.now();
  membershipFixture = { f1: { standing: 'left', at: now } };
  casesFixture = {
    f1: { openedAt: now - 3600 * 1000, openedBy: 'panel', by: 'staff', name: 'Panel Case', rsns: [], priorStanding: 'member', priorLink: null, priorRank: null, priorRoleIds: [] },
  };
  lc.saveCases(casesFixture);
  const guild = fakeGuild({ present: [memberObj('f1')] });
  const client = fakeClient(guild);
  const first = await lc.reconcileMembership(client, guild, { offerPanel: true });
  assert.deepStrictEqual(first.offered, ['f1']);
  const offersAfterFirst = sends.filter((m) => typeof m.content === 'string' && m.content.includes('back in the server')).length;
  assert.strictEqual(offersAfterFirst, 1, 'one offer posted');
  const second = await lc.reconcileMembership(client, guild, { offerPanel: true });
  assert.deepStrictEqual(second.offered, [], 'the second boot offers nothing');
  const offersAfterSecond = sends.filter((m) => typeof m.content === 'string' && m.content.includes('back in the server')).length;
  assert.strictEqual(offersAfterSecond, 1, 'still exactly one offer');
});

// ---- N6: rejoin inside the classification window -----------------------------
test('leave handling: a member who rejoined during classification gets no case', async () => {
  reset();
  membershipFixture = { g1: { standing: 'member', at: Date.now() } };
  const member = memberObj('g1');
  const guild = fakeGuild({ present: [member], auditLogs: async () => ({ entries: new Collection() }) });
  member.guild = guild;
  const opened = await lc.onMemberLeave(fakeClient(guild), member, { auditDelayMs: 0 });
  assert.strictEqual(opened, false, 'no case opened for a present member');
  assert.ok(!lc.getCase('g1'), 'no case on file');
  assert.strictEqual(membershipFixture.g1.standing, 'member');
});

// ---- N5: restore deletes only its own case ------------------------------------
test('restore: a newer case opened mid-restore is not deleted by the restore', async () => {
  reset();
  const t1 = Date.now() - 5000;
  membershipFixture = { h1: { standing: 'left', at: t1 } };
  casesFixture = {
    h1: { openedAt: t1, openedBy: 'leave', leaveKind: 'voluntary', by: null, name: 'Racer', rsns: [], priorStanding: 'member', priorLink: null, priorRank: null, priorRoleIds: [] },
  };
  lc.saveCases(casesFixture);
  // While the restore is sweeping the checklist, a fresh leave
  // lands and opens a newer case for the same person.
  ccRemoveHook = () => {
    casesFixture.h1 = { ...casesFixture.h1, openedAt: t1 + 4000 };
  };
  const member = memberObj('h1');
  const guild = fakeGuild({ present: [member] });
  member.guild = guild;
  const restored = await lc.restoreCase(fakeClient(guild), guild, 'h1', member);
  assert.strictEqual(restored, true);
  const still = lc.getCase('h1');
  assert.ok(still, 'the newer case survived the restore');
  assert.strictEqual(still.openedAt, t1 + 4000, 'and it is the newer one');
});

// ---- The Restore button answers first (Dec 21, 2026) ----------------------------
test('Restore button: answers before the fetch and the restore, then edits in the result', async () => {
  reset();
  const at = Date.now() - 5000;
  membershipFixture = { rb1: { standing: 'left', at } };
  casesFixture = {
    rb1: { openedAt: at, openedBy: 'leave', leaveKind: 'voluntary', by: null, name: 'Back', rsns: [], priorStanding: 'member', priorLink: null, priorRank: null, priorRoleIds: [] },
  };
  lc.saveCases(casesFixture);
  const log = [];
  const member = memberObj('rb1');
  const guild = fakeGuild({ present: [member] });
  member.guild = guild;
  const realFetch = guild.members.fetch;
  guild.members.fetch = async (...a) => { log.push('fetch'); return realFetch(...a); };
  const ix = {
    customId: 'cleanup:restore:rb1', client: fakeClient(guild), guild, user: { id: 'staff' },
    member: { permissions: { has: () => true }, roles: { cache: new Collection() } },
    memberPermissions: { has: () => true },
    deferReply: async (o) => { assert.strictEqual(o.ephemeral, true); log.push('ack'); },
    editReply: async (m) => { log.push('edit'); ix.said = m; },
    reply: async () => { throw new Error('answered late'); },
  };
  await lc.handleCleanupButton(ix);
  assert.strictEqual(log[0], 'ack', 'answered before any work');
  assert.strictEqual(log[log.length - 1], 'edit');
  assert.match(ix.said.content, /is restored/);
  // Someone who is not in the server: same order, case kept.
  casesFixture = { rb2: { ...casesFixture.rb1, openedAt: at, openedBy: 'leave', rsns: [], priorRoleIds: [] } };
  log.length = 0;
  await lc.handleCleanupButton({ ...ix, customId: 'cleanup:restore:rb2', editReply: async (m) => { log.push('edit'); ix.said = m; } });
  assert.strictEqual(log[0], 'ack');
  assert.match(ix.said.content, /not in the server right now/);
});

// ---- Restore re-files swept entries --------------------------------------------
test('restore: a rank-up entry swept at leave is re-filed on restore', async () => {
  reset();
  membershipFixture = { i1: { standing: 'member', at: Date.now() } };
  const member = memberObj('i1');
  const guild = fakeGuild({ present: [], auditLogs: async () => ({ entries: new Collection() }) });
  member.guild = guild;
  const client = fakeClient(guild);
  // Seed a pending rank-up entry on the (stubbed) panel, then leave.
  ccPanel = { entries: [{ id: 'i1:Adept:1', userId: 'i1', oldRank: 'Initiate', newRank: 'Adept', at: 1, held: false }], messageId: null, page: 0 };
  const opened = await lc.onMemberLeave(client, member, { auditDelayMs: 0 });
  assert.strictEqual(opened, true, 'case opened');
  const theCase = lc.getCase('i1');
  assert.ok(theCase && Array.isArray(theCase.sweptEntries) && theCase.sweptEntries.length === 1, 'the swept entry rides on the case');
  await lc.restoreCase(client, guild, 'i1', member);
  assert.ok(
    ccFiledEntries.some((f) => f.userId === 'i1' && f.oldRank === 'Initiate' && f.newRank === 'Adept'),
    `the rank-up was re-filed (filed: ${JSON.stringify(ccFiledEntries)})`,
  );
});

// ---- N3: champions guard-clear narrowing ---------------------------------------
test('champions: the guard-clear touches only the newest comp of the kind', async () => {
  // The module cache holds a stubbed champions (for leaver-cleanup);
  // this test grades the REAL guard-clear captured before stubbing.
  const DAY = 24 * 3600 * 1000;
  const now = Date.now();
  const recorded = [
    { id: 1, title: 'Oath Forsaken Launch: ROTW', perMetric: {}, endsAt: new Date(now - 40 * DAY).toISOString(), ccFiled: ['u1'], ccTitleOff: [] },
    { id: 2, title: 'Oath Forsaken Launch: ROTW', perMetric: {}, endsAt: new Date(now - 20 * DAY).toISOString(), ccFiled: ['u1'], ccTitleOff: [] },
  ];
  const cleared = realChampions.clearFiledGuardsForRemoved(
    [{ userId: 'u1', newRank: 'ROTW Winner' }],
    { recorded },
  );
  assert.strictEqual(cleared, 1, 'exactly one guard cleared');
  assert.deepStrictEqual(recorded[0].ccFiled, ['u1'], 'the older comp keeps its guard');
  assert.deepStrictEqual(recorded[1].ccFiled, [], 'the newest comp is the one cleared');
});

// ---- Scheduler running set -------------------------------------------------------
test('scheduler: acquire blocks a second runner until release', async () => {
  const scheduler = jobs.createDueScheduler({ table: [], run: async () => {}, runSync: () => {}, readStatus: () => ({}) });
  assert.strictEqual(scheduler.acquire('seniority'), true);
  assert.strictEqual(scheduler.acquire('seniority'), false, 'second acquire refused');
  const ran = await scheduler.runJob({ name: 'seniority', fn: async () => {} });
  assert.strictEqual(ran, false, 'runJob refuses while the slot is held');
  scheduler.release('seniority');
  assert.strictEqual(scheduler.acquire('seniority'), true, 'the slot frees on release');
  scheduler.release('seniority');
});

// ---- WOM settle freshness ---------------------------------------------------------
test('wom settle: a stale case clears WITHOUT settling its names; a live one settles', async () => {
  const womSync = require('../src/wom-sync/wom-sync-alerts');
  const { loadSettled, isRsnSettled } = require('../src/wom-sync/sync-settled');
  const stale = await womSync.settleCase({}, { kind: 'missing', key: 'missing:u1:stale', settle: ['Stale Name Fp'] }, new Set(['missing:u2:other']));
  assert.strictEqual(stale.result, 'cleared');
  assert.strictEqual(isRsnSettled(loadSettled(), 'Stale Name Fp'), false, 'the stale case settled nothing');
  const live = await womSync.settleCase({}, { kind: 'missing', key: 'missing:u1:live', settle: ['Live Name Fp'] }, new Set(['missing:u1:live']));
  assert.strictEqual(live.result, 'cleared');
  assert.strictEqual(isRsnSettled(loadSettled(), 'Live Name Fp'), true, 'the live case settled its name');
});

// ---- Bump panel re-creation ----------------------------------------------------------
test('bump tool: a hand-deleted public panel is re-created on the next ensure', async () => {
  const bump = require('../src/community/bump-tool');
  const cfg = require('../src/config');
  const stateFile = path.join(__dirname, '..', 'data', 'bump-tool.json');
  fs.writeFileSync(stateFile, JSON.stringify({ publicPanelMessageId: 'ghost-panel', lastPublicRender: 'stale-render' }));
  const panelMsg = { id: 'new-panel', pin: async () => {}, edit: async () => {} };
  const channel = {
    id: cfg.bumpTool.publicChannelId,
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object' && arg.limit) return new Collection();
        if (arg === 'new-panel') return panelMsg;
        const e = new Error('Unknown Message'); e.code = 10008; throw e;
      },
    },
    send: async () => panelMsg,
  };
  const client = {
    channels: {
      fetch: async (id) => {
        if (id === cfg.bumpTool.publicChannelId) return channel;
        const e = new Error('Unknown Channel'); e.code = 10003; throw e;
      },
    },
    guilds: { cache: new Collection() },
  };
  await bump.ensureBumpTool(client);
  const after = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.strictEqual(after.publicPanelMessageId, 'new-panel', 'a fresh panel replaced the deleted one');
});

(async () => {
  for (const fn of queue) await fn();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
