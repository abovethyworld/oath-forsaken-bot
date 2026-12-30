// Guard tests for the Dec 30, 2026 ladder-cut reconcile in
// src/reminders/reminder-panel.js. The rules fix cut the joiner
// ladder from 1 / 3 / 5 / 7 to the one day 5 reach-out, but the
// standing grouped ping post in the Reminders thread still
// carried a "(not applied, day 1)" line from the old ladder: the
// person was still tracked and unhandled, so the standing
// clearing rules kept him on the post, and the line would only
// have cleared at his day 5 ping. These tests pin the reconcile
// that closes the class: a line naming a stage the kind's ladder
// no longer holds, for a person who has not reached that stage
// under the standing ladder, comes off the post at the next
// sweep (and the post deletes itself when it empties), and the
// sent memory reconciles the same way. A person standing at the
// announced level keeps the standing rules, so old announcements
// resolve the same as new ones.
// Run with: node test/reminder-ping-reconcile-tests.js

const assert = require('node:assert');
process.env.REMINDERS_PING_USER_ID = '100000000000000001'; // synthetic fixture ids (real ids live in env, Dec 23, 2026)
process.env.REMINDERS_EXCLUDE_USER_IDS = '100000000000000002';
const {
  stageIsCurrent,
  pingPersonResolved,
  prunePinged,
  reconcilePingPosts,
} = require('../src/reminders/reminder-panel');

const OWNER = '100000000000000001';
let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// Row shapes as loadRows builds them.
const rowsWith = ({ na = [], guest = [], guestExt = [], memberReach = [], gq = [] } = {}) => ({
  notApplied: na, guests: guest, guestExt, memberReach, goneQuiet: gq,
});

// ---- stageIsCurrent: the standing ladders ---------------------------------

check('stageIsCurrent reads the standing stage list per kind', () => {
  assert.strictEqual(stageIsCurrent('na', 5), true);
  assert.strictEqual(stageIsCurrent('na', 1), false);
  assert.strictEqual(stageIsCurrent('na', 3), false);
  assert.strictEqual(stageIsCurrent('na', 7), false);
  assert.strictEqual(stageIsCurrent('guest', 14), true);
  assert.strictEqual(stageIsCurrent('guest', 30), true);
  assert.strictEqual(stageIsCurrent('guest', 7), false);
  assert.strictEqual(stageIsCurrent('ext', 1), true);
  assert.strictEqual(stageIsCurrent('m90', 90), true);
  assert.strictEqual(stageIsCurrent('gq', 30), true);
  assert.strictEqual(stageIsCurrent('gq', 60), true);
  assert.strictEqual(stageIsCurrent('gq', 90), true);
  assert.strictEqual(stageIsCurrent('gq', 45), false);
});

// ---- pingPersonResolved: the ladder-cut drop -------------------------------

check('resolved: a cut stage announced for a person who has not reached it', () => {
  // The live case in pure form: the post announced day 1 under
  // the old ladder; under the one-stage ladder the joiner is
  // tracked at stage 0, unhandled, and day 1 can never land.
  const person = { kind: 'na', userId: 'u1', stage: 1, spell: null, text: 'Early (not applied, day 1)' };
  const rows = rowsWith({ na: [{ userId: 'u1', stage: 0 }] });
  assert.strictEqual(pingPersonResolved(person, rows, {}), true);
  const guest = { kind: 'guest', userId: 'u2', stage: 7, spell: null, text: 'G (guest check-in, day 7)' };
  const guestRows = rowsWith({ guest: [{ userId: 'u2', stage: 0 }] });
  assert.strictEqual(pingPersonResolved(guest, guestRows, {}), true);
});

check('unresolved: a person standing at the announced level keeps the standing rules', () => {
  // An old announcement whose person still stands at that level
  // is judged by the handled rule alone, ladder or no ladder.
  const person = { kind: 'na', userId: 'u1', stage: 3, spell: null, text: 'A (not applied, day 3)' };
  const rows = rowsWith({ na: [{ userId: 'u1', stage: 3 }] });
  assert.strictEqual(pingPersonResolved(person, rows, {}), false);
});

