// Tests for the Reminders and Gone Quiet cards' new card style
// (Dec 24, 2026, Surface 4 of the card-style run): each card post
// stands as a Components V2 container, a pre-style post is replaced
// once at the first refresh, never edited into the style, and the
// thread-move take-down never clears a live Gone Quiet card's id.
// Run with: node test/reminders-v2-tests.js
// Stubs only: fake threads and messages, the card fetch switched
// up/down, no Discord, no writes to data/.
const assert = require('node:assert');
const { MessageFlags } = require('discord.js');

// The card fetch is a switch: a PNG when "the service answers",
// null when it is down (the card then carries its words as text).
let cardUp = true;
require('../src/cards/showoff').fetchCard = async () => (cardUp ? Buffer.from([137, 80, 78, 71]) : null);

const panel = require('../src/reminders/reminder-panel');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

const NOW = 1798000000000;
const ROWS = {
  notApplied: [
    { userId: '111', name: 'Alex', rsn: null, rsns: null, since: NOW - 3 * 86400000, stage: 3 },
    { userId: '222', name: 'Blair', rsn: null, rsns: null, since: NOW - 1 * 86400000, stage: 1 },
  ],
  guests: [
    { userId: '333', name: 'Casey [CaseyRS]', rsn: 'CaseyRS', rsns: 'CaseyRS', since: NOW - 14 * 86400000, stage: 14 },
  ],
  goneQuiet: [],
};
const GQ_ROWS = {
  notApplied: [], guests: [],
  goneQuiet: [
    { userId: '444', name: 'Devon', rsn: 'DevRS', rsns: 'DevRS', standing: 'Member', days: 45, mark: 30, lastActive: '2026-11-09', spell: 'l:2026-11-09' },
  ],
};
const EMPTY = { notApplied: [], guests: [], goneQuiet: [] };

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
    .flatMap((row) => row.components.map((b) => [b.custom_id, b.label, b.style]));
}

function expectedButtons(rows, page, view) {
  return panel.buildPanelRows(rows, page, view)
    .flatMap((row) => row.toJSON().components.map((b) => [b.custom_id, b.label, b.style]));
}

test('reminders card payload: picture in the gallery slot, divider, the same named buttons buildPanelRows makes', () => {
  const files = [{ name: 'reminders.png' }];
  const payload = panel.buildPayload('reminders', files, panel.buildPanelRows(ROWS, 0, 'reminders'), panel.buildEmbed(ROWS, {}, 0));
  assert.strictEqual(payload.files, files, 'the card picture rides as the file');
  const c = containerOf(payload);
  assert.strictEqual(c.components[0].type, 12, 'first part is the media gallery');
  assert.strictEqual(c.components[0].items[0].media.url, 'attachment://reminders.png');
  assert.strictEqual(c.components[1].type, 14, 'a divider under the picture');
  assert.deepStrictEqual(rowButtons(c), expectedButtons(ROWS, 0, 'reminders'), 'every button stands, in order');
  const labels = rowButtons(c).map((b) => b[1]);
  assert.deepStrictEqual(labels, ['Alex', 'Blair', 'Casey', 'Start Modmail — Alex', 'Start Modmail — Blair', 'Start Modmail — Casey', 'Extend Guest — Casey'],
    'the named contact row stands first, the named Start Modmail row under it in the same person order, then the guest\'s Extend Guest (Dec 30, 2026)');
  const ids = rowButtons(c).map((b) => b[0]);
  assert.deepStrictEqual(ids, [
    'remind:contact:na:111', 'remind:contact:na:222', 'remind:contact:guest:333',
    'remind:modmail:na:111', 'remind:modmail:na:222', 'remind:modmail:guest:333',
    'remind:extend:guest:333',
  ], 'the contact ids are unchanged; each person gains their modmail id in the same position, and the guest gains the extend id');
});

