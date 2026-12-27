// Tests for the CC Rank Checklist panel's new card style
// (Dec 24, 2026, Surface 3 of the card-style run): the panel post
// stands as a Components V2 container, and a pre-style post is
// replaced once at the first refresh, never edited into the style.
// Run with: node test/cc-checklist-v2-tests.js
// Stubs only: in-memory store, fake thread, no Discord, no card
// service, no writes to data/.
const assert = require('node:assert');
const { MessageFlags } = require('discord.js');

let disk = { entries: [], messageId: null, page: 0 };
const LINKS = { '9': { rsns: ['aqui', 'aqui alt'], active: 'aqui' } };
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f) => (String(f).includes('rsn-links') ? JSON.parse(JSON.stringify(LINKS)) : JSON.parse(JSON.stringify(disk))),
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) disk = JSON.parse(JSON.stringify(d)); },
  setHealthClient: () => {},
};
const healthPath = require.resolve('../src/bot-health');
require.cache[healthPath] = {
  id: healthPath, filename: healthPath, loaded: true,
  exports: { alertHealth: async () => true, ensureHealthChannel: async () => null },
};
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };

// The card fetch is a switch: a PNG when "the service answers",
// null when it is down (the panel then carries its words as text).
let cardUp = true;
require('../src/cards/showoff').fetchCard = async () => (cardUp ? Buffer.from([137, 80, 78, 71]) : null);

// Fake thread, swapped per test through the needChannel stub.
let thread = null;
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };

const cc = require('../src/cc-checklist');
const guild = { id: 'g', client: {}, members: { cache: { get: () => undefined }, fetch: async () => { const e = new Error('Unknown Member'); e.code = 10007; throw e; } } };

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

const ENTRY = { id: '9:Initiate:100', userId: '9', name: 'chris', oldRank: 'None', newRank: 'Initiate', at: 100, held: false };
const RSN_ENTRY = { id: 'rsn:zezima:SOTW Winner:100', rsn: 'Zezima', rsnKey: 'zezima', oldRank: 'None', newRank: 'SOTW Winner', at: 100, held: true };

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

function expectedButtons(entries, page) {
  return cc.buildButtons(entries, page)
    .flatMap((row) => row.toJSON().components.map((b) => [b.custom_id, b.label, b.style]));
}

test('card payload: picture in the gallery slot, divider, the same buttons buildButtons makes', () => {
  const entries = [ENTRY, RSN_ENTRY];
  const files = [{ name: 'cc-checklist.png' }];
  const payload = cc.buildPayload(entries, 0, files);
  assert.strictEqual(payload.files, files, 'the card picture rides as the file');
  const c = containerOf(payload);
  const gallery = c.components[0];
  assert.strictEqual(gallery.type, 12, 'first part is the media gallery');
  assert.strictEqual(gallery.items[0].media.url, 'attachment://cc-checklist.png');
  assert.strictEqual(c.components[1].type, 14, 'a divider under the picture');
  assert.deepStrictEqual(rowButtons(c), expectedButtons(entries, 0), 'every button stands, in order');
  const ids = rowButtons(c).map((b) => b[0]);
  assert.ok(ids.includes(`cc:done:${ENTRY.id}`) && ids.includes(`cc:hold:${ENTRY.id}`), 'Done and Hold ride the entry id');
  assert.ok(ids.includes('cc:clearall'), 'Clear All stands');
  const labels = rowButtons(c).map((b) => b[1]);
  const doneLabel = rowButtons(c).find((b) => b[0] === `cc:done:${ENTRY.id}`)[1];
  const holdLabel = rowButtons(c).find((b) => b[0] === `cc:hold:${ENTRY.id}`)[1];
  assert.strictEqual(doneLabel, holdLabel, 'Done and Hold carry the same name');
  assert.ok(doneLabel.startsWith('chris'), 'the buttons carry the person name the card row prints');
});

test('text fallback: every word of the embed stands as container text, footer included', () => {
  const entries = [ENTRY, RSN_ENTRY];
  const payload = cc.buildPayload(entries, 0, null);
  assert.deepStrictEqual(payload.files, [], 'the fallback drops the picture');
  const c = containerOf(payload);
  const text = c.components[0];
  assert.strictEqual(text.type, 10, 'first part is a text display');
  const embed = cc.buildEmbed(entries, 0).toJSON();
  assert.strictEqual(text.content, `## ${embed.title}\n\n${embed.description}\n\n${embed.footer.text}`, 'the words are the embed words, unchanged');
  assert.ok(text.content.includes('[aqui (active), aqui alt]'), 'the full RSN list renders, active tagged');
  assert.ok(text.content.includes('HELD'), 'the held tag stands');
  assert.deepStrictEqual(rowButtons(c), expectedButtons(entries, 0), 'the buttons still stand');
});

test('empty list: the all-caught-up words stand, no buttons, no divider', () => {
  const payload = cc.buildPayload([], 0, null);
  const c = containerOf(payload);
  assert.strictEqual(c.components.length, 1, 'only the text part stands');
  assert.ok(c.components[0].content.includes('All Caught Up. No Pending In-Game Rank Updates.'));
  const cardPayload = cc.buildPayload([], 0, [{ name: 'cc-checklist.png' }]);
  const cc2 = containerOf(cardPayload);
  assert.strictEqual(cc2.components.length, 1, 'only the gallery stands when the list is empty');
});

