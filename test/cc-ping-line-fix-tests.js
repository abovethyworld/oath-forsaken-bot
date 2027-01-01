// Guard for the Jan 1, 2027 batch ping line fix (src/cc-checklist.js
// batchRowOf / batchWordingOf). The live title-off post read
// "Odin @Odin [Bax da boy (active), Bax Da Boy] - title off (BOTW
// Winner: remove CC rank)": the name stacked up to three times and
// the wording contradicted the panel ("BOTW Winner \u2192 Acolyte").
// These tests pin the fixed shape: one name per row in the panel
// card's form, no user mention beside a printed name, and wording
// built from the item's ranks.
// Run with: node test/cc-ping-line-fix-tests.js
const assert = require('node:assert');

let disk = { entries: [], messageId: null, page: 0 };
const LINKS = {
  '11': { rsns: ['Bax Da Boy', 'Bax da boy'], active: 'Bax da boy' },
  '12': { rsns: ['Ben Lad Iron'], active: 'Ben Lad Iron' },
  '9': { rsns: ['aqui'], active: 'aqui' },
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
require('../src/cards/showoff').fetchCard = async () => null;

// Members resolve with the approval-style nicknames the live post
// carried: "Odin [Bax Da Boy]" and "Ben Lad Iron [Ben Lad Iron]".
const DISPLAY = {
  '11': 'Odin [Bax Da Boy]',
  '12': 'Ben Lad Iron [Ben Lad Iron]',
  '9': 'chris',
};
const guild = {
  id: 'g',
  client: {},
  members: {
    cache: new Map(Object.entries(DISPLAY).map(([id, displayName]) => [id, { id, displayName }])),
    fetch: async (id) => {
      if (DISPLAY[id]) return { id, displayName: DISPLAY[id] };
      const e = new Error('Unknown Member'); e.code = 10007; throw e;
    },
  },
};

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => { disk = { entries: [], messageId: null, page: 0 }; sends.length = 0; edits.length = 0; };
const pingOf = () => sends.find((s) => s.content && s.content.includes('new CC update'));
const count = (hay, needle) => hay.split(needle).length - 1;
// Rank names carry their emoji markup in the display string (the
// panel embed and the single-entry pings print the same); strip
// it so the line assertions pin the words, not the emoji ids.
const plain = (s) => s.replace(/<:[a-z0-9_]+:\d+>/gi, '').replace(/\s+/g, ' ');

test('title-off batch: each person named once, panel wording, no user mentions', async () => {
  reset();
  await cc.addEntriesBatch(guild, [
    { userId: '11', oldRank: 'BOTW Winner', newRank: 'Acolyte' },
    { userId: '12', oldRank: 'BOTW Winner', newRank: 'Acolyte' },
  ]);
  const ping = pingOf();
  assert.ok(ping, 'ping message sent');
  assert.ok(plain(ping.content).includes('- **Odin [Bax da boy (active), Bax Da Boy]** - BOTW Winner \u2192 Acolyte (title off)'), ping.content);
  assert.ok(plain(ping.content).includes('- **Ben Lad Iron** - BOTW Winner \u2192 Acolyte (title off)'), ping.content);
  assert.strictEqual(count(ping.content, 'Odin'), 1, 'Odin named once');
  assert.strictEqual(count(ping.content, 'Ben Lad Iron'), 1, 'name==RSN entry renders once');
  assert.ok(!ping.content.includes('<@11>') && !ping.content.includes('<@12>'), 'no user mentions beside printed names');
  assert.strictEqual(count(ping.content, '<@&'), 1, 'the role mention in the head is the only ping');
  assert.ok(!ping.content.includes('remove CC rank'), 'no wording that reads as strip the rank');
  assert.ok(!ping.content.includes('title off ('), 'the old free-text what is gone');
});

test('title-off with no rank to go back to says remove CC rank, after the title words', async () => {
  reset();
  await cc.addEntriesBatch(guild, [
    { rsn: 'Some Winner', oldRank: 'SOTW Winner', newRank: 'Remove' },
  ]);
  const ping = pingOf();
  assert.ok(ping, 'ping message sent');
  assert.ok(plain(ping.content).includes('- **Some Winner** - SOTW Winner title off: remove CC rank'), ping.content);
});

test('title-set batch: wording is the panel arrow form, no caller what text', async () => {
  reset();
  await cc.addEntriesBatch(guild, [
    { userId: '9', oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
  ]);
  const ping = pingOf();
  assert.ok(ping, 'ping message sent');
  assert.ok(plain(ping.content).includes('- **chris [aqui]** - New \u2192 SOTW Winner'), ping.content);
  assert.ok(!ping.content.includes('title set'), ping.content);
});

(async () => { for (const f of queue) await f(); console.log(`${passed} passed, ${failed} failed`); if (failed) process.exitCode = 1; })();
