// Tests for the CC Updater thread auto-add (src/cc-checklist.js
// ensureCcUpdatersInThread, Dec 11, 2026): Discord only delivers a
// thread role mention to thread members, so before a filing ping
// posts, any CC Updater role holder missing from the checklist
// thread is added. Run with: node test/cc-checklist-thread-add-tests.js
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

// Ordered event log so tests can prove adds land BEFORE the ping send.
const events = [];
const posted = new Map();
let threadMemberIds = new Set();
let addFailsFor = new Set();
let memberFetchFails = false;
const thread = {
  send: async (m) => {
    events.push(m.content ? 'send:ping' : 'send:panel');
    const id = `m${posted.size + 1}`;
    const msg = { id, edit: async () => {}, delete: async () => {} };
    posted.set(id, msg);
    return msg;
  },
  messages: { fetch: async (id) => posted.get(id) || { edit: async () => {} } },
  members: {
    fetch: async () => {
      if (memberFetchFails) throw new Error('Unknown Channel');
      return new Map([...threadMemberIds].map((id) => [id, { id }]));
    },
    add: async (id) => {
      events.push(`add:${id}`);
      if (addFailsFor.has(String(id))) throw new Error('Missing Permissions');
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

// Holders: 'u1' starts in the thread, 'u2' does not.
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
  addFailsFor = new Set();
  memberFetchFails = false;
};
const adds = () => events.filter((e) => e.startsWith('add:'));
const pingIdx = () => events.indexOf('send:ping');

test('addEntry: missing holder added before the ping; holder already in thread is not re-added', async () => {
  reset();
  await cc.addEntry(guild, '42', 'None', 'Initiate');
  assert.deepStrictEqual(adds(), ['add:u2'], 'only the missing holder is added');
  assert.ok(events.indexOf('add:u2') < pingIdx(), 'add lands before the ping posts');
  assert.ok(pingIdx() >= 0, 'ping still posted');
  assert.strictEqual(disk.entries.length, 1);
  assert.ok(threadMemberIds.has('u2'));
});

test('second filing adds nobody: the first add sticks', async () => {
  reset();
  await cc.addEntry(guild, '42', 'None', 'Initiate');
  events.length = 0;
  await cc.addEntry(guild, '43', 'None', 'Initiate');
  assert.deepStrictEqual(adds(), []);
  assert.ok(pingIdx() >= 0);
});

test('addRsEntry: missing holder added before the ping', async () => {
  reset();
  await cc.addRsEntry(guild, 'Zezima', 'None', 'SOTW Winner');
  assert.deepStrictEqual(adds(), ['add:u2']);
  assert.ok(events.indexOf('add:u2') < pingIdx());
});

test('addEntriesBatch: missing holder added before the batch ping', async () => {
  reset();
  await cc.addEntriesBatch(guild, [{ userId: '7', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set' }]);
  assert.deepStrictEqual(adds(), ['add:u2']);
  assert.ok(events.indexOf('add:u2') < pingIdx());
});

test('a failed add never blocks the entry or the ping', async () => {
  reset();
  addFailsFor = new Set(['u2']);
  const orig = console.error; console.error = () => {};
  try {
    await cc.addEntry(guild, '42', 'None', 'Initiate');
  } finally { console.error = orig; }
  assert.strictEqual(disk.entries.length, 1, 'entry still filed');
  assert.ok(disk.entries[0].pingMsgId, 'ping still posted and tracked');
  assert.ok(!threadMemberIds.has('u2'), 'failed add did not fake membership');
});

test('thread member fetch failure: no adds attempted, ping still posts', async () => {
  reset();
  memberFetchFails = true;
  const orig = console.error; console.error = () => {};
  try {
    await cc.addEntry(guild, '42', 'None', 'Initiate');
  } finally { console.error = orig; }
  assert.deepStrictEqual(adds(), []);
  assert.strictEqual(disk.entries.length, 1);
  assert.ok(disk.entries[0].pingMsgId);
});

test('fallback: no role member cache -> holders found via member fetch filtered by role', async () => {
  reset();
  const bareGuild = {
    id: 'g',
    client: {},
    roles: { cache: { get: () => undefined } },
    members: {
      cache: new Map(),
      fetch: async (id) => (id !== undefined ? (holderMembers.get(id) || { id }) : new Map(holderMembers)),
    },
  };
  await cc.ensureCcUpdatersInThread(bareGuild, thread);
  assert.deepStrictEqual(adds(), ['add:u2'], 'u9 (no role) is not added');
});

test('no thread member manager (plain channel fake): ensure is a no-op and never throws', async () => {
  reset();
  await cc.ensureCcUpdatersInThread(guild, { send: async () => {} });
  await cc.ensureCcUpdatersInThread(null, thread);
  await cc.ensureCcUpdatersInThread(guild, null);
  assert.deepStrictEqual(adds(), []);
});

(async () => {
  for (const t of queue) await t();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
