// Tests for the grouped ping post clearing (Dec 25, 2026) in
// src/reminders/reminder-panel.js: a person handled at the level a
// ping post announced comes off the post, a post left naming
// nobody is deleted, and standing posts from before the record
// existed parse back into records. The Dec 26, 2026 dedup adds the
// bare post shape (no buttons since the dedup): bare posts adopt
// by matching their lines back to the live rows, and a reconcile
// edit strips the buttons off any older post it edits down.
// Run with: node test/reminder-ping-clearing-tests.js

const assert = require('node:assert');
process.env.REMINDERS_PING_USER_ID = '100000000000000001'; // synthetic fixture ids (real ids live in env, Dec 23, 2026)
process.env.REMINDERS_EXCLUDE_USER_IDS = '100000000000000002';
const {
  pingPersonResolved,
  remainingPingPeople,
  mergePingPeople,
  buildPingPostContent,
  parsePingPost,
  parseBarePingPost,
  reconcilePingPosts,
  recordContact,
} = require('../src/reminders/reminder-panel');

const OWNER = '100000000000000001';
let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// Row shapes as loadRows builds them.
const gqRow = (userId, mark, spell) => ({ userId, name: 'N', rsn: null, rsns: null, standing: 'Member', days: mark, mark, lastActive: null, spell });
const rowsWith = ({ na = [], guest = [], gq = [] } = {}) => ({ notApplied: na, guests: guest, goneQuiet: gq });

// ---- pingPersonResolved: gone quiet -------------------------------------

check('gq: handled at the announced mark in the announced spell resolves', () => {
  const person = { kind: 'gq', userId: 'u1', stage: 30, spell: 'l:2026-11-26' };
  const rows = rowsWith({ gq: [gqRow('u1', 30, 'l:2026-11-26')] });
  const contacted = recordContact({}, 'gq', 'u1', 30, 1000, 'l:2026-11-26');
  assert.strictEqual(pingPersonResolved(person, rows, contacted), true);
});

check('gq: handled below the announced mark does not resolve', () => {
  const person = { kind: 'gq', userId: 'u1', stage: 60, spell: 'l:2026-11-26' };
  const rows = rowsWith({ gq: [gqRow('u1', 60, 'l:2026-11-26')] });
  const contacted = recordContact({}, 'gq', 'u1', 30, 1000, 'l:2026-11-26');
  assert.strictEqual(pingPersonResolved(person, rows, contacted), false);
});

check('gq: a handled record from another spell does not resolve this spell\'s post', () => {
  const person = { kind: 'gq', userId: 'u1', stage: 30, spell: 'l:2026-11-26' };
  const rows = rowsWith({ gq: [gqRow('u1', 30, 'l:2026-11-26')] });
  const contacted = recordContact({}, 'gq', 'u1', 30, 1000, 'l:2026-10-01');
  assert.strictEqual(pingPersonResolved(person, rows, contacted), false);
});

check('gq: handled at the lower mark stays unresolved on the higher mark\'s post', () => {
  // The two-marks case: handled at 30, the 60 post is judged on its own.
  const rows = rowsWith({ gq: [gqRow('u1', 60, 'l:2026-11-26')] });
  const contacted = recordContact({}, 'gq', 'u1', 30, 1000, 'l:2026-11-26');
  const lowerPost = { kind: 'gq', userId: 'u1', stage: 30, spell: 'l:2026-11-26' };
  const higherPost = { kind: 'gq', userId: 'u1', stage: 60, spell: 'l:2026-11-26' };
  assert.strictEqual(pingPersonResolved(lowerPost, rows, contacted), true);
  assert.strictEqual(pingPersonResolved(higherPost, rows, contacted), false);
});

check('gq: off the quiet list resolves, and a moved-on spell resolves', () => {
  const person = { kind: 'gq', userId: 'u1', stage: 30, spell: 'l:2026-11-26' };
  assert.strictEqual(pingPersonResolved(person, rowsWith({}), {}), true);
  const newSpell = rowsWith({ gq: [gqRow('u1', 30, 'l:2026-12-20')] });
  assert.strictEqual(pingPersonResolved(person, newSpell, {}), true);
});

check('gq: still listed, same spell, unhandled, stays on the post', () => {
  const person = { kind: 'gq', userId: 'u1', stage: 30, spell: 'l:2026-11-26' };
  const rows = rowsWith({ gq: [gqRow('u1', 30, 'l:2026-11-26')] });
  assert.strictEqual(pingPersonResolved(person, rows, {}), false);
});