test('gone quiet card payload: its own picture name, its own named button', () => {
  const payload = panel.buildPayload('gq', [{ name: 'gone-quiet.png' }], panel.buildPanelRows(GQ_ROWS, 0, 'gq'), panel.buildGoneQuietEmbed(GQ_ROWS, {}, 0));
  const c = containerOf(payload);
  assert.strictEqual(c.components[0].items[0].media.url, 'attachment://gone-quiet.png');
  assert.deepStrictEqual(rowButtons(c), [
    ['remind:contact:gq:444', 'Devon', 2],
    ['remind:modmail:gq:444', 'Start Modmail — Devon', 2],
  ], 'the quiet button stands with its name, its named Start Modmail under it');
});

test('reminders text fallback: every word of the embed stands as container text', () => {
  const payload = panel.buildPayload('reminders', null, panel.buildPanelRows(ROWS, 0, 'reminders'), panel.buildEmbed(ROWS, {}, 0));
  assert.deepStrictEqual(payload.files, [], 'the fallback drops the picture');
  const c = containerOf(payload);
  const text = c.components[0];
  assert.strictEqual(text.type, 10, 'first part is a text display');
  const embed = panel.buildEmbed(ROWS, {}, 0).toJSON();
  assert.strictEqual(text.content, `## ${embed.title}\n\n${embed.description}`, 'the words are the embed words, unchanged');
  assert.ok(text.content.includes('Not Applied, Day 3 Check-In'), 'the reason leads the row, in plain words');
  assert.ok(text.content.includes('Guest Day 14 Check-In'), 'the guest row stands');
  assert.deepStrictEqual(rowButtons(c), expectedButtons(ROWS, 0, 'reminders'), 'the buttons still stand');
});

test('gone quiet text fallback: the quiet words stand as container text', () => {
  const payload = panel.buildPayload('gq', null, panel.buildPanelRows(GQ_ROWS, 0, 'gq'), panel.buildGoneQuietEmbed(GQ_ROWS, {}, 0));
  const c = containerOf(payload);
  const embed = panel.buildGoneQuietEmbed(GQ_ROWS, {}, 0).toJSON();
  assert.strictEqual(c.components[0].content, `## ${embed.title}\n\n${embed.description}`);
  assert.ok(c.components[0].content.includes('Quiet 45 Days'), 'the quiet row stands');
});

test('empty cards: the all-caught-up words stand, no buttons, no divider, in both forms', () => {
  for (const [view, embed] of [['reminders', panel.buildEmbed(EMPTY, {}, 0)], ['gq', panel.buildGoneQuietEmbed(EMPTY, {}, 0)]]) {
    const textPayload = panel.buildPayload(view, null, panel.buildPanelRows(EMPTY, 0, view), embed);
    const c = containerOf(textPayload);
    assert.strictEqual(c.components.length, 1, `${view}: only the text part stands`);
    assert.ok(c.components[0].content.includes('All Caught Up.'), `${view}: the empty words stand`);
    const cardPayload = panel.buildPayload(view, [{ name: 'x.png' }], panel.buildPanelRows(EMPTY, 0, view), embed);
    const cc = containerOf(cardPayload);
    assert.strictEqual(cc.components.length, 1, `${view}: only the gallery stands when the list is empty`);
  }
  assert.ok(panel.buildEmbed(EMPTY, {}, 0).toJSON().description.includes('Nobody Is Waiting On A Check-In.'));
  assert.ok(panel.buildGoneQuietEmbed(EMPTY, {}, 0).toJSON().description.includes('Nobody Is On The Quiet List.'));
});

test('paging: six rows on the reminders card put Prev and Next on the nav row, disabled at the edges', () => {
  const rows = {
    notApplied: Array.from({ length: 6 }, (_, i) => ({ userId: `60${i}`, name: `P${i}`, rsn: null, rsns: null, since: NOW - 86400000, stage: 1 })),
    guests: [], goneQuiet: [],
  };
  const c = containerOf(panel.buildPayload('reminders', null, panel.buildPanelRows(rows, 0, 'reminders'), panel.buildEmbed(rows, {}, 0)));
  const nav = c.components.filter((p) => p.type === 1).pop();
  assert.strictEqual(nav.components[0].custom_id, 'remind:page:reminders:prev');
  assert.strictEqual(nav.components[0].disabled, true, 'Prev is disabled on page 1');
  assert.strictEqual(nav.components[1].custom_id, 'remind:page:reminders:next');
  assert.strictEqual(nav.components[1].disabled, false, 'Next is live on page 1');
});

