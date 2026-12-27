// Pure-core and handler-guard tests for src/staff/rsn-lookup.js.
// Run with: node test/rsn-lookup-tests.js
const assert = require('node:assert');
// Surface 8 (new card style): a reply payload carries one container;
// its type-10 parts are the texts, its type-1 parts the rows.
function contJson(p) { return p.components[0].toJSON(); }
function contTexts(p) { return contJson(p).components.filter((c) => c.type === 10).map((c) => c.content); }
function contText(p) { return contTexts(p).join('\n'); }
function contRows(p) { return contJson(p).components.filter((c) => c.type === 1); }
function contMenu(p) { return contRows(p)[0].components[0]; }


const LINKS = {
  '1': { rsns: ['Iron Hollow', 'Side_Alt'], active: 'Iron Hollow' },
  '2': { rsns: ['RuneReap3r'] },
  '3': { rsn: 'Legacy Guy' },
  '9': { rsns: ['Ghost Walker'], active: 'Ghost Walker' },
  '5': { rsns: ['Typed One'], type: 'Ironman' },
};
let STATE = { threadId: 'T1', messageId: null };
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f) => (String(f).includes('rsn-links') ? JSON.parse(JSON.stringify(LINKS)) : { ...STATE }),
  atomicWrite: (f, d) => { if (String(f).includes('rsn-lookup')) STATE = { ...d }; },
  setHealthClient: () => {},
};
const gcPath = require.resolve('../src/guild-cache');
const MEMBERS = new Map([
  ['1', { user: { username: 'hollowguy' }, displayName: 'HollowArcanist' }],
  ['2', { user: { username: 'reaper' }, displayName: 'Reaper' }],
  ['3', { user: { username: 'legacy' }, displayName: 'LegacyDisplay' }],
  ['5', { user: { username: 'typed' }, displayName: 'Typed' }],
]);
require.cache[gcPath] = { id: gcPath, filename: gcPath, loaded: true, exports: { getMembers: async () => MEMBERS } };

const { findMatches, replyFor, handleLookupMessage, handleThreadUpdate, buildResultEmbed, lookupPostUrl, refreshPanel } = require('../src/staff/rsn-lookup');
const botConfig = require('../src/config');
const byId = {};
for (const [id, m] of MEMBERS) byId[id] = { username: m.user.username, displayName: m.displayName };

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reply = (q) => { const r = replyFor(q, findMatches(q, LINKS, byId)); assert.ok(!r.includes('<@'), r); return r; };

test('exact Discord username', () => {
  const m = findMatches('Hollowguy', LINKS, byId);
  assert.strictEqual(m.length, 1); assert.strictEqual(m[0].kind, 'name'); assert.ok(m[0].exact);
});
test('partial nickname: hollow finds HollowArcanist', () => {
  const m = findMatches('hollow', LINKS, byId);
  assert.ok(m.some((x) => x.userId === '1' && x.displayName === 'HollowArcanist'));
});
test('active RSN match', () => {
  const m = findMatches('runereap3r', LINKS, byId);
  assert.strictEqual(m.length, 1); assert.strictEqual(m[0].kind, 'rsn'); assert.strictEqual(m[0].matchedRsn, 'RuneReap3r');
});
test('non-active RSN match, underscore/case-insensitive, record spelling kept', () => {
  const m = findMatches('SIDE ALT', LINKS, byId);
  assert.strictEqual(m.length, 1); assert.strictEqual(m[0].matchedRsn, 'Side_Alt');
});
test('legacy { rsn } entries match', () => {
  assert.strictEqual(findMatches('legacy guy', LINKS, byId)[0].userId, '3');
});
test('single name match reply with also-list', () => {
  assert.strictEqual(reply('hollowguy'), '**HollowArcanist** — RSN **Iron Hollow** · also: Side_Alt');
});
test('type field supported when present', () => {
  assert.strictEqual(reply('typed'), '**Typed** — RSN **Typed One** (Ironman)');
});
test('single RSN match reply', () => {
  assert.strictEqual(reply('runereap3r'), '**RuneReap3r** is **Reaper** on Discord');
});
test('RSN linked but member not in server', () => {
  assert.strictEqual(reply('ghost walker'), '**Ghost Walker** is linked, but that Discord account is not in the server.');
});
test('no match sentence', () => {
  assert.strictEqual(reply('  zzzz  '), "No link found for 'zzzz'. They may not be linked yet.");
});
test('multiple matches: list and cap at 8 with "and n more"', () => {
  const links = {}; const mem = {};
  for (let i = 0; i < 11; i++) { links[`u${i}`] = { rsns: [`Bulk ${i}`] }; mem[`u${i}`] = { username: `bulk${i}`, displayName: `Bulk${String(i).padStart(2, '0')}` }; }
  const r = replyFor('bulk', findMatches('bulk', links, mem));
  const lines = r.split('\n');
  assert.strictEqual(lines.length, 9);
  assert.strictEqual(lines[0], '- **Bulk00** — **Bulk 0**');
  assert.strictEqual(lines[8], '… and 3 more');
  assert.ok(!r.includes('<@'));
  const two = reply('hollow');
  assert.ok(two.startsWith('**') || two.startsWith('- '));
});
test('exact matches sort before partial', () => {
  const links = { a: { rsns: ['Zed'] }, b: { rsns: ['Abzedc'] } };
  const m = findMatches('zed', links, {});
  assert.deepStrictEqual(m.map((x) => x.userId), ['a', 'b']);
});

