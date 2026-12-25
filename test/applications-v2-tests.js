// Tests for the application flow's new card style (Dec 25, 2026,
// Surface 11 of the card-style run): the Apply-Here panel post and
// the forum review card stand as Components V2 containers in the
// house red frame, every word carried from the classic builders
// (buildPanelEmbed / buildReviewEmbed are the words' single
// sources), the panel's one-time conversion of a pre-style post
// (replaced once, record repointed, pin carried, a missing record
// seeded from the live post first, a transient fetch leaving the
// standing post untouched), and the decision stamp in both forms
// (a converted starter gains the verdict blocks and loses its
// buttons; a pre-style starter is stamped the classic way).
// Run with: node test/applications-v2-tests.js
// Stubs only: no Discord, no network writes.
const assert = require('node:assert');
const { Collection, MessageFlags } = require('discord.js');

const config = require('../src/config');
const recruit = require('../src/applications/recruit');
const panelStore = require('../src/panel-store');

const HOUSE_RED = 0xA31621;
let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); } });

let chanSeq = 0;
function uniqChanId() { chanSeq++; return `chan-v2-${Date.now()}-${chanSeq}`; }

function fakeMessage({ id, embeds = [], components = [], flags = 0, pinned = false }) {
  return {
    id, embeds, components, flags, pinned,
    author: { id: 'bot-user' },
    edits: [], deleted: false, pinCalls: 0,
    async edit(p) { this.edits.push(p); return this; },
    async delete() { this.deleted = true; },
    async pin() { this.pinCalls++; },
  };
}

// A fake Apply-Here channel. standing: messages the list fetch
// returns; recorded: id -> message the by-id fetch returns (or an
// Error to throw).
function fakeChannel({ standing = [], recorded = {} } = {}) {
  const sent = [];
  const channel = {
    id: uniqChanId(),
    client: { user: { id: 'bot-user' } },
    messages: {
      fetch: async (arg) => {
        if (typeof arg === 'string') {
          const hit = recorded[arg];
          if (hit instanceof Error) throw hit;
          if (hit) return hit;
          const err = new Error('Unknown Message'); err.code = 10008; throw err;
        }
        const col = new Collection();
        for (const m of standing) col.set(m.id, m);
        return col;
      },
    },
    send: async (p) => {
      const m = fakeMessage({ id: `sent-${sent.length + 1}` });
      m.sentPayload = p;
      sent.push(m);
      return m;
    },
  };
  return { channel, sent };
}

function containerJson(payload) {
  assert.strictEqual(payload.flags, MessageFlags.IsComponentsV2, 'payload carries the Components V2 flag');
  assert.ok(!payload.embeds, 'payload carries no embeds');
  const c = payload.components[0].toJSON ? payload.components[0].toJSON() : payload.components[0];
  assert.strictEqual(c.type, 17, 'one container');
  assert.strictEqual(c.accent_color, HOUSE_RED, 'house red frame');
  return c;
}
function textsOf(container) {
  return (container.components || []).filter((x) => x.type === 10).map((x) => x.content);
}
function rowsOf(container) {
  return (container.components || []).filter((x) => x.type === 1);
}

// ─── The panel payload ─────────────────────────────────────────────
test('panel payload: card style, every word carried, both buttons', () => {
  const payload = recruit.panelPayload();
  const c = containerJson(payload);
  const embed = recruit.buildPanelEmbed().toJSON();
  const texts = textsOf(c);
  assert.strictEqual(texts[0], `## ${embed.title}`);
  assert.strictEqual(texts[1], embed.description, 'the ruled description word for word');
  const rows = rowsOf(c);
  assert.strictEqual(rows.length, 1);
  const btns = rows[0].components.map((b) => [b.custom_id, b.label, b.style]);
  assert.deepStrictEqual(btns, [
    ['apply:type:member', 'Join as Member', 4],
    ['apply:type:guest', 'Join as Guest', 4],
  ]);
});

// ─── The panel conversion paths ────────────────────────────────────
test('panel: a fresh channel gets one card-style post and the record', async () => {
  const { channel, sent } = fakeChannel();
  await recruit.postApplicationPanel(channel);
  assert.strictEqual(sent.length, 1);
  containerJson(sent[0].sentPayload);
  const rec = panelStore.recordFor(`applications:${channel.id}`);
  assert.strictEqual(rec.messageId, sent[0].id);
  assert.strictEqual(rec.channelId, channel.id);
});

