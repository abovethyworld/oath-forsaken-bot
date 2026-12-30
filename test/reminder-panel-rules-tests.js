// Guard tests for the Dec 30, 2026 rules fix on the reminder
// panel (src/reminders/reminder-panel.js): the joiner ladder is
// the one day 5 reach-out, and a tracked person stands on the
// Reminders card only once a stage has landed. The faults these
// pin down, both seen live the day the rules rebuild shipped: a
// joiner pinged "(not applied, day 1)" off the old Day 1 / 3 / 5
// / 7 ladder, and a guest ten days short of his check-in standing
// on the card badged "Day 1". Run with:
// node test/reminder-panel-rules-tests.js
// Pure logic only. No Discord connection needed.

const assert = require('node:assert');
process.env.REMINDERS_PING_USER_ID = '100000000000000001'; // synthetic fixture ids (real ids live in env, Dec 23, 2026)
process.env.REMINDERS_EXCLUDE_USER_IDS = '100000000000000002';
process.env.MODMAIL_OWNER_USER_ID = '100000000000000001';
const config = require('../src/config');
const {
  NOT_APPLIED_STAGES,
  STAGES_BY_KIND,
  JOINER_REACH_OUT_STAGE,
  computeRows,
  computeMemberReachOut,
  visibleRows,
  remindersViewOf,
  newStagePings,
  buildPingMessage,
  buildEmbed,
  parseBarePingPost,
} = require('../src/reminders/reminder-panel');
const staffCard = require('../src/staff/staff-card');

const DAY = 24 * 3600 * 1000;
const NOW = 1766000000000;
const MARKER = config.roles.notInClanYetId;
const OWNER = config.reminders.pingUserId;

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const member = (id, roleIds, extra = {}) => ({
  id, bot: false, roleIds: new Set(roleIds), joinedAtMs: null, ...extra,
});
const joinerRows = (days) => computeRows({
  members: [member('j1', [MARKER], { displayName: 'Joiner' })],
  membership: {},
  joinDateFor: () => NOW - days * DAY,
  now: NOW,
});
const guestRows = (days, extra = {}) => computeRows({
  members: [member('g1', [], { displayName: 'Guest' })],
  membership: { g1: { standing: 'guest', at: NOW - days * DAY, ...extra } },
  joinDateFor: () => null,
  now: NOW,
});

// ---- (a) the ladder itself --------------------------------------------------
check('the joiner ladder is exactly the one day 5 reach-out', () => {
  assert.deepStrictEqual(NOT_APPLIED_STAGES, [5]);
  assert.strictEqual(JOINER_REACH_OUT_STAGE, 5);
  assert.strictEqual(STAGES_BY_KIND.na, NOT_APPLIED_STAGES,
    'the ping memory reads the same one list');
});

// ---- (b) the joiner cadence ---------------------------------------------------
check('a joiner at day 1 and day 3: tracked, but no panel row and no ping', () => {
  for (const days of [1, 3]) {
    const rows = joinerRows(days);
    assert.strictEqual(rows.notApplied.length, 1, `day ${days}: the sweep still tracks him`);
    assert.strictEqual(rows.notApplied[0].stage, 0, `day ${days}: no stage has landed`);
    assert.deepStrictEqual(visibleRows(rows, {}).notApplied, [], `day ${days}: off the panel`);
    assert.deepStrictEqual(newStagePings(rows, {}).filter((p) => p.kind === 'na'), [], `day ${days}: no ping`);
    const card = staffCard.reminderCard(remindersViewOf(visibleRows(rows, {})), {}, NOW);
    assert.strictEqual(card.verdict, 'Nothing Waiting On Reminders.', `day ${days}: the card reads empty`);
  }
});

check('a joiner at day 5: the row stands and one reach-out ping fires', () => {
  const rows = joinerRows(5);
  assert.strictEqual(rows.notApplied[0].stage, 5);
  const view = visibleRows(rows, {});
  assert.strictEqual(view.notApplied.length, 1, 'the row stands on the panel');
  const pings = newStagePings(rows, {});
  assert.deepStrictEqual(pings.map((p) => `${p.kind}:${p.stage}`), ['na:5'], 'one ping, for the reach-out');
  const msg = buildPingMessage(pings, '<@999>', () => 'Joiner');
  assert.ok(msg.includes('Joiner (not applied reach-out, day 5)'), `the ping names the reach-out: ${msg}`);
  const embed = buildEmbed(remindersViewOf(view), {}).toJSON();
  assert.ok(embed.description.includes('Not Applied, Day 5 Reach-Out'), embed.description);
  const card = staffCard.reminderCard(remindersViewOf(view), {}, NOW);
  assert.strictEqual(card.sections[0].groups[0].entries[0].chip.text, 'Day 5', 'the card chip prints the landed stage');
});

