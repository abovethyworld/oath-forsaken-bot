// Tests for the live comp hub (src/comp-hub.js, Dec 19, 2026, betterment
// scan item 4): the pure card-data builder over fixtures (caller placed,
// linked but not placed, no link, no comp running, empty board, past
// winners capped at 3 newest first, standings read failed), the reads
// over stubbed WOM / champions / links, the /comp registration and
// dispatch, the Refresh customId and in-place edit, and a source read
// proving the module never posts, pings, or writes.
// Run with: node test/comp-hub-tests.js
// Stubs only: no Discord, no network, no data/ reads or writes.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const hub = require('../src/comp-hub');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const iso = (ms) => new Date(ms).toISOString();

const COMP = { id: 77, title: 'Skill of the Week: Mining', metric: 'mining', startsAt: iso(NOW - 5 * DAY), endsAt: iso(NOW + 2 * DAY + 4 * HOUR) };
const BOARD = [
  { rsn: 'Rock Lord', gained: 1250000.4 },
  { rsn: 'Pick Axe', gained: 980000 },
  { rsn: 'Ore Thief', gained: 45000 },
  { rsn: 'Sam Iron', gained: 12345 },
  { rsn: 'Idle Guy', gained: 0 },
];
const WINNERS = [
  { title: 'Boss of the Week: Vorkath', endsAt: iso(NOW - 30 * DAY), winner: 'Old One' },
  { title: 'Raid of the Week: ToB', endsAt: iso(NOW - 2 * DAY), winner: 'Newest' },
  { title: 'Skill of the Week: Agility', endsAt: iso(NOW - 9 * DAY), winner: 'Third' },
  { title: 'Boss of the Week: Zulrah', endsAt: iso(NOW - 5 * DAY), winner: 'Second' },
];
const allText = (d) => JSON.stringify(d);

// ---- buildCompCardData ----------------------------------------------

test('running comp, caller placed: title, time left, top 3, caller line', () => {
  const d = hub.buildCompCardData({ status: 'running', comp: COMP, board: BOARD, caller: { rsn: 'Sam Iron', gained: 12345, place: 4 }, pastWinners: WINNERS, now: NOW });
  assert.strictEqual(d.status, 'running');
  assert.strictEqual(d.title, 'Skill of the Week: Mining');
  assert.strictEqual(d.timeLeft, 'Ends in 2 days 4 hours');
  assert.deepStrictEqual(d.top3, [
    { place: 1, rsn: 'Rock Lord', gained: '+1,250,000' },
    { place: 2, rsn: 'Pick Axe', gained: '+980,000' },
    { place: 3, rsn: 'Ore Thief', gained: '+45,000' },
  ]);
  assert.strictEqual(d.callerLine, 'You: Sam Iron, 4th of 5 with +12,345.');
  assert.strictEqual(d.statusLine, null);
});

test('running comp, caller linked but not on the board', () => {
  const d = hub.buildCompCardData({ status: 'running', comp: COMP, board: BOARD, caller: { rsn: 'New Guy', place: null }, pastWinners: WINNERS, now: NOW });
  assert.strictEqual(d.callerLine, "New Guy is not on this comp's board yet.");
  assert.strictEqual(d.top3.length, 3);
});

test('running comp, caller with no RSN link: one plain line', () => {
  const d = hub.buildCompCardData({ status: 'running', comp: COMP, board: BOARD, caller: null, pastWinners: WINNERS, now: NOW });
  assert.strictEqual(d.callerLine, 'Link your RSN to see your own place here.');
});

test('no comp running: says so plainly, past winners still shown', () => {
  const d = hub.buildCompCardData({ status: 'none', pastWinners: WINNERS, now: NOW });
  assert.strictEqual(d.status, 'none');
  assert.strictEqual(d.statusLine, 'No comp is running right now.');
  assert.strictEqual(d.top3.length, 0);
  assert.strictEqual(d.callerLine, null);
  assert.strictEqual(d.pastWinners.length, 3);
});

test('empty board: no top 3 rows, a plain board line, caller still answered', () => {
  const d = hub.buildCompCardData({ status: 'running', comp: COMP, board: [], caller: { rsn: 'Sam Iron', place: null }, pastWinners: [], now: NOW });
  assert.deepStrictEqual(d.top3, []);
  assert.strictEqual(d.boardLine, 'No gains on the board yet.');
  assert.strictEqual(d.callerLine, "Sam Iron is not on this comp's board yet.");
  assert.strictEqual(d.pastWinnersLine, 'No past winners on record yet.');
  const zeros = hub.buildCompCardData({ status: 'running', comp: COMP, board: [{ rsn: 'A', gained: 0 }], caller: null, pastWinners: [], now: NOW });
  assert.strictEqual(zeros.top3.length, 0, 'zero gains do not fill the top 3');
});

