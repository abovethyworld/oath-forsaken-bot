// Tests for the Standing Watch entries' and leaver case cards'
// new card style (Dec 24, 2026, Surface 7 of the card-style run):
// both posts stand as Components V2 containers carrying their
// exact words as text, a pre-style post is replaced once at its
// next refresh (never edited into the style, never duplicated),
// a gone case card is reposted once, and a transient fetch error
// posts nothing. The Record and Dismiss buttons are payload-pinned
// only: a tap on a real entry writes a person's standing record,
// so no live tap is ever made on one.
//
// The Dec 25, 2026 fix pins live here too: a settled case card
// (every leg proven, or the case closed) never stands in the
// working thread - its post comes down, no path reposts it, and
// a return with an unproven return leg stands it again.
// Run with: node test/leavers-v2-tests.js
// Stubs only: in-memory store, fake channels and messages, no
// Discord, no writes to the real data/.
const assert = require('node:assert');
const { MessageFlags } = require('discord.js');
const config = require('../src/config');
const GID = config.guildId;

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

function containerOf(payload) {
  assert.strictEqual(payload.flags, MessageFlags.IsComponentsV2, 'the post carries the new-style flag');
  assert.strictEqual(payload.embeds, undefined, 'no embeds ride on a new-style post');
  assert.strictEqual(payload.content, undefined, 'no plain content rides on a new-style post');
  assert.strictEqual(payload.components.length, 1, 'one container');
  const c = payload.components[0].toJSON();
  assert.strictEqual(c.accent_color, 0xA31621, 'the frame is house red');
  return c;
}
function textOf(containerJson) {
  const t = containerJson.components.find((x) => x.type === 10);
  return t ? t.content : '';
}
function rowButtons(containerJson) {
  return containerJson.components
    .filter((part) => part.type === 1)
    .flatMap((row) => row.components.map((b) => ({
      id: b.custom_id, label: b.label, style: b.style, disabled: !!b.disabled,
    })));
}
function fakeMessage({ id, v2 = true, pinned = false, content = '', components = [] } = {}) {
  return {
    id, pinned, content, components,
    flags: { has: (f) => v2 && f === MessageFlags.IsComponentsV2 },
    deleted: false, edits: [], pinCalled: false,
    async delete() { this.deleted = true; },
    async edit(p) { this.edits.push(p); return this; },
    async pin() { this.pinCalled = true; },
  };
}

// ---- Standing Watch ---------------------------------------------------------

let watchState = null;
const realStore = require('../src/store');
const storePath = require.resolve('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  getMembership: () => ({}),
  loadJsonSafe: (file, fallback) => {
    if (String(file).includes('standing-watch')) {
      return watchState === null ? fallback() : JSON.parse(JSON.stringify(watchState));
    }
    if (String(file).includes('case-cards')) return cardsFixture === null ? fallback() : JSON.parse(JSON.stringify(cardsFixture));
    return fallback();
  },
  atomicWrite: (file, data) => {
    if (String(file).includes('standing-watch')) watchState = JSON.parse(JSON.stringify(data));
    if (String(file).includes('case-cards')) cardsFixture = JSON.parse(JSON.stringify(data));
  },
};

let healthById = new Map();
let healthSent = [];
const healthChannel = {
  id: 'health-chan',
  send: async (payload) => {
    const msg = fakeMessage({ id: `hm${healthSent.length + 1}`, v2: true });
    msg.payload = payload;
    healthById.set(msg.id, msg);
    healthSent.push(msg);
    return msg;
  },
  messages: {
    fetch: async (id) => {
      const m = healthById.get(id);
      if (!m) { const e = new Error('Unknown Message'); e.code = 10008; throw e; }
      return m;
    },
  },
};
const stub = (rel, exports) => {
  const p = require.resolve(rel);
  if (!require.cache[p]) require.cache[p] = { exports: {} };
  require.cache[p].exports = exports;
};
stub('../src/bot-health', { ensureHealthChannel: async () => healthChannel, alertHealth: async () => true });
const swClient = { channels: { fetch: async (id) => (id === 'health-chan' ? healthChannel : null) } };
const sw = require('../src/leavers/standing-watch');

const INFO = { userId: '2001', implied: 'member', recorded: 'guest', actorId: '3001', name: 'Casey', sig: 's1', at: 1 };