// ---- pingPersonResolved: stages ------------------------------------------

check('stage: handled at or past the announced stage resolves', () => {
  const rows = rowsWith({ na: [{ userId: 'u2', stage: 7 }] });
  const at = recordContact({}, 'na', 'u2', 7, 1000);
  const above = recordContact({}, 'na', 'u2', 7, 1000); // stage records hold the tap-time stage
  assert.strictEqual(pingPersonResolved({ kind: 'na', userId: 'u2', stage: 7 }, rows, at), true);
  assert.strictEqual(pingPersonResolved({ kind: 'na', userId: 'u2', stage: 3 }, rows, above), true);
});

check('stage: handled below the announced stage does not resolve', () => {
  const rows = rowsWith({ guest: [{ userId: 'u3', stage: 14 }] });
  const contacted = recordContact({}, 'guest', 'u3', 7, 1000);
  assert.strictEqual(pingPersonResolved({ kind: 'guest', userId: 'u3', stage: 14 }, rows, contacted), false);
});

check('stage: off the tracked list resolves (standing gained or left)', () => {
  assert.strictEqual(pingPersonResolved({ kind: 'na', userId: 'u9', stage: 1 }, rowsWith({}), {}), true);
});

// ---- remainingPingPeople + content rebuild --------------------------------

check('remaining: a mixed post keeps only the unresolved people', () => {
  const record = {
    id: 'm1', thread: 'gq',
    people: [
      { kind: 'gq', userId: 'u1', stage: 30, spell: 'l:2026-11-26', text: 'A (Member, 30 days quiet)', name: 'A' },
      { kind: 'gq', userId: 'u2', stage: 30, spell: 'l:2026-11-20', text: 'B (Guest, 30 days quiet)', name: 'B' },
    ],
  };
  const rows = rowsWith({ gq: [gqRow('u1', 30, 'l:2026-11-26'), gqRow('u2', 30, 'l:2026-11-20')] });
  const contacted = recordContact({}, 'gq', 'u1', 30, 1000, 'l:2026-11-26');
  const remaining = remainingPingPeople(record, rows, contacted);
  assert.deepStrictEqual(remaining.map((p) => p.userId), ['u2']);
  assert.strictEqual(
    buildPingPostContent(record, remaining, '<@100000000000000001>'),
    '<@100000000000000001> Gone quiet: B (Guest, 30 days quiet)',
  );
});

check('merge: one entry per person, first-announced order, the newest announcement standing', () => {
  const a3 = { kind: 'na', userId: 'a', stage: 3, spell: null, text: 'A (not applied, day 3)' };
  const a7 = { kind: 'na', userId: 'a', stage: 7, spell: null, text: 'A (not applied, day 7)' };
  const b1 = { kind: 'na', userId: 'b', stage: 1, spell: null, text: 'B (not applied, day 1)' };
  assert.deepStrictEqual(mergePingPeople([[a3], [b1, a7]]), [a7, b1]);
  assert.deepStrictEqual(mergePingPeople([]), []);
  assert.deepStrictEqual(mergePingPeople([[a3]]), [a3]);
  // Kinds never fold into each other: the same id as a guest is
  // a different entry from the same id as not applied.
  const g3 = { kind: 'guest', userId: 'a', stage: 3, spell: null, text: 'A (guest check-in, day 3)' };
  assert.deepStrictEqual(mergePingPeople([[a3], [g3]]), [a3, g3]);
});

check('content: the stage lead rebuilds in the sent shape', () => {
  const record = { id: 'm2', thread: 'reminders', people: [] };
  const people = [{ kind: 'na', userId: 'u2', stage: 7, spell: null, text: 'Grub (not applied, day 7)', name: 'Grub' }];
  assert.strictEqual(
    buildPingPostContent(record, people, '<@100000000000000001>'),
    '<@100000000000000001> New reminders: Grub (not applied, day 7)',
  );
  assert.strictEqual(buildPingPostContent(record, [], '<@100000000000000001>'), null);
});

// ---- parsePingPost: adoption of standing posts ----------------------------

