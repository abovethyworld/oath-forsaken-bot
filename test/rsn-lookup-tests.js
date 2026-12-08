// Pure-core and handler-guard tests for src/rsn-lookup.js.
// Run with: node test/rsn-lookup-tests.js
const assert = require('node:assert');

const LINKS = {
  '1': { rsns: ['Iron Hollow', 'Side_Alt'], active: 'Iron Hollow' },
  '2': { rsns: ['RuneReap3r'] },
  '3': { rsn: 'Legacy Guy' },
  '9': { rsns: ['Ghost Walker'], active: 'Ghost Walker' },
  '5': { rsns: ['Typed One'], type: 'Ironman' },
};
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f) => (String(f).includes('rsn-links') ? JSON.parse(JSON.stringify(LINKS)) : { threadId: 'T1', messageId: null }),
  atomicWrite: () => {},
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

const { findMatches, replyFor, handleLookupMessage } = require('../src/rsn-lookup');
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
  const { msg, sent } = fake();
  await handleLookupMessage(msg);
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(sent[0].allowedMentions, { parse: [] });
  assert.ok(!sent[0].content.includes('<@'));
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

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
