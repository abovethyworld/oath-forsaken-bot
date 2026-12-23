// Tests for the comp-cycle reminder job (src/competitions/comp-reminders.js,
// Dec 16, 2026: moved off the Muse cron onto the bot). The wording
// assertions pin the owner's ruled texts byte-for-byte. Run with:
// node test/comp-reminders-tests.js
'use strict';
const assert = require('node:assert');
process.env.COMP_REMINDERS_PING_USER_ID = '100000000000000001'; // synthetic fixture owner (real id lives in env, Dec 23, 2026)
const { _internals } = require('../src/competitions/comp-reminders');
const { duePosts, fallbackComp } = _internals;

const STAFF_TAIL = 'will be starting this Friday at 10am ET. Make sure you put up polls today and have the Wise Old Man comp created.';
// Dec 22, 2026: the reminders ping the owner alone (user mention, no
// role mentions) - they used to lead with the Ritualist and Lord
// of Chaos role mentions.
const PINGS = '<@100000000000000001>';

// Tue Dec 29, 2026, 09:00 ET (14:00 UTC). SOTW starts Fri Jan 1, 2027.
const TUE = new Date('2026-12-29T14:00:00Z');
const FRI = new Date('2027-01-01T14:00:00Z');
const SOTW_EVENT = { summary: '🏆 Skill of the Week 🏆', start: { dateTime: '2027-01-01T09:00:00-06:00' } };

function main() {
  // Calendar path: Tuesday sees the Friday comp, staff text exact.
  let due = duePosts(TUE, [SOTW_EVENT], {});
  assert.strictEqual(due.length, 1);
  assert.strictEqual(due[0].key, 'staff:2027-01-01');
  assert.strictEqual(due[0].text, `${PINGS} Skill of the Week ${STAFF_TAIL}`);

  // Calendar path: Friday start post, exact.
  due = duePosts(FRI, [SOTW_EVENT], {});
  assert.strictEqual(due.length, 1);
  assert.strictEqual(due[0].key, 'start:2027-01-01');
  assert.strictEqual(due[0].text, `${PINGS} Skill of the Week starts today at 10am ET.`);

  // Fallback path (calendar unreadable): the cycle math agrees -
  // Jan 1, 2027 is anchor + 21 days = Skill of the Week.
  assert.strictEqual(fallbackComp('2027-01-01'), 'Skill of the Week');
  assert.strictEqual(fallbackComp('2026-12-11'), 'Boss of the Week');
  assert.strictEqual(fallbackComp('2026-12-18'), null);
  due = duePosts(TUE, null, {});
  assert.strictEqual(due.length, 1);
  assert.strictEqual(due[0].text, `${PINGS} Skill of the Week ${STAFF_TAIL}`);
  due = duePosts(FRI, null, {});
  assert.strictEqual(due.length, 1);
  assert.strictEqual(due[0].text, `${PINGS} Skill of the Week starts today at 10am ET.`);

  // A non-comp Friday (Dec 18, 2026, cycle day 7) posts nothing,
  // on either path.
  const OFF_FRI = new Date('2026-12-18T14:00:00Z');
  assert.deepStrictEqual(duePosts(OFF_FRI, null, {}), []);
  assert.deepStrictEqual(duePosts(OFF_FRI, [], {}), []);

  // Other weekdays post nothing even with a comp that week.
  const WED = new Date('2026-12-30T14:00:00Z');
  assert.deepStrictEqual(duePosts(WED, [SOTW_EVENT], {}), []);

  // Outside the morning window (Tue 01:00 ET) nothing is due.
  assert.deepStrictEqual(duePosts(new Date('2026-12-29T06:00:00Z'), [SOTW_EVENT], {}), []);

  // Dedup: an already-posted key is not due again.
  assert.deepStrictEqual(duePosts(TUE, [SOTW_EVENT], { 'staff:2027-01-01': 'x' }), []);

  // A comp moved off Friday: the staff text names the real weekday.
  const WED_EVENT = { summary: '🏆 Raid of the Week 🏆', start: { dateTime: '2026-12-30T09:00:00-06:00' } };
  due = duePosts(TUE, [WED_EVENT], {});
  assert.strictEqual(due.length, 1);
  assert.ok(due[0].text.includes('Raid of the Week will be starting this Wednesday at 10am ET.'), due[0].text);

  // A comp at a different start time: the start text carries it.
  const EARLY_EVENT = { summary: '🏆 Skill of the Week 🏆', start: { dateTime: '2027-01-01T08:00:00-06:00' } };
  due = duePosts(FRI, [EARLY_EVENT], {});
  assert.strictEqual(due.length, 1);
  assert.ok(due[0].text.endsWith('starts today at 9am ET.'), due[0].text);

  // Non-comp calendar events are ignored.
  const NOISE = { summary: 'Clan movie night', start: { dateTime: '2027-01-01T09:00:00-06:00' } };
  assert.deepStrictEqual(duePosts(FRI, [NOISE], {}), duePosts(FRI, null, {}));

  console.log('comp-reminders-tests: all passed');
}

main();