check('parse: tonight\'s gone-quiet post shape parses, and its handled person resolves', () => {
  // The live post of Dec 25, 2026, 7:16 PM ET (ids swapped for
  // fixture ones): one person, handled at 30 in the same spell.
  const record = parsePingPost({
    id: 'p1',
    thread: 'gq',
    content: `<@${OWNER}> Gone quiet: Alex [ShiftyCashew] (Member, 30 days quiet)`,
    buttons: [{ customId: 'remind:contact:gq:232377735740129290', label: 'Alex' }],
  }, { botId: 'b1', owner: OWNER });
  assert.ok(record);
  assert.strictEqual(record.thread, 'gq');
  assert.deepStrictEqual(record.people, [{
    kind: 'gq', userId: '232377735740129290', stage: 30, spell: null,
    text: 'Alex [ShiftyCashew] (Member, 30 days quiet)', name: 'Alex',
  }]);
  // The reconcile fills the spell from the live row, then the
  // handled record for that spell clears the person - and the post.
  record.people[0].spell = 'l:2026-11-26';
  const rows = rowsWith({ gq: [gqRow('232377735740129290', 30, 'l:2026-11-26')] });
  const contacted = recordContact({}, 'gq', '232377735740129290', 30, 1798247154791, 'l:2026-11-26');
  assert.deepStrictEqual(remainingPingPeople(record, rows, contacted), []);
});

check('parse: a stage post parses with its announced stage', () => {
  const record = parsePingPost({
    id: 'p2',
    thread: 'reminders',
    content: `<@${OWNER}> New reminders: Grub (not applied, day 7)`,
    buttons: [{ customId: 'remind:contact:na:185878764427673600', label: 'Grub' }],
  }, { botId: 'b1', owner: OWNER });
  assert.ok(record);
  assert.strictEqual(record.people[0].stage, 7);
  assert.strictEqual(record.people[0].kind, 'na');
});

check('parse: a two-person post parses both lines in button order', () => {
  const record = parsePingPost({
    id: 'p3',
    thread: 'reminders',
    content: `<@${OWNER}> New reminders: Grub (not applied, day 7) • Gamma (guest check-in, day 14)`,
    buttons: [
      { customId: 'remind:contact:na:u1', label: 'Grub' },
      { customId: 'remind:contact:guest:u2', label: 'Gamma' },
    ],
  }, { botId: 'b1', owner: OWNER });
  // Fixture user ids above are not numeric, so the parse must refuse.
  assert.strictEqual(record, null);
  const numeric = parsePingPost({
    id: 'p3',
    thread: 'reminders',
    content: `<@${OWNER}> New reminders: Grub (not applied, day 7) • Gamma (guest check-in, day 14)`,
    buttons: [
      { customId: 'remind:contact:na:111', label: 'Grub' },
      { customId: 'remind:contact:guest:222', label: 'Gamma' },
    ],
  }, { botId: 'b1', owner: OWNER });
  assert.ok(numeric);
  assert.deepStrictEqual(numeric.people.map((p) => [p.kind, p.stage]), [['na', 7], ['guest', 14]]);
});

check('parse: card posts and other shapes are refused', () => {
  const opts = { botId: 'b1', owner: OWNER };
  // The card post: empty content, carries contact buttons.
  assert.strictEqual(parsePingPost({
    id: 'c1', thread: 'gq', content: '',
    buttons: [{ customId: 'remind:contact:gq:111', label: 'A' }],
  }, opts), null);
  // A post addressed to someone else.
  assert.strictEqual(parsePingPost({
    id: 'c2', thread: 'gq', content: '<@999> Gone quiet: A (Member, 30 days quiet)',
    buttons: [{ customId: 'remind:contact:gq:111', label: 'A' }],
  }, opts), null);
  // Line count does not match the button count.
  assert.strictEqual(parsePingPost({
    id: 'c3', thread: 'gq', content: `<@${OWNER}> Gone quiet: A (Member, 30 days quiet) • B (Member, 30 days quiet)`,
    buttons: [{ customId: 'remind:contact:gq:111', label: 'A' }],
  }, opts), null);
  // A gone-quiet button in the Reminders thread (wrong home).
  assert.strictEqual(parsePingPost({
    id: 'c4', thread: 'reminders', content: `<@${OWNER}> New reminders: A (Member, 30 days quiet)`,
    buttons: [{ customId: 'remind:contact:gq:111', label: 'A' }],
  }, opts), null);
  // A line whose announced level cannot be read.
  assert.strictEqual(parsePingPost({
    id: 'c5', thread: 'reminders', content: `<@${OWNER}> New reminders: A (not applied)`,
    buttons: [{ customId: 'remind:contact:na:111', label: 'A' }],
  }, opts), null);
});