test('past winners: capped at 3, newest first', () => {
  const d = hub.buildCompCardData({ status: 'none', pastWinners: WINNERS, now: NOW });
  assert.deepStrictEqual(d.pastWinners, [
    { title: 'Raid of the Week: ToB', winner: 'Newest' },
    { title: 'Boss of the Week: Zulrah', winner: 'Second' },
    { title: 'Skill of the Week: Agility', winner: 'Third' },
  ]);
});

test('standings read failed: plain unavailable line, past winners still shown', () => {
  const d = hub.buildCompCardData({ status: 'unavailable', pastWinners: WINNERS, now: NOW });
  assert.strictEqual(d.status, 'unavailable');
  assert.strictEqual(d.statusLine, 'Standings are unavailable right now. Press Refresh in a few minutes.');
  assert.strictEqual(d.pastWinners.length, 3);
  const both = hub.buildCompCardData({ status: 'unavailable', pastWinners: null, now: NOW });
  assert.strictEqual(both.pastWinnersLine, 'Past winners could not be read right now.');
});

test('time left in plain words', () => {
  assert.strictEqual(hub.timeLeftText(iso(NOW + DAY), NOW), 'Ends in 1 day');
  assert.strictEqual(hub.timeLeftText(iso(NOW + 3 * HOUR + 20 * 60000), NOW), 'Ends in 3 hours 20 minutes');
  assert.strictEqual(hub.timeLeftText(iso(NOW + 30 * 1000), NOW), 'Ends in 1 minute');
  assert.strictEqual(hub.timeLeftText(iso(NOW - 1), NOW), 'Ending now');
});

test('no em dashes in any card text', () => {
  for (const input of [
    { status: 'running', comp: COMP, board: BOARD, caller: { rsn: 'Sam Iron', gained: 1, place: 4 }, pastWinners: WINNERS, now: NOW },
    { status: 'running', comp: COMP, board: [], caller: null, pastWinners: null, now: NOW },
    { status: 'none', pastWinners: [], now: NOW },
    { status: 'unavailable', pastWinners: null, now: NOW },
  ]) {
    const d = hub.buildCompCardData(input);
    assert.ok(!/[—–]/.test(allText(d)), 'card data');
    assert.ok(!/[—–]/.test(JSON.stringify(hub.buildCardPayload(d, '1').embeds[0].toJSON())), 'rendered embed');
  }
});

// ---- Reads over stubs ------------------------------------------------

function womStub({ list, full, calls }) {
  return {
    getGroupCompetitions: async () => { calls.push('list'); return list; },
    getCompetition: async (id) => { calls.push(`detail:${id}`); return full; },
  };
}
const FULL = {
  participations: [
    { player: { displayName: 'Pick Axe' }, progress: { gained: 980000 } },
    { player: { displayName: 'Rock Lord' }, progress: { gained: 1250000 } },
    { player: { displayName: 'Sam_Iron' }, progress: { gained: 12345 } },
  ],
};

test('readLive: picks the running comp and boards it through competitions.normalizeCompetition', async () => {
  hub._resetCache();
  const calls = [];
  const list = [
    { id: 1, title: 'Old', startsAt: iso(NOW - 20 * DAY), endsAt: iso(NOW - 13 * DAY) },
    { id: 2, title: 'Next', startsAt: iso(NOW + DAY), endsAt: iso(NOW + 8 * DAY) },
    { id: 77, ...COMP },
  ];
  const live = await hub.readLive({ ...womStub({ list, full: FULL, calls }), now: NOW, cacheMs: 0 });
  assert.strictEqual(live.status, 'running');
  assert.strictEqual(live.comp.id, 77);
  assert.deepStrictEqual(live.board.map((r) => r.rsn), ['Rock Lord', 'Pick Axe', 'Sam_Iron'], 'board order = gained, highest first');
  assert.deepStrictEqual(calls, ['list', 'detail:77']);
});

test('readLive: none running, list failure, detail failure, thrown error', async () => {
  hub._resetCache();
  const calls = [];
  const none = await hub.readLive({ ...womStub({ list: [{ id: 2, startsAt: iso(NOW + DAY), endsAt: iso(NOW + 2 * DAY) }], full: FULL, calls }), now: NOW, cacheMs: 0 });
  assert.strictEqual(none.status, 'none');
  const listFail = await hub.readLive({ ...womStub({ list: null, full: FULL, calls }), now: NOW, cacheMs: 0 });
  assert.strictEqual(listFail.status, 'unavailable');
  const detailFail = await hub.readLive({ ...womStub({ list: [COMP], full: null, calls }), now: NOW, cacheMs: 0 });
  assert.strictEqual(detailFail.status, 'unavailable');
  const thrown = await hub.readLive({ getGroupCompetitions: async () => { throw new Error('boom'); }, getCompetition: async () => null, now: NOW, cacheMs: 0 });
  assert.strictEqual(thrown.status, 'unavailable');
});

