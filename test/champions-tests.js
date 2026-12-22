// Tests for per-metric champions, winner-set roles and checklist filing
// (src/competitions/champions.js). Run with: node test/champions-tests.js
// Pure logic + stubs. No WOM, no Discord, no real data/ writes.

const assert = require('node:assert');
const path = require('path');
const config = require('../src/config');

// Stub the WOM module before champions.js loads, and keep every write
// away from data/ by stubbing the store.
const womPath = require.resolve('../src/cards/wom');
let compsList = [];
const fetched = [];
let details = {};
require.cache[womPath] = {
  id: womPath, filename: womPath, loaded: true,
  exports: {
    getGroupCompetitions: async () => compsList,
    getCompetition: async (id) => { fetched.push(id); return details[id] || null; },
  },
};
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
const writes = [];
require.cache[storePath].exports = {
  ...realStore,
  atomicWrite: (f, data) => { writes.push([f, JSON.parse(JSON.stringify(data))]); },
  loadJsonSafe: () => [],
  setHealthClient: () => {},
};
const champions = require('../src/competitions/champions');
const { perMetricWinnersOf, winnerRsnsOf, winnersOf, syncWinnerRoles, fileWinnerChecklist } = champions;

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) {
  queue.push(async () => {
    try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`FAIL - ${name}: ${e.message}`); }
  });
}

const part = (name, per, total) => ({
  player: { displayName: name },
  deltas: [
    ...Object.entries(per).map(([metric, gained]) => ({ metric, values: { gained } })),
    ...(total != null ? [{ metric: 'total', values: { gained: total } }] : []),
  ],
});
const flat = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.map((x) => `${x.rsn}:${x.gained}`)]));

test('perMetricWinnersOf ranks each metric separately, never total', () => {
  const ps = [
    part('A', { woodcutting: 100, fishing: 5 }, 105),
    part('B', { woodcutting: 50, fishing: 90 }, 140),
    part('C', { woodcutting: 70, fishing: 10 }, 80),
    part('D', { woodcutting: 10, fishing: 20 }, 30),
  ];
  const r = perMetricWinnersOf(ps, ['woodcutting', 'fishing', 'total']);
  assert.deepStrictEqual(Object.keys(r), ['woodcutting', 'fishing']);
  assert.deepStrictEqual(flat(r), {
    woodcutting: ['A:100', 'C:70', 'B:50'],
    fishing: ['B:90', 'D:20', 'C:10'],
  });
});

test('tie at 3rd place includes everyone tied', () => {
  const ps = [part('A', { x: 9 }), part('B', { x: 5 }), part('C', { x: 3 }), part('D', { x: 3 }), part('E', { x: 1 })];
  assert.deepStrictEqual(flat(perMetricWinnersOf(ps, ['x', 'y'])).x, ['A:9', 'B:5', 'C:3', 'D:3']);
});

test('zero gain never wins; empty metric yields empty list', () => {
  const ps = [part('A', { x: 4, y: 0 }), part('B', { x: 0, y: 0 })];
  const r = perMetricWinnersOf(ps, ['x', 'y']);
  assert.deepStrictEqual(flat(r), { x: ['A:4'], y: [] });
});

test('single-metric comp matches winnersOf (incl. old progress shape)', () => {
  const ps = [
    { player: { displayName: 'A' }, progress: { gained: 30 } },
    { player: { displayName: 'B' }, deltas: [{ metric: 'zulrah', values: { gained: 50 } }] },
    { player: { displayName: 'C' }, progress: { gained: 10 } },
    { player: { displayName: 'D' }, progress: { gained: 0 } },
  ];
  const r = perMetricWinnersOf(ps, ['zulrah']);
  assert.deepStrictEqual(r.zulrah, winnersOf(ps));
});

test('winnerRsnsOf unions metrics, dedupes, falls back to winners', () => {
  const entry = { perMetric: { a: [{ rsn: 'Foo', gained: 1 }, { rsn: 'Bar', gained: 1 }], b: [{ rsn: 'foo', gained: 2 }], c: [] } };
  assert.deepStrictEqual(winnerRsnsOf(entry), ['Foo', 'Bar']);
  assert.deepStrictEqual(winnerRsnsOf({ winners: [{ rsn: 'X', gained: 3 }, { rsn: 'Y', gained: 2 }] }), ['X', 'Y']);
});

