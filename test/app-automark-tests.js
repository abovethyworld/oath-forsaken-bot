// Tests for application auto-marking (Dec 22, 2026): the bot applies
// the Applications forum tags itself - New when an application thread
// opens, Approved or Denied when the decision completes, and a
// one-time backfill over the threads already in the forum. Staff
// never mark by hand. Fakes only: no Discord, no data/ writes.
// Run with: node test/app-automark-tests.js
const assert = require('node:assert');

const appTags = require('../src/applications/app-tags');

const TAGS = [
  { id: 't-new', name: 'New' },
  { id: 't-app', name: 'Approved' },
  { id: 't-den', name: 'Denied' },
];

function fakeForum(tags = TAGS) {
  return { id: 'forum1', type: 15, availableTags: tags.map((t) => ({ ...t })) };
}

function fakeThread(forum, applied = []) {
  const thread = {
    id: 'thread1',
    parentId: forum ? forum.id : null,
    parent: forum || null,
    appliedTags: [...applied],
    calls: [],
    isThread: () => true,
    setAppliedTags: async (ids) => { thread.calls.push([...ids]); thread.appliedTags = [...ids]; },
  };
  return thread;
}

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

test('tag names map from flow states', () => {
  assert.strictEqual(appTags.tagNameFor('new'), 'New');
  assert.strictEqual(appTags.tagNameFor('approve'), 'Approved');
  assert.strictEqual(appTags.tagNameFor('deny'), 'Denied');
  assert.strictEqual(appTags.tagNameFor('superseded'), null);
  assert.strictEqual(appTags.tagNameFor('whatever'), null);
  assert.strictEqual(appTags.tagNameFor(null), null);
});

test('a fresh application thread gets the New tag', async () => {
  const thread = fakeThread(fakeForum());
  const r = await appTags.applyApplicationTag(thread, 'new');
  assert.strictEqual(r, true);
  assert.deepStrictEqual(thread.appliedTags, ['t-new']);
});

test('a completed approval swaps New for Approved', async () => {
  const thread = fakeThread(fakeForum(), ['t-new']);
  const r = await appTags.applyApplicationTag(thread, 'approve');
  assert.strictEqual(r, true);
  assert.deepStrictEqual(thread.appliedTags, ['t-app']);
});

test('a completed denial swaps New for Denied', async () => {
  const thread = fakeThread(fakeForum(), ['t-new']);
  const r = await appTags.applyApplicationTag(thread, 'deny');
  assert.strictEqual(r, true);
  assert.deepStrictEqual(thread.appliedTags, ['t-den']);
});

test('the right tag already on is left alone (no API call)', async () => {
  const thread = fakeThread(fakeForum(), ['t-app']);
  const r = await appTags.applyApplicationTag(thread, 'approve');
  assert.strictEqual(r, 'already');
  assert.strictEqual(thread.calls.length, 0);
});

test('a superseded thread is never tagged', async () => {
  const thread = fakeThread(fakeForum(), ['t-new']);
  const r = await appTags.applyApplicationTag(thread, 'superseded');
  assert.strictEqual(r, false);
  assert.strictEqual(thread.calls.length, 0);
  assert.deepStrictEqual(thread.appliedTags, ['t-new']);
});

test('a missing tag on the forum skips cleanly', async () => {
  const forum = fakeForum(TAGS.filter((t) => t.name !== 'Denied'));
  const thread = fakeThread(forum, ['t-new']);
  const r = await appTags.applyApplicationTag(thread, 'deny');
  assert.strictEqual(r, false);
  assert.strictEqual(thread.calls.length, 0);
});

test('a thread with no reachable forum skips cleanly', async () => {
  const thread = fakeThread(null);
  thread.guild = { channels: { fetch: async () => { throw new Error('gone'); } } };
  const r = await appTags.applyApplicationTag(thread, 'new');
  assert.strictEqual(r, false);
});

test('a failed tag call is swallowed, never thrown', async () => {
  const thread = fakeThread(fakeForum());
  thread.setAppliedTags = async () => { throw new Error('Missing Permissions'); };
  const r = await appTags.applyApplicationTag(thread, 'new');
  assert.strictEqual(r, false);
});

test('an archived thread is unarchived for the tag and put back archived', async () => {
  const thread = fakeThread(fakeForum(), ['t-new']);
  const moves = [];
  thread.archived = true;
  thread.setArchived = async (v) => { moves.push(v); thread.archived = v; };
  const r = await appTags.applyApplicationTag(thread, 'approve');
  assert.strictEqual(r, true);
  assert.deepStrictEqual(thread.appliedTags, ['t-app']);
  assert.deepStrictEqual(moves, [false, true]);
  assert.strictEqual(thread.archived, true);
});