test('panel: a pre-style recorded post is replaced once, record repointed, pin carried', async () => {
  const old = fakeMessage({ id: 'old-1', embeds: [{ title: '⛧ Clan Application ⛧' }], pinned: true });
  const { channel, sent } = fakeChannel({ recorded: { 'old-1': old } });
  panelStore.setRecord(`applications:${channel.id}`, channel.id, 'old-1');
  await recruit.postApplicationPanel(channel);
  assert.strictEqual(sent.length, 1, 'one replacement post');
  assert.strictEqual(old.deleted, true, 'the old post is deleted');
  assert.strictEqual(sent[0].pinCalls, 1, 'the pin carried to the new post');
  assert.strictEqual(panelStore.recordFor(`applications:${channel.id}`).messageId, sent[0].id);
});

test('panel: a converted recorded post edits in place', async () => {
  const live = fakeMessage({ id: 'live-1', flags: MessageFlags.IsComponentsV2 });
  const { channel, sent } = fakeChannel({ recorded: { 'live-1': live } });
  panelStore.setRecord(`applications:${channel.id}`, channel.id, 'live-1');
  await recruit.postApplicationPanel(channel);
  assert.strictEqual(sent.length, 0, 'no new post');
  assert.strictEqual(live.edits.length, 1, 'edited in place');
  containerJson(live.edits[0]);
  assert.strictEqual(live.deleted, false);
});

test('panel: a missing record is seeded from the standing pre-style post, then converted', async () => {
  const standing = fakeMessage({ id: 'stand-1', embeds: [{ title: '⛧ Clan Application ⛧' }] });
  const { channel, sent } = fakeChannel({ standing: [standing] });
  assert.strictEqual(panelStore.recordFor(`applications:${channel.id}`), null);
  await recruit.postApplicationPanel(channel);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(standing.deleted, true);
  assert.strictEqual(panelStore.recordFor(`applications:${channel.id}`).messageId, sent[0].id);
});

test('panel: a missing record with a converted post standing edits it in place', async () => {
  const standing = fakeMessage({
    id: 'stand-2',
    flags: MessageFlags.IsComponentsV2,
    components: [{ type: 17, components: [{ type: 10, content: '## ⛧ Clan Application ⛧' }] }],
  });
  const { channel, sent } = fakeChannel({ standing: [standing] });
  await recruit.postApplicationPanel(channel);
  assert.strictEqual(sent.length, 0);
  assert.strictEqual(standing.edits.length, 1);
  assert.strictEqual(panelStore.recordFor(`applications:${channel.id}`).messageId, 'stand-2');
});

test('panel: a transient fetch error leaves the standing post untouched', async () => {
  const err = new Error('rate limited'); err.code = 50001;
  const { channel, sent } = fakeChannel({ recorded: { 'gone-ish': err } });
  panelStore.setRecord(`applications:${channel.id}`, channel.id, 'gone-ish');
  const out = await recruit.postApplicationPanel(channel);
  assert.strictEqual(out, null);
  assert.strictEqual(sent.length, 0, 'nothing posted on a transient error');
});

// ─── The review card payload ───────────────────────────────────────
const QUESTIONS = config.recruit.types.iron.questions;
function reviewEmbed(over = {}) {
  return recruit.buildReviewEmbed({
    userTag: 'someone', userId: '424242', typeLabel: 'Ironman',
    questions: QUESTIONS,
    answers: { rsn: 'Some Name', nickname: 'Sam', heard: 'From a friend.' },
    ageDays: 400, ageOk: true, minAgeDays: 30, linkState: 'typed', droppedCount: 0,
    ...over,
  });
}