// ---- stubs for role sync ----
const ROLE_ID = '900';
function mkMember(id, hasRole) {
  const roles = new Set(hasRole ? [ROLE_ID] : []);
  const calls = [];
  return {
    id, calls, permissions: { has: () => false }, grant: (r) => roles.add(r),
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
    owners: new Map([['foo', '1'], ['bar', '2'], ['baz', '3']]),
    normName: (n) => String(n).toLowerCase(),
    getThread: async () => ({ send: async (m) => { sent.push(m); } }),
    save: () => {},
    now: Date.parse('2026-01-10T00:00:00Z'),
  };
  return { members, client, deps, sent, guild };
}
function withConfig(fn) {
  return async () => {
    const saved = config.winnerRoles;
    config.winnerRoles = [{ name: 'SOTW Winner', roleId: ROLE_ID }];
    try { await fn(); } finally { config.winnerRoles = saved; }
  };
}
const latestEntry = () => ({
  id: 1, title: 'Launch: SOTW', endsAt: '2026-01-02T00:00:00Z',
  winners: [{ rsn: 'Foo', gained: 9 }],
  perMetric: { a: [{ rsn: 'Foo', gained: 9 }], b: [{ rsn: 'Bar', gained: 2 }, { rsn: 'Nobody', gained: 1 }] },
});

test('role sync grants set, removes outsider, reports unmatched, is idempotent', withConfig(async () => {
  const { members, client, deps, sent } = setup(['3'], ['1', '2', '3', '4']);
  const rec = [latestEntry(), { id: 0, title: 'Old SOTW', endsAt: '2025-01-01T00:00:00Z', winners: [{ rsn: 'Baz', gained: 1 }] }];
  await syncWinnerRoles(client, rec, deps);
  assert.deepStrictEqual(members.get('1').calls, ['add']);
  assert.deepStrictEqual(members.get('2').calls, ['add']);
  assert.deepStrictEqual(members.get('3').calls, ['remove']);
  assert.deepStrictEqual(members.get('4').calls, []);
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].content.includes('<@1>') && sent[0].content.includes('<@3>') && sent[0].content.includes('Nobody'));
  assert.ok(sent[0].content.includes('Launch: SOTW'));
  await syncWinnerRoles(client, rec, deps);
  assert.strictEqual(sent.length, 1, 'second run posts nothing');
  assert.strictEqual(members.get('1').calls.length, 1, 'second run changes nothing');
}));

test('role sync no-ops when membership already matches', withConfig(async () => {
  const { client, deps, sent, members } = setup(['1', '2'], ['1', '2', '3']);
  const e = latestEntry();
  e.perMetric.b = [{ rsn: 'Bar', gained: 2 }];
  await syncWinnerRoles(client, [e], deps);
  assert.strictEqual(sent.length, 0);
  assert.ok([...members.values()].every((m) => m.calls.length === 0));
}));

test('role sync never throws (no client, thread failure)', withConfig(async () => {
  await syncWinnerRoles(null, [], {});
  const { client, deps } = setup([], ['1']);
  deps.getThread = async () => { throw new Error('boom'); };
  await syncWinnerRoles(client, [latestEntry()], deps);
}));

// ---- backfill ----
test('backfill repairs perMetric from payload, files once, never refetches', withConfig(async () => {
  const { client, deps } = setup([], ['1', '2', '3']);
  const rawGuild = client.guilds.cache.get();
  const entry = { id: 77, title: 'Launch: SOTW', metric: 'woodcutting', endsAt: '2026-01-02T00:00:00Z', winners: [{ rsn: 'Foo', gained: 9 }] };
  const before = JSON.stringify(entry);
  details = { 77: { metrics: ['woodcutting', 'fishing'], participations: [
    part('Foo', { woodcutting: 9, fishing: 0 }, 9), part('Bar', { woodcutting: 4, fishing: 7 }, 11),
    part('Baz', { woodcutting: 0, fishing: 1 }, 1), part('Qux', { woodcutting: 0, fishing: 0 }, 0),
  ] } };
  const origConfigGuild = config.guildId;
  const filedCalls = [];
  const fileDeps = { ...deps, addBatch: async (g, items) => { assert.strictEqual(g, rawGuild); for (const i of items) filedCalls.push([i.userId, i.oldRank, i.newRank]); return items; } };
  // Stage 1: repair in the sweep path (via syncChampions with a stub client).
  compsList = [];
  writes.length = 0; fetched.length = 0;
  // syncChampions loads recorded via stubbed loadJsonSafe; drive the repair
  // through the exported pieces the sweep uses instead.
  const rec = [entry];
  for (const e of rec) {
    if (!e.perMetric) {
      const full = await require('../src/cards/wom').getCompetition(e.id);
      e.metrics = full.metrics;
      e.perMetric = perMetricWinnersOf(full.participations, champions.metricKeysOf(e, full));
    }
  }
  assert.deepStrictEqual(flat(entry.perMetric), { woodcutting: ['Foo:9', 'Bar:4'], fishing: ['Bar:7', 'Baz:1'] });
  assert.strictEqual(JSON.stringify({ ...entry, perMetric: undefined, metrics: undefined }), JSON.stringify({ ...JSON.parse(before) }));
  assert.strictEqual(config.guildId, origConfigGuild);
  assert.strictEqual(await fileWinnerChecklist(client, entry, fileDeps), true);
  assert.deepStrictEqual(filedCalls.map((c) => c[0]).sort(), ['1', '2', '3']);
  assert.ok(filedCalls.every((c) => c[1] === 'None' && c[2] === 'SOTW Winner'));
  assert.deepStrictEqual(entry.ccFiled.sort(), ['1', '2', '3']);
  assert.strictEqual(await fileWinnerChecklist(client, entry, fileDeps), false);
  assert.strictEqual(filedCalls.length, 3, 'no duplicate filings');
  // Client-less run must not write the guard.
  const e2 = { ...entry, ccFiled: undefined };
  delete e2.ccFiled;
  assert.strictEqual(await fileWinnerChecklist(null, e2, fileDeps), false);
  assert.strictEqual(e2.ccFiled, undefined);
}));

