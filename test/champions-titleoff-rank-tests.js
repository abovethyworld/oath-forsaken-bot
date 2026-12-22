// Title-off target-rank tests (Dec 22, 2026): a removal entry names
// the rank to change the winner back to (their current seniority
// rank), not a bare "Remove", and champions.hasLiveTitle reports a
// title still inside its 14 days for the seniority filing skip.
// Run with: node test/champions-titleoff-rank-tests.js
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };

let seniorityFixture = null;
let championsFixture = [];
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  atomicWrite: () => {},
  setHealthClient: () => {},
  loadJsonSafe: (f) => {
    if (String(f).includes('seniority')) return seniorityFixture;
    if (String(f).includes('champions')) return championsFixture;
    return [];
  },
};

const config = require('../src/config');
const champions = require('../src/competitions/champions');

const D = 86400000;
const END = Date.parse('2026-01-10T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const mk = (id, end, rsns, extra = {}) => ({
  id, title: `Week ${id} SOTW`, endsAt: iso(end),
  winners: rsns.map((r) => ({ rsn: r, gained: 5 })),
  perMetric: { a: rsns.map((r) => ({ rsn: r, gained: 5 })) },
  ...extra,
});
const guild = { id: 'g', roles: { cache: { get: () => null } } };
const client = { guilds: { cache: { get: () => guild } } };
const members = new Map([['1', { id: '1', roles: { cache: new Map() } }]]);
const deps = {
  getMembers: async () => members,
  owners: new Map([['foo', '1']]),
  normName: (n) => String(n).toLowerCase(),
  isStaff: () => false,
  getThread: async () => ({ send: async () => {} }),
  save: () => {},
};
const batchStub = () => {
  const log = [];
  return { log, addBatch: async (g, items) => { log.push(items.map((i) => ({ userId: i.userId, rsn: i.rsn, o: i.oldRank, n: i.newRank }))); return items; } };
};
function withKinds(fn) {
  return async () => {
    const saved = config.winnerRoles;
    config.winnerRoles = [{ name: 'SOTW Winner', roleId: 'r-sotw' }];
    try { await fn(); } finally { config.winnerRoles = saved; }
  };
}

test('title-off names the published seniority rank as the target', withKinds(async () => {
  seniorityFixture = { generatedAt: 'x', ranks: { 1: { rank: 'Acolyte', months: 1.5 } } };
  const e = mk(1, END, ['Foo'], { ccFiled: ['1'] });
  const b = batchStub();
  await champions.fileTitleOffs(client, [e], { ...deps, ...b, now: END + 14 * D });
  assert.strictEqual(b.log.length, 1);
  assert.strictEqual(b.log[0][0].n, 'Acolyte', 'removal targets the rank to set them back to');
  assert.strictEqual(b.log[0][0].o, 'SOTW Winner');
}));

test('title-off falls back to Remove when no seniority rank is published', withKinds(async () => {
  seniorityFixture = { generatedAt: 'x', ranks: {} };
  const e = mk(1, END, ['Foo'], { ccFiled: ['1'] });
  const b = batchStub();
  await champions.fileTitleOffs(client, [e], { ...deps, ...b, now: END + 14 * D });
  assert.strictEqual(b.log[0][0].n, 'Remove');
}));

test('hasLiveTitle: true inside the window, false at lapse, false for others', withKinds(async () => {
  championsFixture = [mk(1, END, ['Foo'], { ccFiled: ['1'], ccFiledRsns: ['Bar'] })];
  assert.strictEqual(champions.hasLiveTitle('1', [], END + 13 * D), true);
  assert.strictEqual(champions.hasLiveTitle('1', [], END + 14 * D), false);
  assert.strictEqual(champions.hasLiveTitle('2', [], END + 13 * D), false);
  assert.strictEqual(champions.hasLiveTitle(null, ['Bar'], END + 13 * D), true, 'RSN-filed title counts');
  assert.strictEqual(champions.hasLiveTitle(null, ['Nobody'], END + 13 * D), false);
  championsFixture = [];
}));

(async () => { for (const f of queue) await f(); console.log(`Results: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