test('readLive: a good read is cached for the window, a failure is not', async () => {
  hub._resetCache();
  const calls = [];
  const stub = womStub({ list: [COMP], full: FULL, calls });
  await hub.readLive({ ...stub, now: NOW, cacheMs: 60000 });
  await hub.readLive({ ...stub, now: NOW + 30000, cacheMs: 60000 });
  assert.deepStrictEqual(calls, ['list', 'detail:77'], 'second read inside the window is cached');
  await hub.readLive({ ...stub, now: NOW + 61000, cacheMs: 60000 });
  assert.strictEqual(calls.length, 4, 're-read after the window');
  hub._resetCache();
});

test('callerRowFor: linked RSNs via the shared links shape, loose name match, alts', () => {
  const links = {
    u1: { rsns: ['Sam Iron', 'Sam Alt'], active: 'Sam Iron' },
    u2: { rsns: ['Main Guy', 'Ore Thief'], active: 'Main Guy' },
    u3: { rsn: 'Legacy Name' },
  };
  const board = [{ rsn: 'Rock Lord', gained: 9 }, { rsn: 'Ore Thief', gained: 5 }, { rsn: 'sam_iron', gained: 3 }];
  assert.deepStrictEqual(hub.callerRowFor('u1', board, links), { rsn: 'sam_iron', gained: 3, place: 3 });
  assert.deepStrictEqual(hub.callerRowFor('u2', board, links), { rsn: 'Ore Thief', gained: 5, place: 2 }, 'an alt on the board counts');
  assert.deepStrictEqual(hub.callerRowFor('u3', board, links), { rsn: 'Legacy Name', place: null });
  assert.strictEqual(hub.callerRowFor('nobody', board, links), null);
});

test('readPastWinners: champions archive entries, ended only, first winner', () => {
  const recorded = [
    { title: 'A', endsAt: iso(NOW - DAY), winners: [{ rsn: 'W1' }, { rsn: 'W2' }] },
    { title: 'B', endsAt: iso(NOW + DAY), winners: [{ rsn: 'Future' }] },
    { title: 'C', endsAt: iso(NOW - 2 * DAY), winners: [] },
  ];
  assert.deepStrictEqual(hub.readPastWinners({ loadChampions: () => recorded, now: NOW }), [{ title: 'A', endsAt: recorded[0].endsAt, winner: 'W1' }]);
  assert.strictEqual(hub.readPastWinners({ loadChampions: () => { throw new Error('bad'); }, now: NOW }), null);
});

// ---- Registration and dispatch ---------------------------------------

test('/comp registers once and dispatches to src/comp-hub.js', async () => {
  const { commands, handleCommand } = require('../src/commands');
  const names = commands.map((c) => c.data.name);
  assert.strictEqual(names.filter((n) => n === 'comp').length, 1);
  assert.strictEqual(commands.length, 13, 'twelve before, /comp is the thirteenth');
  assert.ok(commands.includes(hub.commands[0]), 'the registered entry is the comp-hub module\'s');
  const json = hub.commands[0].data.toJSON();
  assert.strictEqual(json.name, 'comp');
  assert.ok(!(json.options || []).length, 'no options');
  // Dispatch: swap the module's run for a spy and call handleCommand.
  const realRun = hub.commands[0].run;
  let ran = null;
  hub.commands[0].run = async (ix) => { ran = ix; };
  try {
    const ix = { commandName: 'comp' };
    await handleCommand(ix);
    assert.strictEqual(ran, ix);
  } finally {
    hub.commands[0].run = realRun;
  }
});

test('buttons.js routes the comphub prefix to the refresh handler', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'buttons.js'), 'utf8');
  assert.ok(src.includes("const { handleCompHubButton } = require('./comp-hub');"));
  assert.ok(src.includes("if (kind === 'comphub') return handleCompHubButton(interaction);"));
});

// ---- Handlers with stubs ---------------------------------------------

