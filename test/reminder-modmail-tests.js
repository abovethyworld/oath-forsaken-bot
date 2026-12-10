// Tests for the reminder panel (src/reminder-panel.js) and modmail
// (src/modmail.js). Run with: node test/reminder-modmail-tests.js
// Pure logic only. No Discord connection needed.

const assert = require('node:assert');
const config = require('../src/config');
const {
  stageFor,
  computeRows,
  newStagePings,
  prunePinged,
  NOT_APPLIED_STAGES,
  GUEST_STAGES,
} = require('../src/reminder-panel');
const {
  shouldRelayThreadMessage,
  relayText,
  threadNameFor,
  conversationForThread,
} = require('../src/modmail');

const DAY = 24 * 3600 * 1000;
const NOW = 1766000000000;
const MARKER = config.roles.notInClanYetId;
const OWNER = config.modmail.ownerUserId;
const ALT = config.reminders.excludeUserIds[0];

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ---- stageFor -----------------------------------------------------------
check('stageFor picks the highest crossed stage', () => {
  assert.strictEqual(stageFor(NOW - 12 * 3600 * 1000, NOT_APPLIED_STAGES, NOW), 0);
  assert.strictEqual(stageFor(NOW - 1 * DAY, NOT_APPLIED_STAGES, NOW), 1);
  assert.strictEqual(stageFor(NOW - 5 * DAY, NOT_APPLIED_STAGES, NOW), 3);
  assert.strictEqual(stageFor(NOW - 30 * DAY, NOT_APPLIED_STAGES, NOW), 7);
  assert.strictEqual(stageFor(NOW - 13 * DAY, GUEST_STAGES, NOW), 7);
  assert.strictEqual(stageFor(NOW - 14 * DAY, GUEST_STAGES, NOW), 14);
  assert.strictEqual(stageFor(null, GUEST_STAGES, NOW), 0);
});

// ---- computeRows ----------------------------------------------------------
const member = (id, roleIds, extra = {}) => ({
  id, bot: false, roleIds: new Set(roleIds), joinedAtMs: NOW - 2 * DAY, ...extra,
});

check('computeRows: marker holder with no record is not-applied', () => {
  const rows = computeRows({
    members: [member('u1', [MARKER])],
    membership: {},
    joinDateFor: () => NOW - 4 * DAY,
    now: NOW,
  });
  assert.strictEqual(rows.notApplied.length, 1);
  assert.strictEqual(rows.notApplied[0].userId, 'u1');
  assert.strictEqual(rows.notApplied[0].stage, 3); // first-ever join date wins over joinedAt
  assert.strictEqual(rows.guests.length, 0);
});

check('computeRows: any standing record clears the not-applied row', () => {
  const rows = computeRows({
    members: [member('u1', [MARKER])],
    membership: { u1: { standing: 'member', at: NOW - DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.strictEqual(rows.notApplied.length, 0);
  assert.strictEqual(rows.guests.length, 0);
});

check('computeRows: guest record rows up with the approval-age stage', () => {
  const rows = computeRows({
    members: [member('g1', [])],
    membership: { g1: { standing: 'guest', at: NOW - 8 * DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.strictEqual(rows.guests.length, 1);
  assert.strictEqual(rows.guests[0].stage, 7);
});

check('computeRows: bots, the owner and the excluded alt never appear', () => {
  const rows = computeRows({
    members: [
      member('b1', [MARKER], { bot: true }),
      member(OWNER, [MARKER]),
      member(ALT, [MARKER]),
      member(ALT, [], {}),
    ],
    membership: { [ALT]: { standing: 'guest', at: NOW - 20 * DAY } },
    joinDateFor: () => NOW - 20 * DAY,
    now: NOW,
  });
  assert.strictEqual(rows.notApplied.length, 0);
  assert.strictEqual(rows.guests.length, 0);
});

check('computeRows: a guest who left the server has no row', () => {
  const rows = computeRows({
    members: [],
    membership: { g1: { standing: 'guest', at: NOW - 20 * DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.strictEqual(rows.guests.length, 0);
});

// ---- stage ping dedup -------------------------------------------------------
check('newStagePings fires each crossed stage once, then never again', () => {
  const rows = { notApplied: [{ userId: 'u1', stage: 3 }], guests: [{ userId: 'g1', stage: 14 }] };
  const first = newStagePings(rows, {});
  assert.deepStrictEqual(first.map((p) => `${p.key}:${p.stage}`), ['na:u1:1', 'na:u1:3', 'guest:g1:3', 'guest:g1:7', 'guest:g1:14']);
  const pinged = { 'na:u1': [1, 3], 'guest:g1': [3, 7, 14] };
  assert.strictEqual(newStagePings(rows, pinged).length, 0);
  const later = newStagePings({ notApplied: [{ userId: 'u1', stage: 7 }], guests: [] }, pinged);
  assert.deepStrictEqual(later.map((p) => p.stage), [7]);
});

check('prunePinged drops people no longer tracked', () => {
  const rows = { notApplied: [{ userId: 'u1', stage: 1 }], guests: [] };
  const out = prunePinged(rows, { 'na:u1': [1], 'na:gone': [1, 3], 'guest:gone': [3] });
  assert.deepStrictEqual(out, { 'na:u1': [1] });
});

// ---- modmail ------------------------------------------------------------------
check('shouldRelayThreadMessage: staff only, notes and bots never relay', () => {
  assert.strictEqual(shouldRelayThreadMessage({ staff: true, isBot: false, content: 'hello' }), true);
  assert.strictEqual(shouldRelayThreadMessage({ staff: false, isBot: false, content: 'hello' }), false);
  assert.strictEqual(shouldRelayThreadMessage({ staff: true, isBot: true, content: 'hello' }), false);
  assert.strictEqual(shouldRelayThreadMessage({ staff: true, isBot: false, content: '// internal note' }), false);
  assert.strictEqual(shouldRelayThreadMessage({ staff: true, isBot: false, content: '  // note' }), false);
});

check('relayText is anonymous: the payload is the typed text only, no author identity', () => {
  // relayText takes no author argument at all, so a staff name or
  // avatar can never leak into the DM a user receives.
  assert.strictEqual(relayText.length, 2); // (content, attachments) - no author parameter
  assert.strictEqual(relayText('hello there', []), 'hello there');
});

check('relayText keeps the staff text word for word and appends attachment URLs', () => {
  assert.strictEqual(relayText('typed by hand', []), 'typed by hand');
  assert.strictEqual(relayText('see this', [{ url: 'https://example.com/a.png' }]), 'see this\nhttps://example.com/a.png');
  assert.strictEqual(relayText('', [{ url: 'https://example.com/a.png' }]), 'https://example.com/a.png');
});

check('threadNameFor is thread-safe and capped', () => {
  assert.strictEqual(threadNameFor('some user!'), 'Modmail - some user');
  assert.ok(threadNameFor('x'.repeat(300)).length <= 100);
});

check('conversationForThread finds the owner of a thread', () => {
  const state = { conversations: { u1: { threadId: 't1' }, u2: { threadId: 't2' } } };
  assert.strictEqual(conversationForThread(state, 't2').userId, 'u2');
  assert.strictEqual(conversationForThread(state, 'nope'), null);
});

console.log(`\n${passed} reminder/modmail checks passed.`);
