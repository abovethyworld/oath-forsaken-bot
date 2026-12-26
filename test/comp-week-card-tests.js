// Tests for the Comp Card (src/competitions/comp-card.js, Dec 26,
// 2026): steps tick only from live proof (a poll standing in #voting,
// a finalised poll winner, a Wise Old Man comp matching the calendar
// week on name, dates, type and metric); a mismatched comp is refused
// and flagged; the owner ping fires once on Tuesday about missing
// steps and again on Thursday when the comp is missing or wrong, and
// never after the Friday live check; a Claim tap moves the ping to
// the claimant; the winners stage sorts final standings and drafts
// the winner announcement into the card thread only.
// Run with: node test/comp-week-card-tests.js
// Fakes only: no Discord, no network. State writes land in this
// copy's data/ (the suite runs in a sandbox copy).
const assert = require('node:assert');
const fs = require('node:fs');

const config = require('../src/config');
config.compReminders = { ...(config.compReminders || {}), pingUserId: '111' };

const card = require('../src/competitions/comp-card');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const DAY = 24 * 3600 * 1000;
// Raid of the Week, Friday Dec 25, 2026 10am ET = 15:00 UTC.
const START = Date.UTC(2026, 11, 25, 15, 0, 0);
const CAL = [{ summary: 'Raid of the Week', start: { dateTime: new Date(START).toISOString() } }];
const TUE = Date.UTC(2026, 11, 22, 14, 0, 0); // Tue 9am ET
const WED = Date.UTC(2026, 11, 23, 14, 0, 0);
const THU = Date.UTC(2026, 11, 24, 14, 0, 0); // Thu 9am ET
const FRI = Date.UTC(2026, 11, 25, 15, 30, 0); // Fri, just after the start
const AFTER = Date.UTC(2027, 0, 2, 14, 0, 0); // after the week ends

const GOOD_COMP = {
  id: 999, title: 'Oath Forsaken ROTW TOA', type: 'classic',
  startsAt: new Date(START).toISOString(), endsAt: new Date(START + 7 * DAY).toISOString(),
  metric: 'tombs_of_amascut',
  metrics: [{ metric: 'tombs_of_amascut' }, { metric: 'tombs_of_amascut_expert' }],
};

function resetState() { try { fs.unlinkSync(card.STATE_FILE); } catch { /* not there */ } }

function fakeThread() {
  const sends = [];
  const thread = {
    id: 'thread1', name: 'Comp Week — ROTW · 2026-12-25', archived: false,
    sends,
    messages: { fetch: async () => { const e = new Error('Unknown Message'); e.code = 10008; throw e; } },
    send: async (payload) => {
      const msg = { id: `m${sends.length + 1}`, payload, edit: async (p) => { msg.payload = p; } };
      sends.push(msg);
      return msg;
    },
    setArchived: async () => {},
  };
  return thread;
}

function fakeClient(thread) {
  const hub = {
    id: 'hub', threads: {
      fetchActive: async () => ({ threads: new Map() }),
      fetchArchived: async () => ({ threads: new Map() }),
      create: async () => thread,
    },
  };
  return { channels: { fetch: async (id) => (id === thread.id ? thread : hub) } };
}

function pollMessage({ question, answers, finalized, at }) {
  return {
    id: `poll-${question}`,
    createdTimestamp: at,
    poll: {
      question: { text: question },
      resultsFinalized: finalized,
      answers: new Map(answers.map(([text, voteCount], i) => [i, { text, voteCount }])),
    },
  };
}

const ROTW_POLL = () => pollMessage({
  question: "What should this week's Raid of the Week be?",
  answers: [['Tombs of Amascut', 9], ['Chambers of Xeric', 4]],
  finalized: true,
  at: START - 3 * DAY,
});

const baseDeps = (over = {}) => ({
  fetchEvents: async () => CAL,
  getGroupCompetitions: async () => [],
  getCompetition: async () => null,
  fetchVotingMessages: async () => [],
  ...over,
});