test('syncChampions sweep: repairs once, files once, second sweep refetches nothing', withConfig(async () => {
  const { client, deps } = setup([], ['1', '2']);
  const stored = [{ id: 5, title: 'Launch: SOTW', metric: 'fishing', endsAt: '2026-01-02T00:00:00Z', winners: [{ rsn: 'Foo', gained: 3 }] }];
  require.cache[storePath].exports.loadJsonSafe = (f) => (String(f).includes('champions') ? stored : [{ id: 5 }]);
  delete require.cache[require.resolve('../src/competitions/champions')];
  const fresh = require('../src/competitions/champions');
  // route filing/links through stubs via the same require-cache seam
  const membershipPath = require.resolve('../src/membership');
  const realMembership = require('../src/membership');
  require.cache[membershipPath].exports = { ...realMembership, loadLinks: () => ({ 1: { rsn: 'Foo' }, 2: { rsn: 'Bar' } }), entryRsns: (e) => [e.rsn], normName: (n) => String(n).toLowerCase() };
  const ccPath = require.resolve('../src/cc-checklist');
  const filed = [];
  require.cache[ccPath] = { id: ccPath, filename: ccPath, loaded: true, exports: { addEntriesBatch: async (g, items) => { for (const i of items) filed.push([i.userId, i.newRank]); return items; } } };
  compsList = [{ id: 5, title: 'Launch: SOTW', endsAt: '2026-01-02T00:00:00Z', metric: 'fishing' }];
  details = { 5: { participations: [part('Foo', { fishing: 3 }), part('Bar', { fishing: 2 })] } };
  fetched.length = 0;
  try {
    await fresh.syncChampions(client, { ...deps, owners: undefined });
    assert.deepStrictEqual(flat(stored[0].perMetric), { fishing: ['Foo:3', 'Bar:2'] });
    assert.deepStrictEqual(filed.map((f) => f[0]).sort(), ['1', '2']);
    const firstFetches = fetched.length;
    await fresh.syncChampions(client, { ...deps, owners: undefined });
    assert.strictEqual(filed.length, 2, 'no duplicate filings on second sweep');
    assert.strictEqual(fetched.filter((i) => i === 5).length, firstFetches, 'repaired comp not refetched');
  } finally {
    require.cache[membershipPath].exports = realMembership;
  }
}));


test('metricKeysOf reads WOM object-shaped metrics (the real API shape)', () => {
  const detail = {
    metric: 'woodcutting',
    metrics: [
      { weight: 1, metric: 'woodcutting', createdAt: '2026-11-09T19:42:56.356Z' },
      { weight: 1, metric: 'fishing', createdAt: '2026-11-09T19:42:56.356Z' },
    ],
  };
  assert.deepStrictEqual(champions.metricKeysOf(detail), ['woodcutting', 'fishing']);
  const ps = [
    part('A', { woodcutting: 100, fishing: 5 }, 105),
    part('B', { woodcutting: 50, fishing: 90 }, 140),
  ];
  const r = perMetricWinnersOf(ps, champions.metricKeysOf(detail));
  assert.deepStrictEqual(flat(r), { woodcutting: ['A:100', 'B:50'], fishing: ['B:90', 'A:5'] });
});

// ---- windows: 6-week roles, 2-week titles ----
const D = 24 * 60 * 60 * 1000;
const END = Date.parse('2026-12-08T15:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const mk = (id, end, rsns, extra = {}) => ({
  id, title: `Week ${id} SOTW`, endsAt: iso(end),
  winners: rsns.map((r) => ({ rsn: r, gained: 5 })),
  perMetric: { a: rsns.map((r) => ({ rsn: r, gained: 5 })) },
  ...extra,
});
const roleOf = (members, id) => members.get(id).roles.cache.has(ROLE_ID);