test('standing watch payload: words as container text with the title as heading, divider, both buttons inside', () => {
  const payload = sw.buildPayload(sw.entryText(INFO), sw.entryButtons(INFO.userId, INFO.implied, INFO.name));
  const c = containerOf(payload);
  assert.strictEqual(c.components[0].type, 10, 'first part is a text display');
  const expected = sw.entryText(INFO).replace('⛧ Standing watch ⛧', '## ⛧ Standing watch ⛧');
  assert.strictEqual(textOf(c), expected, 'every word carried, the title line as the heading');
  assert.ok(expected.includes('<@2001> — standing roles changed by hand'), 'the member line stands');
  assert.ok(expected.includes('Roles say: **Member** · Record says: **Guest**'), 'the mismatch line stands');
  assert.ok(expected.includes('Changed by: <@3001>'), 'the changed-by line stands');
  assert.strictEqual(c.components[1].type, 14, 'a divider under the words');
  assert.deepStrictEqual(rowButtons(c), [
    { id: 'swatch:record:2001', label: 'Record Casey as Member', style: 4, disabled: false },
    { id: 'swatch:dismiss:2001', label: 'Dismiss', style: 2, disabled: false },
  ], 'Record (Danger) and Dismiss (Secondary) stand on the same ids and labels');
});

test('standing watch payload: a resolved form is text alone in the same frame, no buttons, no divider', () => {
  const payload = sw.buildPayload('⛧ Standing watch ⛧\nResolved — done.', null);
  const c = containerOf(payload);
  assert.strictEqual(c.components.length, 1, 'the resolved form is the words alone');
  assert.strictEqual(textOf(c), '## ⛧ Standing watch ⛧\nResolved — done.');
});

test('postOrEditEntry: a fresh entry posts in the new style and the record points at it', async () => {
  watchState = null; healthById = new Map(); healthSent = [];
  const entry = await sw.postOrEditEntry(swClient, INFO);
  assert.strictEqual(healthSent.length, 1, 'one post');
  containerOf(healthSent[0].payload);
  assert.strictEqual(entry.messageId, healthSent[0].id, 'the record points at the new post');
  assert.strictEqual(entry.channelId, 'health-chan');
});

test('postOrEditEntry: a converted entry edits in place', async () => {
  const before = healthSent[0];
  const again = await sw.postOrEditEntry(swClient, { ...INFO, actorId: '3002' });
  assert.strictEqual(healthSent.length, 1, 'no second post');
  assert.strictEqual(before.edits.length, 1, 'the standing post was edited');
  containerOf(before.edits[0]);
  assert.strictEqual(again.messageId, before.id, 'the record still points at the same post');
});

test('postOrEditEntry: a pre-style entry is deleted once, replaced, repointed, and its pin carries', async () => {
  const old = fakeMessage({ id: 'sw-old', v2: false, pinned: true, content: 'old words' });
  healthById.set('sw-old', old);
  watchState = { version: 1, open: { 2001: { ...INFO, messageId: 'sw-old', channelId: 'health-chan' } }, dismissed: {} };
  const sentBefore = healthSent.length;
  const entry = await sw.postOrEditEntry(swClient, INFO);
  assert.strictEqual(old.deleted, true, 'the old post is deleted');
  assert.strictEqual(old.edits.length, 0, 'the old post is never edited into the style');
  assert.strictEqual(healthSent.length, sentBefore + 1, 'exactly one new post');
  const fresh = healthSent[healthSent.length - 1];
  assert.strictEqual(entry.messageId, fresh.id, 'the record repoints at the new post');
  assert.strictEqual(fresh.pinCalled, true, 'the pin carries to the new post');
  containerOf(fresh.payload);
});

test('postOrEditEntry: a pre-style entry with no pin posts the replacement unpinned', async () => {
  const old = fakeMessage({ id: 'sw-old2', v2: false, pinned: false, content: 'old words' });
  healthById.set('sw-old2', old);
  watchState = { version: 1, open: { 2001: { ...INFO, messageId: 'sw-old2', channelId: 'health-chan' } }, dismissed: {} };
  await sw.postOrEditEntry(swClient, INFO);
  const fresh = healthSent[healthSent.length - 1];
  assert.strictEqual(fresh.pinCalled, false, 'no pin is invented');
});

