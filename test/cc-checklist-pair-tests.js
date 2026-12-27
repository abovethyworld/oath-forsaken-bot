// Tests for the CC Rank Checklist post and the retired how-to
// post. The pair landed together from Dec 24, 2026; the owner
// retired the how-to on Dec 25, 2026 (standing information with
// no staff action on it does not stand in a working thread).
// The pins now read: the checklist lands alone on every pass,
// the record tracks no how-to, and every refresh takes a
// standing how-to down - tracked or recognised by its frozen
// words - while leaving every other post alone. The frozen
// words stay pinned because the take-down matches on them.
// The header set (Dec 26, 2026) adds one more kept post to the
// thread: the header picture stands pinned above the checklist,
// tracked as headerPostId. These tests count it as its own post
// (pairInThread's headers); the checklist is still the only
// panel post, and a standing header is seeded wherever a
// scenario starts from the settled state.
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
      payload,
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

function isHeaderPost(m) {
  return !!(m.payload && Array.isArray(m.payload.files)
    && m.payload.files.some((f) => f && f.name === cc.HEADER_ART_NAME));
}

function pairInThread(t) {
  const all = [...t._msgs.values()];
  return {
    checklists: all.filter((m) => m.flags.has(MessageFlags.IsComponentsV2)),
    howTos: all.filter((m) => cc.isHowToMessage(m)),
    headers: all.filter(isHeaderPost),
    all,
  };
}

