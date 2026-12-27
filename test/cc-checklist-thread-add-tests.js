// Tests for the CC checklist's no-add rule (src/cc-checklist.js,
// owner ruling Dec 26, 2026): the bot NEVER adds anyone to the
// checklist thread. The Dec 11, 2026 auto-add step
// (ensureCcUpdatersInThread) is removed: adding a person to a
// thread they have not joined makes Discord write a member-add
// system post nobody can delete. Filing pings go out by CC
// Updater role mention, the shape they always carried, and
// updaters join the thread by opening it. These tests pin that
// no filing door ever calls thread.members.add, and that the
// pings still post. Run with: node test/cc-checklist-thread-add-tests.js
// Stubs only: in-memory store, fake thread/guild. No Discord, no data/ writes.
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

// Ordered event log so tests can prove no add ever fires around a ping.
const events = [];
const posted = new Map();
let threadMemberIds = new Set();
const thread = {
  send: async (m) => {
    events.push(m.content ? `send:ping:${m.content}` : 'send:panel');
    const id = `m${posted.size + 1}`;
    const msg = { id, edit: async () => {}, delete: async () => {} };
    posted.set(id, msg);
    return msg;
  },
  messages: { fetch: async (id) => posted.get(id) || { edit: async () => {} } },
  members: {
    fetch: async () => new Map([...threadMemberIds].map((id) => [id, { id }])),
    add: async (id) => {
      events.push(`add:${id}`);
      threadMemberIds.add(String(id));
    },
  },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };

const cc = require('../src/cc-checklist');
const config = require('../src/config');
const ROLE_ID = config.ccChecklist.ccUpdaterRoleId;

// Holders: 'u1' starts in the thread, 'u2' does not. Under the old
// rule u2 would be added before the ping; under the new rule the
// ping posts by role mention and u2 is never added.
const holderMembers = new Map([
  ['u1', { id: 'u1', roles: { cache: { has: (r) => r === ROLE_ID } } }],
  ['u2', { id: 'u2', roles: { cache: { has: (r) => r === ROLE_ID } } }],
  ['u9', { id: 'u9', roles: { cache: { has: () => false } } }],
]);
const guild = {
  id: 'g',
  client: {},
  roles: { cache: { get: (id) => (id === ROLE_ID ? { members: new Map([['u1', {}], ['u2', {}]]) } : undefined) } },
  members: {
    cache: new Map(),
    fetch: async (id) => (id !== undefined ? (holderMembers.get(id) || { id }) : new Map(holderMembers)),
  },
};

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => {
  disk = { entries: [], messageId: null, page: 0 };
  events.length = 0; posted.clear();
  threadMemberIds = new Set(['u1']);
};
const adds = () => events.filter((e) => e.startsWith('add:'));
const pings = () => events.filter((e) => e.startsWith('send:ping:'));

test('the add door is gone: the module no longer exports it', async () => {
  assert.strictEqual(cc.ensureCcUpdatersInThread, undefined);
});

test('addEntry: nobody is added; the ping posts by role mention', async () => {
  reset();
  await cc.addEntry(guild, '42', 'None', 'Initiate');
  assert.deepStrictEqual(adds(), [], 'no thread add fires');
  assert.strictEqual(pings().length, 1, 'ping still posted');
  assert.ok(pings()[0].includes(`<@&${ROLE_ID}>`), 'ping carries the CC Updater role mention');
  assert.strictEqual(disk.entries.length, 1);
  assert.ok(disk.entries[0].pingMsgId, 'ping tracked on the entry');
  assert.ok(!threadMemberIds.has('u2'), 'missing holder stays out of the thread');
});

test('addRsEntry: nobody is added; the ping posts by role mention', async () => {
  reset();
  await cc.addRsEntry(guild, 'Zezima', 'None', 'SOTW Winner');
  assert.deepStrictEqual(adds(), []);
  assert.strictEqual(pings().length, 1);
  assert.ok(pings()[0].includes(`<@&${ROLE_ID}>`));
});

test('addEntriesBatch: nobody is added; the batch ping posts by role mention', async () => {
  reset();
  await cc.addEntriesBatch(guild, [{ userId: '7', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set' }]);
  assert.deepStrictEqual(adds(), []);
  assert.strictEqual(pings().length, 1);
  assert.ok(pings()[0].includes(`<@&${ROLE_ID}>`));
});

test('repeated filings never add anyone', async () => {
  reset();
  await cc.addEntry(guild, '42', 'None', 'Initiate');
  await cc.addEntry(guild, '43', 'None', 'Initiate');
  await cc.addRsEntry(guild, 'Zezima', 'None', 'SOTW Winner');
  assert.deepStrictEqual(adds(), []);
  assert.strictEqual(disk.entries.length, 3);
});

(async () => {
  for (const t of queue) await t();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
