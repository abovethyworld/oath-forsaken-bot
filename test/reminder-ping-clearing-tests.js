// Tests for the grouped ping post clearing (Dec 25, 2026) in
// src/reminders/reminder-panel.js: a person handled at the level a
// ping post announced comes off the post, a post left naming
// nobody is deleted, and standing posts from before the record
// existed parse back into records. Pure logic only.
// Run with: node test/reminder-ping-clearing-tests.js

const assert = require('node:assert');
process.env.REMINDERS_PING_USER_ID = '100000000000000001'; // synthetic fixture ids (real ids live in env, Dec 23, 2026)
process.env.REMINDERS_EXCLUDE_USER_IDS = '100000000000000002';
const {
  pingPersonResolved,
  remainingPingPeople,
  buildPingPostContent,
  parsePingPost,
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

console.log(`\n${passed} checks passed`);