test('review card: card style, every word carried, three buttons in order', () => {
  const embed = reviewEmbed();
  const payload = recruit.reviewCardPayload(embed, '424242', 'iron', 'none');
  const c = containerJson(payload);
  const json = embed.toJSON();
  const texts = textsOf(c);
  assert.strictEqual(texts[0], `## ${json.title}`);
  assert.strictEqual(texts[1], json.description, 'the answer lines word for word');
  const blocks = texts.slice(2, 5);
  assert.deepStrictEqual(blocks, json.fields.map((f) => `**${f.name}**\n${f.value}`), 'the three facts as labelled blocks in order');
  assert.ok(texts[5].startsWith('-# <t:') && texts[5].endsWith(':R>'), 'the submit time rides as a subtext line');
  const rows = rowsOf(c);
  assert.strictEqual(rows.length, 1);
  const btns = rows[0].components.map((b) => [b.custom_id, b.label, b.style]);
  assert.deepStrictEqual(btns, [
    ['apply:approve:424242:iron:none', 'Accept', 4],
    ['apply:denyreason:424242:iron:none', 'Deny with Reason', 2],
    ['apply:deny:424242:iron:none', 'Deny', 4],
  ]);
});

test('review card: a young account carries the warning form of the age line', () => {
  const embed = reviewEmbed({ ageDays: 12, ageOk: false });
  const payload = recruit.reviewCardPayload(embed, '424242', 'iron', 'none');
  const texts = textsOf(containerJson(payload));
  assert.ok(texts.some((t) => t.includes('⚠️ **12 days** - under the 30-day minimum')), 'the warning line stands on the card');
});

// ─── The decision stamp ────────────────────────────────────────────
test('stamp: a converted starter gains the verdict block and loses its buttons', () => {
  const payload = recruit.reviewCardPayload(reviewEmbed(), '424242', 'iron', 'none');
  const raw = [payload.components[0].toJSON()];
  const stamped = recruit.stampedCardPayload(raw, [{ name: 'Approved', value: 'by stafftag' }]);
  const c = containerJson(stamped);
  assert.strictEqual(rowsOf(c).length, 0, 'no buttons remain');
  const texts = textsOf(c);
  assert.ok(texts.includes('**Approved**\nby stafftag'), 'the verdict block stands on the card');
  assert.ok(texts[texts.length - 1].startsWith('-# <t:'), 'the submit-time line stays at the foot');
  const last = c.components[c.components.length - 1];
  assert.notStrictEqual(last.type, 14, 'no divider trails the card');
});

test('stamp: a deny with reason carries both blocks', () => {
  const payload = recruit.reviewCardPayload(reviewEmbed(), '424242', 'main', 'none');
  const stamped = recruit.stampedCardPayload([payload.components[0].toJSON()], [
    { name: 'Denied', value: 'by stafftag' },
    { name: 'Reason', value: 'Not a fit right now.' },
  ]);
  const texts = textsOf(containerJson(stamped));
  assert.ok(texts.includes('**Denied**\nby stafftag'));
  assert.ok(texts.includes('**Reason**\nNot a fit right now.'));
});

test('stamp: a pre-style starter is stamped the classic way through the helper', async () => {
  const { EmbedBuilder } = require('discord.js');
  const starter = {
    embeds: [new EmbedBuilder().setTitle('Application - someone')],
    edits: [],
    async edit(p) { this.edits.push(p); return this; },
  };
  await recruit.stampStarterCard(starter, [{ name: 'Denied', value: 'by stafftag' }]);
  assert.strictEqual(starter.edits.length, 1);
  const edit = starter.edits[0];
  assert.deepStrictEqual(edit.components, [], 'the buttons come off');
  assert.strictEqual(edit.embeds[0].toJSON().fields[0].name, 'Denied');
  assert.strictEqual(edit.embeds[0].toJSON().fields[0].value, 'by stafftag');
});

test('stamp: a converted starter is stamped through the helper', async () => {
  const payload = recruit.reviewCardPayload(reviewEmbed(), '424242', 'iron', 'none');
  const starter = {
    embeds: [],
    components: payload.components,
    toJSON: () => ({ components: [payload.components[0].toJSON()] }),
    edits: [],
    async edit(p) { this.edits.push(p); return this; },
  };
  await recruit.stampStarterCard(starter, [{ name: 'Approved', value: 'by stafftag' }]);
  assert.strictEqual(starter.edits.length, 1);
  const c = containerJson(starter.edits[0]);
  assert.strictEqual(rowsOf(c).length, 0);
  assert.ok(textsOf(c).includes('**Approved**\nby stafftag'));
});

(async () => {
  for (const f of queue) await f();
  console.log(`\napplications-v2: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
