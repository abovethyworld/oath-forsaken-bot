// Tests for the staff reply surfaces' new card style (Dec 25,
// 2026, Surface 8 of the card-style run): Member 360, RSN Lookup,
// and the /note replies. Every embed those modules answered with
// now stands as a Components V2 container in the house red frame
// carrying the same words; Member 360's card became the drawn
// picture on Dec 27, 2026 (its case below stubs the card service
// both ways). RSN Lookup, the one standing post of
// the three, converts a pre-style post once (deleted, replaced,
// pin carried, record repointed) and edits a converted post in
// place. Run with: node test/staff-replies-v2-tests.js
// Stubs only: in-memory store, fake channels and messages, no
// Discord, no writes to the real data/.
const assert = require('node:assert');
const { MessageFlags } = require('discord.js');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

function containerOf(payload) {
  assert.strictEqual(payload.flags, MessageFlags.IsComponentsV2, 'the payload carries the new-style flag');
  assert.strictEqual(payload.embeds, undefined, 'no embeds ride on a new-style payload');
  assert.strictEqual(payload.components.length, 1, 'one container');
  const c = payload.components[0].toJSON();
  assert.strictEqual(c.accent_color, 0xA31621, 'the frame is house red');
  return c;
}
function textsOf(containerJson) {
  return containerJson.components.filter((x) => x.type === 10).map((x) => x.content);
}
function rowsOf(containerJson) {
  return containerJson.components.filter((x) => x.type === 1);
}

// ─── Store stub (rsn-lookup reads its links and state through it) ──
const LINKS = {
  '111111111111111111': { rsns: ['Iron Hollow', 'Side_Alt'], active: 'Iron Hollow' },
  '222222222222222222': { rsns: ['RuneReap3r'] },
};
let STATE = { threadId: 'T1', messageId: null };
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f) => (String(f).includes('rsn-links') ? JSON.parse(JSON.stringify(LINKS)) : { ...STATE }),
  atomicWrite: (f, d) => { if (String(f).includes('rsn-lookup')) STATE = { ...d }; },
  setHealthClient: () => {},
  getMembership: () => ({}),
};

const m360 = require('../src/staff/member-360');
const lookup = require('../src/staff/rsn-lookup');
const notes = require('../src/staff/notes');
const { MONTH_MS } = require('../src/utils');
const config = require('../src/config');
const ZEALOT = (config.seniorityRanks || []).find((r) => r.name === 'Zealot');
const NOW = Date.parse('2026-12-19T12:00:00Z');
const TARGET = '333333333333333333';

function richReaders() {
  return {
    now: () => NOW,
    standingRecord: () => ({ standing: 'member', at: Date.parse('2026-06-01T15:00:00Z'), via: 'approval' }),
    member: () => ({ roleIds: new Set([ZEALOT.roleId]), joinedAt: Date.parse('2026-05-30T15:00:00Z') }),
    links: () => ({ [TARGET]: { rsns: ['Alt Iron', 'Main Guy'], active: 'Main Guy', verified: ['Main Guy'] } }),
    badgeFor: (uid, rsn) => (rsn === 'Main Guy' ? 'main' : 'hc'),
    tenureRecord: () => ({ bankedMs: 0, stretchStart: new Date(NOW - 6.5 * MONTH_MS).toISOString(), stretches: [] }),
    notes: () => [{ id: 9, text: 'Helped run the comp', at: Date.parse('2026-12-10T15:00:00Z') }],
    modmailHistory: () => ({ count: 2, lastClosedAt: Date.parse('2026-11-20T15:00:00Z') }),
    departedEntry: () => null,
    activity: () => ({ cc: { all: 1234, lastActive: '2026-12-17' }, discordLastDay: '2026-12-18' }),
  };
}

