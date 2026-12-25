// Tests for the /comp drawn card (src/competitions/comp-hub.js compCardPayload,
// Dec 21, 2026): the body sent to the card service carries the comp
// name, time left, top 3, the caller's place and past winners; the
// no-competition body; Refresh keeping the original caller's place;
// the Link RSN button for an unlinked caller; the plain fallback
// when the card service does not answer; no mentions on any path.
// Run with: node test/comp-card-tests.js
// Stubs only: no Discord, no network, no data/ reads or writes.
const assert = require('node:assert');

const hub = require('../src/competitions/comp-hub');
const { cardDownEmbed, CARD_DOWN } = require('../src/cards/showoff');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const iso = (ms) => new Date(ms).toISOString();

const COMP = { id: 77, title: 'Skill of the Week: Mining', metric: 'mining', startsAt: iso(NOW - 5 * DAY), endsAt: iso(NOW + 2 * DAY + 4 * HOUR) };
const FULL = {
  participations: [
    { player: { displayName: 'Pick Axe' }, progress: { gained: 980000 } },
    { player: { displayName: 'Rock Lord' }, progress: { gained: 1250000 } },
    { player: { displayName: 'Sam_Iron' }, progress: { gained: 12345 } },
  ],
};

function fakeInteraction(extra) {
  const log = [];
  return {
    log,
    user: { id: '111' },
    deferReply: async (o) => { log.push(['deferReply', o]); },
    deferUpdate: async () => { log.push(['deferUpdate']); },
    editReply: async (p) => { log.push(['editReply', p]); },
    ...extra,
  };
}

// fetchCard stub that records every (path, body) it is sent.
function deps(capture, over = {}) {
  return {
    getGroupCompetitions: async () => [COMP],
    getCompetition: async () => FULL,
    loadChampions: () => [{ title: 'Boss of the Week: Zulrah', endsAt: iso(NOW - DAY), winners: [{ rsn: 'Zul Champ' }] }],
    loadLinks: () => ({ 111: { rsns: ['Sam Iron'], active: 'Sam Iron' } }),
    fetchCard: async (p, body) => { capture.push([p, body]); return Buffer.from([0x89, 0x50]); },
    now: NOW,
    cacheMs: 0,
    ...over,
  };
}

test('card body: name, time left, top 3, caller place, past winners', async () => {
  hub._resetCache();
  const sent = [];
  const ix = fakeInteraction();
  await hub.handleCompCommand(ix, deps(sent));
  assert.strictEqual(sent.length, 1);
  const [p, body] = sent[0];
  assert.strictEqual(p, '/comp');
  assert.strictEqual(body.status, 'running');
  assert.strictEqual(body.title, 'Skill of the Week: Mining');
  assert.strictEqual(body.timeLeft, 'Ends in 2 days 4 hours');
  assert.deepStrictEqual(body.top3, [
    { place: 1, rsn: 'Rock Lord', gained: '+1,250,000' },
    { place: 2, rsn: 'Pick Axe', gained: '+980,000' },
    { place: 3, rsn: 'Sam_Iron', gained: '+12,345' },
  ]);
  assert.strictEqual(body.callerLine, 'You: Sam_Iron, 3rd of 3 with +12,345.');
  assert.deepStrictEqual(body.pastWinners, [{ title: 'Boss of the Week: Zulrah', winner: 'Zul Champ' }]);
  const payload = ix.log[1][1];
  assert.strictEqual(payload.files[0].name, 'comp.png');
  assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
});

test('no-competition body: status none, plain line, past winners kept', async () => {
  hub._resetCache();
  const sent = [];
  const ix = fakeInteraction();
  await hub.handleCompCommand(ix, deps(sent, {
    getGroupCompetitions: async () => [{ id: 9, title: 'Later', startsAt: iso(NOW + DAY), endsAt: iso(NOW + 8 * DAY) }],
  }));
  const [, body] = sent[0];
  assert.strictEqual(body.status, 'none');
  assert.strictEqual(body.statusLine, 'No comp is running right now.');
  assert.strictEqual(body.pastWinners.length, 1);
  assert.strictEqual(ix.log[1][1].files[0].name, 'comp.png', 'the no-comp state posts a card too');
});

