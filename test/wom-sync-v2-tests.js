// Tests for the WOM Sync panel's new card style (Dec 24, 2026,
// Surface 6 of the card-style run): the panel post stands as a
// Components V2 container, the card-service-down fallback carries
// the panel's exact words as container text, and a pre-style post
// is replaced once at the first refresh, never edited into the
// style. The Done buttons are payload-pinned only: a tap on a real
// case writes data, so no live tap is ever made on one.
// Run with: node test/wom-sync-v2-tests.js
// Stubs only: fake threads and messages, the card fetch switched
// up/down, no Discord, no writes to the real data/.
const assert = require('node:assert');
const { MessageFlags } = require('discord.js');
const config = require('../src/config');

// The card fetch is a switch: a PNG when "the service answers",
// null when it is down (the panel then carries its words as text).
let cardUp = true;
require('../src/cards/showoff').fetchCard = async () => (cardUp ? Buffer.from([137, 80, 78, 71]) : null);

const womSync = require('../src/wom-sync/wom-sync-alerts');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

const CASES = [
  { key: 'remove:u1:Wolf', kind: 'remove', name: 'Wolf', rsns: ['Wolf'], line: 'Wolf (Wolf). Remove from the group by hand.', text: 't1' },
  { key: 'missing:u2', kind: 'missing', name: 'Alex', rsns: ['AlexRS'], line: 'Alex: add AlexRS to the group.', text: 't2' },
  { key: 'rename:u3', kind: 'rename', name: 'Blair', rsns: ['BlairOld'], line: 'Blair: link says BlairOld, group says BlairNew. Update the link to match.', text: 't3' },
  { key: 'unknown:Casey', kind: 'unknown', name: 'Casey', rsns: [], line: 'Casey. No member is linked to these; some may be renames.', text: 't4' },
  { key: 'applicant:u5', kind: 'applicant', name: 'DevonRS', rsns: [], userId: 'u5', line: '<@u5> applied as Devon. Not found on Wise Old Man: DevonRS. Check the spelling with them.', text: 't5' },
  { key: 'applicant:u6', kind: 'applicant', name: 'EmersonRS', rsns: [], userId: 'u6', line: '<@u6> applied as Emerson. Not found on Wise Old Man: EmersonRS. Check the spelling with them.', text: 't6' },
];

function containerOf(payload) {
  assert.strictEqual(payload.flags, MessageFlags.IsComponentsV2, 'the post carries the new-style flag');
  assert.strictEqual(payload.embeds, undefined, 'no embeds ride on a new-style post');
  assert.strictEqual(payload.components.length, 1, 'one container');
  const c = payload.components[0].toJSON();
  assert.strictEqual(c.accent_color, 0xA31621, 'the frame is house red');
  return c;
}

function rowButtons(containerJson) {
  return containerJson.components
    .filter((part) => part.type === 1)
    .flatMap((row) => row.components.map((b) => ({
      id: b.custom_id, label: b.label, style: b.style,
      disabled: !!b.disabled, emoji: b.emoji ? b.emoji.name : null,
    })));
}

function expectedButtons(cases, page) {
  return womSync.buildPanelPayload(cases, page).components
    .flatMap((row) => row.toJSON().components.map((b) => ({
      id: b.custom_id, label: b.label, style: b.style,
      disabled: !!b.disabled, emoji: b.emoji ? b.emoji.name : null,
    })));
}

test('card payload: picture in the gallery slot, divider, the same buttons buildPanelPayload makes', () => {
  const files = [{ name: 'wom-sync.png' }];
  const payload = womSync.buildPayload(files, womSync.buildPanelPayload(CASES, 0));
  assert.strictEqual(payload.files, files, 'the card picture rides as the file');
  const c = containerOf(payload);
  assert.strictEqual(c.components[0].type, 12, 'first part is the media gallery');
  assert.strictEqual(c.components[0].items[0].media.url, 'attachment://wom-sync.png');
  assert.strictEqual(c.components[1].type, 14, 'a divider under the picture');
  assert.deepStrictEqual(rowButtons(c), expectedButtons(CASES, 0), 'every button stands, in order');
});

