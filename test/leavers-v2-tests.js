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
// The Dec 25, 2026 ruling pins live here too: no case card
// posts to any staff thread at all - the record in the card
// store is the surface. The sync's only Discord job is taking
// down a post left standing from before the ruling, wherever it
// stands; a fresh card posts nothing, and open work (even a
// return's open legs) never stands a card anywhere.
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

test('syncCardMessage: a fresh card posts nothing anywhere', async () => {
  thread = fakeThread();
  const card = sampleCard();
  cardsFixture = { u1: card, _thread: { threadId: 'thread-1' } };
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  assert.strictEqual(thread.sent.length, 0, 'no post: the record is the surface');
  assert.strictEqual(cardsFixture.u1.messageId, null, 'no pointer is recorded');
});

test('syncCardMessage: an open card with a standing post is taken down, legs untouched', async () => {
  const standing = fakeMessage({ id: 'cc-open', v2: true });
  thread.byId.set('cc-open', standing);
  cardsFixture.u1.messageId = 'cc-open';
  const legsBefore = JSON.parse(JSON.stringify(cardsFixture.u1.legs));
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  assert.strictEqual(standing.deleted, true, 'the standing post is deleted even though the case is open');
  assert.strictEqual(standing.edits.length, 0, 'the post is never edited');
  assert.strictEqual(thread.sent.length, 0, 'nothing is posted in its place');
  assert.strictEqual(cardsFixture.u1.messageId, null, 'the record pointer clears');
  assert.deepStrictEqual(cardsFixture.u1.legs, legsBefore, 'the legs are untouched');
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  assert.strictEqual(thread.sent.length, 0, 'a second pass posts nothing either');
});