// ---- parseBarePingPost: adoption of bare posts (Dec 26, 2026 dedup) -------
// Since the dedup the grouped pings are bare: the owner's ping and
// the names, no buttons. Adoption matches each printed line back
// to exactly one live row of its group; the announced level comes
// from the line's ending.

const bareRows = rowsWith({
  na: [
    { userId: '185878764427673600', name: 'Grub', rsn: null, rsns: null, stage: 7 },
    { userId: '524395832670158866', name: 'Azarias', rsn: null, rsns: null, stage: 3 },
  ],
  guest: [{ userId: '222', name: null, rsn: 'GuestRS', rsns: 'GuestRS', stage: 14 }],
  gq: [gqRow('232377735740129290', 30, 'l:2026-11-26')],
});

check('bare parse: a two-person stage post matches its rows', () => {
  const record = parseBarePingPost({
    id: 'b1',
    thread: 'reminders',
    content: `<@${OWNER}> New reminders: Grub (not applied, day 7) • Azarias (not applied, day 3)`,
  }, { owner: OWNER, rows: bareRows });
  assert.ok(record);
  assert.deepStrictEqual(record.people, [
    { kind: 'na', userId: '185878764427673600', stage: 7, spell: null, text: 'Grub (not applied, day 7)' },
    { kind: 'na', userId: '524395832670158866', stage: 3, spell: null, text: 'Azarias (not applied, day 3)' },
  ]);
});

check('bare parse: a guest line matches on the RSN when the row has no name', () => {
  const record = parseBarePingPost({
    id: 'b2',
    thread: 'reminders',
    content: `<@${OWNER}> New reminders: GuestRS (guest check-in, day 14)`,
  }, { owner: OWNER, rows: bareRows });
  assert.ok(record);
  assert.strictEqual(record.people[0].kind, 'guest');
  assert.strictEqual(record.people[0].userId, '222');
});

check('bare parse: a gone-quiet post matches on name and standing', () => {
  const record = parseBarePingPost({
    id: 'b3',
    thread: 'gq',
    content: `<@${OWNER}> Gone quiet: N (Member, 30 days quiet)`,
  }, { owner: OWNER, rows: bareRows });
  assert.ok(record);
  assert.deepStrictEqual(record.people, [
    { kind: 'gq', userId: '232377735740129290', stage: 30, spell: null, text: 'N (Member, 30 days quiet)' },
  ]);
});

check('bare parse: the new rules lines match their rows (guest reach-out, extension, member reach-out)', () => {
  const rows = {
    notApplied: [],
    guests: [{ userId: 'g30', name: 'Gamma', rsn: null, rsns: null, stage: 30 }],
    guestExt: [{ userId: 'gx', name: 'Busy', rsn: null, rsns: null, stage: 1, extendedUntil: 1800000000000, spell: 'x:1800000000000' }],
    memberReach: [{ userId: 'm1', name: 'Quiet', rsn: null, rsns: null, stage: 90, days: 100, spell: 'l:2025-09-08', standing: 'Member' }],
    goneQuiet: [],
  };
  const reach = parseBarePingPost({
    id: 'n1', thread: 'reminders',
    content: `<@${OWNER}> New reminders: Gamma (guest reach-out, day 30)`,
  }, { owner: OWNER, rows });
  assert.deepStrictEqual(reach.people, [
    { kind: 'guest', userId: 'g30', stage: 30, spell: null, text: 'Gamma (guest reach-out, day 30)' },
  ]);
  const ext = parseBarePingPost({
    id: 'n2', thread: 'reminders',
    content: `<@${OWNER}> New reminders: Busy (guest extension, ends January 15, 2027)`,
  }, { owner: OWNER, rows });
  assert.deepStrictEqual(ext.people, [
    { kind: 'ext', userId: 'gx', stage: 1, spell: 'x:1800000000000', text: 'Busy (guest extension, ends January 15, 2027)' },
  ]);
  const m90 = parseBarePingPost({
    id: 'n3', thread: 'reminders',
    content: `<@${OWNER}> New reminders: Quiet (member reach-out, 90 days inactive)`,
  }, { owner: OWNER, rows });
  assert.deepStrictEqual(m90.people, [
    { kind: 'm90', userId: 'm1', stage: 90, spell: 'l:2025-09-08', text: 'Quiet (member reach-out, 90 days inactive)' },
  ]);
  // Handled in the announced spell: off the post. A record from
  // another spell leaves the name standing.
  const handled = recordContact({}, 'm90', 'm1', 90, 1000, 'l:2025-09-08');
  assert.strictEqual(pingPersonResolved(m90.people[0], rows, handled), true);
  const otherSpell = recordContact({}, 'm90', 'm1', 90, 1000, 'l:2025-08-01');
  assert.strictEqual(pingPersonResolved(m90.people[0], rows, otherSpell), false);
  const extHandled = recordContact({}, 'ext', 'gx', 1, 1000, 'x:1800000000000');
  assert.strictEqual(pingPersonResolved(ext.people[0], rows, extHandled), true);
});

