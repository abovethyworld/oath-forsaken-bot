// Tests for the CC Rank Checklist post + how-to post pair
// (Dec 24, 2026): the two posts land together in the same pass,
// the how-to immediately after the checklist, the panel record
// tracks both ids, a replace pass takes the old pair down and
// lands exactly one new pair, an edit-in-place pass leaves the
// how-to untouched, a standing pair is adopted rather than
// duplicated, and the how-to's words are frozen.
// Run with: node test/cc-checklist-pair-tests.js
// Stubs only: in-memory store, fake thread, no Discord, no card
// service, no writes to data/.
const assert = require('node:assert');
const { MessageFlags } = require('discord.js');

let disk = { entries: [], messageId: null, page: 0 };
const LINKS = {};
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
require('../src/cards/showoff').fetchCard = async () => Buffer.from([137, 80, 78, 71]);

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

// ---- Fake thread -------------------------------------------------------
// Messages live in a Map keyed by numeric-string ids that grow with
// every send, so "immediately after" is a real order check.
function makeThread() {
  const msgs = new Map();
  const log = { sent: [], deleted: [], edits: [] };
  let nextId = 1000;
  let failHowToSend = false;
  function makeMsg(id, payload, opts = {}) {
    const m = {
      id: String(id),
      pinned: !!opts.pinned,
      embeds: (payload && payload.embeds ? payload.embeds : []).map((e) => (typeof e.toJSON === 'function' ? e.toJSON() : e)),
      flags: {
        has: (f) => (opts.cv2 === false ? false : f === MessageFlags.IsComponentsV2 && !!(payload && payload.flags === MessageFlags.IsComponentsV2) || !!opts.cv2),
      },
      pin: async () => { m.pinned = true; },
      edit: async (p) => { log.edits.push([m.id, p]); return m; },
      delete: async () => { log.deleted.push(m.id); msgs.delete(m.id); },
    };
    return m;
  }
  const t = {
    id: 'CCT-PAIR',
    messages: {
      fetch: async (arg) => {
        if (typeof arg === 'string') {
          if (msgs.has(arg)) return msgs.get(arg);
          throw Object.assign(new Error('Unknown Message'), { code: 10008 });
        }
        const all = [...msgs.values()];
        if (arg && arg.after) {
          return new Map(all.filter((m) => BigInt(m.id) > BigInt(arg.after)).map((m) => [m.id, m]));
        }
        return new Map(all.map((m) => [m.id, m]));
      },
    },
    send: async (payload) => {
      const isHowTo = !!(payload && payload.embeds && payload.embeds.length === 1);
      if (isHowTo && failHowToSend) throw new Error('how-to send failed (stub)');
      const m = makeMsg(nextId++, payload);
      msgs.set(m.id, m);
      log.sent.push([m.id, payload]);
      return m;
    },
    // Test-only helpers (not part of the Discord shape the module uses).
    _msgs: msgs,
    _log: log,
    _seed: (id, payload, opts) => { const m = makeMsg(id, payload, opts); msgs.set(m.id, m); if (Number(id) >= nextId) nextId = Number(id) + 1; return m; },
    _failHowToSend: (v) => { failHowToSend = v; },
  };
  return t;
}

function pairInThread(t) {
  const all = [...t._msgs.values()];
  return {
    checklists: all.filter((m) => m.flags.has(MessageFlags.IsComponentsV2)),
    howTos: all.filter((m) => cc.isHowToMessage(m)),
    all,
  };
}

const ENTRY = { id: 'rsn:zezima:SOTW Winner:100', rsn: 'Zezima', rsnKey: 'zezima', oldRank: 'None', newRank: 'SOTW Winner', at: 100, held: false };