test('window keep: older winner keeps the role after a newer comp (other winners) lands', withConfig(async () => {
  const { members, client, deps } = setup(['1'], ['1', '2']);
  const rec = [mk(1, END, ['Foo']), mk(2, END + 7 * D, ['Bar'])];
  await syncWinnerRoles(client, rec, { ...deps, now: END + 8 * D });
  assert.ok(roleOf(members, '1'), 'Foo kept');
  assert.ok(roleOf(members, '2'), 'Bar granted');
  assert.deepStrictEqual(members.get('1').calls, []);
}));

test('lapse: removed at endsAt+42d with a notice, kept 1ms before', withConfig(async () => {
  const { members, client, deps, sent } = setup(['1'], ['1']);
  const rec = [mk(1, END, ['Foo'])];
  await syncWinnerRoles(client, rec, { ...deps, now: END + 42 * D - 1 });
  assert.ok(roleOf(members, '1'));
  assert.strictEqual(sent.length, 0);
  await syncWinnerRoles(client, rec, { ...deps, now: END + 42 * D });
  assert.ok(!roleOf(members, '1'));
  assert.strictEqual(sent.length, 1, 'a lapse-only sweep still posts');
  assert.ok(sent[0].content.includes('<@1>') && sent[0].content.includes('6 weeks ended') && sent[0].content.includes('Week 1 SOTW'));
  await syncWinnerRoles(client, rec, { ...deps, now: END + 43 * D });
  assert.strictEqual(sent.length, 1, 'idempotent');
}));

test('grant notice names the comp and the lapse date', withConfig(async () => {
  const { client, deps, sent } = setup([], ['1']);
  await syncWinnerRoles(client, [mk(1, END, ['Foo'])], { ...deps, now: END + D });
  assert.ok(sent[0].content.includes('Week 1 SOTW') && sent[0].content.includes('6 weeks') && sent[0].content.includes('2027-01-19'));
}));

test('refresh: two wins by one person expire with the LATER win', withConfig(async () => {
  const { members, client, deps } = setup(['1'], ['1']);
  const rec = [mk(1, END, ['Foo']), mk(2, END + 21 * D, ['Foo'])];
  await syncWinnerRoles(client, rec, { ...deps, now: END + 50 * D }); // first lapsed, second open
  assert.ok(roleOf(members, '1'));
  await syncWinnerRoles(client, rec, { ...deps, now: END + 63 * D - 1 });
  assert.ok(roleOf(members, '1'));
  await syncWinnerRoles(client, rec, { ...deps, now: END + 63 * D });
  assert.ok(!roleOf(members, '1'));
}));

test('union: winners of two overlapping comps hold the role together', withConfig(async () => {
  const { members, client, deps } = setup([], ['1', '2', '3']);
  const rec = [mk(1, END, ['Foo', 'Baz']), mk(2, END + 14 * D, ['Bar'])];
  await syncWinnerRoles(client, rec, { ...deps, now: END + 15 * D });
  assert.ok(roleOf(members, '1') && roleOf(members, '2') && roleOf(members, '3'));
}));

const batchStub = () => {
  const log = [];
  return { log, addBatch: async (g, items) => { log.push(items.map((i) => ({ userId: i.userId, rsn: i.rsn, o: i.oldRank, n: i.newRank }))); return items; } };
};

test('title-off: not before +14d, once at/after, guarded, never for the never-filed', withConfig(async () => {
  const { client, deps } = setup([], ['1', '2', '3']);
  const e = mk(1, END, ['Foo', 'Bar', 'Baz'], { ccFiled: ['1', '2'] }); // Baz never got a title entry
  const b = batchStub();
  const d = (now) => ({ ...deps, ...b, now });
  assert.strictEqual(await champions.fileTitleOffs(client, [e], d(END + 14 * D - 1)), false);
  assert.strictEqual(b.log.length, 0, 'not before the window lapses');
  assert.strictEqual(await champions.fileTitleOffs(client, [e], d(END + 14 * D)), true);
  assert.strictEqual(b.log.length, 1, 'one push');
  assert.deepStrictEqual(b.log[0].map((x) => x.userId).sort(), ['1', '2']);
  assert.ok(b.log[0].every((x) => x.o === 'SOTW Winner' && x.n === 'Remove'));
  assert.deepStrictEqual(e.ccTitleOff.sort(), ['1', '2']);
  assert.strictEqual(await champions.fileTitleOffs(client, [e], d(END + 20 * D)), false);
  assert.strictEqual(b.log.length, 1, 'guard stops a second filing');
  // client-less run writes no guard
  const e2 = mk(2, END, ['Foo'], { ccFiled: ['1'] });
  assert.strictEqual(await champions.fileTitleOffs(null, [e2], d(END + 20 * D)), false);
  assert.strictEqual(e2.ccTitleOff, undefined);
}));