// ---- Pure pieces -------------------------------------------------------------

test('staging: the calendar week stages with Tuesday and Thursday set', () => {
  const comp = card.nextComp(CAL, TUE);
  const week = card.stageWeek(comp);
  assert.strictEqual(week.name, 'Raid of the Week');
  assert.strictEqual(week.tuesdayYmd, '2026-12-22');
  assert.strictEqual(week.thursdayYmd, '2026-12-24');
  assert.deepStrictEqual(card.missingSteps(week), ['poll', 'winner', 'create', 'announce']);
});

test('staging: Skill of the Week carries the no-poll note instead of a poll step', () => {
  const cal = [{ summary: 'Skill of the Week', start: { dateTime: new Date(START).toISOString() } }];
  const week = card.stageWeek(card.nextComp(cal, TUE));
  assert.strictEqual(week.steps.poll.state, 'na');
  assert.ok(!card.missingSteps(week).includes('poll'));
});

test('poll winner: finalised winner reads, tie and open polls read null', () => {
  assert.strictEqual(card.pollWinner(ROTW_POLL()), 'Tombs of Amascut');
  const tie = pollMessage({ question: 'q', answers: [['A', 3], ['B', 3]], finalized: true, at: 0 });
  assert.strictEqual(card.pollWinner(tie), null);
  const open = pollMessage({ question: 'q', answers: [['A', 3]], finalized: false, at: 0 });
  assert.strictEqual(card.pollWinner(open), null);
});

test('poll proof: a poll outside the week window does not count', () => {
  const week = card.stageWeek(card.nextComp(CAL, TUE));
  const early = pollMessage({ question: "What should this week's Raid of the Week be?", answers: [['Tombs of Amascut', 5]], finalized: true, at: START - 10 * DAY });
  const proof = card.pollProof(week, [early]);
  assert.strictEqual(proof.found.length, 0);
  assert.strictEqual(proof.missingTiers.length, 1);
});

test('poll proof: Boss of the Week needs both tier polls', () => {
  const cal = [{ summary: 'Boss of the Week', start: { dateTime: new Date(START).toISOString() } }];
  const week = card.stageWeek(card.nextComp(cal, TUE));
  const lt = pollMessage({ question: "Low Tier: what should this week's Boss of the Week be?", answers: [['Barrows', 7], ['Brutus', 2]], finalized: true, at: START - 3 * DAY });
  const proof = card.pollProof(week, [lt]);
  assert.strictEqual(proof.found.length, 1);
  assert.deepStrictEqual(proof.missingTiers, ['HT']);
});

test('metric family: the mapped metric and its expert variant, nothing else', () => {
  const fam = card.metricFamily('Tombs of Amascut');
  assert.ok(fam.has('tombs_of_amascut') && fam.has('tombs_of_amascut_expert'));
  assert.ok(!fam.has('zulrah'));
});

test('wom match: the real shape of the Dec 25 comp matches', () => {
  const week = card.stageWeek(card.nextComp(CAL, TUE));
  const r = card.matchWomComp(week, [GOOD_COMP], null);
  assert.strictEqual(r.state, 'done');
  assert.strictEqual(r.comp.id, 999);
});

test('wom match: wrong dates are refused with the reason', () => {
  const week = card.stageWeek(card.nextComp(CAL, TUE));
  const bad = { ...GOOD_COMP, endsAt: new Date(START + 6 * DAY).toISOString() };
  const r = card.matchWomComp(week, [bad], null);
  assert.strictEqual(r.state, 'refused');
  assert.match(r.reason, /not the calendar window/);
});

test('wom match: an off-pick metric is refused', () => {
  const week = card.stageWeek(card.nextComp(CAL, TUE));
  const bad = { ...GOOD_COMP, title: 'Oath Forsaken ROTW Zulrah', metric: 'zulrah', metrics: [{ metric: 'zulrah' }] };
  const r = card.matchWomComp(week, [bad], 'Tombs of Amascut');
  assert.strictEqual(r.state, 'refused');
});