test('the how-to payload carries the frozen words, byte for byte', () => {
  const payload = cc.buildHowToPayload();
  assert.strictEqual(payload.embeds.length, 1, 'one embed');
  const e = payload.embeds[0].toJSON();
  assert.strictEqual(e.title, '⛧ How to Use the CC Checklist ⛧');
  assert.strictEqual(e.color, 0x6B080E, 'the standing colour');
  assert.strictEqual(e.description,
    'When someone ranks up in Discord, they get added here automatically.\n\n'
    + '**What to do:**\n'
    + '⛧ Update their rank in the in-game clan chat\n'
    + '⛧ Press the ✅ button with their number\n\n'
    + '**Buttons:**\n'
    + '✅ - Done, you updated them in-game\n'
    + '⏸️ - Hold, skip this one for now\n'
    + '◀️ ▶️ - Flip through pages\n'
    + '🗑️ Clear All - Wipe the whole list (asks first)\n\n'
    + '**Pings:**\n'
    + '<@&1559768312613703710> gets pinged when someone is added. The ping deletes itself when you press ✅.');
  assert.deepStrictEqual(payload.allowedMentions, { parse: [] }, 'the frozen ping text never actually pings');
});

test('creation: the pair lands in order in one pass and the record tracks both ids', async () => {
  thread = makeThread();
  disk = { entries: [ENTRY], messageId: null, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const { sent } = thread._log;
  assert.strictEqual(sent.length, 2, 'two posts land in the pass');
  assert.strictEqual(sent[0][1].flags, MessageFlags.IsComponentsV2, 'the checklist posts first');
  assert.ok(cc.isHowToMessage({ embeds: sent[1][1].embeds.map((x) => x.toJSON()) }), 'the how-to posts second');
  assert.ok(BigInt(sent[1][0]) > BigInt(sent[0][0]), 'the how-to stands immediately after the checklist');
  assert.strictEqual(disk.messageId, sent[0][0]);
  assert.strictEqual(disk.howToMessageId, sent[1][0], 'the record tracks the how-to id');
  const pair = pairInThread(thread);
  assert.strictEqual(pair.all.length, 2, 'the thread holds exactly the pair');
  assert.strictEqual(pair.howTos.length, 1);
});

test('edit in place: a refresh that does not replace leaves the how-to untouched', async () => {
  // Continues the thread and record from the creation test.
  const howToId = disk.howToMessageId;
  const sentBefore = thread._log.sent.length;
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.strictEqual(thread._log.sent.length, sentBefore, 'no new post lands');
  assert.deepStrictEqual(thread._log.deleted, [], 'nothing is deleted');
  assert.ok(!thread._log.edits.some(([id]) => id === howToId), 'the how-to is never edited');
  assert.strictEqual(disk.howToMessageId, howToId, 'the record still tracks the same how-to');
});

test('adoption: a standing pair is recognised and recorded, never duplicated', async () => {
  thread = makeThread();
  const checklist = thread._seed('2000', { flags: MessageFlags.IsComponentsV2 }, { cv2: true });
  thread._seed('2001', cc.buildHowToPayload());
  thread._seed('1999', { content: 'an older post' });
  disk = { entries: [], messageId: checklist.id, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.strictEqual(thread._log.sent.length, 0, 'no second how-to is posted');
  assert.deepStrictEqual(thread._log.deleted, [], 'nothing is taken down');
  assert.strictEqual(disk.howToMessageId, '2001', 'the standing how-to id is recorded');
  assert.strictEqual(disk.messageId, '2000', 'the checklist id stands');
});

test('adoption: a different post under the checklist is not recorded as the how-to', async () => {
  thread = makeThread();
  const checklist = thread._seed('2100', { flags: MessageFlags.IsComponentsV2 }, { cv2: true });
  thread._seed('2101', { embeds: [{ title: 'Something else', description: 'not the how-to', color: 123 }] });
  disk = { entries: [], messageId: checklist.id, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.ok(!disk.howToMessageId, 'no how-to id is recorded');
  assert.strictEqual(thread._log.sent.length, 0, 'nothing is posted');
});

test('replace: the old pair comes down, one new pair lands in order, and a second replace still leaves one pair', async () => {
  thread = makeThread();
  const classic = thread._seed('3000', {}, { cv2: false });
  classic.pinned = false;
  thread._seed('3001', cc.buildHowToPayload());
  disk = { entries: [ENTRY], messageId: '3000', howToMessageId: '3001', page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.deepStrictEqual([...thread._log.deleted].sort(), ['3000', '3001'], 'the old pair is taken down');
  let pair = pairInThread(thread);
  assert.strictEqual(pair.all.length, 2, 'exactly one pair stands');
  assert.strictEqual(pair.howTos.length, 1, 'exactly one how-to stands');
  assert.strictEqual(pair.all[0].id, disk.messageId, 'the checklist stands first');
  assert.strictEqual(pair.all[1].id, disk.howToMessageId, 'the how-to stands directly under it');

  // Second replace pass: flip the standing checklist back to a
  // pre-style post so the refresh replaces it again.
  const standing = thread._msgs.get(disk.messageId);
  standing.flags = { has: () => false };
  const firstPair = [disk.messageId, disk.howToMessageId];
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  pair = pairInThread(thread);
  assert.strictEqual(pair.all.length, 2, 'still exactly one pair after the second replace');
  assert.strictEqual(pair.howTos.length, 1, 'no stacked how-to copies');
  assert.ok(!pair.all.some((m) => firstPair.includes(m.id)), 'the first pair is gone');
  assert.strictEqual(pair.all[0].id, disk.messageId);
  assert.strictEqual(pair.all[1].id, disk.howToMessageId);
});

test('how-to deleted by hand: an edit pass leaves it, the next replace pass restores the pair', async () => {
  thread = makeThread();
  disk = { entries: [], messageId: null, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const howToId = disk.howToMessageId;
  thread._msgs.delete(howToId); // deleted by hand: no log, no record change
  const sentBefore = thread._log.sent.length;
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.strictEqual(thread._log.sent.length, sentBefore, 'an edit pass does not restore the how-to');
  // Force a replace pass (the standing checklist reads pre-style).
  const standing = thread._msgs.get(disk.messageId);
  standing.flags = { has: () => false };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const pair = pairInThread(thread);
  assert.strictEqual(pair.all.length, 2, 'the pair stands whole again');
  assert.strictEqual(pair.howTos.length, 1, 'exactly one how-to stands');
  assert.notStrictEqual(disk.howToMessageId, howToId, 'the record tracks the restored how-to');
});

test('checklist deleted by hand: recovery lands the pair together again', async () => {
  thread = makeThread();
  disk = { entries: [], messageId: null, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const oldPair = [disk.messageId, disk.howToMessageId];
  thread._msgs.delete(disk.messageId); // the checklist is deleted by hand
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const pair = pairInThread(thread);
  assert.strictEqual(pair.all.length, 2, 'exactly one pair stands');
  assert.strictEqual(pair.howTos.length, 1, 'the standing how-to was not stacked on');
  assert.ok(!pair.all.some((m) => oldPair.includes(m.id)), 'the old pair is gone');
  assert.strictEqual(pair.all[0].id, disk.messageId, 'the new checklist stands first');
  assert.strictEqual(pair.all[1].id, disk.howToMessageId, 'the new how-to stands directly under it');
});

test('an untracked standing how-to is taken down by a replace pass, never stacked on', async () => {
  thread = makeThread();
  thread._seed('4001', cc.buildHowToPayload()); // standing copy, no record of it
  disk = { entries: [], messageId: null, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const pair = pairInThread(thread);
  assert.strictEqual(pair.howTos.length, 1, 'exactly one how-to stands');
  assert.ok(thread._log.deleted.includes('4001'), 'the untracked copy came down');
  assert.strictEqual(pair.all[0].id, disk.messageId);
  assert.strictEqual(pair.all[1].id, disk.howToMessageId);
});

test('how-to send failure: the checklist stands and the record keeps no how-to id', async () => {
  thread = makeThread();
  thread._failHowToSend(true);
  disk = { entries: [], messageId: null, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.ok(disk.messageId, 'the checklist post is recorded');
  assert.strictEqual(disk.howToMessageId, null, 'no how-to id is recorded for a post that never landed');
});

(async () => {
  for (const fn of queue) await fn();
  console.log(`\ncc-checklist-pair: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
