// Tests for the /comp reply in Discord's new card style
// (src/competitions/comp-hub.js, Surface 13): both payload forms
// (drawn card in the frame's gallery; the surface's exact words as
// container text when the card service is down), no embeds and no
// content field beside the flag on any path, the buttons inside the
// frame on their standing ids, and Refresh editing in place.
// Run with: node test/comp-hub-v2-tests.js
// Stubs only: no Discord, no network, no data/ reads or writes.
const assert = require('node:assert');

const hub = require('../src/competitions/comp-hub');
const { cardDownEmbed } = require('../src/cards/showoff');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const RUNNING = {
  status: 'running', title: 'Skill of the Week: Mining', timeLeft: 'Ends in 2 days 4 hours',
  statusLine: null,
  top3: [{ place: 1, rsn: 'Rock Lord', gained: '+1,250,000' }, { place: 2, rsn: 'Pick Axe', gained: '+980,000' }],
  boardLine: null, callerLine: 'You: Sam_Iron, 3rd of 3 with +12,345.', callerLinked: true,
  pastWinners: [{ title: 'Boss of the Week: Zulrah', winner: 'Zul Champ' }], pastWinnersLine: null,
};
const NONE = {
  status: 'none', title: 'Competitions', timeLeft: null, statusLine: 'No comp is running right now.',
  top3: [], boardLine: null, callerLine: null, callerLinked: false,
  pastWinners: [], pastWinnersLine: 'No past winners on record yet.',
};

const containerOf = (p) => p.components[0].toJSON();
const textsOf = (p) => containerOf(p).components.filter((x) => x.type === 10).map((x) => x.content);
const rowsOf = (p) => containerOf(p).components.filter((x) => x.type === 1);
const buttonIds = (p) => rowsOf(p).flatMap((r) => r.components.map((b) => b.custom_id));

function assertCardShape(p) {
  assert.strictEqual(p.flags, 32768, 'Components V2 flag');
  assert.deepStrictEqual(p.embeds, [], 'no embeds (the empty field also clears old embeds on an edit)');
  assert.ok(!p.content, 'no content field beside the flag');
  const c = containerOf(p);
  assert.strictEqual(c.type, 17);
  assert.strictEqual(c.accent_color, 0xA31621, 'house red frame');
  assert.deepStrictEqual(p.allowedMentions, { parse: [] });
}

test('buildCardPayload: text form carries every word, Refresh inside the frame', () => {
  const p = hub.buildCardPayload(RUNNING, '111');
  assertCardShape(p);
  const all = textsOf(p).join('\n');
  assert.ok(all.startsWith('## Skill of the Week: Mining'));
  assert.ok(all.includes('Ends in 2 days 4 hours'));
  assert.ok(all.includes('1. Rock Lord  +1,250,000'));
  assert.ok(all.includes('2. Pick Axe  +980,000'));
  assert.ok(all.includes('You: Sam_Iron, 3rd of 3 with +12,345.'));
  assert.ok(all.includes('Past winners'));
  assert.ok(all.includes('Boss of the Week: Zulrah: won by Zul Champ'));
  assert.deepStrictEqual(buttonIds(p), ['comphub:refresh:111']);
  assert.ok(containerOf(p).components.some((x) => x.type === 14), 'a divider stands over the buttons');
  assert.deepStrictEqual(p.files, []);
});

test('buildCardPayload: no-comp form carries the status line and the empty past line', () => {
  const p = hub.buildCardPayload(NONE, '111');
  assertCardShape(p);
  const all = textsOf(p).join('\n');
  assert.ok(all.includes('## Competitions'));
  assert.ok(all.includes('No comp is running right now.'));
  assert.ok(all.includes('No past winners on record yet.'));
});

test('compCardPayload, card up: the drawn card stands in the gallery, buttons inside the frame', async () => {
  const p = await hub.compCardPayload(RUNNING, '111', { fetchCard: async () => Buffer.from([0x89, 0x50]), cardDownEmbed });
  assertCardShape(p);
  assert.strictEqual(p.files[0].name, 'comp.png');
  const gallery = containerOf(p).components.find((x) => x.type === 12);
  assert.ok(gallery, 'a media gallery stands in the frame');
  assert.strictEqual(gallery.items[0].media.url, 'attachment://comp.png');
  assert.deepStrictEqual(buttonIds(p), ['comphub:refresh:111']);
});

test('compCardPayload, card up, unlinked caller: Link RSN row stands under Refresh', async () => {
  const data = { ...RUNNING, callerLinked: false, callerLine: 'Link your RSN to see your own place here.' };
  const p = await hub.compCardPayload(data, '999', { fetchCard: async () => Buffer.from([0x89, 0x50]), cardDownEmbed });
  assertCardShape(p);
  assert.deepStrictEqual(buttonIds(p), ['comphub:refresh:999', 'team:rsn']);
});

test('compCardPayload, card down: exact words as text, the footer line at the foot, no embed', async () => {
  const p = await hub.compCardPayload(RUNNING, '111', { fetchCard: async () => null, cardDownEmbed });
  assertCardShape(p);
  assert.deepStrictEqual(p.files, []);
  assert.deepStrictEqual(p.attachments, []);
  const texts = textsOf(p);
  const all = texts.join('\n');
  assert.ok(all.includes('## Skill of the Week: Mining'));
  assert.ok(all.includes('Ends in 2 days 4 hours'));
  assert.ok(all.includes('Boss of the Week: Zulrah: won by Zul Champ'));
  assert.strictEqual(texts[texts.length - 1], '-# The card service is down right now, so this is the plain version.');
  assert.deepStrictEqual(buttonIds(p), ['comphub:refresh:111']);
});

test('refresh on a converted reply edits in place; on a pre-style reply the same edit carries the style', async () => {
  for (const v2 of [true, false]) {
    const log = [];
    const ix = {
      customId: 'comphub:refresh:111',
      user: { id: '222' },
      message: { flags: { has: () => v2 } },
      deferUpdate: async () => { log.push(['deferUpdate']); },
      editReply: async (p) => { log.push(['editReply', p]); },
    };
    hub._resetCache();
    await hub.handleCompHubButton(ix, {
      getGroupCompetitions: async () => [{ id: 77, title: 'Skill of the Week: Mining', startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + 3600000).toISOString() }],
      getCompetition: async () => ({ participations: [] }),
      loadChampions: () => [],
      loadLinks: () => ({}),
      fetchCard: async () => Buffer.from([0x89, 0x50]),
      cardDownEmbed,
      cacheMs: 0,
    });
    assert.deepStrictEqual(log.map((l) => l[0]), ['deferUpdate', 'editReply'], `v2=${v2}: one in-place edit, no delete, no repost`);
    assertCardShape(log[1][1]);
  }
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