test('card payload: page one carries five named Done buttons, paging, and Clear All on the same ids', () => {
  const payload = womSync.buildPayload([{ name: 'wom-sync.png' }], womSync.buildPanelPayload(CASES, 0));
  const buttons = rowButtons(containerOf(payload));
  const done = buttons.filter((b) => b.id.startsWith('womsync:done:'));
  assert.strictEqual(done.length, 5, 'one Done button per case on the page');
  assert.deepStrictEqual(done.map((b) => b.label), ['Wolf', 'Alex', 'Blair', 'Casey', 'DevonRS'], 'the Done buttons carry the case names');
  assert.ok(done.every((b) => b.style === 3 && b.emoji === '✅'), 'Done buttons stay green with a check');
  assert.deepStrictEqual(done.map((b) => b.id), CASES.slice(0, 5).map((c) => `womsync:done:${womSync.caseId(c.key)}`), 'the Done ids are unchanged');
  const nav = buttons.filter((b) => !b.id.startsWith('womsync:done:'));
  assert.deepStrictEqual(nav.map((b) => [b.id, b.label, b.disabled]), [
    ['womsync:prev', 'Prev', true],
    ['womsync:next', 'Next', false],
    ['womsync:clearall', 'Clear All', false],
  ], 'Prev disabled at the first page, Next live, Clear All stands');
});

test('card payload: page two carries the last case and flips the paging edges', () => {
  const payload = womSync.buildPayload([{ name: 'wom-sync.png' }], womSync.buildPanelPayload(CASES, 1));
  const buttons = rowButtons(containerOf(payload));
  assert.deepStrictEqual(buttons.map((b) => [b.id, b.label, b.disabled]), [
    [`womsync:done:${womSync.caseId('applicant:u6')}`, 'EmersonRS', false],
    ['womsync:prev', 'Prev', false],
    ['womsync:next', 'Next', true],
    ['womsync:clearall', 'Clear All', false],
  ]);
});

test('buttonNameOf: the name field wins, then the first RSN, then the case number', () => {
  assert.strictEqual(womSync.buttonNameOf({ name: 'Wolf', rsns: ['WolfRS'] }, 3), 'Wolf');
  assert.strictEqual(womSync.buttonNameOf({ rsns: ['FirstRS', 'SecondRS'] }, 3), 'FirstRS', 'a stored case predating the name field falls back to its first RSN');
  assert.strictEqual(womSync.buttonNameOf({ name: '  ', rsns: [] }, 3), '3', 'a case with neither falls back to its number');
  assert.strictEqual(womSync.buttonNameOf({}, 7), '7');
});

test('text fallback: the panel words stand as container text, word for word, footer and page note included', () => {
  const built = womSync.buildPanelPayload(CASES, 0);
  const payload = womSync.buildPayload(null, built);
  assert.deepStrictEqual(payload.files, [], 'no file rides when the card service is down');
  const c = containerOf(payload);
  assert.strictEqual(c.components[0].type, 10, 'first part is a text display, no gallery');
  const embed = built.embeds[0];
  const expected = [`## ${embed.title}`, embed.description, embed.footer.text].join('\n\n');
  assert.strictEqual(c.components[0].content, expected, 'title, description and footer carried word for word');
  assert.ok(expected.includes('Page 1 of 2 (6 total).'), 'the page note rides the footer');
  for (const heading of ['Left, still in the group', 'Missing from the group', 'Looks renamed', 'In the group, not a member', 'Applied, name not on Wise Old Man']) {
    assert.ok(expected.includes(`**${heading}**`), `heading stands: ${heading}`);
  }
  for (const caze of CASES.slice(0, 5)) assert.ok(expected.includes(caze.line), `row stands: ${caze.line}`);
  assert.deepStrictEqual(rowButtons(c), expectedButtons(CASES, 0), 'the same buttons stand under the text');
});

test('empty panel: no buttons and no divider in either form, the all-clear words as text', () => {
  const built = womSync.buildPanelPayload([], 0);
  assert.deepStrictEqual(built.components, [], 'an empty panel builds no button rows, as today');
  const cardForm = containerOf(womSync.buildPayload([{ name: 'wom-sync.png' }], built));
  assert.strictEqual(cardForm.components.length, 1, 'the card form is the picture alone');
  const textForm = containerOf(womSync.buildPayload(null, built));
  assert.strictEqual(textForm.components.length, 1, 'the text form is the words alone');
  assert.ok(textForm.components[0].content.includes('Nothing open. Discord and the Wise Old Man group match.'), 'the all-clear line stands');
});

// ---- updatePanel against a fake thread -------------------------------------

function fakeMessage({ id, v2 = true, pinned = false } = {}) {
  return {
    id,
    pinned,
    flags: { has: (f) => v2 && f === MessageFlags.IsComponentsV2 },
    deleted: false,
    edits: [],
    async delete() { this.deleted = true; },
    async edit(payload) { this.edits.push(payload); return this; },
    async pin() { this.pinCalled = true; },
  };
}