test('refresh keeps the original caller in the body', async () => {
  hub._resetCache();
  const sent = [];
  const ix = fakeInteraction({ customId: hub.refreshId('111'), user: { id: '222' } });
  await hub.handleCompHubButton(ix, deps(sent));
  const [, body] = sent[0];
  assert.strictEqual(body.callerLine, 'You: Sam_Iron, 3rd of 3 with +12,345.');
  const c = ix.log[1][1].components[0].toJSON();
  const row = c.components.find((x) => x.type === 1);
  assert.strictEqual(row.components[0].custom_id, 'comphub:refresh:111');
});

test('unlinked caller: the card carries a Link RSN button', async () => {
  hub._resetCache();
  const sent = [];
  const ix = fakeInteraction({ user: { id: '999' } });
  await hub.handleCompCommand(ix, deps(sent));
  const [, body] = sent[0];
  assert.strictEqual(body.callerLine, 'Link your RSN to see your own place here.');
  const c = ix.log[1][1].components[0].toJSON();
  const ids = c.components.filter((x) => x.type === 1).flatMap((r) => r.components.map((b) => b.custom_id));
  assert.ok(ids.includes('team:rsn'), 'Link RSN button present');
  assert.ok(ids.includes('comphub:refresh:999'), 'Refresh kept');
});

test('card service down: card-style text fallback with the headline lines, Refresh kept, no picture', async () => {
  hub._resetCache();
  const ix = fakeInteraction();
  await hub.handleCompCommand(ix, deps([], { fetchCard: async () => null, cardDownEmbed }));
  const payload = ix.log[1][1];
  assert.ok(!payload.files || !payload.files.length, 'no picture');
  assert.deepStrictEqual(payload.attachments, [], 'a stale picture is cleared');
  assert.deepStrictEqual(payload.embeds, [], 'no embed in the new style');
  assert.ok(!payload.content, 'no content field beside the flag');
  assert.strictEqual(payload.flags, 32768);
  const c = payload.components[0].toJSON();
  assert.strictEqual(c.accent_color, 0xA31621);
  const texts = c.components.filter((x) => x.type === 10).map((x) => x.content);
  const all = texts.join('\n');
  assert.ok(all.includes('## Skill of the Week: Mining'));
  assert.ok(all.includes('Ends in 2 days 4 hours'));
  assert.ok(all.includes('1. Rock Lord  +1,250,000'));
  assert.ok(all.includes('You: Sam_Iron, 3rd of 3 with +12,345.'));
  assert.ok(all.includes('Boss of the Week: Zulrah: won by Zul Champ'));
  assert.ok(texts.some((t) => t === '-# The card service is down right now, so this is the plain version.'), 'the card-down footer line stands as the foot line');
  const row = c.components.find((x) => x.type === 1);
  assert.strictEqual(row.components[0].custom_id, 'comphub:refresh:111');
  assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
});

test('nothing to show: the shared card-down line still answers', async () => {
  const down = cardDownEmbed({ title: 'X', lines: [] });
  assert.strictEqual(down, CARD_DOWN);
  const payload = await hub.compCardPayload(
    { status: 'none', title: 'Competitions', timeLeft: null, statusLine: null, top3: [], boardLine: null, callerLine: null, callerLinked: false, pastWinners: [], pastWinnersLine: null },
    '111',
    { fetchCard: async () => null, cardDownEmbed },
  );
  assert.ok(!payload.content, 'no content field beside the flag');
  assert.strictEqual(payload.flags, 32768);
  const texts = payload.components[0].toJSON().components.filter((x) => x.type === 10).map((x) => x.content);
  assert.ok(texts.includes(CARD_DOWN.content), 'the shared card-down line stands as container text');
  assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