test('editEntry: a pre-style entry resolves by replacement, a converted one by edit', async () => {
  const old = fakeMessage({ id: 'sw-old3', v2: false, content: 'old words' });
  healthById.set('sw-old3', old);
  const sentBefore = healthSent.length;
  const ok = await sw.editEntry(swClient, { messageId: 'sw-old3', channelId: 'health-chan' }, '⛧ Standing watch ⛧\nResolved — sorted.');
  assert.strictEqual(ok, true);
  assert.strictEqual(old.deleted, true, 'the pre-style post is deleted');
  assert.strictEqual(healthSent.length, sentBefore + 1, 'the resolved post takes its place');
  const resolvedPost = healthSent[healthSent.length - 1];
  assert.strictEqual(textOf(containerOf(resolvedPost.payload)), '## ⛧ Standing watch ⛧\nResolved — sorted.');
  assert.deepStrictEqual(rowButtons(containerOf(resolvedPost.payload)), [], 'no buttons on a resolved post');

  const ok2 = await sw.editEntry(swClient, { messageId: resolvedPost.id, channelId: 'health-chan' }, '⛧ Standing watch ⛧\nResolved — again.');
  assert.strictEqual(ok2, true);
  assert.strictEqual(resolvedPost.edits.length, 1, 'a converted post edits in place');
  assert.strictEqual(healthSent.length, sentBefore + 1, 'no extra post');
});

// ---- Leaver case cards --------------------------------------------------------

let cardsFixture = null;
const cc = require('../src/leavers/case-card');

function sampleCard() {
  return {
    who: { name: 'Casey', rsns: ['Case Main'], openedAt: Date.now(), openedBy: 'leave', leaveKind: 'voluntary', banned: false, priorStanding: 'member', priorRank: 'Initiate' },
    createdAt: Date.now(), messageId: null,
    legs: {
      record: cc.proven(Date.now(), 'done'),
      group: cc.waiting('the owner', Date.now(), 'Case Main still in the group'),
    },
    returned: null, closedAt: null, closeKind: null, unprovenLegs: null,
  };
}

function fakeThread() {
  const byId = new Map();
  const sent = [];
  return {
    id: 'thread-1', byId, sent,
    isThread: () => true, archived: false,
    send: async (payload) => {
      const msg = fakeMessage({ id: `cm${sent.length + 1}`, v2: true });
      msg.payload = payload;
      byId.set(msg.id, msg);
      sent.push(msg);
      return msg;
    },
    messages: {
      fetch: async (id) => {
        const m = byId.get(id);
        if (!m) { const e = new Error('Unknown Message'); e.code = 10008; throw e; }
        return m;
      },
    },
  };
}
let thread = fakeThread();
const ccClient = { channels: { fetch: async () => thread } };

test('case card text: the name line stands as the heading, every other word is renderStaffCard\u2019s', () => {
  const card = sampleCard();
  const raw = cc.renderStaffCard(card);
  const text = cc.staffCardText(card);
  const rawLines = raw.split('\n'); const textLines = text.split('\n');
  assert.strictEqual(textLines[0], '## Casey (Case Main)', 'the name reads first and biggest');
  assert.deepStrictEqual(textLines.slice(1), rawLines.slice(1), 'every line under the name is unchanged');
  assert.ok(!/2001|userId/.test(text), 'no raw id anywhere');
});

test('case card payload: red container, the words as text, no buttons, no embeds', () => {
  const c = containerOf(cc.buildStaffPayload(sampleCard()));
  assert.strictEqual(c.components.length, 1, 'the words alone: this surface has no buttons');
  assert.ok(textOf(c).includes('Wise Old Man group — Waiting'), 'the open leg stands');
  assert.ok(textOf(c).includes('owner: the owner'), 'the open leg names its owner');
});

test('syncCardMessage: a fresh card posts in the new style and the record points at it', async () => {
  thread = fakeThread();
  const card = sampleCard();
  cardsFixture = { u1: card, _thread: { threadId: 'thread-1' } };
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  assert.strictEqual(thread.sent.length, 1, 'one post');
  containerOf(thread.sent[0].payload);
  assert.strictEqual(cardsFixture.u1.messageId, thread.sent[0].id, 'the record points at the new post');
});

test('syncCardMessage: a converted card edits in place only when the words change', async () => {
  const standing = thread.sent[0];
  standing.payload = cc.buildStaffPayload(cardsFixture.u1);
  // messageTextOf reads a real message's components; the fake
  // carries its payload the way the sync wrote it.
  standing.components = standing.payload.components;
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  assert.strictEqual(standing.edits.length, 0, 'unchanged words: no edit');
  assert.strictEqual(thread.sent.length, 1, 'no second post');
  // Change the words without settling the card: the open leg's
  // note moves (proving the last leg would settle the card and
  // take the post down instead - that path has its own pins).
  cardsFixture.u1.legs.group = cc.waiting('the owner', Date.now(), 'Case Main and Case Alt still in the group');
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  assert.strictEqual(standing.edits.length, 1, 'changed words: one edit on the same post');
  containerOf(standing.edits[0]);
  assert.strictEqual(thread.sent.length, 1, 'still one card for the case');
});