function fakePanel({ stored = null } = {}) {
  const sent = [];
  const byId = new Map();
  if (stored) byId.set(stored.id, stored);
  const channel = {
    id: 'ws-t1',
    parentId: config.womSync.panelChannelId,
    archived: false,
    isThread: () => true,
    send: async (payload) => {
      const msg = fakeMessage({ id: `ws-new-${sent.length + 1}`, v2: true });
      msg.payload = payload;
      sent.push(msg);
      byId.set(msg.id, msg);
      return msg;
    },
    messages: {
      fetch: async (id) => {
        if (byId.has(id)) return byId.get(id);
        const err = new Error('Unknown Message'); err.code = 10008; throw err;
      },
    },
  };
  const client = {
    user: { id: 'bot-1' },
    guilds: { cache: new Map() },
    channels: { fetch: async () => channel },
  };
  const state = {
    threadId: 'ws-t1', messageId: stored ? 'ws-old' : null, sig: null,
    pings: {}, sent: {}, cases: [], page: 0, cleanedOld: true, ccDropped: true,
  };
  for (const c of CASES) state.sent[c.key] = 1; // every case already pinged for
  return { channel, client, state, sent };
}

test('updatePanel: a pre-style post is deleted once, the new post takes its place and its pin, the record repoints', async () => {
  cardUp = true;
  const stored = fakeMessage({ id: 'ws-old', v2: false, pinned: true });
  const { client, state, sent } = fakePanel({ stored });
  const action = await womSync.updatePanel(client, state, CASES);
  assert.strictEqual(action, 'posted');
  assert.strictEqual(stored.deleted, true, 'the old post is deleted');
  assert.strictEqual(stored.edits.length, 0, 'the old post is never edited into the style');
  // The header set (Dec 26, 2026): the header posts from the
  // shipped art in the same pass, above the panel.
  assert.strictEqual(sent.length, 2, 'the header and exactly one new panel post');
  assert.strictEqual(sent[0].payload.files[0].name, womSync.HEADER_ART_NAME, 'the first post is the header');
  assert.strictEqual(state.headerPostId, sent[0].id, 'the record tracks the header post');
  assert.strictEqual(sent[0].pinCalled, true, 'the header is pinned');
  assert.strictEqual(state.messageId, sent[1].id, 'the panel record points at the new post');
  assert.strictEqual(sent[1].pinCalled, true, 'the pin carries to the new post');
  const c = containerOf(sent[1].payload);
  assert.strictEqual(c.components[0].items[0].media.url, 'attachment://wom-sync.png', 'the new post carries the card picture');
  assert.deepStrictEqual(rowButtons(c), expectedButtons(CASES, 0), 'the new post carries every button');
});

test('updatePanel: a pre-style post with no pin posts the replacement unpinned', async () => {
  const stored = fakeMessage({ id: 'ws-old', v2: false, pinned: false });
  const { client, state, sent } = fakePanel({ stored });
  await womSync.updatePanel(client, state, CASES);
  assert.strictEqual(sent.length, 2, 'the header and the replacement land');
  assert.ok(!sent[1].pinCalled, 'no pin is invented for the panel');
  assert.strictEqual(sent[0].pinCalled, true, 'the header itself is pinned');
});

test('updatePanel: a converted post edits in place on change and stays silent when nothing changed', async () => {
  cardUp = true;
  const { client, state, sent } = fakePanel({});
  const first = await womSync.updatePanel(client, state, CASES);
  assert.strictEqual(first, 'posted', 'the first pass posts the panel');
  const posted = sent[1]; // sent[0] is the header, posted in the same pass
  const second = await womSync.updatePanel(client, state, CASES);
  assert.strictEqual(second, 'silent', 'an unchanged panel does not re-render');
  assert.strictEqual(posted.edits.length, 0, 'no edit when nothing changed');
  assert.strictEqual(sent.length, 2, 'no second panel post');
  const fewer = CASES.slice(0, 2);
  const third = await womSync.updatePanel(client, state, fewer);
  assert.strictEqual(third, 'edited', 'a changed list edits the standing post');
  assert.strictEqual(posted.edits.length, 1, 'the edit lands on the same post');
  assert.strictEqual(sent.length, 2, 'still the header and one panel post');
  containerOf(posted.edits[0]);
});

test('updatePanel: the card-service-down pass posts the words as text, never an embed', async () => {
  cardUp = false;
  try {
    const { client, state, sent } = fakePanel({});
    await womSync.updatePanel(client, state, CASES);
    assert.strictEqual(sent.length, 2, 'the header and the text panel land');
    const c = containerOf(sent[1].payload);
    assert.strictEqual(c.components[0].type, 10, 'the words stand as text');
    assert.ok(c.components[0].content.includes('Wolf (Wolf). Remove from the group by hand.'), 'the case rows stand');
  } finally {
    cardUp = true;
  }
});

(async () => {
  for (const run of queue) await run();
  console.log(`\nwom-sync-v2: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
