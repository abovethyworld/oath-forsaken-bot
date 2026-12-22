// CC checklist tests for the Dec 22, 2026 rulings: seniority filings
// are quiet (no CC Updater ping), an open title removal is retargeted
// to the winner's new rank instead of a second entry filing, and
// entries for anyone off the Wise Old Man group list close.
// Run with: node test/cc-checklist-dec22-tests.js
// Stubs only: in-memory store, fake thread. No Discord, no data/ writes.
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

let disk = { entries: [], messageId: null, page: 0 };
let membershipFixture = {};
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: () => JSON.parse(JSON.stringify(disk)),
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) disk = JSON.parse(JSON.stringify(d)); },
  setHealthClient: () => {},
  getMembership: () => membershipFixture,
};
const sends = [];
const posted = new Map();
const thread = {
  send: async (m) => {
    const id = `m${sends.push(m)}`;
    const msg = { id, edit: async () => {}, delete: async () => {} };
    posted.set(id, msg);
    return msg;
  },
  messages: { fetch: async (id) => posted.get(id) || { edit: async () => {}, delete: async () => {} } },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };

let linksFixture = {};
const membershipPath = require.resolve('../src/membership');
const realMembership = require('../src/membership');
require.cache[membershipPath].exports = { ...realMembership, loadLinks: () => linksFixture };

const cc = require('../src/cc-checklist');
require('../src/cards/showoff').fetchCard = async () => null;
const guild = { id: 'g', client: {} };
const reset = () => { disk = { entries: [], messageId: null, page: 0 }; sends.length = 0; posted.clear(); linksFixture = {}; membershipFixture = {}; };
const pingSends = () => sends.filter((m) => typeof m.content === 'string' && m.content.includes('<@&'));

test('addEntry with ping:false files the entry and sends no ping', async () => {
  reset();
  await cc.addEntry(guild, 'u1', 'Initiate', 'Acolyte', undefined, { ping: false });
  assert.strictEqual(disk.entries.length, 1);
  assert.strictEqual(disk.entries[0].newRank, 'Acolyte');
  assert.strictEqual(pingSends().length, 0, 'no CC Updater ping');
});

test('addEntry by default still pings (control)', async () => {
  reset();
  await cc.addEntry(guild, 'u1', 'Initiate', 'Acolyte');
  assert.strictEqual(disk.entries.length, 1);
  assert.strictEqual(pingSends().length, 1, 'default filing pings once');
});

test('updateOpenEntryRank retargets the removal and closes the duplicate grant', async () => {
  reset();
  await cc.addEntry(guild, 'u1', 'SOTW Winner', 'Remove', undefined, { ping: false });
  await cc.addEntry(guild, 'u1', 'Initiate', 'Acolyte', undefined, { ping: false });
  assert.strictEqual(disk.entries.length, 2);
  const done = await cc.updateOpenEntryRank(guild, 'u1', [], 'Acolyte');
  assert.strictEqual(done, true);
  assert.strictEqual(disk.entries.length, 1, 'one entry left');
  assert.strictEqual(disk.entries[0].oldRank, 'SOTW Winner');
  assert.strictEqual(disk.entries[0].newRank, 'Acolyte', 'the removal now names the rank to set them back to');
});

test('updateOpenEntryRank with no open removal changes nothing', async () => {
  reset();
  await cc.addEntry(guild, 'u1', 'Initiate', 'Acolyte', undefined, { ping: false });
  const done = await cc.updateOpenEntryRank(guild, 'u1', [], 'Devout');
  assert.strictEqual(done, false);
  assert.strictEqual(disk.entries.length, 1);
  assert.strictEqual(disk.entries[0].newRank, 'Acolyte');
});

test('closeEntriesForOffGroup closes off-list entries, keeps in-group ones', async () => {
  reset();
  linksFixture = {
    'u-in': { rsns: ['In Name'], active: 'In Name' },
    'u-out': { rsns: ['Out Name'], active: 'Out Name' },
  };
  await cc.addEntry(guild, 'u-in', 'Initiate', 'Acolyte', undefined, { ping: false });
  await cc.addEntry(guild, 'u-out', 'Initiate', 'Acolyte', undefined, { ping: false });
  await cc.addRsEntry(guild, 'Out Rsname', 'SOTW Winner', 'Remove');
  await cc.addRsEntry(guild, 'In Name', 'SOTW Winner', 'Remove');
  assert.strictEqual(disk.entries.length, 4);
  const closed = await cc.closeEntriesForOffGroup(guild, ['In Name']);
  assert.strictEqual(closed, 2, 'the off-list user entry and the off-list RSN entry close');
  const left = disk.entries.map((e) => e.userId || e.rsn).sort();
  assert.deepStrictEqual(left, ['In Name', 'u-in']);
});

test('closeGrantEntriesForUser spares a rank-named title removal (deep-check F1)', async () => {
  reset();
  await cc.addEntry(guild, 'u1', 'SOTW Winner', 'Acolyte', undefined, { ping: false });
  await cc.addEntry(guild, 'u1', 'None', 'Initiate', undefined, { ping: false });
  assert.strictEqual(disk.entries.length, 2);
  const closed = await cc.closeGrantEntriesForUser(guild, 'u1', []);
  assert.strictEqual(closed.length, 1, 'only the grant closes');
  assert.strictEqual(disk.entries.length, 1);
  assert.strictEqual(disk.entries[0].oldRank, 'SOTW Winner', 'the removal survives a standing swap');
  assert.strictEqual(disk.entries[0].newRank, 'Acolyte');
});

test('closeEntriesForOffGroup leaves a staff-held entry alone (deep-check F3)', async () => {
  reset();
  linksFixture = { 'u-out': { rsns: ['Out Name'], active: 'Out Name' } };
  await cc.addEntry(guild, 'u-out', 'Initiate', 'Acolyte', undefined, { ping: false });
  disk.entries[0].held = true;
  const closed = await cc.closeEntriesForOffGroup(guild, ['In Name']);
  assert.strictEqual(closed, 0, 'a held entry is being worked, not swept');
  assert.strictEqual(disk.entries.length, 1);
});

test('closeEntriesForOffGroup spares a standing member missing from the group list (deep-check F2)', async () => {
  reset();
  linksFixture = { 'u-renamed': { rsns: ['New Name'], active: 'New Name' } };
  membershipFixture = { 'u-renamed': { standing: 'member' } };
  await cc.addEntry(guild, 'u-renamed', 'Initiate', 'Acolyte', undefined, { ping: false });
  const closed = await cc.closeEntriesForOffGroup(guild, ['Someone Else']);
  assert.strictEqual(closed, 0, 'a standing member keeps their owed entry through a group-list gap');
  assert.strictEqual(disk.entries.length, 1);
});

test('closeEntriesForOffGroup judges nobody on an empty links read', async () => {
  reset();
  linksFixture = {};
  await cc.addEntry(guild, 'u-out', 'Initiate', 'Acolyte', undefined, { ping: false });
  const closed = await cc.closeEntriesForOffGroup(guild, ['In Name']);
  assert.strictEqual(closed, 0);
  assert.strictEqual(disk.entries.length, 1);
});

(async () => { for (const f of queue) await f(); console.log(`Results: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
