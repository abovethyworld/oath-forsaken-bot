// Tests for the Modmail panel dashboard (Dec 26, 2026, owner
// order: the panel "should be built like a card dashboard as
// well", replacing the links build's count line from earlier the
// same day):
//  - the counts come from the conversation records themselves:
//    waiting now is the open records across the legacy modmail
//    store and the conversation engine's store; opened and
//    closed in the last 7 days are the "Conversation opened" /
//    "Conversation closed" system lines in both transcript logs;
//  - the waiting list runs longest-waiting first, name first,
//    with the lane the record carries (Report / Inquiry / Claim
//    Reward on the member-started lane, Staff-started for staff
//    opens, nothing invented for a plain DM or a legacy open);
//  - a row's waiting time is since the member's last message in
//    the log when the log proves one, since the open when it
//    does not — the two sources are pinned separately below;
//  - the render: counts at the top, the waiting list, the
//    standing How-it-works words word for word, Start modmail
//    and Open modmails (the link lands on the longest-waiting
//    thread, the Contact Staff channel when none are waiting);
//  - no stats (a failed read) renders the unavailable line,
//    never a wrong zero, and the buttons still stand.
// Run with: node test/modmail-dashboard-tests.js
// Stubs only: fixture store and log objects, no Discord, no
// data/ reads.
const assert = require('node:assert');

const modmail = require('../src/conversations/modmail');
const config = require('../src/config');

const GUILD = config.guildId;
const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);
const DAY = 24 * 3600 * 1000;
const HOUR = 3600 * 1000;

const U1 = '111111111111111111';
const U2 = '222222222222222222';
const U3 = '333333333333333333';
const NAMES = { [U1]: 'Beloved', [U2]: 'Second Member', [U3]: 'Third Member' };
const nameFor = (id) => NAMES[id] || null;

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function partsOf(payload) {
  const json = payload.components[0].toJSON();
  return json.components.filter((c) => c.type === 10).map((c) => c.content);
}
function rowsOf(payload) {
  const json = payload.components[0].toJSON();
  return json.components.filter((c) => c.type === 1);
}

// Fixtures: one legacy open (member-started, no kind on the old
// lane), one engine open (a Report), one engine staff start; log
// lines that prove member messages and the week's opens/closes.
function fixtures() {
  const legacyState = {
    conversations: {
      [U1]: { threadId: '900000000000000001', openedAt: NOW - 3 * DAY, openedBy: 'user' },
    },
  };
  const engineState = {
    conversations: {
      '900000000000000002': {
        threadId: '900000000000000002', userId: U2, door: 'panel', kind: 'report',
        openedAt: NOW - 2 * DAY, openedBy: 'user',
      },
      '900000000000000003': {
        threadId: '900000000000000003', userId: U3, door: 'staff', kind: null,
        openedAt: NOW - 5 * DAY, openedBy: 'staffer',
      },
    },
  };
  const legacyLog = {
    [U1]: [
      { at: NOW - 3 * DAY, from: 'system', text: 'Conversation opened (by user).' },
      { at: NOW - 3 * DAY + HOUR, from: 'user', text: 'first words' },
      { at: NOW - DAY, from: 'user', text: 'latest member words' },
      { at: NOW - 20 * DAY, from: 'system', text: 'Conversation closed by staff.' },
    ],
  };
  const engineLog = {
    [U2]: [
      { at: NOW - 2 * DAY, from: 'system', text: 'Conversation opened (by user, report).', threadId: '900000000000000002' },
      { at: NOW - 2 * DAY + HOUR, from: 'staff', text: 'staff answered', threadId: '900000000000000002' },
    ],
    [U3]: [
      { at: NOW - 5 * DAY, from: 'system', text: 'Conversation opened (by staffer).', threadId: '900000000000000003' },
      { at: NOW - 4 * DAY, from: 'system', text: 'Conversation closed by staff.', threadId: '900000000000000003' },
    ],
    '444444444444444444': [
      { at: NOW - DAY, from: 'system', text: 'Conversation opened (by user, inquiry).', threadId: '900000000000000009' },
      { at: NOW - DAY + HOUR, from: 'system', text: 'Conversation closed by staff.', threadId: '900000000000000009' },
      { at: NOW - 9 * DAY, from: 'system', text: 'Conversation opened (by user).', threadId: '900000000000000008' },
    ],
  };
  return { legacyState, engineState, legacyLog, engineLog };
}

function statsOf(fx, now = NOW) {
  return modmail.panelStatsFromRecords({ ...fx, now, nameFor, guildId: GUILD });
}

// ---- 1. counts from the records ---------------------------------------------
{
  const stats = statsOf(fixtures());
  assert.strictEqual(stats.waiting, 3, 'three open records across the two stores');
  // Opens in window: legacy U1 (3d), engine U2 (2d), U3 (5d), the
  // closed inquiry (1d) = 4. The 9-day-old open is out. The
  // legacy close at 20 days is out.
  assert.strictEqual(stats.openedWeek, 4, 'opened lines in the window across both logs');
  // Closes in window: engine U3's thread line (4d) and the closed
  // inquiry (1d) = 2.
  assert.strictEqual(stats.closedWeek, 2, 'closed lines in the window across both logs');
  ok('counts: waiting from the open records, opened and closed from the logs\u2019 system lines');
}