test('wom match: no candidate stays open, never refused', () => {
  const week = card.stageWeek(card.nextComp(CAL, TUE));
  assert.strictEqual(card.matchWomComp(week, [], null).state, 'open');
  const other = { id: 5, title: 'Oath Forsaken SOTW Slayer', startsAt: new Date(START - 7 * DAY).toISOString(), endsAt: new Date(START).toISOString(), metric: 'slayer', metrics: [{ metric: 'slayer' }] };
  assert.strictEqual(card.matchWomComp(week, [other], null).state, 'open');
});

test('standings: top 3, best first', () => {
  const rows = card.standingsOf({ standings: [{ rsn: 'A', gained: 5 }, { rsn: 'B', gained: 50 }, { rsn: 'C', gained: 20 }, { rsn: 'D', gained: 1 }] });
  assert.deepStrictEqual(rows.map((r) => r.rsn), ['B', 'C', 'A']);
});

test('drafts: no trim wording anywhere', () => {
  const week = card.stageWeek(card.nextComp(CAL, TUE));
  assert.ok(!/trim/i.test(card.announcementDraft(week, GOOD_COMP)));
  assert.ok(!/trim/i.test(card.winnerDraft(week, [{ rsn: 'A', gained: 10 }])));
  assert.ok(!/trim/i.test(JSON.stringify(card.cardPayload(week))));
});

// ---- The rhythm, with fakes ----------------------------------------------------

test('tuesday: the card opens and pings the owner once about missing steps', async () => {
  resetState();
  const thread = fakeThread();
  const client = fakeClient(thread);
  await card.runCompCard(client, baseDeps({ now: TUE }));
  const state = card.loadState();
  assert.ok(state.week && state.week.threadId === 'thread1');
  const pings = thread.sends.filter((m) => m.payload.content && m.payload.content.includes('<@111>'));
  assert.strictEqual(pings.length, 1);
  assert.match(pings[0].payload.content, /Still missing: Poll posted, Winner picked, Wise Old Man comp created, Announcement drafted/);
  assert.deepStrictEqual(pings[0].payload.allowedMentions, { users: ['111'] });
  await card.runCompCard(client, baseDeps({ now: TUE + 3600 * 1000 }));
  const pings2 = thread.sends.filter((m) => m.payload.content && m.payload.content.includes('<@111>'));
  assert.strictEqual(pings2.length, 1); // no second Tuesday ping
});

test('proof: poll, winner, comp and draft all tick from live reads', async () => {
  resetState();
  const thread = fakeThread();
  const client = fakeClient(thread);
  const deps = baseDeps({
    now: WED,
    fetchVotingMessages: async () => [ROTW_POLL()],
    getGroupCompetitions: async () => [GOOD_COMP],
  });
  await card.runCompCard(client, deps);
  const { week } = card.loadState();
  assert.strictEqual(week.steps.poll.state, 'done');
  assert.strictEqual(week.steps.winner.state, 'done');
  assert.match(week.steps.winner.note, /Tombs of Amascut/);
  assert.strictEqual(week.steps.create.state, 'done');
  assert.strictEqual(week.steps.announce.state, 'done');
  const drafts = thread.sends.filter((m) => typeof m.payload.content === 'string' && m.payload.content.includes('Forsaken, the next clan comp is set.'));
  assert.strictEqual(drafts.length, 1);
  assert.deepStrictEqual(drafts[0].payload.allowedMentions, { parse: [] });
  const pings = thread.sends.filter((m) => m.payload.allowedMentions && m.payload.allowedMentions.users);
  assert.strictEqual(pings.length, 0); // a Wednesday pass pings nobody
});