const fake = (over) => {
  const sent = [];
  const msg = { author: { bot: false }, guild: { id: 'g' }, content: 'hollow', channel: { id: 'T1', send: async (p) => { sent.push(p); } }, ...over };
  return { msg, sent };
};
test('handler answers in the lookup thread with no mentions allowed', async () => {
  // No standing message in the stub state, so this is the heal-send: one embed, no content.
  const { msg, sent } = fake();
  await handleLookupMessage(msg);
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(sent[0].allowedMentions, { parse: [] });
  assert.strictEqual(sent[0].content, undefined);
  assert.strictEqual(sent[0].flags, 32768);
  assert.ok(!contText(sent[0]).includes('<@'));
});
test('handler ignores bot author', async () => {
  const { msg, sent } = fake({ author: { bot: true } });
  await handleLookupMessage(msg); assert.strictEqual(sent.length, 0);
});
test('handler ignores wrong channel', async () => {
  const { msg, sent } = fake(); msg.channel.id = 'other';
  await handleLookupMessage(msg); assert.strictEqual(sent.length, 0);
});
test('handler ignores 1-char query', async () => {
  const { msg, sent } = fake({ content: ' a ' });
  await handleLookupMessage(msg); assert.strictEqual(sent.length, 0);
});

// --- one-message search box ---
const mkChannel = (over = {}) => {
  const log = { sent: [], edits: [], deletes: 0, archived: [], pins: 0 };
  const standing = { id: 'S1', pinned: true, flags: { has: (f) => f === 32768 }, delete: async () => { log.deletes++; }, edit: async (p) => { log.edits.push(p); } };
  const channel = {
    id: 'T1',
    send: async (p) => { log.sent.push(p); return { id: 'NEW1', pin: async () => { log.pins++; } }; },
    messages: { fetch: async (id) => { if (id === 'S1') return standing; const e = new Error('Unknown Message'); e.code = 10008; throw e; } },
    setArchived: async (v) => { log.archived.push(v); },
    ...over,
  };
  const msg = { author: { bot: false }, guild: { id: 'g' }, content: 'hollow', channel, delete: async () => { log.deletes++; } };
  return { msg, log };
};