test('an archived thread whose unarchive fails is skipped, never thrown', async () => {
  const thread = fakeThread(fakeForum(), ['t-new']);
  thread.archived = true;
  thread.setArchived = async () => { throw new Error('Missing Permissions'); };
  const r = await appTags.applyApplicationTag(thread, 'deny');
  assert.strictEqual(r, false);
  assert.deepStrictEqual(thread.appliedTags, ['t-new']);
});

test('the forum is found through the parent id when the parent is not cached', async () => {
  const forum = fakeForum();
  const thread = fakeThread(null);
  thread.parentId = forum.id;
  thread.guild = { channels: { fetch: async (id) => (id === forum.id ? forum : null) } };
  const r = await appTags.applyApplicationTag(thread, 'new');
  assert.strictEqual(r, true);
  assert.deepStrictEqual(thread.appliedTags, ['t-new']);
});

test('backfill states: undecided is New, decided wins, superseded and unsubmitted stay out', () => {
  const data = {
    g: {
      u1: { channelId: 'th-open', submitted: true },
      u2: { channelId: 'th-approved', submitted: true },
      u3: { channelId: 'th-denied', submitted: true },
      u4: { channelId: 'th-draft', submitted: false },
      u5: { channelId: 'th-super', submitted: true },
      __decided: {
        'th-approved': { decision: 'approve' },
        'th-denied': { decision: 'deny' },
        'th-super': { decision: 'superseded' },
        'th-record-gone': { decision: 'approve' },
      },
    },
  };
  const states = appTags.buildBackfillStates(data, 'g');
  assert.deepStrictEqual(states, new Map([
    ['th-open', 'new'],
    ['th-approved', 'approve'],
    ['th-denied', 'deny'],
    ['th-record-gone', 'approve'],
  ]));
});

// A reconcile run over injected fakes: two decided threads, one open,
// one already right, one the store does not know (never passed in).
function fakeReconcileWorld() {
  const forum = fakeForum();
  const threads = {
    'th-open': fakeThread(forum),
    'th-approved': fakeThread(forum, ['t-new']),
    'th-denied': fakeThread(forum, ['t-den']),
  };
  for (const t of Object.values(threads)) t.parent = forum;
  const data = {
    g: {
      u1: { channelId: 'th-open', submitted: true },
      u2: { channelId: 'th-approved', submitted: true },
      __decided: {
        'th-approved': { decision: 'approve' },
        'th-denied': { decision: 'deny' },
      },
    },
  };
  let stamped = null;
  const deps = {
    guildId: 'g',
    readAppsData: () => JSON.parse(JSON.stringify(data)),
    writeStamp: (d) => { stamped = d; },
    fetchForum: async () => forum,
    fetchThread: async (id) => threads[id] || null,
  };
  return { forum, threads, data, deps, stamped: () => stamped };
}

test('backfill marks decided and undecided threads and writes the stamp', async () => {
  const w = fakeReconcileWorld();
  const counts = await appTags.reconcileApplicationTags({}, w.deps);
  assert.deepStrictEqual(w.threads['th-open'].appliedTags, ['t-new']);
  assert.deepStrictEqual(w.threads['th-approved'].appliedTags, ['t-app']);
  assert.deepStrictEqual(w.threads['th-denied'].appliedTags, ['t-den']);
  assert.strictEqual(w.threads['th-denied'].calls.length, 0); // already right
  assert.strictEqual(counts.new, 1);
  assert.strictEqual(counts.approved, 1);
  assert.strictEqual(counts.denied, 0); // already right counts as already
  assert.strictEqual(counts.already, 1);
  assert.ok(w.stamped() && w.stamped().g.__automarkBackfillAt > 0);
});

test('backfill never runs twice: the stamp short-circuits it', async () => {
  const w = fakeReconcileWorld();
  w.data.g.__automarkBackfillAt = 123;
  const counts = await appTags.reconcileApplicationTags({}, w.deps);
  assert.strictEqual(counts.skipped, 'already done');
  assert.strictEqual(w.threads['th-open'].calls.length, 0);
});

test('backfill without the full tag set stamps nothing and retries next boot', async () => {
  const w = fakeReconcileWorld();
  w.deps.fetchForum = async () => fakeForum(TAGS.filter((t) => t.name !== 'Denied'));
  const counts = await appTags.reconcileApplicationTags({}, w.deps);
  assert.strictEqual(counts.skipped, 'tags missing');
  assert.strictEqual(w.stamped(), null);
  assert.strictEqual(w.threads['th-open'].calls.length, 0);
});

test('backfill with no forum stamps nothing', async () => {
  const w = fakeReconcileWorld();
  w.deps.fetchForum = async () => null;
  const counts = await appTags.reconcileApplicationTags({}, w.deps);
  assert.strictEqual(counts.skipped, 'no forum');
  assert.strictEqual(w.stamped(), null);
});

(async () => {
  for (const f of queue) await f();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