check('bare parse: a handled person comes off an adopted bare post', () => {
  const record = parseBarePingPost({
    id: 'b4',
    thread: 'reminders',
    content: `<@${OWNER}> New reminders: Grub (not applied, day 7) • Azarias (not applied, day 3)`,
  }, { owner: OWNER, rows: bareRows });
  const contacted = recordContact({}, 'na', '185878764427673600', 7, 1000);
  assert.deepStrictEqual(remainingPingPeople(record, bareRows, contacted).map((p) => p.userId), ['524395832670158866']);
});

check('bare parse: refusals (unknown name, ambiguous name, wrong shape)', () => {
  const opts = { owner: OWNER, rows: bareRows };
  // A name nobody on the list carries.
  assert.strictEqual(parseBarePingPost({
    id: 'x1', thread: 'reminders',
    content: `<@${OWNER}> New reminders: Stranger (not applied, day 7)`,
  }, opts), null);
  // Two rows with the same name: the line cannot be told apart.
  const dupRows = rowsWith({
    na: [
      { userId: '1', name: 'Sam', rsn: null, rsns: null, stage: 7 },
      { userId: '2', name: 'Sam', rsn: null, rsns: null, stage: 7 },
    ],
  });
  assert.strictEqual(parseBarePingPost({
    id: 'x2', thread: 'reminders',
    content: `<@${OWNER}> New reminders: Sam (not applied, day 7)`,
  }, { owner: OWNER, rows: dupRows }), null);
  // Addressed to someone else.
  assert.strictEqual(parseBarePingPost({
    id: 'x3', thread: 'reminders',
    content: '<@999> New reminders: Grub (not applied, day 7)',
  }, opts), null);
  // The card post: empty content.
  assert.strictEqual(parseBarePingPost({ id: 'x4', thread: 'reminders', content: '' }, opts), null);
  // A line whose announced level cannot be read.
  assert.strictEqual(parseBarePingPost({
    id: 'x5', thread: 'reminders',
    content: `<@${OWNER}> New reminders: Grub (not applied)`,
  }, opts), null);
  // A gone-quiet line in the Reminders thread (wrong home).
  assert.strictEqual(parseBarePingPost({
    id: 'x6', thread: 'reminders',
    content: `<@${OWNER}> Gone quiet: N (Member, 30 days quiet)`,
  }, opts), null);
});

// ---- reconcilePingPosts: both shapes clear, edits strip buttons -----------
// Fake threads in the shape reconcile reads: messages.fetch({limit})
// returns a Map of the standing posts, messages.fetch(id) returns
// one post (or throws the Unknown Message error), and a post
// records its edits and deletion.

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

acheck('reconcile: an adopted buttoned post is edited down and its buttons come off', async () => {
  const post = fakeMessage('old1',
    `<@${OWNER}> New reminders: Grub (not applied, day 7) • Azarias (not applied, day 3)`,
    [{ components: [
      { customId: 'remind:contact:na:185878764427673600', label: 'Grub' },
      { customId: 'remind:contact:na:524395832670158866', label: 'Azarias' },
    ] }]);
  const state = { pings: [], contacted: recordContact({}, 'na', '185878764427673600', 7, 1000) };
  await reconcilePingPosts({ state, rows: bareRows, thread: fakeThread({ old1: post }), gqThread: null });
  assert.strictEqual(post.deleted, false);
  assert.ok(post.edited);
  assert.strictEqual(post.edited.content, `<@${OWNER}> New reminders: Azarias (not applied, day 3)`);
  assert.deepStrictEqual(post.edited.components, []);
  assert.strictEqual(state.pings.length, 1);
  assert.deepStrictEqual(state.pings[0].people.map((p) => p.userId), ['524395832670158866']);
});