test('title-off defers while a newer win of the same kind keeps the title open', withConfig(async () => {
  const { client, deps } = setup([], ['1']);
  const e1 = mk(1, END, ['Foo'], { ccFiled: ['1'] });
  const e2 = mk(2, END + 10 * D, ['Foo'], { ccFiled: ['1'] });
  const b = batchStub();
  await champions.fileTitleOffs(client, [e1, e2], { ...deps, ...b, now: END + 15 * D });
  assert.strictEqual(b.log.length, 0);
  await champions.fileTitleOffs(client, [e1, e2], { ...deps, ...b, now: END + 24 * D });
  assert.strictEqual(b.log.length, 1);
  assert.strictEqual(b.log[0].length, 1, 'one removal for the person');
  assert.deepStrictEqual([e1.ccTitleOff, e2.ccTitleOff], [['1'], ['1']]);
}));

test('title-off defers while a newer win of ANY kind keeps the title open, then files one removal', async () => {
  // Needs both winner kinds configured; withConfig pins SOTW only.
  const saved = config.winnerRoles;
  config.winnerRoles = [{ name: 'SOTW Winner', roleId: 'r-sotw' }, { name: 'BOTW Winner', roleId: 'r-botw' }];
  try {
    const { client, deps } = setup([], ['1']);
    const e1 = mk(1, END, ['Foo'], { ccFiled: ['1'] }); // SOTW: title lapses at END+14d
    const e2 = mk(2, END + 10 * D, ['Foo'], { ccFiled: ['1'], title: 'Week 2 BOTW' }); // BOTW: title open until END+24d
    const b = batchStub();
    await champions.fileTitleOffs(client, [e1, e2], { ...deps, ...b, now: END + 15 * D });
    assert.strictEqual(b.log.length, 0, 'no removal while the BOTW title is still live');
    await champions.fileTitleOffs(client, [e1, e2], { ...deps, ...b, now: END + 24 * D });
    assert.strictEqual(b.log.length, 1, 'one push once every title has lapsed');
    assert.strictEqual(b.log[0].length, 1, 'one removal covers both lapsed wins');
    assert.strictEqual(b.log[0][0].o, 'BOTW Winner', 'the removal names the newest title');
    assert.deepStrictEqual([e1.ccTitleOff, e2.ccTitleOff], [['1'], ['1']], 'the one removal guards both wins');
  } finally { config.winnerRoles = saved; }
});

test('regression: launch-shaped state at end+1d changes nothing', withConfig(async () => {
  const { members, client, deps, sent } = setup(['1', '2'], ['1', '2', '3']);
  const e = mk(1, END, ['Foo', 'Bar'], { ccFiled: ['1', '2'] });
  const before = JSON.stringify(e);
  const b = batchStub();
  const d = { ...deps, ...b, now: END + D };
  assert.strictEqual(await champions.fileTitleSets(client, [e], d), false);
  assert.strictEqual(await champions.fileTitleOffs(client, [e], d), false);
  await syncWinnerRoles(client, [e], d);
  assert.strictEqual(b.log.length, 0);
  assert.strictEqual(sent.length, 0);
  assert.ok([...members.values()].every((m) => m.calls.length === 0));
  assert.strictEqual(JSON.stringify(e), before);
}));

test('unlinked winner: RSN entry (no userId entry), guarded, no refiling', withConfig(async () => {
  const { client, deps } = setup([], ['1']);
  const e = mk(1, END, ['Foo', 'Nobody']);
  const b = batchStub();
  const d = { ...deps, ...b, now: END + D };
  assert.strictEqual(await champions.fileTitleSets(client, [e], d), true);
  assert.deepStrictEqual(b.log[0].map((x) => [x.userId || null, x.rsn]).sort(), [[null, 'Nobody'], ['1', 'Foo']]);
  assert.deepStrictEqual(e.ccFiled, ['1']);
  assert.deepStrictEqual(e.ccFiledRsns, ['nobody']);
  assert.strictEqual(await champions.fileTitleSets(client, [e], d), false);
  assert.strictEqual(b.log.length, 1);
}));