test('syncCardMessage: a pre-style card is deleted once, replaced, repointed, and its pin carries', async () => {
  // The edits test proved the last open leg, settling the card;
  // the conversion path is an open-card path, so reopen the leg.
  cardsFixture.u1.legs.group = cc.waiting('the owner', Date.now(), 'Case Main still in the group');
  const old = fakeMessage({ id: 'cc-old', v2: false, pinned: true, content: cc.renderStaffCard(cardsFixture.u1) });
  thread.byId.set('cc-old', old);
  cardsFixture.u1.messageId = 'cc-old';
  const sentBefore = thread.sent.length;
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  assert.strictEqual(old.deleted, true, 'the old post is deleted');
  assert.strictEqual(old.edits.length, 0, 'the old post is never edited into the style');
  assert.strictEqual(thread.sent.length, sentBefore + 1, 'exactly one new post');
  const fresh = thread.sent[thread.sent.length - 1];
  assert.strictEqual(cardsFixture.u1.messageId, fresh.id, 'the record repoints at the new post');
  assert.strictEqual(fresh.pinCalled, true, 'the pin carries to the new post');
  containerOf(fresh.payload);
});

test('syncCardMessage: a gone card is reposted once and repointed', async () => {
  cardsFixture.u1.messageId = 'cc-gone';
  const sentBefore = thread.sent.length;
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  assert.strictEqual(thread.sent.length, sentBefore + 1, 'one repost for the proven-gone card');
  assert.strictEqual(cardsFixture.u1.messageId, thread.sent[thread.sent.length - 1].id, 'the record repoints');
});

test('syncCardMessage: a transient fetch error posts nothing and keeps the record', async () => {
  cardsFixture.u1.legs.group = cc.waiting('the owner', Date.now(), 'Case Main still in the group');
  cardsFixture.u1.messageId = 'cc-flaky';
  thread.byId.set('cc-flaky', fakeMessage({ id: 'cc-flaky', v2: true }));
  const realFetch = thread.messages.fetch;
  thread.messages.fetch = async () => { const e = new Error('Service Unavailable'); e.code = 503; throw e; };
  const sentBefore = thread.sent.length;
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  thread.messages.fetch = realFetch;
  assert.strictEqual(thread.sent.length, sentBefore, 'no post on a transient error');
  assert.strictEqual(cardsFixture.u1.messageId, 'cc-flaky', 'the record is untouched');
});

test('settled rule: isSettledCard reads the legs, the close stamp, and the return legs', () => {
  const card = sampleCard();
  assert.strictEqual(cc.isSettledCard(card), false, 'an open leg keeps the card working');
  card.legs.group = cc.proven(Date.now(), 'Live group read: Case Main not in the group');
  assert.strictEqual(cc.isSettledCard(card), true, 'every leg proven settles the card');
  card.returned = { at: Date.now(), legs: { linkState: cc.waiting('the member', Date.now(), 'No live link yet') } };
  assert.strictEqual(cc.isSettledCard(card), false, 'an unproven return leg unsettles the card');
  card.returned.legs.linkState = cc.proven(Date.now(), 'Live link holds Case Main');
  assert.strictEqual(cc.isSettledCard(card), true, 'proven return legs settle it again');
  const closed = sampleCard();
  closed.closedAt = Date.now(); closed.closeKind = 'proven';
  assert.strictEqual(cc.isSettledCard(closed), true, 'the close stamp settles even with a leg re-read open');
});

test('syncCardMessage: a settled card with a standing post is taken down and never reposted', async () => {
  thread = fakeThread();
  const card = sampleCard();
  card.legs.group = cc.proven(Date.now(), 'Live group read: Case Main not in the group');
  cardsFixture = { u2: card, _thread: { threadId: 'thread-1' } };
  const standing = fakeMessage({ id: 'cc-settled', v2: true });
  thread.byId.set('cc-settled', standing);
  cardsFixture.u2.messageId = 'cc-settled';
  await cc.syncCardMessage(ccClient, cardsFixture, 'u2');
  assert.strictEqual(standing.deleted, true, 'the standing post is deleted');
  assert.strictEqual(thread.sent.length, 0, 'nothing is posted in its place');
  assert.strictEqual(cardsFixture.u2.messageId, null, 'the record pointer clears');
  assert.ok(cardsFixture.u2.legs.group.state === 'Proven', 'the record itself is untouched');
  await cc.syncCardMessage(ccClient, cardsFixture, 'u2');
  assert.strictEqual(thread.sent.length, 0, 'a second pass posts nothing either');
});

