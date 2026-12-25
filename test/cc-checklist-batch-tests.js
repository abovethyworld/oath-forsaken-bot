// Tests for the RSN checklist entry and the batched champions push
// (src/cc-checklist.js addRsEntry / addEntriesBatch, src/competitions/champions.js).
// Run with: node test/cc-checklist-batch-tests.js
// Stubs only: in-memory store, fake thread. No Discord, no WOM, no data/ writes.
const assert = require('node:assert');

let disk = { entries: [], messageId: null, page: 0 };
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: () => JSON.parse(JSON.stringify(disk)),
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) disk = JSON.parse(JSON.stringify(d)); },
  setHealthClient: () => {},
};
const sends = [];
const edits = [];
// Sent messages are remembered by id so messages.fetch can hand back the same fake
// (with a delete spy); ids in `gone` fetch like an Unknown Message. Unknown ids keep
// the original behaviour (an editable panel stand-in).
const posted = new Map();
const deleted = [];
const gone = new Set();
const thread = {
  send: async (m) => {
    const id = `m${sends.push(m)}`;
    const msg = { id, edit: async (x) => { edits.push(x); }, delete: async () => { deleted.push(id); } };
    posted.set(id, msg);
    return msg;
  },
  messages: {
    fetch: async (id) => {
      if (gone.has(id)) { const e = new Error('Unknown Message'); e.code = 10008; throw e; }
      return posted.get(id) || { edit: async (x) => { edits.push(x); } };
    },
  },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };

const cc = require('../src/cc-checklist');
// The panel renders as a card now (Dec 19, 2026); these tests read
// the panel's words, so pin the card fetch off and let the panel
// use its embed fallback, whose text is what is asserted here.
// The card payload itself is pinned in staff-cards-tests.js.
require('../src/cards/showoff').fetchCard = async () => null;
const config = require('../src/config');
const champions = require('../src/competitions/champions');
const guild = { id: 'g', client: {} };

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => { disk = { entries: [], messageId: null, page: 0 }; sends.length = 0; edits.length = 0; posted.clear(); deleted.length = 0; gone.clear(); };
const roleMentions = (m) => (m.content.match(/<@&/g) || []).length;
const payloadText = (p) => {
  if (!p || !Array.isArray(p.components) || !p.components.length) return '';
  const c = typeof p.components[0].toJSON === 'function' ? p.components[0].toJSON() : p.components[0];
  const t = (c.components || []).find((x) => x.type === 10);
  return t ? t.content : '';
};
const panelText = () => edits.length ? payloadText(edits[edits.length - 1]) : payloadText(sends.find((s) => s.flags !== undefined));

test('RSN entry renders RSN + no-Discord note, dedupes on RSN+newRank, id drives buttons', async () => {
  reset();
  await cc.addRsEntry(guild, 'Zezima', 'None', 'SOTW Winner');
  await cc.addRsEntry(guild, 'zezima', 'None', 'SOTW Winner');
  assert.strictEqual(disk.entries.length, 1, 'deduped on normalised RSN');
  const e = disk.entries[0];
  assert.ok(!e.userId && e.rsn === 'Zezima' && e.id.startsWith('rsn:zezima:SOTW Winner:'));
  const panel = panelText();
  assert.ok(panel.includes('Zezima') && panel.includes('no Discord account linked') && !panel.includes('<@undefined>'));
  const panelJson = sends.find((s) => s.flags !== undefined).components[0].toJSON();
  const btn = panelJson.components.find((x) => x.type === 1).components[0].custom_id;
  assert.strictEqual(btn, `cc:done:${e.id}`);
  // a userId entry for the same newRank is a different entry
  await cc.addEntry(guild, '42', 'None', 'SOTW Winner');
  assert.strictEqual(disk.entries.length, 2);
});

