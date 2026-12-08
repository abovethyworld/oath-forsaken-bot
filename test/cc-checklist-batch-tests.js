// Tests for the RSN checklist entry and the batched champions push
// (src/cc-checklist.js addRsEntry / addEntriesBatch, src/champions.js).
// Run with: node test/cc-checklist-batch-tests.js
// Stubs only: in-memory store, fake thread. No Discord, no WOM, no data/ writes.
const assert = require('node:assert');

let disk = { entries: [], messageId: null, page: 0 };
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: () => JSON.parse(JSON.stringify(disk)),
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) disk = JSON.parse(JSON.stringify(d)); },
  setHealthClient: () => {},
};
const sends = [];
const edits = [];
const thread = {
  send: async (m) => { sends.push(m); return { id: `m${sends.length}`, edit: async (x) => { edits.push(x); } }; },
  messages: { fetch: async () => ({ edit: async (x) => { edits.push(x); } }) },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };
const womPath = require.resolve('../src/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };

const cc = require('../src/cc-checklist');
const config = require('../src/config');
const champions = require('../src/champions');
const guild = { id: 'g', client: {} };

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => { disk = { entries: [], messageId: null, page: 0 }; sends.length = 0; edits.length = 0; };
const roleMentions = (m) => (m.content.match(/<@&/g) || []).length;
const panelText = () => edits.length ? edits[edits.length - 1].embeds[0].data.description : (sends.find((s) => s.embeds) || { embeds: [{ data: {} }] }).embeds[0].data.description;

test('RSN entry renders RSN + no-Discord note, dedupes on RSN+newRank, id drives buttons', async () => {
  reset();
  await cc.addRsEntry(guild, 'Zezima', 'None', 'SOTW Winner');
  await cc.addRsEntry(guild, 'zezima', 'None', 'SOTW Winner');
  assert.strictEqual(disk.entries.length, 1, 'deduped on normalised RSN');
  const e = disk.entries[0];
  assert.ok(!e.userId && e.rsn === 'Zezima' && e.id.startsWith('rsn:zezima:SOTW Winner:'));
  const panel = sends.find((s) => s.embeds).embeds[0].data.description;
  assert.ok(panel.includes('Zezima') && panel.includes('no Discord account linked') && !panel.includes('<@undefined>'));
  const btn = sends.find((s) => s.embeds).components[0].components[0].data.custom_id;
  assert.strictEqual(btn, `cc:done:${e.id}`);
  // a userId entry for the same newRank is a different entry
  await cc.addEntry(guild, '42', 'None', 'SOTW Winner');
  assert.strictEqual(disk.entries.length, 2);
});

test('batch of N: N panel entries, exactly 1 refresh message + 1 ping message listing everyone', async () => {
  reset();
  const items = [
    { userId: '1', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
    { userId: '2', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
    { rsn: 'Nobody', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
    { userId: '3', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
  ];
  const handled = await cc.addEntriesBatch(guild, items);
  assert.strictEqual(handled.length, 4);
  assert.strictEqual(disk.entries.length, 4, 'entries stay individual');
  assert.ok(disk.entries.every((e) => e.id && !e.pingMsgId));
  const pings = sends.filter((s) => !s.embeds);
  assert.strictEqual(pings.length, 1, 'exactly one ping message');
  assert.strictEqual(roleMentions(pings[0]), 1, 'one role mention');
  for (const x of ['<@1>', '<@2>', '<@3>', 'Nobody', '4 new CC updates']) assert.ok(pings[0].content.includes(x), x);
  assert.deepStrictEqual(pings[0].allowedMentions, { roles: [config.ccChecklist.ccUpdaterRoleId] });
  // dedupe: a repeat adds nothing and pings nothing
  const n = sends.length;
  await cc.addEntriesBatch(guild, items);
  assert.strictEqual(sends.length, n);
});

test('existing addEntry still pings once per entry (unchanged)', async () => {
  reset();
  await cc.addEntry(guild, '7', 'None', 'Zealot');
  await cc.addEntry(guild, '8', 'None', 'Zealot');
  assert.strictEqual(sends.filter((s) => !s.embeds).length, 2);
});

const owners = new Map([['foo', '1'], ['bar', '2'], ['baz', '3']]);
const END = Date.parse('2026-12-08T15:00:00Z');
const D = 86400000;
const gclient = { guilds: { cache: { get: () => guild } } };
const mkE = (id, rsns, extra = {}) => ({ id, title: `W${id} SOTW`, endsAt: new Date(END).toISOString(), winners: [], perMetric: { a: rsns.map((r) => ({ rsn: r, gained: 1 })) }, ...extra });
const pings = () => sends.filter((s) => !s.embeds).length;

test('sweep push: title-set = exactly 1 ping; title-set + title-off = exactly 2; no-op = 0', async () => {
  reset();
  const saved = config.winnerRoles;
  config.winnerRoles = [{ name: 'SOTW Winner', roleId: '900' }];
  try {
    const deps = { getMembers: async () => new Map(), owners, normName: (n) => String(n).toLowerCase(), now: END + D };
    const fresh = mkE(1, ['Foo', 'Bar', 'Nobody']);
    const old = mkE(2, ['Baz'], { ccFiled: ['3'], endsAt: new Date(END - 20 * D).toISOString() });
    const rec = [fresh, old];
    // sweep 1: fresh comp needs titles; old comp (20d past) needs title-off -> 2 pushes
    assert.strictEqual(await champions.fileTitleSets(gclient, rec, deps), true);
    assert.strictEqual(pings(), 1, 'one title-set ping for 3 winners');
    assert.strictEqual(await champions.fileTitleOffs(gclient, rec, deps), true);
    assert.strictEqual(pings(), 2, 'one more for the removal push');
    // sweep 2: nothing to do
    assert.strictEqual(await champions.fileTitleSets(gclient, rec, deps), false);
    assert.strictEqual(await champions.fileTitleOffs(gclient, rec, deps), false);
    assert.strictEqual(pings(), 2, 'no-op sweep sends nothing');
    // the removal entry renders as Remove CC rank; the panel has individual entries
    assert.strictEqual(disk.entries.length, 4);
    assert.ok(disk.entries.some((e) => e.newRank === 'Remove' && e.userId === '3'));
    assert.ok(disk.entries.some((e) => !e.userId && e.rsn === 'Nobody'));
  } finally { config.winnerRoles = saved; }
});

(async () => {
  for (const t of queue) await t();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
