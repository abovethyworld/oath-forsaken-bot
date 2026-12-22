// Tests for Comp Week in a Box (src/comp-week.js, BOT-3 draft,
// Dec 21, 2026): the checklist stages a week from a fixture
// calendar, each confirm moves only its own step, the guard refuses
// on a calendar mismatch, the creation step refuses with no
// verification variable set and creates nothing, and the
// announcement exists only as a draft in the panel thread.
// Run with: node test/comp-week-tests.js (inside the sandbox runner;
// the state file lands in the copy's data/).
const assert = require('node:assert');
const fs = require('node:fs');

const cw = require('../src/comp-week');
const config = require('../src/config');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

// Google Calendar item shapes, the way event-calendar.fetchEvents
// returns them. BOTW starts Friday Jan 8, 2027, 10:00 AM ET (15:00Z).
const ev = (summary, dateTime) => ({ summary, start: { dateTime } });
const CAL = [
  ev('Raid of the Week', '2026-12-25T15:00:00Z'),
  ev('Game night', '2027-01-06T23:00:00Z'),
  ev('Boss of the Week', '2027-01-08T15:00:00Z'),
  ev('Skill of the Week', '2027-01-22T15:00:00Z'),
];
const NOW = Date.UTC(2027, 0, 5, 12, 0, 0); // Tuesday Jan 5, 2027

test('the checklist reads the right next comp from a fixture calendar', () => {
  const comp = cw.nextComp(CAL, NOW);
  assert.ok(comp, 'a next comp exists');
  assert.strictEqual(comp.name, 'Boss of the Week');
  assert.strictEqual(comp.startYmd, '2027-01-08');
});

test('a BOTW week stages with every step staged, and the panel shows them', () => {
  const week = cw.stageWeek(cw.nextComp(CAL, NOW));
  assert.strictEqual(week.steps.poll.state, 'staged');
  assert.strictEqual(week.steps.create.state, 'staged');
  assert.strictEqual(week.steps.announce.state, 'staged');
  const payload = cw.panelPayload({ week });
  const desc = payload.embeds[0].toJSON().description;
  assert.ok(desc.includes('Boss of the Week'), desc);
  assert.ok(desc.includes('**Poll:** Staged'), desc);
  assert.ok(desc.includes('**Wise Old Man comp:** Staged'), desc);
  assert.ok(desc.includes('**Announcement draft:** Staged'), desc);
  const ids = payload.components[0].toJSON().components.map((c) => c.custom_id);
  assert.deepStrictEqual(ids, ['compweek:poll', 'compweek:create', 'compweek:announce', 'compweek:refresh']);
});

test('SOTW stages its poll step refused, with the on-record reason', () => {
  const sotw = cw.nextComp([ev('Skill of the Week', '2027-01-22T15:00:00Z')], NOW);
  const week = cw.stageWeek(sotw);
  assert.strictEqual(week.steps.poll.state, 'refused');
  assert.ok(week.steps.poll.reason.includes('picked directly'), week.steps.poll.reason);
});

test('the guard refuses when the calendar moves or changes the comp', () => {
  const week = cw.stageWeek(cw.nextComp(CAL, NOW));
  assert.strictEqual(cw.guardCheck(week, CAL, NOW).ok, true);
  const moved = [ev('Boss of the Week', '2027-01-15T15:00:00Z')];
  const g1 = cw.guardCheck(week, moved, NOW);
  assert.strictEqual(g1.ok, false);
  assert.ok(g1.reason.includes('2027-01-15'), g1.reason);
  const swapped = [ev('Raid of the Week', '2027-01-08T15:00:00Z')];
  const g2 = cw.guardCheck(week, swapped, NOW);
  assert.strictEqual(g2.ok, false);
  assert.ok(g2.reason.includes('Raid of the Week'), g2.reason);
});

test('creation prep: standard name, metric and Friday-to-Friday window', () => {
  const week = cw.stageWeek(cw.nextComp(CAL, NOW));
  const p = cw.prepareCreation(week, { tier: 'LT', choice: 'Barrows' });
  assert.strictEqual(p.ok, true);
  assert.strictEqual(p.title, 'Oath Forsaken LT BOTW Barrows');
  assert.deepStrictEqual(p.metrics, ['barrows_chests']);
  assert.strictEqual(p.startsAt, '2027-01-08T15:00:00.000Z');
  assert.strictEqual(p.endsAt, '2027-01-15T15:00:00.000Z');
  const bad = cw.prepareCreation(week, { tier: 'LT', choice: 'Not A Boss' });
  assert.strictEqual(bad.ok, false);
});

