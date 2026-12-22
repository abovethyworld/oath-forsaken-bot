// Regression tests for the CC checklist ping flow (session 2,
// class 4): the ping blocks in addEntry / addEntriesBatch were
// wrapped in bare catch {} — if the post-send stamp save (or the
// thread work around it) threw, CC Updaters were never pinged and
// nothing was logged anywhere. The flow must now log the failure
// and still keep the entry. The failure is driven by making the
// stamp save throw, which lands inside the ping block.
// Run with: node test/cc-ping-flow-log-tests.js
const assert = require('node:assert');

let disk = { entries: [], messageId: null, page: 0 };
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: () => JSON.parse(JSON.stringify(disk)),
  atomicWrite: (f, d) => {
    if (!String(f).includes('cc-checklist')) return;
    const stamped = (d.entries || []).some((e) => e.pingMsgId || e.batchMsgId);
    if (stamped) throw new Error('disk full on stamp save');
    disk = JSON.parse(JSON.stringify(d));
  },
  setHealthClient: () => {},
};
const thread = {
  send: async () => ({ id: 'm1', edit: async () => {}, delete: async () => {} }),
  messages: { fetch: async () => ({ edit: async () => {}, delete: async () => {} }) },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };

const cc = require('../src/cc-checklist');
const guild = { id: 'g', client: {} };

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

function captureErrors() {
  const lines = [];
  const orig = console.error;
  console.error = (...a) => { lines.push(a.map(String).join(' ')); };
  return { lines, restore: () => { console.error = orig; } };
}

test('addEntry: stamp-save failure inside the ping block is logged, entry kept', async () => {
  disk = { entries: [], messageId: null, page: 0 };
  const cap = captureErrors();
  try { await cc.addEntry(guild, '42', 'None', 'Initiate'); } finally { cap.restore(); }
  assert.strictEqual(disk.entries.length, 1, 'the entry itself is filed');
  assert.ok(cap.lines.some((l) => l.includes('Ping flow failed')), `failure was logged, got: ${cap.lines.join(' | ')}`);
});

test('addEntriesBatch: stamp-save failure inside the ping block is logged, entries kept', async () => {
  disk = { entries: [], messageId: null, page: 0 };
  const cap = captureErrors();
  let handled;
  try { handled = await cc.addEntriesBatch(guild, [{ userId: '7', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' }]); } finally { cap.restore(); }
  assert.strictEqual(disk.entries.length, 1, 'the batch entry is filed');
  assert.strictEqual(handled.length, 1, 'the caller still counts it handled');
  assert.ok(cap.lines.some((l) => l.includes('Batch ping flow failed')), `failure was logged, got: ${cap.lines.join(' | ')}`);
});

(async () => { for (const t of queue) await t(); console.log(`Results: ${passed} passed, ${failed} failed`); if (failed) process.exit(1); })();