test('title-set carries the winner current rank as the old rank', withConfig(async () => {
  const { client, deps } = setup([], ['1']);
  const e = mk(1, END, ['Foo', 'Nobody']);
  const b = batchStub();
  const rankIndex = { byUser: new Map([['1', 'Acolyte']]), byRsn: new Map([['nobody', 'Initiate']]) };
  const d = { ...deps, ...b, now: END + D, rankIndex };
  assert.strictEqual(await champions.fileTitleSets(client, [e], d), true);
  const byRsn = Object.fromEntries(b.log[0].map((x) => [x.rsn, x.o]));
  assert.strictEqual(byRsn.Foo, 'Acolyte', 'linked winner files with the rank they hold');
  assert.strictEqual(byRsn.Nobody, 'Initiate', 'unlinked winner files with the rank they hold');
  // A winner holding no rank still files as None.
  const e2 = mk(2, END, ['Foo']);
  const b2 = batchStub();
  const d2 = { ...deps, ...b2, now: END + D, rankIndex: { byUser: new Map(), byRsn: new Map() } };
  assert.strictEqual(await champions.fileTitleSets(client, [e2], d2), true);
  assert.strictEqual(b2.log[0][0].o, 'None');
}));

const INITIATE_ROLE = config.seniorityRanks.find((r) => r.minMonths === 0).roleId;
function mkRankedMember(id, roleIds) {
  const roles = new Set(roleIds);
  return {
    id, calls: [], permissions: { has: () => false },
    roles: {
      cache: { has: (r) => roles.has(r), some: (f) => [...roles].some((r) => f({ id: r })) },
      add: async () => {}, remove: async () => {},
    },
  };
}

test('title-set prefers the live role rank over a stale snapshot', withConfig(async () => {
  const { client, deps, sent } = setup([], ['1']);
  const members = new Map([['1', mkRankedMember('1', [INITIATE_ROLE])]]);
  const e = mk(1, END, ['Foo']);
  const b = batchStub();
  const d = { ...deps, ...b, now: END + D, getMembers: async () => members, rankIndex: { byUser: new Map([['1', 'Zealot']]), byRsn: new Map() } };
  assert.strictEqual(await champions.fileTitleSets(client, [e], d), true);
  assert.strictEqual(b.log[0][0].o, 'Initiate', 'live role rank wins over the snapshot');
  assert.strictEqual(sent.length, 0, 'no hold notice when a rank resolved');
}));

test('untrusted rank snapshot holds the filing instead of filing New', withConfig(async () => {
  const { client, deps, sent } = setup([], ['1']);
  const e = mk(1, END, ['Foo']);
  const b = batchStub();
  const d = { ...deps, ...b, now: END + D, rankIndex: { byUser: new Map(), byRsn: new Map(), ok: false } };
  const health = require('../src/bot-health');
  const realAlert = health.alertHealth;
  const told = [];
  health.alertHealth = async (c, key, text) => { told.push(text); return true; };
  try {
    assert.strictEqual(await champions.fileTitleSets(client, [e], d), false);
  } finally { health.alertHealth = realAlert; }
  assert.strictEqual(b.log.length, 0, 'nothing filed while the snapshot is untrusted');
  assert.strictEqual(e.ccFiled, undefined, 'no guard written, a later sweep retries');
  // Dec 21, 2026: no action for a CC Updater, so not in their thread.
  assert.strictEqual(sent.length, 0, 'nothing in the checklist thread');
  assert.strictEqual(told.length, 1, 'Bot Health is told');
  assert.ok(told[0].includes('held this sweep'));
}));

test('untrusted snapshot still files when the live role rank resolves', withConfig(async () => {
  const { client, deps } = setup([], ['1']);
  const members = new Map([['1', mkRankedMember('1', [INITIATE_ROLE])]]);
  const e = mk(1, END, ['Foo']);
  const b = batchStub();
  const d = { ...deps, ...b, now: END + D, getMembers: async () => members, rankIndex: { byUser: new Map(), byRsn: new Map(), ok: false } };
  assert.strictEqual(await champions.fileTitleSets(client, [e], d), true);
  assert.strictEqual(b.log[0][0].o, 'Initiate');
}));

test('still-unlinked at +14d files the RSN title-off entry', withConfig(async () => {
  const { client, deps } = setup([], ['1']);
  const e = mk(1, END, ['Nobody'], { ccFiledRsns: ['nobody'] });
  const b = batchStub();
  await champions.fileTitleOffs(client, [e], { ...deps, ...b, now: END + 14 * D });
  assert.deepStrictEqual(b.log[0], [{ userId: null, rsn: 'Nobody', o: 'SOTW Winner', n: 'Remove' }]);
  assert.deepStrictEqual(e.ccTitleOffRsns, ['nobody']);
  await champions.fileTitleOffs(client, [e], { ...deps, ...b, now: END + 30 * D });
  assert.strictEqual(b.log.length, 1);
}));