acheck('reconcile: an adopted bare post left naming nobody is deleted', async () => {
  const post = fakeMessage('bare1', `<@${OWNER}> New reminders: Grub (not applied, day 7)`);
  const state = { pings: [], contacted: recordContact({}, 'na', '185878764427673600', 7, 1000) };
  await reconcilePingPosts({ state, rows: bareRows, thread: fakeThread({ bare1: post }), gqThread: null });
  assert.strictEqual(post.deleted, true);
  assert.deepStrictEqual(state.pings, []);
});

acheck('reconcile: two standing posts in one thread fold into the newest, naming everyone still waiting', async () => {
  const older = fakeMessage('p1', `<@${OWNER}> New reminders: Azarias (not applied, day 3)`);
  const newer = fakeMessage('p2', `<@${OWNER}> New reminders: Grub (not applied, day 7)`);
  const state = {
    pings: [
      { id: 'p1', thread: 'reminders', people: [{ kind: 'na', userId: '524395832670158866', stage: 3, spell: null, text: 'Azarias (not applied, day 3)' }] },
      { id: 'p2', thread: 'reminders', people: [{ kind: 'na', userId: '185878764427673600', stage: 7, spell: null, text: 'Grub (not applied, day 7)' }] },
    ],
    contacted: {},
  };
  await reconcilePingPosts({ state, rows: bareRows, thread: fakeThread({ p1: older, p2: newer }), gqThread: null });
  assert.strictEqual(older.deleted, true, 'the older post comes down once the survivor carries its names');
  assert.strictEqual(newer.deleted, false);
  assert.ok(newer.edited, 'the survivor is edited to the merged lines');
  assert.strictEqual(newer.edited.content, `<@${OWNER}> New reminders: Azarias (not applied, day 3) • Grub (not applied, day 7)`);
  assert.strictEqual(state.pings.length, 1, 'one record stands for the thread');
  assert.strictEqual(state.pings[0].id, 'p2');
  assert.deepStrictEqual(state.pings[0].people.map((p) => p.userId), ['524395832670158866', '185878764427673600']);
});

acheck('reconcile: a fold drops a handled person and the emptied older post still comes down', async () => {
  const older = fakeMessage('p1', `<@${OWNER}> New reminders: Azarias (not applied, day 3)`);
  const newer = fakeMessage('p2', `<@${OWNER}> New reminders: Grub (not applied, day 7)`);
  const state = {
    pings: [
      { id: 'p1', thread: 'reminders', people: [{ kind: 'na', userId: '524395832670158866', stage: 3, spell: null, text: 'Azarias (not applied, day 3)' }] },
      { id: 'p2', thread: 'reminders', people: [{ kind: 'na', userId: '185878764427673600', stage: 7, spell: null, text: 'Grub (not applied, day 7)' }] },
    ],
    contacted: recordContact({}, 'na', '185878764427673600', 7, 1000),
  };
  await reconcilePingPosts({ state, rows: bareRows, thread: fakeThread({ p1: older, p2: newer }), gqThread: null });
  assert.strictEqual(older.deleted, true);
  assert.ok(newer.edited);
  assert.strictEqual(newer.edited.content, `<@${OWNER}> New reminders: Azarias (not applied, day 3)`,
    'the survivor names only the person still waiting');
  assert.strictEqual(state.pings.length, 1);
  assert.deepStrictEqual(state.pings[0].people.map((p) => p.userId), ['524395832670158866']);
});

acheck('reconcile: a person announced on two posts stands once on the survivor, at the newer stage', async () => {
  const older = fakeMessage('p1', `<@${OWNER}> New reminders: Grub (not applied, day 3)`);
  const newer = fakeMessage('p2', `<@${OWNER}> New reminders: Grub (not applied, day 7)`);
  const state = {
    pings: [
      { id: 'p1', thread: 'reminders', people: [{ kind: 'na', userId: '185878764427673600', stage: 3, spell: null, text: 'Grub (not applied, day 3)' }] },
      { id: 'p2', thread: 'reminders', people: [{ kind: 'na', userId: '185878764427673600', stage: 7, spell: null, text: 'Grub (not applied, day 7)' }] },
    ],
    contacted: {},
  };
  await reconcilePingPosts({ state, rows: bareRows, thread: fakeThread({ p1: older, p2: newer }), gqThread: null });
  assert.strictEqual(older.deleted, true);
  assert.strictEqual(newer.edited, null, 'the survivor already prints the merged line: no edit');
  assert.strictEqual(state.pings.length, 1);
  assert.deepStrictEqual(state.pings[0].people, [
    { kind: 'na', userId: '185878764427673600', stage: 7, spell: null, text: 'Grub (not applied, day 7)' },
  ]);
});