test('no verification variable: the creation step refuses and creates nothing', async () => {
  const week = cw.stageWeek(cw.nextComp(CAL, NOW));
  const p = cw.prepareCreation(week, { tier: 'HT', choice: 'Zulrah' });
  let calls = 0;
  const res = await cw.createCompOnWom(p, { env: {}, fetchFn: async () => { calls++; throw new Error('must not be called'); } });
  assert.strictEqual(calls, 0, 'the API is never called');
  assert.strictEqual(res.refused, cw.TEXT.envRefusal);
  assert.ok(!res.created);
});

test('with the variable set, creation posts the prepared comp (fake API)', async () => {
  const week = cw.stageWeek(cw.nextComp(CAL, NOW));
  const p = cw.prepareCreation(week, { tier: 'HT', choice: 'Wildy Six' in cw.CHOICE_METRICS ? 'Zulrah' : 'Zulrah' });
  let sent = null;
  const res = await cw.createCompOnWom(p, {
    env: { WOM_GROUP_VERIFICATION_CODE: 'test-code-not-real' },
    fetchFn: async (url, opts) => {
      sent = { url, body: JSON.parse(opts.body) };
      return { ok: true, status: 201, json: async () => ({ competition: { id: 42, title: p.title } }) };
    },
  });
  assert.strictEqual(res.created.id, 42);
  assert.strictEqual(sent.body.title, 'Oath Forsaken HT BOTW Zulrah');
  assert.strictEqual(sent.body.metric, 'zulrah');
  assert.strictEqual(sent.body.verificationCode, 'test-code-not-real');
  assert.strictEqual(sent.body.startsAt, p.startsAt);
  const multi = cw.prepareCreation(week, { tier: 'LT', choice: 'Wildy Six' });
  let sent2 = null;
  await cw.createCompOnWom(multi, {
    env: { WOM_GROUP_VERIFICATION_CODE: 'test-code-not-real' },
    fetchFn: async (url, opts) => { sent2 = JSON.parse(opts.body); return { ok: true, status: 201, json: async () => ({ competition: { id: 43, title: multi.title } }) }; },
  });
  assert.deepStrictEqual(sent2.metrics, ['artio', 'spindel', 'calvarion', 'callisto', 'venenatis', 'vetion']);
});

test('poll winner: only a finalised poll with a clear winner reads', () => {
  const mk = (finalized, votes) => ({
    poll: {
      resultsFinalized: finalized,
      answers: new Map(votes.map(([text, voteCount], i) => [i, { text, voteCount }])),
    },
  });
  assert.strictEqual(cw.pollWinner(mk(true, [['Barrows', 5], ['Brutus', 2]])), 'Barrows');
  assert.strictEqual(cw.pollWinner(mk(false, [['Barrows', 5]])), null);
  assert.strictEqual(cw.pollWinner(mk(true, [['Barrows', 5], ['Brutus', 5]])), null);
});

test('the announcement draft carries the comp and its window, in the owner\'s format', () => {
  const week = cw.stageWeek(cw.nextComp(CAL, NOW));
  const p = cw.prepareCreation(week, { tier: 'LT', choice: 'Barrows' });
  const draft = cw.announcementDraft(week, p);
  assert.ok(draft.includes('Oath Forsaken LT BOTW Barrows'), draft);
  const start = Math.floor(new Date(p.startsAt).getTime() / 1000);
  const end = Math.floor(new Date(p.endsAt).getTime() / 1000);
  assert.ok(draft.includes(`<t:${start}:F>`), 'start timestamp');
  assert.ok(draft.includes(`<t:${end}:F>`), 'end timestamp');
  assert.ok(!draft.includes('EVENT DATES'), 'no EVENT DATES header');
});

// ---- Handler-level fakes ---------------------------------------------------
function fakeWorld() {
  const sent = { voting: [], thread: [] };
  const thread = {
    id: 'thread-1',
    parentId: config.staffControls.parentChannelId,
    messages: { fetch: async () => { throw Object.assign(new Error('unknown message'), { code: 10008 }); } },
    send: async (payload) => { sent.thread.push(payload); return { id: 'panel-1' }; },
  };
  const voting = {
    id: config.channels.voting,
    send: async (payload) => { sent.voting.push(payload); return { id: `poll-${sent.voting.length}` }; },
    messages: { fetch: async () => null },
  };
  const client = {
    channels: {
      fetch: async (id) => (id === 'thread-1' ? thread : id === config.channels.voting ? voting : null),
    },
  };
  const staffMember = { roles: { cache: { some: () => false } }, permissions: { has: () => true } };
  return { sent, thread, voting, client, staffMember };
}