test('lookup deletes the user message and edits the standing message; never sends', async () => {
  STATE = { threadId: 'T1', messageId: 'S1' };
  const { msg, log } = mkChannel();
  await handleLookupMessage(msg);
  assert.strictEqual(log.deletes, 1);
  assert.strictEqual(log.edits.length, 1);
  assert.strictEqual(log.sent.length, 0);
});
test('standing message missing: exactly one heal-send, id saved into state', async () => {
  STATE = { threadId: 'T1', messageId: 'GONE' };
  const { msg, log } = mkChannel();
  await handleLookupMessage(msg);
  assert.strictEqual(log.sent.length, 1);
  assert.strictEqual(log.sent[0].flags, 32768);
  assert.ok(log.sent[0].components && log.sent[0].components.length === 1);
  assert.strictEqual(log.edits.length, 0);
  assert.strictEqual(log.pins, 1);
  assert.strictEqual(STATE.messageId, 'NEW1');
  assert.strictEqual(STATE.threadId, 'T1');
});
test('result embed: reply text, search-again line, same title/colour as panel, no mentions', () => {
  const matches = findMatches('hollowguy', LINKS, byId);
  const e = buildResultEmbed('hollowguy', matches).data;
  assert.ok(e.description.includes(replyFor('hollowguy', matches)));
  assert.ok(e.description.endsWith('\n\nType another name to search again.'));
  assert.ok(!e.description.includes('<@'));
  const panel = require('../src/staff/rsn-lookup').buildPanelEmbed().data;
  assert.strictEqual(e.title, panel.title); assert.strictEqual(e.color, panel.color);
});
test('delete failure is logged and the lookup still completes; archived thread is reopened', async () => {
  STATE = { threadId: 'T1', messageId: 'S1' };
  const { msg, log } = mkChannel({ archived: true });
  msg.delete = async () => { throw new Error('Missing Permissions'); };
  const orig = console.error; const errs = []; console.error = (...a) => errs.push(a.join(' '));
  try { await handleLookupMessage(msg); } finally { console.error = orig; }
  assert.ok(errs.some((x) => x.includes('[rsn-lookup]')));
  assert.strictEqual(log.edits.length, 1);
  assert.deepStrictEqual(log.archived, [false]);
});
test('handleThreadUpdate unarchives the stored thread and ignores others', async () => {
  STATE = { threadId: 'T1', messageId: 'S1' };
  const calls = [];
  const th = (id, archived) => ({ id, archived, setArchived: async (v) => { calls.push([id, v]); } });
  await handleThreadUpdate(th('T1', false), th('T1', true));
  await handleThreadUpdate(th('X', false), th('X', true));
  await handleThreadUpdate(th('T1', true), th('T1', false));
  assert.deepStrictEqual(calls, [['T1', false]]);
  await handleThreadUpdate(null, { id: 'T1', archived: true, setArchived: async () => { throw new Error('boom'); } }); // never throws
});

test('lookupPostUrl: the panel post once its ids are stored, the thread before, the parent channel without a thread', () => {
  STATE = { threadId: 'T1', messageId: 'M9' };
  assert.strictEqual(lookupPostUrl('G1'), 'https://discord.com/channels/G1/T1/M9');
  STATE = { threadId: 'T1', messageId: null };
  assert.strictEqual(lookupPostUrl('G1'), 'https://discord.com/channels/G1/T1');
  STATE = { threadId: null, messageId: null };
  assert.strictEqual(lookupPostUrl('G1'), `https://discord.com/channels/G1/${botConfig.rsnLookup.parentChannelId}`);
  STATE = { threadId: 'T1', messageId: null };
});

// ─── The header door on refreshPanel (Dec 26, 2026, the header
// set): the shared door in src/staff/panel-header.js keeps a
// header post pinned above the panel — posted from the shipped
// art when none stands, adopted untouched when it does, and the
// panel re-posts under it whenever the header had to post or
// stands below the panel. A transient header fetch posts nothing
// that pass. The fake thread's pin() answers the way Discord
// does: the pin lands and a type-6 system post appears.
function makeThread() {
  const msgs = new Map();
  const log = { sent: [], edited: [], deleted: [] };
  let seq = 0;
  let clock = 1000;
  const mkMsg = (payload, over = {}) => {
    const msg = {
      id: over.id || `m${++seq}`,
      type: 0,
      author: { id: 'bot-1' },
      pinned: !!over.pinned,
      createdTimestamp: over.ts != null ? over.ts : clock++,
      flags: { has: () => true },
      payload,
      pin: async () => {
        msg.pinned = true;
        const notice = {
          id: `n-${msg.id}-${seq}`,
          type: 6,
          author: { id: 'bot-1' },
          delete: async () => { msgs.delete(notice.id); },
        };
        msgs.set(notice.id, notice);
      },
      delete: async () => { log.deleted.push(msg.id); msgs.delete(msg.id); },
      edit: async (p) => { log.edited.push(msg.id); msg.payload = p; },
    };
    msgs.set(msg.id, msg);
    return msg;
  };
  const thread = {
    id: 'T1',
    client: { user: { id: 'bot-1' } },
    _msgs: msgs,
    _log: log,
    _mkMsg: mkMsg,
    _failOn: null,
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') {
          const all = [...msgs.values()].reverse().slice(0, arg.limit || 50);
          return new Map(all.map((m) => [m.id, m]));
        }
        if (thread._failOn && thread._failOn.id === arg) throw thread._failOn.err;
        const m = msgs.get(arg);
        if (!m) { const e = new Error('Unknown Message'); e.code = 10008; throw e; }
        return m;
      },
    },
    send: async (payload) => { const m = mkMsg(payload); log.sent.push(m); return m; },
  };
  return thread;
}
const stateFromStore = () => ({ threadId: STATE.threadId, messageId: STATE.messageId, headerPostId: STATE.headerPostId || null });

