// Tests for the RSN printed on CC checklist entries (src/cc-checklist.js whoOf).
// Run with: node test/cc-checklist-rsn-tests.js
const assert = require('node:assert');

let disk = { entries: [], messageId: null, page: 0 };
const LINKS = {
  '1': { rsns: ['RuneReap3r'], active: 'RuneReap3r' },
  '3': { rsns: ['Alt One', 'Main Two'], active: 'Main Two' },
  '4': { rsn: 'Legacy' },
};
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f) => (String(f).includes('rsn-links') ? JSON.parse(JSON.stringify(LINKS)) : JSON.parse(JSON.stringify(disk))),
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) disk = JSON.parse(JSON.stringify(d)); },
  setHealthClient: () => {},
};
const sends = [];
const edits = [];
const thread = {
  send: async (m) => { sends.push(m); return { id: `m${sends.length}`, edit: async (x) => { edits.push(x); } }; },
  messages: { fetch: async () => ({ edit: async (x) => { edits.push(x); } }) },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };
const womPath = require.resolve('../src/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };

const cc = require('../src/cc-checklist');
const guild = { id: 'g', client: {} };

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => { disk = { entries: [], messageId: null, page: 0 }; sends.length = 0; edits.length = 0; };
const panelText = () => edits.length ? edits[edits.length - 1].embeds[0].data.description : (sends.find((s) => s.embeds) || { embeds: [{ data: {} }] }).embeds[0].data.description;

test('panel entry for a linked member renders <@id> [ActiveRSN]', async () => {
  reset();
  await cc.addEntry(guild, '1', 'None', 'SOTW Winner');
  assert.ok(panelText().includes('<@1> [RuneReap3r] - New'), panelText());
});
test('panel entry for an unlinked member renders <@id> with no bracket', async () => {
  reset();
  await cc.addEntry(guild, '2', 'None', 'SOTW Winner');
  const t = panelText();
  assert.ok(t.includes('<@2> - New'), t);
  assert.ok(!t.includes('['), t);
});
test('multi-RSN member shows the active RSN only', async () => {
  reset();
  await cc.addEntry(guild, '3', 'None', 'SOTW Winner');
  const t = panelText();
  assert.ok(t.includes('<@3> [Main Two]') && !t.includes('Alt One'), t);
});
test('legacy { rsn } link renders its RSN', async () => {
  reset();
  await cc.addEntry(guild, '4', 'None', 'SOTW Winner');
  assert.ok(panelText().includes('<@4> [Legacy]'), panelText());
});
test('RSN entry rendering unchanged', async () => {
  reset();
  await cc.addRsEntry(guild, 'Zezima', 'None', 'SOTW Winner');
  const t = panelText();
  assert.ok(t.includes('**Zezima** (no Discord account linked)'), t);
});
test('batch message rows include [ActiveRSN] for linked winners', async () => {
  reset();
  await cc.addEntriesBatch(guild, [
    { userId: '1', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
    { userId: '2', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
  ]);
  const ping = sends.find((s) => s.content && s.content.includes('new CC update'));
  assert.ok(ping, 'ping message sent');
  assert.ok(ping.content.includes('- <@1> [RuneReap3r] - title set'), ping.content);
  assert.ok(ping.content.includes('- <@2> - title set'), ping.content);
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