// ---- One-time conversion ----------------------------------------------

function fakeThread(log) {
  const msgs = new Map();
  let seq = 0;
  return {
    msgs,
    messages: {
      fetch: async (mid) => {
        if (msgs.has(mid)) return msgs.get(mid);
        throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      },
    },
    send: async (payload) => {
      // Ids only ever grow (Discord's shape): a size-based id is
      // reused once a post is deleted, and the header + card pair
      // would collide on it.
      const mid = `NEW-${++seq}`;
      const m = {
        id: mid,
        pinned: false,
        flags: { has: (f) => f === MessageFlags.IsComponentsV2 },
        pin: async () => { log.pins.push(mid); m.pinned = true; },
        edit: async (p) => { log.edits.push([mid, p]); return m; },
        delete: async () => { log.deleted.push(mid); msgs.delete(mid); },
      };
      msgs.set(mid, m);
      log.sent.push([mid, payload]);
      return m;
    },
  };
}

function classicPost(id, log, pinned) {
  return {
    id, pinned,
    flags: { has: () => false },
    pin: async () => {},
    edit: async () => { throw new Error('a pre-style post cannot take the style by edit'); },
    delete: async () => { log.deleted.push(id); },
  };
}

test('conversion: a pinned pre-style reminders post is deleted once, replaced, re-pinned, then left standing', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const thread = fakeThread(log);
  const old = classicPost('OLD-R', log, true);
  thread.msgs.set('OLD-R', old);
  old.delete = async () => { log.deleted.push('OLD-R'); thread.msgs.delete('OLD-R'); };
  const state = { messageId: 'OLD-R', sig: 'old', page: 0 };
  cardUp = true;
  const sig = await panel.updatePanel(thread, state, ROWS, {});
  assert.deepStrictEqual(log.deleted, ['OLD-R'], 'the pre-style post is deleted');
  // The header set (Dec 26, 2026): the header posts from the
  // shipped art in the same pass, above the card.
  assert.strictEqual(log.sent.length, 2, 'the header and one new card land');
  assert.strictEqual(log.sent[0][1].files[0].name, panel.HEADER_ART.reminders.name, 'the first post is the header');
  assert.strictEqual(log.sent[1][1].flags, MessageFlags.IsComponentsV2, 'the new post stands in the new style');
  assert.deepStrictEqual(log.pins, [log.sent[0][0], log.sent[1][0]], 'the header pins and the pin carries to the new post');
  assert.strictEqual(state.messageId, log.sent[1][0], 'the panel record points at the new post');
  assert.strictEqual(state.headerPostId, log.sent[0][0], 'the record tracks the header post');
  state.sig = sig;
  await panel.updatePanel(thread, state, ROWS, {});
  assert.strictEqual(log.sent.length, 2, 'the converted post is not replaced again');
  assert.strictEqual(log.edits.length, 0, 'an unchanged card is not edited (the sig guard holds)');
  const changed = { ...ROWS, guests: [] };
  await panel.updatePanel(thread, state, changed, {});
  assert.strictEqual(log.edits.length, 1, 'a changed card edits the converted post in place');
  assert.strictEqual(log.edits[0][1].flags, MessageFlags.IsComponentsV2, 'the edit stays in the new style');
});

test('conversion: the gone quiet post is replaced the same way, with no pin gained', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const thread = fakeThread(log);
  const old = classicPost('OLD-G', log, false);
  thread.msgs.set('OLD-G', old);
  old.delete = async () => { log.deleted.push('OLD-G'); thread.msgs.delete('OLD-G'); };
  const state = { messageIdGq: 'OLD-G', sigGq: 'old', pageGq: 0 };
  cardUp = true;
  await panel.updateGoneQuietPanel(thread, state, GQ_ROWS, {});
  assert.deepStrictEqual(log.deleted, ['OLD-G']);
  assert.strictEqual(log.sent.length, 2, 'the header and the new card land');
  assert.strictEqual(log.sent[0][1].files[0].name, panel.HEADER_ART.gq.name, 'the first post is the header');
  assert.strictEqual(log.sent[1][1].flags, MessageFlags.IsComponentsV2);
  assert.deepStrictEqual(log.pins, [log.sent[0][0]], 'the card gains no pin; the header pins');
  assert.strictEqual(state.messageIdGq, log.sent[1][0], 'the quiet record points at the new post');
  assert.strictEqual(state.headerPostIdGq, log.sent[0][0], 'the record tracks the header post');
  const c = containerOf(log.sent[1][1]);
  assert.strictEqual(c.components[0].items[0].media.url, 'attachment://gone-quiet.png');
});