function fakeInteraction(extra) {
  const log = [];
  return {
    log,
    user: { id: '111' },
    deferReply: async (o) => { log.push(['deferReply', o]); },
    deferUpdate: async () => { log.push(['deferUpdate']); },
    editReply: async (p) => { log.push(['editReply', p]); },
    reply: async (p) => { log.push(['reply', p]); },
    followUp: async (p) => { log.push(['followUp', p]); },
    channel: { send: async () => { log.push(['channel.send']); } },
    ...extra,
  };
}
const depsFor = (full, calls) => ({
  ...womStub({ list: [COMP], full, calls }),
  loadChampions: () => [{ title: 'Boss of the Week: Zulrah', endsAt: iso(NOW - DAY), winners: [{ rsn: 'Zul Champ' }] }],
  loadLinks: () => ({ 111: { rsns: ['Sam Iron'], active: 'Sam Iron' }, 222: { rsns: ['Rock Lord'] } }),
  now: NOW,
  cacheMs: 0,
});

test('command handler: defers, then edits in the card with a Refresh button and no pings', async () => {
  const ix = fakeInteraction();
  await hub.handleCompCommand(ix, depsFor(FULL, []));
  assert.deepStrictEqual(ix.log.map((l) => l[0]), ['deferReply', 'editReply']);
  const payload = ix.log[1][1];
  const embed = payload.embeds[0].toJSON();
  assert.strictEqual(embed.title, 'Skill of the Week: Mining');
  assert.ok(embed.description.includes('Ends in 2 days 4 hours'));
  assert.ok(embed.description.includes('1. Rock Lord  +1,250,000'));
  assert.ok(embed.description.includes('You: Sam_Iron, 3rd of 3 with +12,345.'));
  assert.strictEqual(embed.fields[0].name, 'Past winners');
  assert.strictEqual(embed.fields[0].value, 'Boss of the Week: Zulrah: won by Zul Champ');
  const btn = payload.components[0].toJSON().components[0];
  assert.strictEqual(btn.custom_id, 'comphub:refresh:111');
  assert.strictEqual(btn.label, 'Refresh');
  assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
  assert.ok(!/<@|@everyone|@here/.test(JSON.stringify(embed)), 'no mentions in the card');
});

test('refresh handler: edits the same message with re-read data, keeps the original caller', async () => {
  const calls = [];
  // Tapped by someone else (222): the card stays caller 111's.
  const ix = fakeInteraction({ customId: hub.refreshId('111'), user: { id: '222' } });
  const moved = { participations: [
    { player: { displayName: 'Sam Iron' }, progress: { gained: 2000000 } },
    { player: { displayName: 'Rock Lord' }, progress: { gained: 1300000 } },
  ] };
  await hub.handleCompHubButton(ix, depsFor(moved, calls));
  assert.deepStrictEqual(ix.log.map((l) => l[0]), ['deferUpdate', 'editReply'], 'deferUpdate + editReply = the same message, edited in place');
  assert.deepStrictEqual(calls, ['list', 'detail:77'], 're-read from WOM');
  const embed = ix.log[1][1].embeds[0].toJSON();
  assert.ok(embed.description.includes('1. Sam Iron  +2,000,000'), 'fresh standings');
  assert.ok(embed.description.includes('You: Sam Iron, 1st of 2 with +2,000,000.'), 'original caller line');
  assert.strictEqual(ix.log[1][1].components[0].toJSON().components[0].custom_id, 'comphub:refresh:111');
});

test('refresh handler: an unknown action does nothing', async () => {
  const ix = fakeInteraction({ customId: 'comphub:other:111' });
  await hub.handleCompHubButton(ix, depsFor(FULL, []));
  assert.deepStrictEqual(ix.log, []);
});

test('customId shape: comphub:refresh:<userId>, inside the 100-char limit', () => {
  const id = hub.refreshId('123456789012345678');
  assert.match(id, /^comphub:refresh:\d{17,19}$/);
  assert.ok(id.length <= 100);
});

// ---- Read-only, asserted by reading the module ------------------------

test('the module never posts to a channel, pings, or writes a file', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'comp-hub.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.ok(!/\.send\s*\(/.test(code), 'no .send(');
  assert.ok(!/\b(writeFile|writeFileSync|appendFile|appendFileSync|atomicWrite|createWriteStream|unlink|rename|mkdir)\b/.test(code), 'no write calls');
  assert.ok(!/\bfollowUp\s*\(|\.reply\s*\(/.test(code), 'no extra replies or follow-ups');
  assert.ok(!/<@&?|@everyone|@here/.test(code), 'no mention markup');
  assert.ok(!/require\('\.\/(store|panel-store|bot-health|job-status)'\)/.test(code), 'no store writer or alert modules');
  assert.ok(code.includes("allowedMentions: NO_PINGS") && code.includes('const NO_PINGS = { parse: [] };'), 'every payload blocks mentions');
  assert.ok(!/[—–]/.test(src), 'no em dashes in the module');
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
