// Tests for the thread-created notification cleanup (src/utils.js).
// Run with: node test/thread-notify-tests.js
// Pure logic with fake channels/messages. No Discord connection needed.
// Standing rule (the owner, Dec 10, 2026): every bot-created thread gets
// its "started a thread" system message (type 18) deleted from the
// parent channel.

const assert = require('node:assert');
const {
  THREAD_CREATED_TYPE,
  isThreadCreatedMessage,
  deleteThreadNotification,
  sweepThreadNotifications,
} = require('../src/utils');

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const silent = { warn: () => {}, sleep: async () => {} };

function fakeMsg(id, type, extra = {}) {
  return {
    id,
    type,
    deleted: false,
    async delete() { this.deleted = true; },
    ...extra,
  };
}

function fakeParent(fetchImpl) {
  return { id: 'parent1', messages: { fetch: fetchImpl } };
}

(async () => {
  await check('THREAD_CREATED_TYPE is 18', () => {
    assert.strictEqual(THREAD_CREATED_TYPE, 18);
  });

  await check('isThreadCreatedMessage matches type 18 with the thread id', () => {
    assert.strictEqual(isThreadCreatedMessage(fakeMsg('t1', 18), 't1'), true);
    assert.strictEqual(isThreadCreatedMessage(fakeMsg('t1', 18), 'other'), false);
  });

  await check('isThreadCreatedMessage rejects a normal message with the same id', () => {
    // The suggestions case: a thread started from a user message shares
    // its id, but that message is type 0 and must never be deleted.
    assert.strictEqual(isThreadCreatedMessage(fakeMsg('t1', 0), 't1'), false);
  });

  await check('isThreadCreatedMessage matches via the carried thread reference', () => {
    const msg = fakeMsg('sys1', 18, { thread: { id: 't1' } });
    assert.strictEqual(isThreadCreatedMessage(msg, 't1'), true);
  });

  await check('isThreadCreatedMessage handles nulls', () => {
    assert.strictEqual(isThreadCreatedMessage(null, 't1'), false);
    assert.strictEqual(isThreadCreatedMessage(fakeMsg('t1', 18), null), false);
  });

  await check('deleteThreadNotification deletes the matching system message', async () => {
    const msg = fakeMsg('t1', 18);
    const parent = fakeParent(async (id) => (id === 't1' ? msg : null));
    const out = await deleteThreadNotification(parent, { id: 't1' }, silent);
    assert.strictEqual(out, true);
    assert.strictEqual(msg.deleted, true);
  });

  await check('deleteThreadNotification leaves a same-id user message alone', async () => {
    const msg = fakeMsg('t1', 0);
    const parent = fakeParent(async () => msg);
    const out = await deleteThreadNotification(parent, { id: 't1' }, silent);
    assert.strictEqual(out, false);
    assert.strictEqual(msg.deleted, false);
  });

  await check('deleteThreadNotification leaves another thread\'s notification alone', async () => {
    const msg = fakeMsg('other', 18);
    const parent = fakeParent(async () => msg);
    const out = await deleteThreadNotification(parent, { id: 't1' }, silent);
    assert.strictEqual(out, false);
    assert.strictEqual(msg.deleted, false);
  });

  await check('deleteThreadNotification swallows an already-gone message (10008)', async () => {
    const parent = fakeParent(async () => { const e = new Error('Unknown Message'); e.code = 10008; throw e; });
    const out = await deleteThreadNotification(parent, { id: 't1' }, silent);
    assert.strictEqual(out, false);
  });

  await check('deleteThreadNotification swallows and logs a delete failure', async () => {
    const msg = fakeMsg('t1', 18, { async delete() { throw new Error('Missing Permissions'); } });
    const parent = fakeParent(async () => msg);
    let warned = '';
    const out = await deleteThreadNotification(parent, { id: 't1' }, { warn: (m) => { warned = m; }, sleep: async () => {} });
    assert.strictEqual(out, false);
    assert.ok(warned.includes('t1'));
  });

  await check('deleteThreadNotification retries once after a 429', async () => {
    const msg = fakeMsg('t1', 18);
    let calls = 0;
    const parent = fakeParent(async () => {
      calls += 1;
      if (calls === 1) { const e = new Error('rate limited'); e.code = 429; e.retryAfter = 0.01; throw e; }
      return msg;
    });
    const out = await deleteThreadNotification(parent, { id: 't1' }, silent);
    assert.strictEqual(out, true);
    assert.strictEqual(calls, 2);
    assert.strictEqual(msg.deleted, true);
  });

  await check('deleteThreadNotification single-argument form resolves the parent', async () => {
    const msg = fakeMsg('t1', 18);
    const parent = fakeParent(async () => msg);
    const thread = { id: 't1', parentId: 'parent1', parent };
    const out = await deleteThreadNotification(thread, null, silent);
    assert.strictEqual(out, true);
    assert.strictEqual(msg.deleted, true);
  });

  await check('sweepThreadNotifications deletes only type-18 messages', async () => {
    const a = fakeMsg('a', 18);
    const b = fakeMsg('b', 0);
    const c = fakeMsg('c', 18);
    const channel = {
      id: 'chan1',
      messages: { fetch: async () => new Map([['a', a], ['b', b], ['c', c]]) },
    };
    const n = await sweepThreadNotifications(channel, silent);
    assert.strictEqual(n, 2);
    assert.strictEqual(a.deleted, true);
    assert.strictEqual(b.deleted, false);
    assert.strictEqual(c.deleted, true);
  });

  await check('sweepThreadNotifications swallows a fetch failure', async () => {
    const channel = { id: 'chan1', messages: { fetch: async () => { throw new Error('Missing Access'); } } };
    const n = await sweepThreadNotifications(channel, silent);
    assert.strictEqual(n, 0);
  });

  console.log(`\n${passed} checks passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