test('thursday: a wrong comp flags the card and pings the owner again', async () => {
  resetState();
  const thread = fakeThread();
  const client = fakeClient(thread);
  const bad = { ...GOOD_COMP, endsAt: new Date(START + 6 * DAY).toISOString() };
  await card.runCompCard(client, baseDeps({ now: THU, getGroupCompetitions: async () => [bad] }));
  const { week } = card.loadState();
  assert.strictEqual(week.steps.create.state, 'refused');
  assert.strictEqual(week.alert, true);
  const cardMsg = thread.sends.find((m) => m.payload.embeds);
  assert.match(cardMsg.payload.embeds[0].data.title, /needs fixing/);
  assert.match(cardMsg.payload.embeds[0].data.description, /refused/);
  const pings = thread.sends.filter((m) => m.payload.content && m.payload.content.includes('<@111>'));
  assert.strictEqual(pings.length, 1);
  assert.match(pings[0].payload.content, /Thursday check/);
});

test('claim: the tap moves the owner and the next ping follows it', async () => {
  resetState();
  const thread = fakeThread();
  const client = fakeClient(thread);
  await card.runCompCard(client, baseDeps({ now: TUE }));
  const interaction = {
    customId: 'compcard:claim',
    user: { id: '222', username: 'claimer' },
    member: { displayName: 'Claimer', roles: { cache: { some: () => false } }, permissions: { has: () => true } },
    client,
    replies: [],
    reply: async function (p) { this.replies.push(p); },
  };
  await card.handleCompCardButton(interaction);
  const { week } = card.loadState();
  assert.strictEqual(week.ownerId, '222');
  // A Thursday pass with the comp still missing now pings the claimant.
  await card.runCompCard(client, baseDeps({ now: THU }));
  const toClaimant = thread.sends.filter((m) => m.payload.content && m.payload.content.includes('<@222>'));
  assert.strictEqual(toClaimant.length, 1);
  const toOwner = thread.sends.filter((m) => m.payload.content && m.payload.content.includes('<@111>') && m.payload.content.includes('Thursday'));
  assert.strictEqual(toOwner.length, 0);
});

test('friday: the live check records and closes the reminder side', async () => {
  resetState();
  const thread = fakeThread();
  const client = fakeClient(thread);
  const deps = baseDeps({ getGroupCompetitions: async () => [GOOD_COMP], fetchVotingMessages: async () => [ROTW_POLL()] });
  await card.runCompCard(client, { ...deps, now: FRI });
  const { week } = card.loadState();
  assert.strictEqual(week.stage, 'live');
  assert.strictEqual(week.liveCheck.ok, true);
  const before = thread.sends.length;
  await card.runCompCard(client, { ...deps, now: FRI + 3600 * 1000 });
  const pings = thread.sends.slice(before).filter((m) => m.payload.allowedMentions && m.payload.allowedMentions.users);
  assert.strictEqual(pings.length, 0);
});

test('winners: the card flips, standings sort, the draft stays in the thread', async () => {
  resetState();
  const thread = fakeThread();
  const client = fakeClient(thread);
  const full = {
    participations: [
      { player: { displayName: 'Second' }, progress: { gained: 200 } },
      { player: { displayName: 'First' }, progress: { gained: 900 } },
      { player: { displayName: 'Third' }, progress: { gained: 50 } },
    ],
  };
  const deps = baseDeps({
    getGroupCompetitions: async () => [GOOD_COMP],
    getCompetition: async () => full,
    fetchVotingMessages: async () => [ROTW_POLL()],
  });
  await card.runCompCard(client, { ...deps, now: FRI });
  await card.runCompCard(client, { ...deps, now: AFTER });
  const state = card.loadState();
  assert.strictEqual(state.week, null);
  assert.strictEqual(state.past['2026-12-25'].winner, 'First');
  const draft = thread.sends.find((m) => typeof m.payload.content === 'string' && m.payload.content.includes('FINAL STANDINGS'));
  assert.ok(draft, 'winner draft posted');
  assert.match(draft.payload.content, /\*\*First\*\*/);
  assert.ok(!draft.payload.content.includes('<@'), 'the winner draft pings nobody');
  assert.deepStrictEqual(draft.payload.allowedMentions, { parse: [] });
});

(async () => {
  for (const f of queue) await f();
  resetState();
  console.log(`comp-week-card-tests: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
