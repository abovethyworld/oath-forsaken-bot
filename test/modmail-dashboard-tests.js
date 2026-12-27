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
//  - the render (the panel split, Dec 26, 2026): the waiting
//    count leads as the big line, the waiting list under it
//    (capped at five with a "+N more waiting" row), the standing
//    How-it-works words word for word, the week's counts as one
//    small line at the bottom, Start modmail and Open modmails
//    (the link lands on the longest-waiting thread, the Contact
//    Staff channel when none are waiting);
//  - no stats (a failed read) renders the unavailable line,
//    never a wrong zero, and the buttons still stand;
//  - the test account (the permission-audit canary) stands
//    outside the waiting list and both week counts (owner
//    ruling, Dec 26, 2026), through the same env door the
//    opening ping path reads.
// Run with: node test/modmail-dashboard-tests.js
// Stubs only: fixture store and log objects, no Discord, no
// data/ reads.
const assert = require('node:assert');

const modmail = require('../src/conversations/modmail');
const config = require('../src/config');

// The card service door, stubbed: cardUp decides whether the
// picture fetch answers (the cc-checklist-v2 tests' pattern).
let cardUp = false;
require('../src/cards/showoff').fetchCard = async () => (cardUp ? Buffer.from([137, 80, 78, 71]) : null);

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