// Seed the standing header a settled thread starts from, and
// point the record at it, so a scenario measures the panel pass
// and not the header's first post.
function seedHeader(t, id = '1998') {
  return t._seed(id, { files: [{ name: cc.HEADER_ART_NAME }] }, { pinned: true });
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

test('creation: the checklist lands alone and the record tracks no how-to', async () => {
  thread = makeThread();
  disk = { entries: [ENTRY], messageId: null, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const { sent } = thread._log;
  // The header posts first, above the panel (the header set,
  // Dec 26, 2026); the checklist is still the only panel post.
  assert.strictEqual(sent.length, 2, 'the header and the checklist land in the pass');
  assert.ok(isHeaderPost({ payload: sent[0][1] }), 'the first post is the header');
  assert.strictEqual(sent[1][1].flags, MessageFlags.IsComponentsV2, 'the second post is the checklist');
  assert.strictEqual(disk.messageId, sent[1][0]);
  assert.strictEqual(disk.headerPostId, sent[0][0], 'the record tracks the header post');
  assert.strictEqual(disk.howToMessageId, null, 'the record tracks no how-to');
  const pair = pairInThread(thread);
  assert.strictEqual(pair.all.length, 2, 'the thread holds the header and the checklist');
  assert.strictEqual(pair.headers.length, 1, 'one header stands');
  assert.strictEqual(pair.checklists.length, 1, 'one checklist stands');
  assert.strictEqual(pair.howTos.length, 0, 'no how-to stands');
});

test('edit in place: a refresh takes a standing tracked how-to down and edits the checklist', async () => {
  thread = makeThread();
  const checklist = thread._seed('2000', { flags: MessageFlags.IsComponentsV2 }, { cv2: true });
  thread._seed('2001', cc.buildHowToPayload());
  seedHeader(thread);
  disk = { entries: [], messageId: checklist.id, howToMessageId: '2001', headerPostId: '1998', page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.strictEqual(thread._log.sent.length, 0, 'no new post lands');
  assert.deepStrictEqual(thread._log.deleted, ['2001'], 'the tracked how-to is deleted');
  assert.ok(thread._log.edits.some(([id]) => id === '2000'), 'the checklist itself is edited in place');
  assert.strictEqual(disk.howToMessageId, null, 'the record clears the how-to id');
  assert.strictEqual(disk.messageId, '2000', 'the checklist id stands');
});

test('an untracked standing how-to is recognised by its words and taken down', async () => {
  thread = makeThread();
  const checklist = thread._seed('2000', { flags: MessageFlags.IsComponentsV2 }, { cv2: true });
  thread._seed('2001', cc.buildHowToPayload());
  thread._seed('1999', { content: 'an older post' });
  seedHeader(thread);
  disk = { entries: [], messageId: checklist.id, headerPostId: '1998', page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.strictEqual(thread._log.sent.length, 0, 'nothing is posted');
  assert.deepStrictEqual(thread._log.deleted, ['2001'], 'the untracked how-to copy came down');
  assert.ok(!disk.howToMessageId, 'no how-to id is recorded');
  assert.strictEqual(disk.messageId, '2000', 'the checklist id stands');
});

test('a different post under the checklist is left alone', async () => {
  thread = makeThread();
  const checklist = thread._seed('2100', { flags: MessageFlags.IsComponentsV2 }, { cv2: true });
  thread._seed('2101', { embeds: [{ title: 'Something else', description: 'not the how-to', color: 123 }] });
  seedHeader(thread);
  disk = { entries: [], messageId: checklist.id, headerPostId: '1998', page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.deepStrictEqual(thread._log.deleted, [], 'nothing is taken down');
  assert.strictEqual(thread._log.sent.length, 0, 'nothing is posted');
});

test('replace: the old checklist and a standing how-to come down, one checklist lands, and a second replace still leaves one post', async () => {
  thread = makeThread();
  const classic = thread._seed('3000', {}, { cv2: false });
  classic.pinned = false;
  thread._seed('3001', cc.buildHowToPayload());
  disk = { entries: [ENTRY], messageId: '3000', howToMessageId: '3001', page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.deepStrictEqual([...thread._log.deleted].sort(), ['3000', '3001'], 'the old checklist and the how-to are taken down');
  let pair = pairInThread(thread);
  assert.strictEqual(pair.all.length, 2, 'the header and the new checklist stand');
  assert.strictEqual(pair.howTos.length, 0, 'no how-to stands');
  assert.strictEqual(pair.headers.length, 1, 'one header stands');
  assert.strictEqual(pair.headers[0].id, disk.headerPostId, 'the standing header is the tracked one');
  assert.strictEqual(pair.checklists[0].id, disk.messageId, 'the standing checklist is the new one');
  assert.strictEqual(disk.howToMessageId, null, 'the record tracks no how-to');

  // Second replace pass: flip the standing checklist back to a
  // pre-style post so the refresh replaces it again.
  const standing = thread._msgs.get(disk.messageId);
  standing.flags = { has: () => false };
  const firstId = disk.messageId;
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  pair = pairInThread(thread);
  assert.strictEqual(pair.all.length, 2, 'still the header and one checklist after the second replace');
  assert.strictEqual(pair.howTos.length, 0, 'no how-to ever lands');
  assert.ok(!pair.all.some((m) => m.id === firstId), 'the first checklist is gone');
  assert.strictEqual(pair.checklists[0].id, disk.messageId);
});

test('a how-to that appears by hand is taken down on the next pass and never restored', async () => {
  thread = makeThread();
  disk = { entries: [], messageId: null, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const sentBefore = thread._log.sent.length;
  thread._seed('5001', cc.buildHowToPayload()); // a copy appears: no log, no record change
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  assert.ok(thread._log.deleted.includes('5001'), 'the copy is taken down');
  assert.strictEqual(thread._log.sent.length, sentBefore, 'no pass posts a how-to');
  const pair = pairInThread(thread);
  assert.strictEqual(pair.howTos.length, 0, 'no how-to stands');
});

test('checklist deleted by hand: recovery lands the checklist alone, and a standing how-to comes down in the same pass', async () => {
  thread = makeThread();
  disk = { entries: [], messageId: null, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const oldId = disk.messageId;
  thread._seed('6001', cc.buildHowToPayload());
  thread._msgs.delete(oldId); // the checklist is deleted by hand
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const pair = pairInThread(thread);
  assert.strictEqual(pair.all.length, 2, 'the header and the recovered checklist stand');
  assert.strictEqual(pair.howTos.length, 0, 'the how-to is gone');
  assert.ok(thread._log.deleted.includes('6001'), 'the how-to came down in the recovery pass');
  assert.strictEqual(pair.checklists[0].id, disk.messageId, 'the new checklist stands');
  assert.notStrictEqual(disk.messageId, oldId, 'the record points at the new post');
});

test('an untracked standing how-to with no checklist yet: the first refresh takes it down and posts only the checklist', async () => {
  thread = makeThread();
  thread._seed('4001', cc.buildHowToPayload()); // standing copy, no record of it
  disk = { entries: [], messageId: null, page: 0 };
  assert.strictEqual(await cc.refreshChecklist(guild), true);
  const pair = pairInThread(thread);
  assert.strictEqual(pair.howTos.length, 0, 'no how-to stands');
  assert.ok(thread._log.deleted.includes('4001'), 'the untracked copy came down');
  assert.strictEqual(pair.all.length, 2, 'the header and the checklist stand');
  assert.strictEqual(pair.checklists[0].id, disk.messageId);
});

(async () => {
  for (const fn of queue) await fn();
  console.log(`\ncc-checklist-pair: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