test('paging: six entries put Prev and Next on the nav row, disabled at the edges', () => {
  const entries = Array.from({ length: 6 }, (_, i) => ({ ...RSN_ENTRY, id: `rsn:r${i}:SOTW Winner:100`, rsn: `Rsn${i}`, rsnKey: `rsn${i}` }));
  const page0 = rowButtons(containerOf(cc.buildPayload(entries, 0, null)));
  const next = page0.find((b) => b[0] === 'cc:next');
  const prev = page0.find((b) => b[0] === 'cc:prev');
  assert.ok(next && prev, 'both paging buttons stand');
  const page0Json = containerOf(cc.buildPayload(entries, 0, null));
  const navRow = page0Json.components.filter((p) => p.type === 1).pop();
  assert.strictEqual(navRow.components.find((b) => b.custom_id === 'cc:prev').disabled, true, 'Prev is disabled on page 1');
  assert.strictEqual(navRow.components.find((b) => b.custom_id === 'cc:next').disabled, false, 'Next is live on page 1');
  const embed = cc.buildEmbed(entries, 0).toJSON();
  assert.ok(embed.footer.text.includes('Page 1 of 2 (6 total)'), 'the page note stands in the footer');
});

// ---- One-time conversion ----------------------------------------------

function fakeThread(msgs, log) {
  let seq = 0;
  return {
    id: 'CCT1',
    messages: {
      fetch: async (mid) => {
        if (msgs.has(mid)) return msgs.get(mid);
        throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      },
    },
    send: async (payload) => {
      // Ids only ever grow (Discord's shape): a size-based id is
      // reused once a post is deleted, and the header + panel pair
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

test('conversion: a pinned pre-style post is deleted once, replaced, re-pinned, then edited in place', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const msgs = new Map();
  thread = fakeThread(msgs, log);
  const classic = {
    id: 'OLD-1',
    pinned: true,
    flags: { has: () => false },
    pin: async () => {},
    edit: async () => { throw new Error('a pre-style post cannot take the style by edit'); },
    delete: async () => { log.deleted.push('OLD-1'); msgs.delete('OLD-1'); },
  };
  msgs.set('OLD-1', classic);
  disk = { entries: [RSN_ENTRY], messageId: 'OLD-1', page: 0 };
  cardUp = true;
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.deepStrictEqual(log.deleted, ['OLD-1'], 'the pre-style post is deleted');
  // The header set (Dec 26, 2026): the first pass also posts the
  // header from the shipped art, above the panel; the checklist
  // still lands as the only panel post (Dec 25, 2026: no how-to
  // pair).
  assert.strictEqual(log.sent.length, 2, 'the header and the checklist land in the pass');
  assert.strictEqual(log.sent[0][1].files[0].name, cc.HEADER_ART_NAME, 'the first post is the header');
  assert.strictEqual(log.sent[1][1].flags, MessageFlags.IsComponentsV2, 'the new post stands in the new style');
  assert.deepStrictEqual(log.pins, [log.sent[0][0], log.sent[1][0]], 'the header and the new post are both pinned');
  assert.strictEqual(disk.messageId, log.sent[1][0], 'the panel record points at the new post');
  assert.strictEqual(disk.headerPostId, log.sent[0][0], 'the record tracks the header post');
  assert.strictEqual(disk.howToMessageId, null, 'the record tracks no how-to');

  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.strictEqual(log.sent.length, 2, 'the converted post is not replaced again');
  assert.deepStrictEqual(log.deleted, ['OLD-1'], 'nothing else is ever deleted');
  assert.strictEqual(log.edits.length, 1, 'the second refresh edits in place');
  assert.strictEqual(log.edits[0][1].flags, MessageFlags.IsComponentsV2, 'the edit stays in the new style');
});

test('conversion with the card service down: the replacement still stands in the new style, as text', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const msgs = new Map();
  thread = fakeThread(msgs, log);
  msgs.set('OLD-2', {
    id: 'OLD-2',
    pinned: false,
    flags: { has: () => false },
    pin: async () => {},
    edit: async () => { throw new Error('no edit'); },
    delete: async () => { log.deleted.push('OLD-2'); msgs.delete('OLD-2'); },
  });
  disk = { entries: [], messageId: 'OLD-2', page: 0 };
  cardUp = false;
  try {
    assert.strictEqual(await cc.refreshChecklist(guild), true);
    assert.deepStrictEqual(log.deleted, ['OLD-2']);
    assert.strictEqual(log.sent.length, 2, 'the header and the checklist land even with the card service down');
    assert.strictEqual(disk.howToMessageId, null, 'the record tracks no how-to');
    assert.strictEqual(log.sent[1][1].flags, MessageFlags.IsComponentsV2, 'the fallback replacement is new-style too');
    assert.deepStrictEqual(log.sent[1][1].files, [], 'the fallback carries no picture');
    // The header posted in the same pass, so the pair stands
    // pinned in order (the settled panels' shape); a conversion
    // with the header already standing keeps the old pin state.
    assert.deepStrictEqual(log.pins, [log.sent[0][0], log.sent[1][0]], 'the header and the fresh panel are both pinned');
    const c = containerOf(log.sent[1][1]);
    assert.ok(c.components[0].content.includes('All Caught Up.'), 'the empty words stand in the frame');
  } finally {
    cardUp = true;
  }
});

(async () => {
  for (const fn of queue) await fn();
  console.log(`\ncc-checklist-v2: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
