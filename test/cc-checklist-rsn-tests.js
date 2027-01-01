// Tests for the RSN printed on CC checklist entries (src/cc-checklist.js whoOf).
// Run with: node test/cc-checklist-rsn-tests.js
const assert = require('node:assert');

let disk = { entries: [], messageId: null, page: 0 };
const LINKS = {
  '1': { rsns: ['RuneReap3r'], active: 'RuneReap3r' },
  '3': { rsns: ['Alt One', 'Main Two'], active: 'Main Two' },
  '4': { rsn: 'Legacy' },
  '9': { rsns: ['aqui'], active: 'aqui' },
  '10': { rsns: ['sunshine4evr', 'Laviella'], active: 'sunshine4evr' },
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
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };

const cc = require('../src/cc-checklist');
// The panels render as cards now (Dec 19, 2026); these tests read
// the panels' words, so pin the card fetch off and let the panels
// use their embed fallback, whose text is what is asserted here.
// The card payloads themselves are pinned in staff-cards-tests.js.
require('../src/cards/showoff').fetchCard = async () => null;

const guild = { id: 'g', client: {} };

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => { disk = { entries: [], messageId: null, page: 0 }; sends.length = 0; edits.length = 0; };
const payloadText = (p) => {
  if (!p || !Array.isArray(p.components) || !p.components.length) return '';
  const c = typeof p.components[0].toJSON === 'function' ? p.components[0].toJSON() : p.components[0];
  const t = (c.components || []).find((x) => x.type === 10);
  return t ? t.content : '';
};
const panelText = () => edits.length ? payloadText(edits[edits.length - 1]) : payloadText(sends.find((s) => s.flags !== undefined));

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
test('multi-RSN member shows the full list, active first and marked (Dec 23, 2026)', async () => {
  reset();
  await cc.addEntry(guild, '3', 'None', 'SOTW Winner');
  const t = panelText();
  assert.ok(t.includes('<@3> [Main Two (active), Alt One]'), t);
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
// A guild whose member cache resolves user '9' as display name
// 'chris'; every other fetch answers Unknown Member. Used by the
// Dec 12, 2026 display-name cases below.
const namedGuild = {
  id: 'g',
  client: {},
  members: {
    cache: new Map([['9', { id: '9', displayName: 'chris' }]]),
    fetch: async (id) => {
      if (id === '9') return { id: '9', displayName: 'chris' };
      const e = new Error('Unknown Member'); e.code = 10007; throw e;
    },
  },
};
test('panel entry for a resolvable member leads with the recorded display name (Dec 12, 2026)', async () => {
  reset();
  await cc.addEntry(namedGuild, '9', 'None', 'Initiate');
  const t = panelText();
  assert.ok(t.includes('**chris** <@9> [aqui] - New'), t);
  assert.strictEqual(disk.entries[0].name, 'chris', 'name recorded on the entry');
  const ping = sends.find((s) => s.content && s.content.includes('New CC update needed'));
  assert.ok(ping && ping.content.includes('**chris** <@9> [aqui] - New'), ping && ping.content);
});
test('batch message rows lead with the display name for resolvable winners', async () => {
  reset();
  await cc.addEntriesBatch(namedGuild, [
    { userId: '9', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
  ]);
  const ping = sends.find((s) => s.content && s.content.includes('new CC update'));
  assert.ok(ping, 'ping message sent');
  // Jan 1, 2027: the batch row names the person once, in the panel
  // card's form, with no user mention, and words the change from
  // the ranks like the panel does (emoji markup stripped: the
  // words are what is pinned here).
  const plain = ping.content.replace(/<:[a-z0-9_]+:\d+>/gi, '').replace(/\s+/g, ' ');
  assert.ok(plain.includes('- **chris [aqui]** - New \u2192 SOTW Winner'), ping.content);
  assert.ok(!ping.content.includes('<@9>'), ping.content);
  assert.strictEqual(disk.entries[0].name, 'chris', 'name recorded on the batched entry');
});
test('batch message rows name a linked winner by their RSN once; the bare mention stands only when nothing else names them', async () => {
  reset();
  await cc.addEntriesBatch(guild, [
    { userId: '1', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
    { userId: '2', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
  ]);
  const ping = sends.find((s) => s.content && s.content.includes('new CC update'));
  assert.ok(ping, 'ping message sent');
  const plain = ping.content.replace(/<:[a-z0-9_]+:\d+>/gi, '').replace(/\s+/g, ' ');
  assert.ok(plain.includes('- **RuneReap3r** - New \u2192 SOTW Winner'), ping.content);
  assert.ok(plain.includes('- <@2> - New \u2192 SOTW Winner'), ping.content);
});

// A member whose server display name carries its own bracket
// (the approval nickname is "Nickname [RSN]"): the row used to
// print the name bracket AND the list bracket. One bracket group
// per row (Dec 23, 2026), the full list, active tagged.
const bracketGuild = {
  id: 'g',
  client: {},
  members: {
    cache: new Map([['10', { id: '10', displayName: 'Kenna [sunshine4evr]' }]]),
    fetch: async (id) => {
      if (id === '10') return { id: '10', displayName: 'Kenna [sunshine4evr]' };
      const e = new Error('Unknown Member'); e.code = 10007; throw e;
    },
  },
};
test('a bracketed display name renders one bracket group with the full list', async () => {
  reset();
  await cc.addEntry(bracketGuild, '10', 'None', 'Initiate');
  const t = panelText();
  assert.ok(t.includes('**Kenna** <@10> [sunshine4evr (active), Laviella]'), t);
  assert.ok(!t.includes('Kenna [sunshine4evr] ['), t);
});

test('per-person buttons carry the person\'s name, not the entry number (Dec 24, 2026)', async () => {
  const rows = cc.buildButtons([
    { id: 'e1', userId: '1', name: 'Reap', oldRank: 'None', newRank: 'Initiate', at: 1 },
    { id: 'e2', filedRsn: 'WinnerRsn', oldRank: 'None', newRank: 'Initiate', at: 1 },
  ], 0);
  const done = rows[0].components.map((b) => b.data.label);
  const hold = rows[1].components.map((b) => b.data.label);
  assert.deepStrictEqual(done, ['Reap [RuneReap3r]', 'WinnerRsn']);
  assert.deepStrictEqual(hold, ['Reap [RuneReap3r]', 'WinnerRsn']);
  assert.ok(rows[0].components.every((b) => b.data.custom_id.startsWith('cc:done:') && b.data.style === 2));
  assert.ok(rows[1].components.every((b) => b.data.custom_id.startsWith('cc:hold:') && b.data.style === 2));
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