check('unresolved: a current stage never drops early', () => {
  const person = { kind: 'na', userId: 'u1', stage: 5, spell: null, text: 'Due (not applied reach-out, day 5)' };
  const rows = rowsWith({ na: [{ userId: 'u1', stage: 5 }] });
  assert.strictEqual(pingPersonResolved(person, rows, {}), false);
  const guest = { kind: 'guest', userId: 'u2', stage: 14, spell: null, text: 'G (guest check-in, day 14)' };
  const guestRows = rowsWith({ guest: [{ userId: 'u2', stage: 14 }] });
  assert.strictEqual(pingPersonResolved(guest, guestRows, {}), false);
});

// ---- prunePinged: the sent memory reconciles the same way ------------------

check('prunePinged reconciles sent stages to the standing ladders', () => {
  const rows = rowsWith({ na: [{ userId: 'u1', stage: 5 }], guest: [{ userId: 'g1', stage: 14 }] });
  const out = prunePinged(rows, { 'na:u1': [1, 3, 5], 'guest:g1': [3, 14], 'na:gone': [5] });
  assert.deepStrictEqual(out, { 'na:u1': [5], 'guest:g1': [14] });
});

check('prunePinged drops the key when only cut stages were sent', () => {
  // The day 5 stage is not in the memory, so it still pings when
  // it lands; the cut stages can never be generated again.
  const rows = rowsWith({ na: [{ userId: 'u1', stage: 0 }] });
  assert.deepStrictEqual(prunePinged(rows, { 'na:u1': [1] }), {});
});

// ---- reconcilePingPosts: the next sweep clears the standing post -----------
// Fake threads in the shape reconcile reads, the clearing
// tests' harness: messages.fetch({limit}) returns a Map of the
// standing posts, messages.fetch(id) returns one post, and a
// post records its edits and deletion.

function fakeMessage(id, content, components = []) {
  return {
    id, content, components,
    author: { id: 'b1' },
    edited: null, deleted: false,
    async edit(payload) { this.edited = payload; this.content = payload.content; this.components = payload.components; return this; },
    async delete() { this.deleted = true; return this; },
  };
}
function fakeThread(messagesById) {
  return {
    client: { user: { id: 'b1' } },
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') return new Map(Object.values(messagesById).map((m) => [m.id, m]));
        const msg = messagesById[arg];
        if (!msg) { const err = new Error('Unknown Message'); err.code = 10008; throw err; }
        return msg;
      },
    },
  };
}

const asyncChecks = [];
function acheck(name, fn) { asyncChecks.push([name, fn]); }

const DAY1 = { kind: 'na', userId: '111', stage: 1, spell: null, text: 'Early (not applied, day 1)' };
const DAY5 = { kind: 'na', userId: '222', stage: 5, spell: null, text: 'Due (not applied reach-out, day 5)' };
const sweepRows = rowsWith({
  na: [
    { userId: '111', name: 'Early', rsn: null, rsns: null, stage: 0 },
    { userId: '222', name: 'Due', rsn: null, rsns: null, stage: 5 },
  ],
});

acheck('reconcile: the sweep drops the day 1 line and keeps the valid day 5 line', async () => {
  const post = fakeMessage('stand1',
    `<@${OWNER}> New reminders: Early (not applied, day 1) • Due (not applied reach-out, day 5)`);
  const state = {
    pings: [{ id: 'stand1', thread: 'reminders', people: [DAY1, DAY5] }],
    contacted: {},
  };
  await reconcilePingPosts({ state, rows: sweepRows, thread: fakeThread({ stand1: post }), gqThread: null });
  assert.strictEqual(post.deleted, false, 'the post stands for the person still waiting');
  assert.ok(post.edited, 'the post is edited down');
  assert.strictEqual(post.edited.content, `<@${OWNER}> New reminders: Due (not applied reach-out, day 5)`);
  assert.strictEqual(state.pings.length, 1);
  assert.deepStrictEqual(state.pings[0].people, [DAY5]);
});

acheck('reconcile: a post left naming only a cut stage deletes itself', async () => {
  const post = fakeMessage('stand2', `<@${OWNER}> New reminders: Early (not applied, day 1)`);
  const state = {
    pings: [{ id: 'stand2', thread: 'reminders', people: [DAY1] }],
    contacted: {},
  };
  await reconcilePingPosts({ state, rows: sweepRows, thread: fakeThread({ stand2: post }), gqThread: null });
  assert.strictEqual(post.deleted, true, 'the emptied post comes down');
  assert.deepStrictEqual(state.pings, []);
});

(async () => {
  for (const [name, fn] of asyncChecks) {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  }
  console.log(`\n${passed} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