acheck('reconcile: the two threads fold separately', async () => {
  const g1 = fakeMessage('g1', `<@${OWNER}> Gone quiet: A (Member, 30 days quiet)`);
  const g2 = fakeMessage('g2', `<@${OWNER}> Gone quiet: B (Member, 30 days quiet)`);
  const r1 = fakeMessage('r1', `<@${OWNER}> New reminders: Azarias (not applied, day 3)`);
  const rows = rowsWith({
    na: [{ userId: '524395832670158866', name: 'Azarias', rsn: null, rsns: null, stage: 3 }],
    gq: [gqRow('u1', 30, 'l:x'), gqRow('u2', 30, 'l:x')],
  });
  const state = {
    pings: [
      { id: 'g1', thread: 'gq', people: [{ kind: 'gq', userId: 'u1', stage: 30, spell: 'l:x', text: 'A (Member, 30 days quiet)' }] },
      { id: 'r1', thread: 'reminders', people: [{ kind: 'na', userId: '524395832670158866', stage: 3, spell: null, text: 'Azarias (not applied, day 3)' }] },
      { id: 'g2', thread: 'gq', people: [{ kind: 'gq', userId: 'u2', stage: 30, spell: 'l:x', text: 'B (Member, 30 days quiet)' }] },
    ],
    contacted: {},
  };
  await reconcilePingPosts({ state, rows, thread: fakeThread({ r1 }), gqThread: fakeThread({ g1, g2 }) });
  assert.strictEqual(g1.deleted, true);
  assert.ok(g2.edited);
  assert.strictEqual(g2.edited.content, `<@${OWNER}> Gone quiet: A (Member, 30 days quiet) • B (Member, 30 days quiet)`);
  assert.strictEqual(r1.deleted, false, 'the reminders post is untouched by the quiet fold');
  assert.strictEqual(r1.edited, null);
  assert.strictEqual(state.pings.length, 2, 'one record per thread');
});

acheck('reconcile: every post in a thread proven gone with people still waiting sends the announcement fresh', async () => {
  const sent = [];
  const thread = {
    client: { user: { id: 'b1' } },
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') return new Map();
        const err = new Error('Unknown Message'); err.code = 10008; throw err;
      },
    },
    send: async (payload) => { sent.push(payload); return { id: 'fresh1' }; },
  };
  const state = {
    pings: [
      {
        id: 'gone1', thread: 'reminders',
        people: [
          { kind: 'na', userId: '524395832670158866', stage: 3, spell: null, text: 'Azarias (not applied, day 3)' },
          { kind: 'na', userId: '185878764427673600', stage: 7, spell: null, text: 'Grub (not applied, day 7)' },
        ],
      },
    ],
    contacted: recordContact({}, 'na', '524395832670158866', 3, 1000),
  };
  await reconcilePingPosts({ state, rows: bareRows, thread, gqThread: null });
  assert.strictEqual(sent.length, 1, 'the lost announcement is sent again');
  assert.strictEqual(sent[0].content, `<@${OWNER}> New reminders: Grub (not applied, day 7)`,
    'the fresh post names only the person still waiting');
  assert.deepStrictEqual(state.pings.map((r) => r.id), ['fresh1'], 'the fresh post is the thread\'s one record');
});

acheck('reconcile: a recorded bare post with nobody handled stands untouched', async () => {
  const post = fakeMessage('bare2', `<@${OWNER}> New reminders: Azarias (not applied, day 3)`);
  const record = {
    id: 'bare2', thread: 'reminders',
    people: [{ kind: 'na', userId: '524395832670158866', stage: 3, spell: null, text: 'Azarias (not applied, day 3)' }],
  };
  const state = { pings: [record], contacted: {} };
  await reconcilePingPosts({ state, rows: bareRows, thread: fakeThread({ bare2: post }), gqThread: null });
  assert.strictEqual(post.deleted, false);
  assert.strictEqual(post.edited, null);
  assert.strictEqual(state.pings.length, 1);
});

(async () => {
  for (const [name, fn] of asyncChecks) {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  }
  console.log(`\n${passed} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