// ---- 1b. the test account stands outside every count -------------------------
// Owner ruling (Dec 26, 2026: "Leave the test account out of
// the counts"): with AUDIT_CANARY_USER_ID naming the canary,
// its standing-open conversation joins neither the waiting
// list nor its count, and its opened/closed system lines in
// both logs move neither week count. With the env unset the
// same records count as real ones: the exclusion is the
// canary door's, not a fixture's.
{
  const UC = '555555555555555555';
  const fx = fixtures();
  fx.engineState.conversations['900000000000000010'] = {
    threadId: '900000000000000010', userId: UC, door: 'panel', kind: 'inquiry',
    openedAt: NOW - DAY, openedBy: 'user',
  };
  fx.legacyLog[UC] = [
    { at: NOW - DAY, from: 'system', text: 'Conversation opened (by user).' },
    { at: NOW - HOUR, from: 'system', text: 'Conversation closed by staff.' },
  ];
  fx.engineLog[UC] = [
    { at: NOW - DAY, from: 'system', text: 'Conversation opened (by user, inquiry).', threadId: '900000000000000010' },
  ];
  const saved = process.env.AUDIT_CANARY_USER_ID;
  try {
    process.env.AUDIT_CANARY_USER_ID = UC;
    const stats = statsOf(fx);
    assert.strictEqual(stats.waiting, 3, 'the canary\u2019s standing open record is not waiting');
    assert.ok(!stats.list.some((w) => w.userId === UC), 'the canary is not in the waiting list');
    assert.strictEqual(stats.openedWeek, 4, 'the canary\u2019s opened lines in both logs do not count');
    assert.strictEqual(stats.closedWeek, 2, 'the canary\u2019s closed line does not count');
    delete process.env.AUDIT_CANARY_USER_ID;
    const all = statsOf(fx);
    assert.strictEqual(all.waiting, 4, 'no canary configured: the same record counts as a real one');
    assert.strictEqual(all.openedWeek, 6, 'no canary configured: its opened lines count too');
    assert.strictEqual(all.closedWeek, 3, 'no canary configured: its closed line counts too');
  } finally {
    if (saved === undefined) delete process.env.AUDIT_CANARY_USER_ID;
    else process.env.AUDIT_CANARY_USER_ID = saved;
  }
  ok('test account: outside the waiting list and both week counts; counts as real when unconfigured');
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
  assert.strictEqual(parts[2], modmail.TEXT.dashHeroLine(3),
    'the waiting count leads, big');
  assert.strictEqual(parts[3],
    '**Waiting**\nThird Member · Staff-started · waiting 5 days\nSecond Member · Report · waiting 2 days\nBeloved · waiting 1 day',
    'the waiting list, name first, longest first');
  assert.strictEqual(parts[4], `**${modmail.TEXT.panelHowTitle}**\n${modmail.TEXT.panelHow}`,
    'the standing How-it-works words carry over word for word');
  assert.strictEqual(parts[parts.length - 1],
    `-# ${modmail.TEXT.dashOpenedWeek(4)} · ${modmail.TEXT.dashClosedWeek(2)} · ${modmail.TEXT.panelFooter}`,
    'the week counts shrink to one small line at the bottom');
  const btns = rowsOf(p)[0].components;
  assert.strictEqual(btns.length, 2, 'the two standing buttons');
  assert.strictEqual(btns[0].custom_id, 'modmail:start');
  assert.strictEqual(btns[0].label, modmail.TEXT.startButton);
  assert.strictEqual(btns[1].label, modmail.TEXT.openButton);
  assert.strictEqual(btns[1].url, stats.url, 'Open modmails lands where the stats point');
  assert.ok(!parts.join('\n').includes(U1), 'no raw user ids as text');
  ok('render: big waiting count, waiting list, standing words, week line at the bottom, both buttons, no ids');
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

// ---- 6. the picture data: the split shape in the card shape ----------------------
{
  const stats = statsOf(fixtures());
  const data = modmail.panelCardData(stats);
  assert.strictEqual(data.title, 'Modmail', 'the title drawn in the display font, ornaments off (no glyph)');
  assert.strictEqual(data.layout, 'panel', 'drawn in the standing panel layout');
  assert.deepStrictEqual(data.hero, { value: '3', label: 'Waiting now' },
    'the waiting count is the hero: the big number with its label');
  assert.deepStrictEqual(data.stats, [
    { value: '4', label: 'opened this week' },
    { value: '2', label: 'closed this week' },
  ], 'the week counts stand in the count band at full size, not in a foot line');
  for (const k of ['verdict', 'footer', 'refreshedText', 'legend']) {
    assert.strictEqual(data[k], undefined, `no ${k}: no intro, no foot line, no legend on the card`);
  }
  assert.strictEqual(data.sections.length, 1, 'one section: the waiting list (no how-it-works on the card)');
  const [waiting] = data.sections;
  assert.strictEqual(waiting.title, modmail.TEXT.dashWaitingTitle);
  assert.deepStrictEqual(waiting.rows.map((e) => [e.name, e.sub, e.chip.text]), [
    ['Third Member', 'Staff-started', 'waiting 5 days'],
    ['Second Member', 'Report', 'waiting 2 days'],
    ['Beloved', undefined, 'waiting 1 day'],
  ], 'waiting rows: name first, lane under it, the wait as the chip');
  assert.strictEqual(waiting.rows[0].chip.tone, 'days');
  const empty = modmail.panelCardData(statsOf({
    legacyState: { conversations: {} }, engineState: { conversations: {} }, legacyLog: {}, engineLog: {},
  }));
  assert.deepStrictEqual(empty.hero, { value: '0', label: 'Waiting now' }, 'an empty queue still leads with its zero');
  assert.strictEqual(empty.sections[0].calm, modmail.TEXT.waitingNone, 'the empty queue is the calm line');
  assert.ok(!empty.sections[0].unread, 'an empty queue is all clear');
  const none = modmail.panelCardData(null);
  assert.strictEqual(none.hero, undefined, 'no hero on a failed read');
  assert.strictEqual(none.stats, undefined, 'no invented week counts on a failed read');
  assert.strictEqual(none.sections.length, 1, 'the waiting section alone when the read failed');
  assert.strictEqual(none.sections[0].calm, modmail.TEXT.waitingUnavailable, 'unavailable, never a wrong zero');
  assert.strictEqual(none.sections[0].unread, true, 'a failed read draws without the all-clear tick');
  ok('picture data: hero count with the week beside it, the waiting list, nothing instructional');
}

// ---- 7. the cap: five shown, the rest in one row ---------------------------------
{
  const engineState = { conversations: {} };
  const names = {};
  for (let i = 1; i <= 7; i += 1) {
    const uid = `77777777777777777${i}`;
    const tid = `90000000000000010${i}`;
    names[uid] = `Waiter ${i}`;
    engineState.conversations[tid] = {
      threadId: tid, userId: uid, door: 'panel', kind: 'inquiry',
      openedAt: NOW - i * DAY, openedBy: 'user',
    };
  }
  const stats = modmail.panelStatsFromRecords({
    legacyState: { conversations: {} }, engineState, legacyLog: {}, engineLog: {},
    now: NOW, nameFor: (id) => names[id] || null, guildId: GUILD,
  });
  assert.strictEqual(stats.waiting, 7, 'all seven count toward the hero');
  const { shown, more } = modmail.displayWaitingList(stats);
  assert.strictEqual(shown.length, modmail.WAITING_LIST_CAP, 'the drawn list caps at the house page size');
  assert.strictEqual(more, 2, 'the overflow is counted');
  const data = modmail.panelCardData(stats);
  const entries = data.sections[0].rows;
  assert.strictEqual(entries.length, 6, 'five rows plus the overflow row');
  assert.strictEqual(entries[5].name, modmail.TEXT.dashMoreWaiting(2), 'the overflow row names the rest');
  assert.strictEqual(entries[5].more, true, 'the overflow row is drawn as the quiet row');
  const parts = partsOf(modmail.panelPayload(stats));
  assert.ok(parts[3].endsWith(modmail.TEXT.dashMoreWaiting(2)), 'the text render caps the same way');
  ok('cap: five drawn, the rest in a "+N more waiting" row, the hero counts everyone');
}

// ---- 8. the picture payload: gallery over buttons, fallback to text --------------
async function group8() {
  const stats = statsOf(fixtures());
  cardUp = true;
  const p = await modmail.panelCardPayload(stats);
  assert.strictEqual(p.files.length, 1, 'the picture rides as one attachment');
  assert.strictEqual(p.files[0].name, 'modmail.png');
  const json = p.components[0].toJSON();
  assert.strictEqual(json.components[0].type, 12, 'the picture stands at the top of the card');
  assert.strictEqual(json.components[0].items[0].media.url, 'attachment://modmail.png');
  assert.ok(!json.components.some((c) => c.type === 10), 'no text-rendered content lines');
  const btns = json.components.filter((c) => c.type === 1)[0].components;
  assert.strictEqual(btns[0].custom_id, 'modmail:start');
  assert.strictEqual(btns[0].label, modmail.TEXT.startButton);
  assert.strictEqual(btns[1].label, modmail.TEXT.openButton);
  assert.strictEqual(btns[1].url, stats.url, 'the link still lands where the stats point');
  cardUp = false;
  const down = await modmail.panelCardPayload(stats);
  assert.ok(!down.files || down.files.length === 0, 'card service down: no attachment');
  assert.strictEqual(partsOf(down)[0], `## ${modmail.TEXT.panelTitle}`, 'the fallback is the standing text render');
  ok('picture payload: gallery plus both buttons, no text lines; down falls back to the text render');
}

group8().then(() => {
  console.log(`\n${passed} groups passed`);
}).catch((e) => { console.error(e); process.exit(1); });
