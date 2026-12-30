// Tests for the Reminders panel's Extend Guest door
// (src/reminders/reminder-panel.js + the store's
// setMembershipGuestExtension, Dec 30, 2026): the new clan rules
// let a guest who says they will be busy have up to 30 more
// days, and the reminders engine already read the deadline off
// the record (guestExtendedUntil) - but no staff surface could
// set it. Now a guest's row on the Reminders card carries an
// Extend Guest button: one owner tap sets the deadline to the
// guest's current deadline + 30 days (the day 30 date when no
// extension runs, the standing deadline when one does). These
// tests prove the date math both ways, the button's place and
// shape on the card, the write through the store door (the
// record's standing, approval time and via untouched), the
// engine reading the stored value back (the day 30 reach-out
// held, the extension check-in staged three days before the
// deadline), and the gate: a non-owner tap - staff or the test
// account - is refused and writes nothing.
// Run with: node test/reminder-extend-tests.js
const assert = require('node:assert');
process.env.REMINDERS_PING_USER_ID = '100000000000000001'; // synthetic fixture ids (real ids live in env, Dec 23, 2026)
process.env.REMINDERS_EXCLUDE_USER_IDS = '100000000000000002';
process.env.MODMAIL_OWNER_USER_ID = '100000000000000001';
process.env.AUDIT_CANARY_USER_ID = '100000000000000009'; // the test account's fixture id

const store = require('../src/store');
const panel = require('../src/reminders/reminder-panel');
const {
  TEXT, computeRows, newStagePings, buildPanelRows,
  extendButtonId, extendButtonLabel, buildExtendRows,
  guestDeadlineFor, extendedDeadlineFor, extendGuest, handleReminderButton,
  EXTENSION_DAYS,
} = panel;

const DAY = 24 * 3600 * 1000;
const OWNER = '100000000000000001';
const STAFF_NOT_OWNER = '100000000000000055'; // a staff holder who is not the owner
const TEST_ACCOUNT = '100000000000000009';
const GUEST = '100000000000000777';
const GID = 'g-extend-test'; // a throwaway guild id in the store, the refresh tests' habit
// The Gamma shape (Dec 30, 2026): a guest approved Dec 4, 2026,
// so the day 30 date is Jan 3, 2027 and one tap lands the
// extension deadline on Feb 2, 2027.
const GUEST_AT = Date.parse('2026-12-04T05:17:56.784Z');
const DAY30 = GUEST_AT + 30 * DAY;
const EXTENDED = DAY30 + EXTENSION_DAYS * DAY;

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const member = (id, extra = {}) => ({ id, bot: false, roleIds: new Set(), joinedAtMs: GUEST_AT, displayName: 'Gamma', ...extra });
const guestRowFor = (rec, now) => computeRows({
  members: [member(GUEST)],
  membership: { [GUEST]: rec },
  joinDateFor: () => null,
  now,
}).guests[0];

// ---- The date math ---------------------------------------------------------

test('the deadline math: fresh extends the day 30 date, stacked extends the standing deadline', () => {
  assert.strictEqual(EXTENSION_DAYS, 30);
  const fresh = guestRowFor({ standing: 'guest', at: GUEST_AT }, GUEST_AT + 20 * DAY);
  assert.strictEqual(fresh.extendedUntil, null);
  assert.strictEqual(guestDeadlineFor(fresh), DAY30, 'no extension: the deadline is the day 30 date');
  assert.strictEqual(extendedDeadlineFor(fresh), EXTENDED);
  assert.strictEqual(new Date(EXTENDED).toISOString().slice(0, 10), '2027-02-02', 'one tap on a Dec 4 guest lands Feb 2, 2027');
  const stacked = guestRowFor({ standing: 'guest', at: GUEST_AT, guestExtendedUntil: EXTENDED }, GUEST_AT + 40 * DAY);
  assert.strictEqual(guestDeadlineFor(stacked), EXTENDED, 'an extension running: the deadline is the standing one');
  assert.strictEqual(extendedDeadlineFor(stacked), EXTENDED + 30 * DAY, 'a second tap stacks 30 more');
  assert.strictEqual(extendedDeadlineFor(null), null);
  assert.strictEqual(extendedDeadlineFor({}), null);
});