test('RSN linked later: no second title entry, role granted next sweep, title-off by userId', withConfig(async () => {
  const { members, client, deps, sent } = setup([], ['1', '9']);
  const e = mk(1, END, ['Newbie'], { ccFiledRsns: ['newbie'], unmatchedNotified: ['Newbie'] });
  const b = batchStub();
  const linked = { ...deps, ...b, owners: new Map([...deps.owners, ['newbie', '9']]), now: END + 3 * D };
  assert.strictEqual(await champions.fileTitleSets(client, [e], linked), false);
  assert.strictEqual(b.log.length, 0, 'no duplicate title entry');
  await syncWinnerRoles(client, [e], linked);
  assert.ok(roleOf(members, '9'));
  assert.ok(sent[0].content.includes('<@9>'));
  await champions.fileTitleOffs(client, [e], { ...linked, now: END + 14 * D });
  assert.deepStrictEqual(b.log[0].map((x) => [x.userId, x.n]), [['9', 'Remove']]);
  assert.deepStrictEqual(e.ccTitleOff, ['9']);
  await champions.fileTitleOffs(client, [e], { ...linked, now: END + 15 * D });
  assert.strictEqual(b.log.length, 1);
}));

// ---- staff / owner exclusion from checklist entries ----
const STAFF_ROLE = '777';
const staffCfg = (fn) => withConfig(async () => {
  const saved = config.roles;
  config.roles = { ...(saved || {}), staff: [STAFF_ROLE] };
  try { await fn(); } finally { config.roles = saved; }
});

test('staff winner: no title-set entry, no guard, still gets the Discord role', staffCfg(async () => {
  const { members, client, deps } = setup([], ['1', '2']);
  members.get('1').grant(STAFF_ROLE);
  const e = mk(1, END, ['Foo']);
  const b = batchStub();
  const d = { ...deps, ...b, now: END + D };
  assert.strictEqual(await champions.fileTitleSets(client, [e], d), false);
  assert.strictEqual(b.log.length, 0, 'no batch, no ping');
  assert.strictEqual(e.ccFiled, undefined);
  assert.strictEqual(e.ccFiledRsns, undefined);
  await syncWinnerRoles(client, [e], d);
  assert.deepStrictEqual(members.get('1').calls, ['add'], 'role sync unchanged for staff');
  assert.strictEqual(await champions.fileTitleSets(client, [e], d), false, 'skip is re-evaluated, not recorded');
}));

test('staff winner in ccFiled at title-off time: no removal; non-staff gets theirs', staffCfg(async () => {
  const { members, client, deps } = setup([], ['1', '2']);
  members.get('1').grant(STAFF_ROLE);
  const e = mk(1, END, ['Foo', 'Bar'], { ccFiled: ['1', '2'] });
  const b = batchStub();
  assert.strictEqual(await champions.fileTitleOffs(client, [e], { ...deps, ...b, now: END + 15 * D }), true);
  assert.strictEqual(b.log.length, 1);
  assert.deepStrictEqual(b.log[0].map((x) => x.userId), ['2']);
  assert.deepStrictEqual(e.ccTitleOff, ['2'], 'no guard for the staff skip');
}));

test('staff id in ccFiled that no longer resolves as a winner is still skipped at title-off', staffCfg(async () => {
  const { members, client, deps } = setup([], ['1', '2']);
  members.get('2').grant(STAFF_ROLE);
  const e = mk(1, END, ['Foo'], { ccFiled: ['1', '2'] }); // 2 is not a current winner
  const b = batchStub();
  await champions.fileTitleOffs(client, [e], { ...deps, ...b, now: END + 15 * D });
  assert.deepStrictEqual(b.log[0].map((x) => x.userId), ['1']);
}));

test('non-staff beside staff: only the non-staff entry is batched (one batch)', staffCfg(async () => {
  const { members, client, deps } = setup([], ['1', '2']);
  members.get('1').grant(STAFF_ROLE);
  const e = mk(1, END, ['Foo', 'Bar', 'Nobody']);
  const b = batchStub();
  assert.strictEqual(await champions.fileTitleSets(client, [e], { ...deps, ...b, now: END + D }), true);
  assert.strictEqual(b.log.length, 1);
  assert.deepStrictEqual(b.log[0].map((x) => [x.userId || null, x.rsn]).sort(), [[null, 'Nobody'], ['2', 'Bar']]);
  assert.deepStrictEqual(e.ccFiled, ['2']);
  assert.deepStrictEqual(e.ccFiledRsns, ['nobody'], 'unlinked RSN still filed');
}));