test('header: none standing posts the header from the art, pins it, records its id, and the panel lands under it', async () => {
  STATE = { threadId: 'T1', messageId: null, headerPostId: null };
  const thread = makeThread();
  await refreshPanel(thread, stateFromStore());
  assert.strictEqual(thread._log.sent.length, 2);
  const [header, panel] = thread._log.sent;
  assert.ok(header.payload.files && header.payload.files.length === 1, 'the first send is the header art');
  assert.strictEqual(STATE.headerPostId, header.id);
  assert.strictEqual(header.pinned, true);
  assert.strictEqual(STATE.messageId, panel.id);
  assert.strictEqual(panel.pinned, true);
  assert.ok(header.createdTimestamp < panel.createdTimestamp, 'the header stands above the panel');
  assert.ok(![...thread._msgs.values()].some((m) => m.type === 6 && m.id.startsWith(`n-${header.id}`)), 'the header pin notice is deleted in the same pass');
});

test('header: a standing header is adopted untouched and the panel edits in place', async () => {
  STATE = { threadId: 'T1', messageId: 'P1', headerPostId: 'H1' };
  const thread = makeThread();
  thread._mkMsg(null, { id: 'H1', ts: 10, pinned: true });
  thread._mkMsg(null, { id: 'P1', ts: 20, pinned: true });
  await refreshPanel(thread, stateFromStore());
  assert.strictEqual(thread._log.sent.length, 0);
  assert.deepStrictEqual(thread._log.edited, ['P1']);
  assert.deepStrictEqual(thread._log.deleted, []);
  assert.strictEqual(STATE.headerPostId, 'H1');
});

test('header: a tracked header proven gone (10008) is re-posted and the panel re-posts under it', async () => {
  STATE = { threadId: 'T1', messageId: 'P1', headerPostId: 'GONE' };
  const thread = makeThread();
  thread._mkMsg(null, { id: 'P1', ts: 20, pinned: true });
  await refreshPanel(thread, stateFromStore());
  assert.strictEqual(thread._log.sent.length, 2);
  const [header, panel] = thread._log.sent;
  assert.strictEqual(STATE.headerPostId, header.id);
  assert.deepStrictEqual(thread._log.deleted, ['P1']);
  assert.strictEqual(STATE.messageId, panel.id);
  assert.ok(header.createdTimestamp < panel.createdTimestamp, 'the fresh panel lands under the fresh header');
});

test('header: a transient header fetch error posts nothing that pass', async () => {
  STATE = { threadId: 'T1', messageId: 'P1', headerPostId: 'H1' };
  const thread = makeThread();
  thread._mkMsg(null, { id: 'H1', ts: 10, pinned: true });
  thread._mkMsg(null, { id: 'P1', ts: 20, pinned: true });
  const err = new Error('socket hang up'); err.code = 500;
  thread._failOn = { id: 'H1', err };
  await refreshPanel(thread, stateFromStore());
  assert.strictEqual(thread._log.sent.length, 0);
  assert.strictEqual(thread._log.edited.length, 0);
  assert.strictEqual(STATE.messageId, 'P1');
  assert.strictEqual(STATE.headerPostId, 'H1');
});

test('header: a header standing below the panel puts the panel back under it', async () => {
  STATE = { threadId: 'T1', messageId: 'P1', headerPostId: 'H1' };
  const thread = makeThread();
  thread._mkMsg(null, { id: 'P1', ts: 20, pinned: true });
  const header = thread._mkMsg(null, { id: 'H1', ts: 30, pinned: true });
  await refreshPanel(thread, stateFromStore());
  assert.strictEqual(thread._log.sent.length, 1, 'only the panel re-posts; the header stands');
  assert.deepStrictEqual(thread._log.deleted, ['P1']);
  const panel = thread._log.sent[0];
  assert.strictEqual(STATE.messageId, panel.id);
  assert.ok(header.createdTimestamp < panel.createdTimestamp, 'the fresh panel lands under the header');
  assert.strictEqual(STATE.headerPostId, 'H1');
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
