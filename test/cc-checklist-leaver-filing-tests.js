// Tests for the leaver-filing identity fix (Dec 14, 2026):
// a CC checklist entry filed for someone who has already left
// (the leaver cleanup's "Remove CC rank") must still name them.
// The filing flow passes the case snapshot into addEntry
// ({ name, rsn } -> entry.name / entry.filedRsn), whoOf falls back
// to the filed RSN when the live link is parked, and the
// resolution reconcile heals entries filed without a snapshot
// from the open leaver case. Stubs only: in-memory store, fake
// thread, captured health posts. No Discord, no data/ writes.
// Run with: node test/cc-checklist-leaver-filing-tests.js
const assert = require('node:assert');

let disk = { entries: [], messageId: null, page: 0 };
let LINKS = {};
let CASES = {};
const clone = (x) => JSON.parse(JSON.stringify(x));
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f) => {
    const s = String(f);
    if (s.includes('rsn-links')) return clone(LINKS);
    if (s.includes('cleanup-cases')) return clone(CASES);
    return clone(disk);
  },
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) disk = clone(d); },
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


// Member source: ids in `present` resolve; anything else answers
// Unknown Member (a leaver never resolves).
const present = new Map();
const guild = {
  id: 'g',
  client: {},
  members: {
    cache: { get: (id) => present.get(id) || undefined, has: (id) => present.has(id) },
    fetch: async (id) => {
      if (present.has(id)) return present.get(id);
      const e = new Error('Unknown Member'); e.code = 10007; throw e;
    },
  },
};

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => {
  disk = { entries: [], messageId: null, page: 0 };
  LINKS = {}; CASES = {};
  sends.length = 0; edits.length = 0; healthPosts.length = 0;
  present.clear();
};
const payloadText = (p) => {
  if (!p || !Array.isArray(p.components) || !p.components.length) return '';
  const c = typeof p.components[0].toJSON === 'function' ? p.components[0].toJSON() : p.components[0];
  const t = (c.components || []).find((x) => x.type === 10);
  return t ? t.content : '';
};
const panelText = () => edits.length ? payloadText(edits[edits.length - 1]) : payloadText(sends.find((s) => s.flags !== undefined));
const entry = (id) => disk.entries.find((e) => e.userId === id);
const pingText = () => (sends.find((s) => typeof s.content === 'string') || { content: '' }).content;

test('leaver filing: the case snapshot names the entry and stamps the RSN', async () => {
  reset();
  // The member is gone and the link is parked (LINKS empty): only
  // the snapshot can name this entry.
  await cc.addEntry(guild, '42', 'Initiate', 'Remove', { name: 'Not Niko [Not Niko]', rsn: 'Not Niko' });
  assert.strictEqual(entry('42').name, 'Not Niko [Not Niko]');
  assert.strictEqual(entry('42').filedRsn, 'Not Niko');
  const t = panelText();
  // One bracket group per row (Dec 23, 2026): the recorded name
  // is the approval-nickname form "Not Niko [Not Niko]", and the
  // row used to print the name bracket AND the list bracket. The
  // name bracket comes off when the list follows.
  assert.ok(t.includes('**Not Niko** <@42> [Not Niko]'), t);
  assert.ok(t.includes('Remove CC rank'), t);
  assert.ok(pingText().includes('**Not Niko** <@42> [Not Niko]'), pingText(),
    'the filing ping names the person the same way the row does: one bracket group');
});

test('reconcile heals a bare leaver entry from the open case', async () => {
  reset();
  // Nick's live entry shape: no name, no filed RSN, already flagged.
  disk = {
    entries: [{ id: '42:Remove:100', userId: '42', oldRank: 'Initiate', newRank: 'Remove', at: 100, held: false, unresolvable: true, resolveAlerted: true, pingMsgId: 'p1' }],
    messageId: null, page: 0,
  };
  CASES = {
    '42': {
      openedAt: 1, openedBy: 'leave', name: 'Not Niko [Not Niko]', rsns: ['Not Niko'],
      priorLink: { rsns: ['Not Niko'], active: 'Not Niko', verified: [], womIds: {} },
    },
  };
  await cc.refreshChecklist(guild);
  assert.strictEqual(disk.entries.length, 1, 'entry stays open');
  assert.strictEqual(entry('42').name, 'Not Niko [Not Niko]', 'name healed from the case');
  assert.strictEqual(entry('42').filedRsn, 'Not Niko', 'RSN healed from the case');
  const t = panelText();
  assert.ok(t.includes('**Not Niko** <@42> [Not Niko]'), t);
  assert.ok(!t.includes('**42**'), t);
  assert.strictEqual(healthPosts.length, 0, 'already alerted: no second post');
});

test('a case holding only the placeholder name heals the RSN, never a fake name', async () => {
  reset();
  disk = {
    entries: [{ id: '43:Remove:100', userId: '43', oldRank: 'Initiate', newRank: 'Remove', at: 100, held: false }],
    messageId: null, page: 0,
  };
  CASES = { '43': { openedAt: 1, openedBy: 'leave', name: 'user 43', rsns: ['CaseRsn'], priorLink: null } };
  await cc.refreshChecklist(guild);
  assert.ok(!entry('43').name, 'the placeholder is not recorded as a name');
  assert.strictEqual(entry('43').filedRsn, 'CaseRsn');
  const t = panelText();
  assert.ok(t.includes('**CaseRsn** <@43>'), t);
});

test('no case and no snapshot: the bare-ID fallback is unchanged', async () => {
  reset();
  disk = {
    entries: [{ id: '77:Remove:100', userId: '77', oldRank: 'Initiate', newRank: 'Remove', at: 100, held: false }],
    messageId: null, page: 0,
  };
  await cc.refreshChecklist(guild);
  assert.strictEqual(entry('77').unresolvable, true);
  assert.ok(!entry('77').name && !entry('77').filedRsn);
  assert.ok(panelText().includes('**77**'), panelText());
});

test('a live-resolved name wins over the filing snapshot; the RSN is recorded either way', async () => {
  reset();
  present.set('55', { id: '55', displayName: 'Live Name' });
  await cc.addEntry(guild, '55', 'None', 'Initiate', { name: 'Snapshot Name', rsn: 'SnapRsn' });
  assert.strictEqual(entry('55').name, 'Live Name');
  assert.strictEqual(entry('55').filedRsn, 'SnapRsn');
  assert.ok(panelText().includes('**Live Name** <@55> [SnapRsn] - New'), panelText());
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
