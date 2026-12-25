// Tests for the CC checklist entry resolution check + name fallback
// (src/cc-checklist.js reconcileEntryResolution / whoOf, Dec 12, 2026).
// The check rides refreshChecklist: an open entry whose member no
// longer resolves is flagged once per spell, one line posts to Bot
// Health, a rejoin clears the flag, and the panel line falls back to
// the recorded name. Stubs only: in-memory store, fake thread,
// captured health posts. No Discord, no data/ writes.
// Run with: node test/cc-checklist-resolution-tests.js
const assert = require('node:assert');

let disk = { entries: [], messageId: null, page: 0 };
const LINKS = {
  '9': { rsns: ['aqui'], active: 'aqui' },
  '8': { rsns: ['Berkawits'], active: 'Berkawits' },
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
  members: { fetch: async () => new Map(), add: async () => {} },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };
const healthPosts = [];
const healthPath = require.resolve('../src/bot-health');
require.cache[healthPath] = {
  id: healthPath, filename: healthPath, loaded: true,
  exports: { alertHealth: async (client, key, text) => { healthPosts.push({ key, text }); return true; }, ensureHealthChannel: async () => null },
};

const cc = require('../src/cc-checklist');
// The panels render as cards now (Dec 19, 2026); these tests read
// the panels' words, so pin the card fetch off and let the panels
// use their embed fallback, whose text is what is asserted here.
// The card payloads themselves are pinned in staff-cards-tests.js.
require('../src/cards/showoff').fetchCard = async () => null;


// Controllable member source: ids in `present` resolve (cache first,
// then fetch); anything else answers Unknown Member, unless
// `transient` is set, when fetches fail with a plain error instead.
const present = new Map();
let transient = false;
const guild = {
  id: 'g',
  client: {},
  members: {
    cache: { get: (id) => present.get(id) || undefined, has: (id) => present.has(id) },
    fetch: async (id) => {
      if (present.has(id)) return present.get(id);
      if (transient) throw new Error('500 Internal Server Error');
      const e = new Error('Unknown Member'); e.code = 10007; throw e;
    },
  },
};

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => {
  disk = { entries: [], messageId: null, page: 0 };
  sends.length = 0; edits.length = 0; healthPosts.length = 0;
  present.clear(); transient = false;
};
const payloadText = (p) => {
  if (!p || !Array.isArray(p.components) || !p.components.length) return '';
  const c = typeof p.components[0].toJSON === 'function' ? p.components[0].toJSON() : p.components[0];
  const t = (c.components || []).find((x) => x.type === 10);
  return t ? t.content : '';
};
const panelText = () => edits.length ? payloadText(edits[edits.length - 1]) : payloadText(sends.find((s) => s.flags !== undefined));
const entry = (id) => disk.entries.find((e) => e.userId === id);

test('healthy member: name recorded, never flagged, no health post', async () => {
  reset();
  present.set('9', { id: '9', displayName: 'chris' });
  await cc.addEntry(guild, '9', 'None', 'Initiate');
  await cc.refreshChecklist(guild);
  await cc.refreshChecklist(guild);
  assert.strictEqual(entry('9').name, 'chris');
  assert.ok(!entry('9').unresolvable && !entry('9').resolveAlerted);
  assert.strictEqual(healthPosts.length, 0);
  assert.ok(panelText().includes('**chris** <@9> [aqui] - New'), panelText());
});

test('departed member: flagged once, one Bot Health post naming name + RSN + rank change', async () => {
  reset();
  present.set('9', { id: '9', displayName: 'chris' });
  await cc.addEntry(guild, '9', 'None', 'Initiate');
  present.delete('9');
  await cc.refreshChecklist(guild);
  assert.strictEqual(entry('9').unresolvable, true);
  assert.strictEqual(entry('9').resolveAlerted, true);
  assert.strictEqual(healthPosts.length, 1);
  assert.ok(healthPosts[0].text.includes('**chris** [aqui]'), healthPosts[0].text);
  assert.ok(healthPosts[0].text.includes('New') && healthPosts[0].text.includes('Initiate**'), healthPosts[0].text);
  // The entry itself is untouched work: still open, rank fields as filed.
  assert.strictEqual(disk.entries.length, 1);
  assert.strictEqual(entry('9').newRank, 'Initiate');
  // The panel line still names him from the record.
  assert.ok(panelText().includes('**chris** <@9> [aqui] - New'), panelText());
});

test('repeat passes do not re-flag or re-post', async () => {
  reset();
  present.set('9', { id: '9', displayName: 'chris' });
  await cc.addEntry(guild, '9', 'None', 'Initiate');
  present.delete('9');
  await cc.refreshChecklist(guild);
  await cc.refreshChecklist(guild);
  await cc.refreshChecklist(guild);
  assert.strictEqual(healthPosts.length, 1);
  assert.strictEqual(entry('9').unresolvable, true);
});

test('rejoin clears the flag; a later departure flags and posts again', async () => {
  reset();
  present.set('9', { id: '9', displayName: 'chris' });
  await cc.addEntry(guild, '9', 'None', 'Initiate');
  present.delete('9');
  await cc.refreshChecklist(guild);
  assert.strictEqual(healthPosts.length, 1);
  present.set('9', { id: '9', displayName: 'chris' });
  await cc.refreshChecklist(guild);
  assert.ok(!entry('9').unresolvable && !entry('9').resolveAlerted, 'flags cleared on rejoin');
  assert.strictEqual(healthPosts.length, 1, 'no post for the rejoin itself');
  present.delete('9');
  await cc.refreshChecklist(guild);
  assert.strictEqual(entry('9').unresolvable, true);
  assert.strictEqual(healthPosts.length, 2, 'the new spell posts again');
});

test('departed member with no recorded name: line falls back to the RSN as the name', async () => {
  reset();
  disk = {
    entries: [{ id: '8:Initiate:100', userId: '8', oldRank: 'None', newRank: 'Initiate', at: 100, held: false }],
    messageId: null, page: 0,
  };
  await cc.refreshChecklist(guild);
  assert.strictEqual(entry('8').unresolvable, true);
  const t = panelText();
  assert.ok(t.includes('**Berkawits** <@8> - New'), t);
  assert.ok(!t.includes('**8**') && !t.includes('undefined'), t);
  assert.strictEqual(healthPosts.length, 1);
  assert.ok(healthPosts[0].text.includes('**Berkawits**'), healthPosts[0].text);
});

test('transient fetch error: state untouched, no flag, no post', async () => {
  reset();
  present.set('9', { id: '9', displayName: 'chris' });
  await cc.addEntry(guild, '9', 'None', 'Initiate');
  present.delete('9');
  transient = true;
  await cc.refreshChecklist(guild);
  assert.ok(!entry('9').unresolvable && !entry('9').resolveAlerted);
  assert.strictEqual(entry('9').name, 'chris', 'recorded name kept');
  assert.strictEqual(healthPosts.length, 0);
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