test('batch of N: N panel entries, exactly 1 refresh message + 1 ping message listing everyone', async () => {
  reset();
  const items = [
    { userId: '1', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
    { userId: '2', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
    { rsn: 'Nobody', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
    { userId: '3', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
  ];
  const handled = await cc.addEntriesBatch(guild, items);
  assert.strictEqual(handled.length, 4);
  assert.strictEqual(disk.entries.length, 4, 'entries stay individual');
  assert.ok(disk.entries.every((e) => e.id && !e.pingMsgId));
  const pings = sends.filter((s) => typeof s.content === 'string'); // content-carrying sends are pings; the how-to post carries an embed and no content (pair, Dec 24, 2026)
  assert.strictEqual(pings.length, 1, 'exactly one ping message');
  assert.strictEqual(roleMentions(pings[0]), 1, 'one role mention');
  for (const x of ['<@1>', '<@2>', '<@3>', 'Nobody', '4 new CC updates']) assert.ok(pings[0].content.includes(x), x);
  assert.deepStrictEqual(pings[0].allowedMentions, { roles: [config.ccChecklist.ccUpdaterRoleId] });
  // dedupe: a repeat adds nothing and pings nothing
  const n = sends.length;
  await cc.addEntriesBatch(guild, items);
  assert.strictEqual(sends.length, n);
});

test('existing addEntry still pings once per entry (unchanged)', async () => {
  reset();
  await cc.addEntry(guild, '7', 'None', 'Zealot');
  await cc.addEntry(guild, '8', 'None', 'Zealot');
  assert.strictEqual(sends.filter((s) => typeof s.content === 'string').length, 2);
});

const owners = new Map([['foo', '1'], ['bar', '2'], ['baz', '3']]);
const END = Date.parse('2026-12-08T15:00:00Z');
const D = 86400000;
const gclient = { guilds: { cache: { get: () => guild } } };
const mkE = (id, rsns, extra = {}) => ({ id, title: `W${id} SOTW`, endsAt: new Date(END).toISOString(), winners: [], perMetric: { a: rsns.map((r) => ({ rsn: r, gained: 1 })) }, ...extra });
const pings = () => sends.filter((s) => typeof s.content === 'string').length;

test('sweep push: title-set = exactly 1 ping; title-set + title-off = exactly 2; no-op = 0', async () => {
  reset();
  const saved = config.winnerRoles;
  config.winnerRoles = [{ name: 'SOTW Winner', roleId: '900' }];
  try {
    const deps = { getMembers: async () => new Map(), owners, normName: (n) => String(n).toLowerCase(), now: END + D };
    const fresh = mkE(1, ['Foo', 'Bar', 'Nobody']);
    const old = mkE(2, ['Baz'], { ccFiled: ['3'], endsAt: new Date(END - 20 * D).toISOString() });
    const rec = [fresh, old];
    // sweep 1: fresh comp needs titles; old comp (20d past) needs title-off -> 2 pushes
    assert.strictEqual(await champions.fileTitleSets(gclient, rec, deps), true);
    assert.strictEqual(pings(), 1, 'one title-set ping for 3 winners');
    assert.strictEqual(await champions.fileTitleOffs(gclient, rec, deps), true);
    assert.strictEqual(pings(), 2, 'one more for the removal push');
    // sweep 2: nothing to do
    assert.strictEqual(await champions.fileTitleSets(gclient, rec, deps), false);
    assert.strictEqual(await champions.fileTitleOffs(gclient, rec, deps), false);
    assert.strictEqual(pings(), 2, 'no-op sweep sends nothing');
    // the removal entry renders as Remove CC rank; the panel has individual entries
    assert.strictEqual(disk.entries.length, 4);
    assert.ok(disk.entries.some((e) => e.newRank === 'Remove' && e.userId === '3'));
    assert.ok(disk.entries.some((e) => !e.userId && e.rsn === 'Nobody'));
  } finally { config.winnerRoles = saved; }
});

// --- batch post cleanup ---
const batchItems = (...ids) => ids.map((u) => ({ userId: u, oldRank: 'None', newRank: 'SOTW Winner', what: 'title set' }));
const batchMsgOf = () => sends.findIndex((s) => typeof s.content === 'string') + 1 && `m${sends.findIndex((s) => typeof s.content === 'string') + 1}`;

test('batch stamps both created entries with the batch message id; deduped item is not stamped', async () => {
  reset();
  await cc.addEntry(guild, '5', 'None', 'SOTW Winner'); // already on the panel (and its own ping message)
  const sendsBefore = sends.length;
  await cc.addEntriesBatch(guild, batchItems('5', '1', '2'));
  const batchSends = sends.slice(sendsBefore).filter((s) => typeof s.content === 'string');
  assert.strictEqual(batchSends.length, 1, 'exactly one batch message');
  const id = `m${sends.indexOf(batchSends[0]) + 1}`;
  const byUser = (u) => disk.entries.find((e) => e.userId === u);
  assert.strictEqual(byUser('1').batchMsgId, id);
  assert.strictEqual(byUser('2').batchMsgId, id);
  assert.strictEqual(byUser('5').batchMsgId, undefined, 'dedupe hit not stamped');
});

test('RSN-form entries are stamped too', async () => {
  reset();
  await cc.addEntriesBatch(guild, [{ rsn: 'Nobody', oldRank: 'None', newRank: 'SOTW Winner' }, ...batchItems('1')]);
  const id = batchMsgOf();
  assert.ok(disk.entries.every((e) => e.batchMsgId === id));
  assert.strictEqual(disk.entries.length, 2);
});

test('partial clear leaves the batch post; removing the last carrier deletes it', async () => {
  reset();
  await cc.addEntriesBatch(guild, batchItems('1', '2'));
  const id = batchMsgOf();
  assert.strictEqual(await cc.removeEntriesForUser(guild, '1'), 1);
  assert.deepStrictEqual(deleted, [], 'one member still carries the batch id');
  assert.strictEqual(await cc.removeEntriesForUser(guild, '2'), 1);
  assert.deepStrictEqual(deleted, [id]);
});

test('removeEntriesForUser with rsns also closes RSN-keyed entries (the leaver sweep)', async () => {
  reset();
  await cc.addEntriesBatch(guild, [
    { rsn: 'Some Rsn', oldRank: 'None', newRank: 'SOTW Winner' },
    { userId: '1', oldRank: 'None', newRank: 'SOTW Winner' },
  ]);
  const id = batchMsgOf();
  assert.strictEqual(await cc.removeEntriesForUser(guild, '9', ['Some Rsn']), 1, 'RSN entry closed by name');
  assert.strictEqual(disk.entries.length, 1);
  assert.strictEqual(disk.entries[0].userId, '1');
  assert.deepStrictEqual(deleted, [], 'batch post stays while another entry carries it');
  assert.strictEqual(await cc.removeEntriesForUser(guild, '1'), 1);
  assert.deepStrictEqual(deleted, [id]);
  assert.strictEqual(await cc.removeEntriesForUser(guild, '9', ['Other Rsn']), 0, 'unrelated RSNs untouched');
});

test('batch post already gone: removal still completes and does not throw', async () => {
  reset();
  await cc.addEntriesBatch(guild, batchItems('1'));
  gone.add(batchMsgOf());
  assert.strictEqual(await cc.removeEntriesForUser(guild, '1'), 1);
  assert.strictEqual(disk.entries.length, 0);
  assert.deepStrictEqual(deleted, []);
});

test('a delete failure on the batch post is swallowed', async () => {
  reset();
  await cc.addEntriesBatch(guild, batchItems('1'));
  posted.get(batchMsgOf()).delete = async () => { throw new Error('boom'); };
  const orig = console.error; console.error = () => {};
  try { assert.strictEqual(await cc.removeEntriesForUser(guild, '1'), 1); } finally { console.error = orig; }
});

test('Done on the last batch entry (real button handler) deletes the post; earlier Done does not', async () => {
  reset();
  await cc.addEntriesBatch(guild, batchItems('1', '2'));
  const id = batchMsgOf();
  const press = async (customId) => {
    const replies = [];
    const interaction = { customId, guild, member: { roles: { cache: { has: () => true, some: () => true } } }, reply: async (r) => { replies.push(r); }, update: async (r) => { replies.push(r); }, deferUpdate: async () => {}, deferReply: async () => {}, editReply: async (r) => { replies.push(r); } };
    assert.strictEqual(await cc.handleCcButton(interaction), true);
    return replies;
  };
  await press(`cc:done:${disk.entries[0].id}`);
  assert.deepStrictEqual(deleted, []);
  await press(`cc:done:${disk.entries[0].id}`);
  assert.deepStrictEqual(deleted, [id]);
});

test('Clear All (real confirmclear handler) deletes every live batch post', async () => {
  reset();
  await cc.addEntriesBatch(guild, batchItems('1', '2'));
  const first = batchMsgOf();
  await cc.addEntriesBatch(guild, batchItems('3'));
  const second = `m${sends.map((s, i) => (typeof s.content === 'string' ? i + 1 : 0)).filter(Boolean).pop()}`;
  assert.notStrictEqual(first, second);
  const replies = [];
  const interaction = { customId: 'cc:confirmclear', guild, member: { roles: { cache: { has: () => true, some: () => true } } }, update: async (r) => { replies.push(r); }, deferUpdate: async () => {}, editReply: async (r) => { replies.push(r); } };
  assert.strictEqual(await cc.handleCcButton(interaction), true);
  assert.strictEqual(disk.entries.length, 0);
  assert.deepStrictEqual([...deleted].sort(), [first, second].sort());
});

test('Done leaves a Mod-Log audit line naming the staffer (Dec 15, 2026, I3)', async () => {
  reset();
  await cc.addEntry(guild, '42', 'None', 'Initiate');
  const entryId = disk.entries[0].id;
  const logId = config.standingWatch && config.standingWatch.logChannelId;
  assert.ok(logId, 'standing-watch log channel is configured');
  const auditPosts = [];
  const logChannel = { send: async (m) => { auditPosts.push(m); return { id: 'audit1' }; } };
  const client = { channels: { fetch: async (id) => (id === logId ? logChannel : null) } };
  const replies = [];
  const interaction = {
    customId: `cc:done:${entryId}`, guild, client, user: { id: 'staffer9' },
    member: { roles: { cache: { has: () => true, some: () => true } } },
    reply: async (r) => { replies.push(r); }, update: async (r) => { replies.push(r); },
    deferUpdate: async () => {}, deferReply: async () => {}, editReply: async (r) => { replies.push(r); },
  };
  assert.strictEqual(await cc.handleCcButton(interaction), true);
  assert.strictEqual(disk.entries.length, 0, 'entry cleared');
  assert.strictEqual(auditPosts.length, 1, 'exactly one audit line');
  assert.ok(auditPosts[0].content.includes('<@staffer9>'), 'names the staffer');
  assert.ok(auditPosts[0].content.includes('Initiate'), 'names what was cleared');
  assert.deepStrictEqual(auditPosts[0].allowedMentions, { parse: [] }, 'the audit line pings nobody');
});

(async () => {
  for (const t of queue) await t();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