function stageState() {
  const week = cw.stageWeek(cw.nextComp(CAL, NOW));
  cw.saveState({ threadId: 'thread-1', messageId: null, channelId: 'thread-1', week });
  return week;
}

test('refresh posts only the panel, in its own thread, and pings nobody', async () => {
  const w = fakeWorld();
  cw.saveState({ threadId: 'thread-1', messageId: null, channelId: 'thread-1', week: null });
  const ok = await cw.refreshCompWeekPanel(w.client, { fetchEvents: async () => CAL });
  assert.strictEqual(ok, true);
  assert.strictEqual(w.sent.voting.length, 0, 'nothing to #voting without a confirm');
  assert.strictEqual(w.sent.thread.length, 1, 'one panel post in the thread');
  assert.deepStrictEqual(w.sent.thread[0].allowedMentions, { parse: [] });
});

test('poll confirm posts the two recorded polls to #voting and nothing else', async () => {
  stageState();
  const w = fakeWorld();
  const replies = [];
  const ix = {
    customId: 'compweek:poll',
    member: w.staffMember,
    client: w.client,
    reply: async (p) => { replies.push(p); },
    deferReply: async () => {},
    editReply: async () => {},
    deferUpdate: async () => {},
  };
  await cw.handleCompWeekButton(ix, { fetchEvents: async () => CAL, now: NOW });
  assert.strictEqual(w.sent.voting.length, 2, 'LT and HT polls');
  assert.deepStrictEqual(w.sent.voting[0].poll.answers.map((a) => a.text), ['Barrows', 'Brutus', 'Hueycoatl', 'Wildy Six']);
  assert.deepStrictEqual(w.sent.voting[1].poll.answers.map((a) => a.text), ['Zulrah', 'Alchemical Hydra', 'All of GWD', 'Yama']);
  assert.strictEqual(w.sent.voting[0].poll.duration, 24);
  assert.deepStrictEqual(w.sent.voting[0].allowedMentions, { parse: [] });
  const state = cw.loadState();
  assert.strictEqual(state.week.steps.poll.state, 'done');
  assert.strictEqual(state.week.steps.create.state, 'staged', 'the confirm moved only its own step');
});

test('announce confirm posts the draft only in the panel thread', async () => {
  const week = stageState();
  week.steps.create = { state: 'done', comps: [{ id: 42, title: 'Oath Forsaken LT BOTW Barrows' }], title: 'Oath Forsaken LT BOTW Barrows' };
  cw.saveState({ threadId: 'thread-1', messageId: 'panel-1', channelId: 'thread-1', week });
  const w = fakeWorld();
  w.thread.messages.fetch = async () => ({ id: 'panel-1', edit: async () => {} });
  const replies = [];
  const ix = {
    customId: 'compweek:announce',
    member: w.staffMember,
    client: w.client,
    reply: async (p) => { replies.push(p); },
    deferReply: async () => {},
    editReply: async () => {},
    deferUpdate: async () => {},
  };
  await cw.handleCompWeekButton(ix, { fetchEvents: async () => CAL, now: NOW });
  assert.strictEqual(w.sent.voting.length, 0, 'the draft never reaches #voting');
  const drafts = w.sent.thread.filter((p) => typeof p.content === 'string' && p.content.includes('Oath Forsaken LT BOTW Barrows'));
  assert.strictEqual(drafts.length, 1, 'one draft message, in the thread');
  assert.deepStrictEqual(drafts[0].allowedMentions, { parse: [] });
  assert.strictEqual(cw.loadState().week.steps.announce.state, 'done');
});

test('the panel buttons are staff-gated', async () => {
  const replies = [];
  const ix = {
    customId: 'compweek:poll',
    member: { roles: { cache: { some: () => false } }, permissions: { has: () => false } },
    client: { channels: { fetch: async () => null } },
    reply: async (p) => { replies.push(p); },
  };
  await cw.handleCompWeekButton(ix, { fetchEvents: async () => CAL });
  assert.strictEqual(replies.length, 1);
  assert.strictEqual(replies[0].content, cw.TEXT.staffOnly);
});

(async () => {
  try { if (fs.existsSync(cw.STATE_FILE)) fs.unlinkSync(cw.STATE_FILE); } catch { /* clean slate */ }
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