// ---- The button on the card -------------------------------------------------

test('a guest row carries an Extend Guest button; other rows do not', () => {
  const rows = {
    notApplied: [{ userId: '100000000000000781', name: 'New Joiner', rsn: null, rsns: null, since: GUEST_AT, stage: 5 }],
    guests: [{ userId: GUEST, name: 'Gamma', rsn: 'Bud Curzon', rsns: null, since: GUEST_AT, stage: 14, extendedUntil: null }],
    guestExt: [], memberReach: [], goneQuiet: [],
  };
  const flat = buildPanelRows(rows, 0, 'reminders')
    .flatMap((r) => r.toJSON().components);
  const extend = flat.filter((c) => c.custom_id === extendButtonId(GUEST));
  assert.strictEqual(extend.length, 1, 'exactly one Extend Guest button, for the guest');
  assert.strictEqual(extend[0].label, 'Extend Guest — Gamma');
  assert.strictEqual(extend[0].style, 2, 'grey, like every button since the colour ruling');
  assert.ok(!flat.some((c) => String(c.custom_id || '').startsWith('remind:extend:guest:100000000000000781')),
    'the not-applied row carries no Extend button');
  const noGuests = buildPanelRows({ ...rows, guests: [] }, 0, 'reminders')
    .flatMap((r) => r.toJSON().components);
  assert.ok(!noGuests.some((c) => String(c.custom_id || '').startsWith('remind:extend:')), 'no guests, no Extend row');
  assert.strictEqual(extendButtonLabel('Gamma'), 'Extend Guest — Gamma');
  assert.strictEqual(extendButtonLabel(null), 'Extend Guest');
  assert.deepStrictEqual(buildExtendRows([]), []);
});

// ---- The write, through the store door --------------------------------------

test('extendGuest writes the deadline through the store door and nothing else on the record moves', async () => {
  store.setMembershipStanding(GID, GUEST, 'guest', 'test');
  try {
    const before = store.getMembership(GID)[GUEST];
    const row = guestRowFor({ standing: 'guest', at: GUEST_AT }, GUEST_AT + 20 * DAY);
    const loaded = {
      guild: { id: GID },
      members: new Map([[GUEST, { displayName: 'Gamma', user: { username: 'gamma' } }]]),
      rows: { notApplied: [], guests: [row], guestExt: [], memberReach: [], goneQuiet: [] },
    };
    const res = await extendGuest({}, GUEST, { loadRowsFn: async () => loaded });
    assert.ok(res, 'the write lands');
    assert.strictEqual(res.until, EXTENDED);
    assert.strictEqual(res.name, 'Gamma');
    const after = store.getMembership(GID)[GUEST];
    assert.strictEqual(after.guestExtendedUntil, EXTENDED, 'the stored deadline is the tapped deadline');
    assert.strictEqual(after.standing, before.standing);
    assert.strictEqual(after.at, before.at, 'the approval timestamp is never restamped');
    assert.strictEqual(after.via, before.via);
    // Stacked: the row rebuilt off the stored record extends again.
    const row2 = guestRowFor({ standing: 'guest', at: GUEST_AT, guestExtendedUntil: after.guestExtendedUntil }, GUEST_AT + 40 * DAY);
    const res2 = await extendGuest({}, GUEST, { loadRowsFn: async () => ({ ...loaded, rows: { ...loaded.rows, guests: [row2] } }) });
    assert.strictEqual(res2.until, EXTENDED + 30 * DAY);
    assert.strictEqual(store.getMembership(GID)[GUEST].guestExtendedUntil, EXTENDED + 30 * DAY);
    // Not a guest row: no write, no answer.
    const none = await extendGuest({}, '100000000000000999', { loadRowsFn: async () => loaded });
    assert.strictEqual(none, null);
    assert.strictEqual(store.getMembership(GID)['100000000000000999'], undefined);
  } finally {
    store.clearMembershipStanding(GID, GUEST);
  }
});