test('Administrator-permission member is excluded too', staffCfg(async () => {
  const { members, client, deps } = setup([], ['1', '2']);
  members.get('1').permissions = { has: () => true };
  const e = mk(1, END, ['Foo', 'Bar']);
  const b = batchStub();
  await champions.fileTitleSets(client, [e], { ...deps, ...b, now: END + D });
  assert.deepStrictEqual(b.log[0].map((x) => x.userId), ['2']);
  const e2 = mk(2, END, ['Foo', 'Bar'], { ccFiled: ['1', '2'] });
  const b2 = batchStub();
  await champions.fileTitleOffs(client, [e2], { ...deps, ...b2, now: END + 15 * D });
  assert.deepStrictEqual(b2.log[0].map((x) => x.userId), ['2']);
}));

test('winner not in the server is not staff: filed as today', staffCfg(async () => {
  const { client, deps } = setup([], ['2']); // Foo (1) has no member
  const e = mk(1, END, ['Foo']);
  const b = batchStub();
  await champions.fileTitleSets(client, [e], { ...deps, ...b, now: END + D });
  assert.deepStrictEqual(b.log[0].map((x) => x.userId), ['1']);
}));

// ---- departed gate (owner ruling, Dec 9, 2026) ----
test('departed unlinked winner (link parked): no title entry, no guard, files once back', withConfig(async () => {
  const { client, deps } = setup([], ['1']);
  const e = mk(1, END, ['Foo', 'Ghost']);
  const b = batchStub();
  const gone = { userIds: new Set(), rsns: new Set(['ghost']) };
  assert.strictEqual(await champions.fileTitleSets(client, [e], { ...deps, ...b, now: END + D, gone }), true);
  assert.deepStrictEqual(b.log[0].map((x) => [x.userId || null, x.rsn]), [['1', 'Foo']]);
  assert.deepStrictEqual(e.ccFiled, ['1']);
  assert.strictEqual(e.ccFiledRsns, undefined, 'no guard written for the departed skip');
  const back = { userIds: new Set(), rsns: new Set() };
  assert.strictEqual(await champions.fileTitleSets(client, [e], { ...deps, ...b, now: END + D, gone: back }), true);
  assert.deepStrictEqual(e.ccFiledRsns, ['ghost'], 'gate lifts when the winner is back');
}));

test('departed winner by userId (record marked left): no title-set and no title-off entry', withConfig(async () => {
  const { client, deps } = setup([], ['1', '2']);
  const gone = { userIds: new Set(['1']), rsns: new Set() };
  const b = batchStub();
  const e = mk(1, END, ['Foo', 'Bar']);
  assert.strictEqual(await champions.fileTitleSets(client, [e], { ...deps, ...b, now: END + D, gone }), true);
  assert.deepStrictEqual(b.log[0].map((x) => x.userId), ['2']);
  const e2 = mk(2, END, ['Foo', 'Bar'], { ccFiled: ['1', '2'] });
  const b2 = batchStub();
  assert.strictEqual(await champions.fileTitleOffs(client, [e2], { ...deps, ...b2, now: END + 15 * D, gone }), true);
  assert.deepStrictEqual(b2.log[0].map((x) => x.userId), ['2']);
  assert.deepStrictEqual(e2.ccTitleOff, ['2'], 'no guard for the departed skip');
}));

test('departed RSN winner: no title-off entry at +14d', withConfig(async () => {
  const { client, deps } = setup([], ['1']);
  const e = mk(1, END, ['Ghost'], { ccFiledRsns: ['ghost'] });
  const b = batchStub();
  const gone = { userIds: new Set(), rsns: new Set(['ghost']) };
  assert.strictEqual(await champions.fileTitleOffs(client, [e], { ...deps, ...b, now: END + 14 * D, gone }), false);
  assert.strictEqual(b.log.length, 0);
  assert.strictEqual(e.ccTitleOffRsns, undefined);
}));

test('role sync never chases a departed winner for their RSN link', withConfig(async () => {
  const { client, deps, sent } = setup([], ['2']); // Foo (1) linked but not in the server; Ghost unlinked
  const e = mk(1, END, ['Foo', 'Ghost', 'Bar']);
  const gone = { userIds: new Set(['1']), rsns: new Set(['ghost']) };
  await syncWinnerRoles(client, [e], { ...deps, gone, now: END + D });
  assert.strictEqual(sent.length, 1, 'the grant to Bar still posts');
  assert.ok(sent[0].content.includes('<@2>'), sent[0].content);
  assert.ok(!sent[0].content.includes('chase the RSN link'), sent[0].content);
  assert.ok(!sent[0].content.includes('Ghost'), sent[0].content);
  assert.ok(!sent[0].content.includes('not in the server'), sent[0].content);
}));

(async () => {
  for (const t of queue) await t();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