// ─── Member 360 ─────────────────────────────────────────────────────
// The card is the drawn picture since Dec 27, 2026: the payload
// carries the picture file and a media gallery in the same red
// container, the buttons live under it. The card service is
// stubbed both ways: answering, the picture stands and the
// renderer was handed the embed's fields word for word; silent,
// the container carries those same words as text, never blank.
test('member 360 card: drawn picture over the same fields, both buttons; the same words as text when the card service is silent', async () => {
  const data = m360.buildCardData(TARGET, richReaders());
  const embed = m360.cardEmbed(data, 'memberone#0003').toJSON();
  const showoff = require('../src/cards/showoff');
  const realFetch = showoff.fetchCard;
  let seen = null;
  showoff.fetchCard = async (route, body) => { seen = { route, body }; return Buffer.from([137, 80, 78, 71]); };
  const payload = await m360.cardPayload(data, 'memberone#0003');
  const c = containerOf(payload);
  assert.strictEqual(seen.route, '/member-360');
  assert.strictEqual(seen.body.name, 'memberone#0003');
  assert.deepStrictEqual(seen.body.fields,
    embed.fields.map((f) => ({ label: f.name, value: f.value })),
    'the renderer is handed every field, word for word');
  assert.strictEqual(payload.files.length, 1, 'the picture file rides on the payload');
  assert.strictEqual(payload.files[0].name, 'member-360.png');
  const gallery = c.components.find((x) => x.type === 12);
  assert.ok(gallery, 'the picture stands in a media gallery');
  assert.strictEqual(gallery.items[0].media.url, 'attachment://member-360.png');
  assert.deepStrictEqual(textsOf(c), [], 'no text form stands when the picture does');
  const rows = rowsOf(c);
  assert.strictEqual(rows.length, 1, 'one button row, after the divider');
  assert.ok(c.components.some((x) => x.type === 14), 'a divider stands over the buttons');
  assert.deepStrictEqual(rows[0].components.map((b) => [b.custom_id, b.label, b.style]), [
    [`m360:notes:${TARGET}`, 'View Notes', 2],
    [`m360:mm:${TARGET}`, 'Start Modmail', 1],
  ]);
  assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
  showoff.fetchCard = async () => null;
  const down = await m360.cardPayload(data, 'memberone#0003');
  const dc = containerOf(down);
  assert.deepStrictEqual(down.files, []);
  const texts = textsOf(dc);
  assert.strictEqual(texts[0], `## Member 360: memberone#0003\n<@${TARGET}>`);
  assert.ok(!texts.join('\n').includes(`ID ${TARGET}`), 'the raw ID number never stands as text');
  assert.deepStrictEqual(texts.slice(1).map((t) => t.split('\n')[0]),
    ['**Standing**', '**RSNs**', '**Rank and time in clan**', '**Notes**', '**Past modmails**', '**Status**', '**Activity**']);
  embed.fields.forEach((f, i) => {
    assert.strictEqual(texts[i + 1], `**${f.name}**\n${f.value}`, `field ${f.name} carried word for word`);
  });
  assert.deepStrictEqual(rowsOf(dc)[0].components.map((b) => [b.custom_id, b.label, b.style]), [
    [`m360:notes:${TARGET}`, 'View Notes', 2],
    [`m360:mm:${TARGET}`, 'Start Modmail', 1],
  ]);
  showoff.fetchCard = realFetch;
});

test('member 360 picker: new style, the prompt words, the native user select', () => {
  const payload = m360.pickerPayload();
  const c = containerOf(payload);
  assert.strictEqual(payload.ephemeral, true);
  assert.deepStrictEqual(textsOf(c), [m360.TEXT.pickPrompt]);
  const menu = rowsOf(c)[0].components[0];
  assert.strictEqual(menu.custom_id, 'm360:pick');
  assert.strictEqual(menu.type, 5);
  assert.strictEqual(menu.placeholder, m360.TEXT.pickPlaceholder);
});

// ─── RSN Lookup ─────────────────────────────────────────────────────
const byId = {
  '111111111111111111': { username: 'hollowguy', displayName: 'HollowArcanist' },
  '222222222222222222': { username: 'reaper', displayName: 'Reaper' },
};

test('rsn lookup resting payload: new style, title as heading, the resting words word for word', () => {
  const c = containerOf(lookup.buildPanelPayload());
  const embed = lookup.buildPanelEmbed().toJSON();
  assert.deepStrictEqual(textsOf(c), [`## ${embed.title}\n\n${embed.description}`]);
  assert.strictEqual(rowsOf(c).length, 0, 'no buttons stand on the lookup post');
});

test('rsn lookup result payloads: single match with also-list, multi-match rows, not found — every word carried', () => {
  for (const q of ['hollowguy', 'hollow', 'zzzz']) {
    const matches = lookup.findMatches(q, LINKS, byId);
    const c = containerOf(lookup.buildResultPayload(q, matches));
    const embed = lookup.buildResultEmbed(q, matches).toJSON();
    assert.deepStrictEqual(textsOf(c), [`## ${embed.title}\n\n${embed.description}`], `query ${q}`);
    assert.ok(textsOf(c)[0].includes(lookup.replyFor(q, matches)), 'the answer words stand in the post');
    assert.ok(textsOf(c)[0].endsWith('Type another name to search again.'));
  }
  const single = textsOf(containerOf(lookup.buildResultPayload('hollowguy', lookup.findMatches('hollowguy', LINKS, byId))))[0];
  assert.ok(single.includes('· also: Side_Alt'), 'the single-match also-list stands');
});

function fakeV2Message(id) {
  return {
    id, pinned: true, edits: [], deleted: false, pinCalled: false,
    flags: { has: (f) => f === MessageFlags.IsComponentsV2 },
    async edit(p) { this.edits.push(p); return this; },
    async delete() { this.deleted = true; },
    async pin() { this.pinCalled = true; },
  };
}
function fakeOldMessage(id) {
  const m = fakeV2Message(id);
  m.flags = { has: () => false };
  return m;
}