// ---- 2. the waiting list: order, lanes, waiting sources -----------------------
{
  const stats = statsOf(fixtures());
  // U1 waits since their last message (1 day ago). U2's log
  // proves no member message, so U2 waits since the open (2
  // days). U3 is staff-started with no member message: since the
  // open (5 days). Longest first: U3, U2, U1.
  assert.deepStrictEqual(stats.list.map((w) => w.userId), [U3, U2, U1], 'longest waiting first');
  const [u3, u2, u1] = stats.list;
  assert.strictEqual(u1.waitingSince, NOW - DAY, 'U1 waits since the last member message the log proves');
  assert.strictEqual(u1.waited, '1 day');
  assert.strictEqual(u1.lane, null, 'a legacy member open carries no lane label');
  assert.strictEqual(u2.waitingSince, NOW - 2 * DAY, 'no member message proven: U2 waits since the open');
  assert.strictEqual(u2.lane, 'Report', 'the engine kind is the lane');
  assert.strictEqual(u3.lane, 'Staff-started', 'a staff door open reads Staff-started');
  assert.strictEqual(u3.waited, '5 days');
  assert.strictEqual(stats.url, `https://discord.com/channels/${GUILD}/900000000000000003`,
    'Open modmails lands on the longest-waiting thread');
  ok('waiting list: longest first, lanes from the records, waiting since last member message or the open');
}

// ---- 3. empty queue -------------------------------------------------------------
{
  const stats = statsOf({
    legacyState: { conversations: {} },
    engineState: { conversations: {} },
    legacyLog: {},
    engineLog: {},
  });
  assert.strictEqual(stats.waiting, 0);
  assert.deepStrictEqual(stats.list, []);
  assert.strictEqual(stats.url,
    `https://discord.com/channels/${GUILD}/${config.tickets.panelChannelId}`,
    'none waiting: Open modmails falls back to the Contact Staff channel');
  const p = modmail.panelPayload(stats);
  const parts = partsOf(p);
  assert.ok(parts.some((t) => t === modmail.TEXT.waitingNone), 'the empty line stands in place of the list');
  ok('empty queue: zero counts, the calm line, the channel fallback target');
}

// ---- 4. the render ----------------------------------------------------------------
{
  const stats = statsOf(fixtures());
  const p = modmail.panelPayload(stats);
  const parts = partsOf(p);
  assert.strictEqual(parts[0], `## ${modmail.TEXT.panelTitle}`);
  assert.strictEqual(parts[1], modmail.TEXT.panelBody);
  assert.strictEqual(parts[2], 'Waiting now: **3**\nOpened in the last 7 days: **4**\nClosed in the last 7 days: **2**',
    'the three counts at the top');
  assert.strictEqual(parts[3],
    '**Waiting**\nThird Member · Staff-started · waiting 5 days\nSecond Member · Report · waiting 2 days\nBeloved · waiting 1 day',
    'the waiting list, name first, longest first');
  assert.strictEqual(parts[4], `**${modmail.TEXT.panelHowTitle}**\n${modmail.TEXT.panelHow}`,
    'the standing How-it-works words carry over word for word');
  assert.strictEqual(parts[parts.length - 1], `-# ${modmail.TEXT.panelFooter}`);
  const btns = rowsOf(p)[0].components;
  assert.strictEqual(btns.length, 2, 'the two standing buttons');
  assert.strictEqual(btns[0].custom_id, 'modmail:start');
  assert.strictEqual(btns[0].label, modmail.TEXT.startButton);
  assert.strictEqual(btns[1].label, modmail.TEXT.openButton);
  assert.strictEqual(btns[1].url, stats.url, 'Open modmails lands where the stats point');
  assert.ok(!parts.join('\n').includes(U1), 'no raw user ids as text');
  ok('render: counts, waiting list, standing words, both buttons, no ids');
}

// ---- 5. no stats: unavailable, never a wrong zero ----------------------------------
{
  const p = modmail.panelPayload(null);
  const parts = partsOf(p);
  assert.strictEqual(parts[2], modmail.TEXT.waitingUnavailable);
  assert.ok(!parts.some((t) => t.includes('Waiting now')), 'no invented counts');
  const btns = rowsOf(p)[0].components;
  assert.strictEqual(btns.length, 2, 'both buttons still stand');
  assert.strictEqual(btns[1].url, `https://discord.com/channels/${GUILD}`, 'the link falls back to the guild');
  const sig = modmail.panelDashboardSig(null);
  assert.strictEqual(sig, 'none');
  assert.notStrictEqual(modmail.panelDashboardSig(statsOf(fixtures())), sig, 'the signature moves with the dashboard');
  ok('unavailable: the plain line, no counts, buttons standing, signature honest');
}

console.log(`\n${passed} groups passed`);