test('the store door refuses a person with no record and clears on a non-date', () => {
  assert.strictEqual(store.setMembershipGuestExtension(GID, '100000000000000998', EXTENDED), false);
  store.setMembershipStanding(GID, GUEST, 'guest', 'test');
  try {
    assert.strictEqual(store.setMembershipGuestExtension(GID, GUEST, EXTENDED), true);
    assert.strictEqual(store.getMembership(GID)[GUEST].guestExtendedUntil, EXTENDED);
    assert.strictEqual(store.setMembershipGuestExtension(GID, GUEST, null), true);
    assert.strictEqual('guestExtendedUntil' in store.getMembership(GID)[GUEST], false, 'a non-date clears the field');
  } finally {
    store.clearMembershipStanding(GID, GUEST);
  }
});

// ---- The engine reads the stored value back ---------------------------------

test('off the stored value: the day 30 reach-out holds and the check-in stages three days out', () => {
  const rec = { standing: 'guest', at: GUEST_AT, guestExtendedUntil: EXTENDED };
  const contacted = { [`guest:${GUEST}`]: { stage: 14, at: Date.parse('2026-12-30T12:42:45.315Z') } };
  const pinged = { [`guest:${GUEST}`]: [3, 7, 14] };
  // Jan 3, 2027 - the old day 30 date: the reach-out does NOT stand.
  const jan3 = computeRows({ members: [member(GUEST)], membership: { [GUEST]: rec }, joinDateFor: () => null, now: Date.parse('2027-01-03T06:00:00Z') });
  assert.strictEqual(jan3.guests[0].stage, 14, 'the reach-out is held while the extension runs');
  assert.strictEqual(jan3.guestExt.length, 0, 'no check-in yet');
  assert.deepStrictEqual(newStagePings(jan3, pinged, contacted).filter((p) => p.userId === GUEST), [],
    'no day 30 reach-out is staged for Jan 3');
  // Jan 30, 2027 - three days before the deadline: the check-in stages.
  const jan30 = computeRows({ members: [member(GUEST)], membership: { [GUEST]: rec }, joinDateFor: () => null, now: Date.parse('2027-01-30T06:00:00Z') });
  assert.strictEqual(jan30.guestExt.length, 1, 'the extension check-in lands on Jan 30, 2027');
  assert.strictEqual(jan30.guestExt[0].spell, `x:${EXTENDED}`);
  assert.deepStrictEqual(newStagePings(jan30, pinged, contacted).filter((p) => p.kind === 'ext').map((p) => p.stage), [1]);
  assert.strictEqual(jan30.guests[0].stage, 14, 'the reach-out still holds');
  // Feb 2, 2027 - the deadline itself: the extension is up, the reach-out stands.
  const feb2 = computeRows({ members: [member(GUEST)], membership: { [GUEST]: rec }, joinDateFor: () => null, now: EXTENDED });
  assert.strictEqual(feb2.guestExt.length, 0);
  assert.strictEqual(feb2.guests[0].stage, 30, 'once the extended time is up, the day 30 reach-out stands');
});

// ---- The gate -----------------------------------------------------------------

function fakeInteraction(userId) {
  const replies = [];
  return {
    customId: extendButtonId(GUEST),
    user: { id: userId },
    client: { guilds: { cache: new Map() }, channels: { fetch: async () => null } },
    reply: async (o) => { replies.push(o); },
    replies,
  };
}

test('a non-owner tap is refused and writes nothing - staff or test account alike', async () => {
  for (const actor of [STAFF_NOT_OWNER, TEST_ACCOUNT]) {
    const interaction = fakeInteraction(actor);
    await handleReminderButton(interaction);
    assert.strictEqual(interaction.replies.length, 1);
    assert.strictEqual(interaction.replies[0].content, TEXT.ownerOnly, `actor ${actor} gets the owner-only answer`);
    assert.strictEqual(interaction.replies[0].ephemeral, true, 'the refusal is private - nothing is posted or pinged');
    assert.strictEqual(store.getMembership(GID)[GUEST], undefined, 'no record was written');
  }
});

test('an owner tap passes the gate and reaches the door', async () => {
  const interaction = fakeInteraction(OWNER);
  await handleReminderButton(interaction);
  assert.strictEqual(interaction.replies.length, 1);
  // The fake client holds no guild, so the door finds no guest
  // row and the answer is the panel's own "not on the list"
  // line - the point is the gate let the owner through to it,
  // where the refused actors above never arrived. The write
  // itself is proven by the extendGuest tests, and live.
  assert.strictEqual(interaction.replies[0].content, TEXT.gone);
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