test('rsn lookup refresh: a converted standing post edits in place, nothing sent or deleted', async () => {
  STATE = { threadId: 'T1', messageId: 'S1', headerPostId: 'H1' };
  const standing = fakeV2Message('S1');
  const headerMsg = fakeV2Message('H1');
  const sent = [];
  const thread = {
    id: 'T1',
    messages: { fetch: async (id) => (id === 'H1' ? headerMsg : standing) },
    send: async (p) => { sent.push(p); return fakeV2Message('NEW'); },
  };
  await lookup.refreshPanel(thread, STATE);
  assert.strictEqual(standing.edits.length, 1);
  containerOf(standing.edits[0]);
  assert.strictEqual(sent.length, 0);
  assert.strictEqual(standing.deleted, false);
  assert.strictEqual(headerMsg.edits.length, 0, 'the standing header is adopted untouched');
  assert.strictEqual(STATE.messageId, 'S1');
});

test('rsn lookup refresh: a pre-style standing post is replaced once, pin carried, record repointed', async () => {
  STATE = { threadId: 'T1', messageId: 'S1' };
  const standing = fakeOldMessage('S1');
  const sent = [];
  const replacement = fakeV2Message('NEW1');
  const thread = {
    id: 'T1',
    messages: { fetch: async () => standing },
    send: async (p) => { sent.push(p); return replacement; },
  };
  const state = { ...STATE };
  await lookup.refreshPanel(thread, state);
  assert.strictEqual(standing.deleted, true, 'the old post is deleted once');
  assert.strictEqual(standing.edits.length, 0, 'a pre-style post is never edited into the style');
  assert.strictEqual(sent.length, 2, 'the header lands first, then the replacement panel under it');
  assert.strictEqual(sent[0].files[0].name, 'Rsn-Lookup-Header-v1.png', 'the first post is the header, from the shipped art');
  containerOf(sent[1]);
  assert.strictEqual(replacement.pinCalled, true, 'the replacement takes the pin');
  assert.strictEqual(STATE.messageId, 'NEW1', 'the record points at the new post');
});

// ─── Notes ──────────────────────────────────────────────────────────
const NOTE_LIST = [
  { id: 1, authorId: '1', authorTag: 'staffer#0001', text: 'First note.', at: Date.parse('2026-12-01T15:00:00Z'), postId: 'p1', attachmentName: null },
  { id: 2, authorId: '1', authorTag: 'staffer#0002', text: 'Second note, with a photo.', at: Date.parse('2026-12-10T15:00:00Z'), postId: 'p2', attachmentName: 'shot.jpg' },
];

test('notes list payload: new style, title as heading, the body word for word', () => {
  const payload = notes.notesPayload('memberone#0003', NOTE_LIST);
  const c = containerOf(payload);
  const embed = notes.notesEmbed('memberone#0003', NOTE_LIST).toJSON();
  assert.deepStrictEqual(textsOf(c), [`## ${embed.title}\n\n${embed.description}`]);
  assert.ok(textsOf(c)[0].startsWith('## Notes for memberone#0003 (2)'));
  assert.ok(textsOf(c)[0].includes('Photo attached: shot.jpg'), 'the photo line stands');
});

test('notes list payload: the empty list carries the same No notes body', () => {
  const c = containerOf(notes.notesPayload('memberone#0003', []));
  assert.deepStrictEqual(textsOf(c), ['## Notes for memberone#0003 (0)\n\nNo notes.']);
});

test('note post payload: heading, text, About and By line, and the date as a Discord timestamp', () => {
  const note = { ...NOTE_LIST[0] };
  const c = containerOf(notes.notePostPayload('memberone#0003', TARGET, note));
  const text = textsOf(c)[0];
  assert.ok(text.startsWith('## Note #1: memberone#0003'));
  assert.ok(text.includes('First note.'));
  assert.ok(text.includes(`About <@${TARGET}> · By staffer#0001`));
  assert.ok(text.includes(`<t:${Math.floor(note.at / 1000)}:F>`), 'the date renders as a Discord timestamp');
  assert.ok(!c.components.some((x) => x.type === 12), 'no gallery without a photo');
});

test('note post payload with a photo: the photo stands in the gallery slot on its attachment name', () => {
  const note = { ...NOTE_LIST[1] };
  const c = containerOf(notes.notePostPayload('memberone#0003', TARGET, note));
  const gallery = c.components.find((x) => x.type === 12);
  assert.ok(gallery, 'a media gallery stands on the post');
  assert.strictEqual(gallery.items[0].media.url, 'attachment://shot.jpg');
});

test('step payload: words, a divider, then the rows; no divider and no rows for a words-only step', () => {
  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('x:y').setLabel('Go').setStyle(ButtonStyle.Primary),
  );
  const withRows = containerOf(notes.stepPayload('Pick one:', [row]));
  assert.deepStrictEqual(textsOf(withRows), ['Pick one:']);
  assert.ok(withRows.components.some((x) => x.type === 14), 'a divider stands over the rows');
  assert.strictEqual(rowsOf(withRows)[0].components[0].custom_id, 'x:y');
  const plain = containerOf(notes.stepPayload('Removed note #1 for memberone#0003.'));
  assert.deepStrictEqual(textsOf(plain), ['Removed note #1 for memberone#0003.']);
  assert.strictEqual(rowsOf(plain).length, 0);
  assert.ok(!plain.components.some((x) => x.type === 14), 'no divider on a words-only step');
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nstaff-replies-v2-tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