test('syncCardMessage: a settled card whose post reads gone is never restored', async () => {
  cardsFixture.u2.messageId = 'cc-settled-gone';
  await cc.syncCardMessage(ccClient, cardsFixture, 'u2');
  assert.strictEqual(thread.sent.length, 0, 'the restore-on-missing path posts nothing for a settled card');
  assert.strictEqual(cardsFixture.u2.messageId, null, 'the pointer clears on the proven-gone read');
});

test('syncCardMessage: a settled card with no post posts nothing', async () => {
  cardsFixture.u2.messageId = null;
  await cc.syncCardMessage(ccClient, cardsFixture, 'u2');
  assert.strictEqual(thread.sent.length, 0, 'no fresh post for a settled card');
});

test('syncCardMessage: a closed case card comes down the same way', async () => {
  const card = sampleCard();
  card.closedAt = Date.now(); card.closeKind = 'hard-archive'; card.unprovenLegs = ['group'];
  cardsFixture = { u3: card, _thread: { threadId: 'thread-1' } };
  const standing = fakeMessage({ id: 'cc-closed', v2: true });
  thread.byId.set('cc-closed', standing);
  cardsFixture.u3.messageId = 'cc-closed';
  const sentBefore = thread.sent.length;
  await cc.syncCardMessage(ccClient, cardsFixture, 'u3');
  assert.strictEqual(standing.deleted, true, 'the closed card post is deleted');
  assert.strictEqual(thread.sent.length, sentBefore, 'nothing replaces it');
  assert.strictEqual(cardsFixture.u3.messageId, null, 'the pointer clears');
});

test('syncCardMessage: a settled card on a transient fetch error keeps its pointer for the next pass', async () => {
  cardsFixture.u3.messageId = 'cc-closed-flaky';
  thread.byId.set('cc-closed-flaky', fakeMessage({ id: 'cc-closed-flaky', v2: true }));
  const realFetch = thread.messages.fetch;
  thread.messages.fetch = async () => { const e = new Error('Service Unavailable'); e.code = 503; throw e; };
  const sentBefore = thread.sent.length;
  await cc.syncCardMessage(ccClient, cardsFixture, 'u3');
  thread.messages.fetch = realFetch;
  assert.strictEqual(thread.sent.length, sentBefore, 'no post on a transient error');
  assert.strictEqual(cardsFixture.u3.messageId, 'cc-closed-flaky', 'the pointer stays so the take-down retries');
});

test('syncCardMessage: a return with an open leg stands the settled card again, and it comes down when the return proves', async () => {
  const card = sampleCard();
  card.legs.group = cc.proven(Date.now(), 'Live group read: Case Main not in the group');
  card.closedAt = Date.now(); card.closeKind = 'proven';
  card.returned = { at: Date.now(), legs: { linkState: cc.waiting('the member', Date.now(), 'No live link yet') } };
  cardsFixture = { u4: card, _thread: { threadId: 'thread-1' } };
  const sentBefore = thread.sent.length;
  await cc.syncCardMessage(ccClient, cardsFixture, 'u4');
  assert.strictEqual(thread.sent.length, sentBefore + 1, 'the card stands again while return work is open');
  assert.strictEqual(cardsFixture.u4.messageId, thread.sent[thread.sent.length - 1].id, 'the record points at the standing card');
  const standing = thread.sent[thread.sent.length - 1];
  cardsFixture.u4.returned.legs.linkState = cc.proven(Date.now(), 'Live link holds Case Main');
  await cc.syncCardMessage(ccClient, cardsFixture, 'u4');
  assert.strictEqual(standing.deleted, true, 'the card comes down once every return leg proves');
  assert.strictEqual(cardsFixture.u4.messageId, null, 'the pointer clears again');
});

test('the full render stays a record render: renderCard is unchanged and posts nowhere', () => {
  const card = sampleCard();
  assert.ok(cc.renderCard(card).startsWith('**Leaver case — Casey (Case Main)**'), 'the full render keeps its shape');
  assert.ok(cc.renderCard(card).includes('Membership record — Proven'), 'the full render still carries every leg');
});

(async () => {
  for (const run of queue) await run();
  console.log(`\nleavers-v2: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