// ---- (c) the guest cadence ----------------------------------------------------
check('a guest at day 13: tracked, but no panel row and no ping', () => {
  const rows = guestRows(13);
  assert.strictEqual(rows.guests.length, 1, 'the sweep still tracks him');
  assert.strictEqual(rows.guests[0].stage, 0, 'no stage has landed');
  assert.deepStrictEqual(visibleRows(rows, {}).guests, [], 'off the panel');
  assert.deepStrictEqual(newStagePings(rows, {}).filter((p) => p.kind === 'guest'), [], 'no ping');
});

check('a guest at day 14: the row stands and the check-in ping fires', () => {
  const rows = guestRows(14);
  assert.strictEqual(rows.guests[0].stage, 14);
  assert.strictEqual(visibleRows(rows, {}).guests.length, 1, 'the row stands on the panel');
  const pings = newStagePings(rows, {});
  assert.deepStrictEqual(pings.map((p) => `${p.kind}:${p.stage}`), ['guest:14'], 'one ping, for the check-in');
  const msg = buildPingMessage(pings, '<@999>', () => 'Guest');
  assert.ok(msg.includes('Guest (guest check-in, day 14)'), msg);
  const card = staffCard.reminderCard(remindersViewOf(visibleRows(rows, {})), {}, NOW);
  assert.strictEqual(card.sections[0].groups[0].entries[0].chip.text, 'Day 14', 'the card chip prints the landed stage');
});

// ---- (d) the standing behaviors around the fix --------------------------------
check('the day 30 guest reach-out still stands and pings as a reach-out', () => {
  const rows = guestRows(30);
  assert.strictEqual(rows.guests[0].stage, 30);
  assert.strictEqual(visibleRows(rows, {}).guests.length, 1);
  const pings = newStagePings(rows, {});
  assert.deepStrictEqual(pings.map((p) => `${p.kind}:${p.stage}`), ['guest:30']);
  const msg = buildPingMessage(pings, '<@999>', () => 'Guest');
  assert.ok(msg.includes('Guest (guest reach-out, day 30)'), msg);
});

check('an extension still holds the day 30 reach-out and lands its check-in row', () => {
  const rows = guestRows(35, { guestExtendedUntil: NOW + 10 * DAY });
  assert.strictEqual(rows.guests[0].stage, 14, 'the reach-out holds while the extension runs');
  assert.deepStrictEqual(newStagePings(rows, { 'guest:g1': [14] }), [], 'nothing above the held stage pings');
  const near = guestRows(35, { guestExtendedUntil: NOW + 2 * DAY });
  assert.strictEqual(near.guestExt.length, 1, 'the extension check-in row lands three days before the deadline');
  assert.strictEqual(visibleRows(near, {}).guestExt.length, 1, 'and it stands on the panel');
});

check('the member 90-day reach-out still stages, renders and pings', () => {
  const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);
  const reach = computeMemberReachOut({
    sections: { members: [{ userId: 'm1', name: 'Quiet', lastActive: dayStr(NOW - 95 * DAY) }], friends: [] },
    membership: {},
    joinMsFor: () => null,
    rsnFor: () => null,
    rsnsFor: () => null,
    gainsFor: () => 0,
    breakFor: () => false,
    now: NOW,
  });
  assert.strictEqual(reach.length, 1);
  assert.strictEqual(reach[0].stage, 90);
  const full = { notApplied: [], guests: [], guestExt: [], memberReach: reach, goneQuiet: [] };
  assert.strictEqual(visibleRows(full, {}).memberReach.length, 1, 'the row stands on the panel');
  const pings = newStagePings(full, {});
  assert.deepStrictEqual(pings.map((p) => `${p.kind}:${p.stage}`), ['m90:90']);
});

check('a standing bare ping post parses in both the new and the old joiner wording', () => {
  const rows = {
    notApplied: [{ userId: 'j1', name: 'Joiner', rsn: null, stage: 5 }],
    guests: [], guestExt: [], memberReach: [], goneQuiet: [],
  };
  const fresh = parseBarePingPost(
    { id: 'p1', thread: 'reminders', content: `<@${OWNER}> New reminders: Joiner (not applied reach-out, day 5)` },
    { owner: OWNER, rows },
  );
  assert.deepStrictEqual(fresh.people.map((p) => `${p.kind}:${p.userId}:${p.stage}`), ['na:j1:5']);
  const old = parseBarePingPost(
    { id: 'p2', thread: 'reminders', content: `<@${OWNER}> New reminders: Joiner (not applied, day 1)` },
    { owner: OWNER, rows },
  );
  assert.deepStrictEqual(old.people.map((p) => `${p.kind}:${p.userId}:${p.stage}`), ['na:j1:1'],
    'a post sent under the old ladder still adopts, so its clearing keeps working');
});

console.log(`\n${passed} checks passed`);