test('syncCardMessage: a gone post just clears the pointer and posts nothing', async () => {
  cardsFixture.u1.messageId = 'cc-gone';
  await cc.syncCardMessage(ccClient, cardsFixture, 'u1');
  assert.strictEqual(thread.sent.length, 0, 'no repost for a proven-gone post');
  assert.strictEqual(cardsFixture.u1.messageId, null, 'the pointer clears');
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

test('syncCardMessage: a return with an open leg stands no card either - a standing post still comes down', async () => {
  const card = sampleCard();
  card.legs.group = cc.proven(Date.now(), 'Live group read: Case Main not in the group');
  card.closedAt = Date.now(); card.closeKind = 'proven';
  card.returned = { at: Date.now(), legs: { linkState: cc.waiting('the member', Date.now(), 'No live link yet') } };
  cardsFixture = { u4: card, _thread: { threadId: 'thread-1' } };
  const standing = fakeMessage({ id: 'cc-return', v2: true });
  thread.byId.set('cc-return', standing);
  cardsFixture.u4.messageId = 'cc-return';
  await cc.syncCardMessage(ccClient, cardsFixture, 'u4');
  assert.strictEqual(standing.deleted, true, 'open return work does not keep a post standing');
  assert.strictEqual(thread.sent.length, 0, 'nothing posts for the return');
  assert.strictEqual(cardsFixture.u4.messageId, null, 'the pointer clears');
  assert.ok(cardsFixture.u4.returned.legs.linkState.state === 'Waiting', 'the return legs stay open in the record');
});

test('the full render stays a record render: renderCard is unchanged and posts nowhere', () => {
  const card = sampleCard();
  assert.ok(cc.renderCard(card).startsWith('**Leaver case — Casey (Case Main)**'), 'the full render keeps its shape');
  assert.ok(cc.renderCard(card).includes('Membership record — Proven'), 'the full render still carries every leg');
});

// ---- No post anywhere (Dec 25, 2026 ruling) -------------------
// Every pre-ruling card post went to the CC Rank Checklist
// thread. The sync takes such a post down where it stands and
// posts nothing anywhere - not in the checklist thread, not in
// any other thread - and the record keeps the case.

const CHECKLIST_ID = config.ccChecklist.threadId;
const LEAVER_PARENT_ID = config.leavers.threadParentChannelId;

function moveWorld() {
  const old = fakeThread(); old.id = CHECKLIST_ID; old.name = 'CC Rank Checklist';
  const home = fakeThread(); home.id = 'leaver-home-1'; home.name = 'Leaver cases';
  const parent = {
    id: LEAVER_PARENT_ID,
    threads: {
      fetchActive: async () => ({ threads: new Map([[home.id, home]]) }),
      fetchArchived: async () => ({ threads: new Map() }),
      create: async () => { throw new Error('the home stands already: no create expected'); },
    },
  };
  const client = {
    channels: {
      fetch: async (id) => {
        if (id === old.id) return old;
        if (id === home.id) return home;
        if (id === parent.id) return parent;
        return null;
      },
    },
  };
  return { old, home, parent, client };
}

test('syncCardMessage: a card standing in the checklist thread comes down there and posts nothing anywhere', async () => {
  const { old, home, client } = moveWorld();
  const card = sampleCard();
  const legsBefore = JSON.parse(JSON.stringify(card.legs));
  cardsFixture = { u5: card, _thread: { threadId: CHECKLIST_ID } };
  const standing = fakeMessage({ id: 'cc-moved', v2: true });
  old.byId.set('cc-moved', standing);
  cardsFixture.u5.messageId = 'cc-moved';
  await cc.syncCardMessage(client, cardsFixture, 'u5');
  assert.strictEqual(standing.deleted, true, 'the post in the checklist thread is deleted');
  assert.strictEqual(old.sent.length, 0, 'nothing new posts in the checklist thread');
  assert.strictEqual(home.sent.length, 0, 'nothing posts in any other thread either');
  assert.strictEqual(cardsFixture.u5.messageId, null, 'the record pointer clears');
  assert.deepStrictEqual(cardsFixture.u5.legs, legsBefore, 'the legs are untouched by the take-down');
  await cc.syncCardMessage(client, cardsFixture, 'u5');
  assert.strictEqual(old.sent.length + home.sent.length, 0, 'a second pass posts nothing anywhere');
});

test('syncCardMessage: a fresh card posts nothing even while the store still remembers the checklist thread', async () => {
  const { old, home, client } = moveWorld();
  const card = sampleCard();
  cardsFixture = { u6: card, _thread: { threadId: CHECKLIST_ID } };
  await cc.syncCardMessage(client, cardsFixture, 'u6');
  assert.strictEqual(old.sent.length, 0, 'nothing posts in the checklist thread');
  assert.strictEqual(home.sent.length, 0, 'nothing posts anywhere else');
  assert.strictEqual(cardsFixture.u6.messageId, null, 'no pointer is recorded');
  assert.strictEqual(cardsFixture._thread.threadId, CHECKLIST_ID, 'the remembered thread is left as the record of where posts used to go');
});

test('syncCardMessage: a settled card standing in the checklist thread comes down there the same way', async () => {
  const { old, home, client } = moveWorld();
  const card = sampleCard();
  card.legs.group = cc.proven(Date.now(), 'Live group read: Case Main not in the group');
  cardsFixture = { u7: card, _thread: { threadId: home.id } };
  const standing = fakeMessage({ id: 'cc-settled-old', v2: true });
  old.byId.set('cc-settled-old', standing);
  cardsFixture.u7.messageId = 'cc-settled-old';
  cardsFixture.u7.messageThreadId = CHECKLIST_ID;
  await cc.syncCardMessage(client, cardsFixture, 'u7');
  assert.strictEqual(standing.deleted, true, 'the settled post is deleted where it stands');
  assert.strictEqual(home.sent.length, 0, 'nothing posts anywhere');
  assert.strictEqual(cardsFixture.u7.messageId, null, 'the pointer clears');
  assert.strictEqual(cardsFixture.u7.messageThreadId, null, 'the thread pointer clears with it');
});

test('syncCardMessage: a transient error reading the old thread keeps the post and the pointer', async () => {
  const { old, home, client } = moveWorld();
  const card = sampleCard();
  cardsFixture = { u8: card, _thread: { threadId: CHECKLIST_ID } };
  const standing = fakeMessage({ id: 'cc-flaky-old', v2: true });
  old.byId.set('cc-flaky-old', standing);
  cardsFixture.u8.messageId = 'cc-flaky-old';
  const realFetch = old.messages.fetch;
  old.messages.fetch = async () => { const e = new Error('Service Unavailable'); e.code = 503; throw e; };
  await cc.syncCardMessage(client, cardsFixture, 'u8');
  old.messages.fetch = realFetch;
  assert.strictEqual(standing.deleted, false, 'the old post stands');
  assert.strictEqual(home.sent.length, 0, 'nothing posts anywhere on a blocked pass');
  assert.strictEqual(cardsFixture.u8.messageId, 'cc-flaky-old', 'the pointer keeps the old post for the next pass');
});

(async () => {
  for (const run of queue) await run();
  console.log(`\nleavers-v2: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