test('conversion with the card service down: the replacement still stands in the new style, as text', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const thread = fakeThread(log);
  const old = classicPost('OLD-E', log, false);
  thread.msgs.set('OLD-E', old);
  old.delete = async () => { log.deleted.push('OLD-E'); thread.msgs.delete('OLD-E'); };
  const state = { messageIdGq: 'OLD-E', sigGq: 'old', pageGq: 0 };
  cardUp = false;
  try {
    await panel.updateGoneQuietPanel(thread, state, EMPTY, {});
    assert.strictEqual(log.sent.length, 2, 'the header and the fallback card land');
    assert.strictEqual(log.sent[1][1].flags, MessageFlags.IsComponentsV2, 'the fallback replacement is new-style too');
    assert.deepStrictEqual(log.sent[1][1].files, [], 'the fallback carries no picture');
    const c = containerOf(log.sent[1][1]);
    assert.ok(c.components[0].content.includes('Nobody Is On The Quiet List.'), 'the empty words stand in the frame');
    assert.strictEqual(c.components.length, 1, 'the empty fallback carries no buttons');
  } finally {
    cardUp = true;
  }
});

test('conversion: a failed delete posts nothing and keeps the recorded id', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const thread = fakeThread(log);
  const old = classicPost('OLD-F', log, false);
  old.delete = async () => { throw new Error('Missing Permissions'); };
  thread.msgs.set('OLD-F', old);
  const state = { messageId: 'OLD-F', sig: 'old', page: 0 };
  cardUp = true;
  await panel.updatePanel(thread, state, ROWS, {});
  // The header still posts and is recorded (it is a kept post in
  // its own right); no duplicate CARD lands.
  assert.strictEqual(log.sent.length, 1, 'only the header lands; no duplicate card post');
  assert.strictEqual(log.sent[0][1].files[0].name, panel.HEADER_ART.reminders.name, 'the one post is the header');
  assert.strictEqual(state.headerPostId, log.sent[0][0], 'the header post is recorded');
  assert.strictEqual(state.messageId, 'OLD-F', 'the recorded id is kept for the next refresh');
});

// ---- The thread-move take-down -----------------------------------------

test('take-down: a copy found in the Reminders thread is deleted and its id cleared', async () => {
  const state = { messageIdGq: 'GQ-OLD', sigGq: 'sig' };
  let deleted = 0;
  const thread = { messages: { fetch: async () => ({ delete: async () => { deleted++; } }) } };
  await panel.takeDownMovedGoneQuietCard(thread, state);
  assert.strictEqual(deleted, 1);
  assert.strictEqual(state.messageIdGq, null);
  assert.strictEqual(state.sigGq, null);
});

test('take-down: a live card in its own thread (gone from this one) keeps its recorded id', async () => {
  const state = { messageIdGq: 'GQ-LIVE', sigGq: 'sig' };
  const thread = { messages: { fetch: async () => { throw Object.assign(new Error('Unknown Message'), { code: 10008 }); } } };
  await panel.takeDownMovedGoneQuietCard(thread, state);
  assert.strictEqual(state.messageIdGq, 'GQ-LIVE', 'the live card is not reposted by the next sweep');
  assert.strictEqual(state.sigGq, 'sig');
});

test('take-down: a transient fetch error keeps the recorded id', async () => {
  const state = { messageIdGq: 'GQ-LIVE', sigGq: 'sig' };
  const thread = { messages: { fetch: async () => { throw Object.assign(new Error('Internal Server Error'), { code: 500 }); } } };
  await panel.takeDownMovedGoneQuietCard(thread, state);
  assert.strictEqual(state.messageIdGq, 'GQ-LIVE');
});

(async () => {
  for (const fn of queue) await fn();
  console.log(`\nreminders-v2: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
