// Pinning tests for the full-RSN-list rule (Dec 23, 2026).
//
// The bug these pin: staff surfaces that name a person for action
// rendered only the link's ACTIVE RSN, so linked alts never
// appeared and staff could not see which in-game accounts needed
// the work (Marc's CC checklist entry showed "Forma ultima" and
// hid Hoadraeus and imHCIMmortal; Kenna's showed "sunshine4evr"
// and hid Laviella). The rule: every covered surface renders the
// person's FULL linked list through the one shared helper in
// src/rsn-links.js (rsnListTextOf / formatRsnList), active first
// and marked. If a covered surface ever goes back to the active
// name alone, a test in this file fails.
//
// Run with: node test/rsn-full-list-tests.js
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

// ---- Store mock (installed before any src require, the
// cc-checklist-rsn-tests.js harness): the links file reads as
// LINKS, the checklist store as the in-memory `disk`.
const LINKS = {
  marc: { rsns: ['Forma ultima', 'Hoadraeus', 'imHCIMmortal'], active: 'Forma ultima' },
  kenna: { rsns: ['Laviella', 'sunshine4evr'], active: 'sunshine4evr' },
};
let disk = { entries: [], messageId: null, page: 0 };
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f) => (String(f).includes('rsn-links') ? JSON.parse(JSON.stringify(LINKS)) : JSON.parse(JSON.stringify(disk))),
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) disk = JSON.parse(JSON.stringify(d)); },
  setHealthClient: () => {},
};
// A departed person whose link is parked in an open leaver case:
// no live link, the case holds the list.
const CASES = {
  gone7: {
    name: 'Gone Person',
    priorLink: { rsns: ['First Alt', 'Second Main'], active: 'Second Main' },
    rsns: ['First Alt', 'Second Main'],
  },
};
const lcPath = require.resolve('../src/leavers/leaver-cleanup');
require.cache[lcPath] = { id: lcPath, filename: lcPath, loaded: true, exports: { loadCases: () => CASES } };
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

const rsnLinks = require('../src/rsn-links');
const cc = require('../src/cc-checklist');
require('../src/cards/showoff').fetchCard = async () => null;
const reminderPanel = require('../src/reminders/reminder-panel');
const staffCard = require('../src/staff/staff-card');
const guard = require('../src/website/card-population');

// ---- The shared helper (src/rsn-links.js) ----------------------------------

test('helper: Marc-shaped entry lists every name, active first and marked', () => {
  const entry = { rsns: ['Forma ultima', 'Hoadraeus', 'imHCIMmortal'], active: 'Forma ultima' };
  assert.deepStrictEqual(rsnLinks.rsnListOfEntry(entry), [
    { rsn: 'Forma ultima', active: true },
    { rsn: 'Hoadraeus', active: false },
    { rsn: 'imHCIMmortal', active: false },
  ]);
  assert.strictEqual(rsnLinks.formatRsnList(rsnLinks.rsnListOfEntry(entry)), 'Forma ultima (active), Hoadraeus, imHCIMmortal');
});

test('helper: Kenna-shaped entry moves the active name to the front', () => {
  const entry = { rsns: ['Laviella', 'sunshine4evr'], active: 'sunshine4evr' };
  assert.strictEqual(rsnLinks.rsnListTextOf('k', { k: entry }), 'sunshine4evr (active), Laviella');
});

test('helper: a single name renders bare, exactly as before', () => {
  assert.strictEqual(rsnLinks.formatRsnList(rsnLinks.rsnListOfEntry({ rsns: ['Solo'], active: 'Solo' })), 'Solo');
  assert.strictEqual(rsnLinks.formatRsnList(rsnLinks.rsnListOfEntry({ rsn: 'Legacy' })), 'Legacy');
});

test('helper: no link renders null', () => {
  assert.strictEqual(rsnLinks.rsnListTextOf('nobody', {}), null);
  assert.strictEqual(rsnLinks.formatRsnList([]), null);
  assert.strictEqual(rsnLinks.formatRsnList(null), null);
});

// ---- The CC checklist renders (embed text + card) --------------------------
const guild = { id: 'g', client: {} };
const reset = () => { disk = { entries: [], messageId: null, page: 0 }; sends.length = 0; edits.length = 0; };
const payloadText = (p) => {
  if (!p || !Array.isArray(p.components) || !p.components.length) return '';
  const c = typeof p.components[0].toJSON === 'function' ? p.components[0].toJSON() : p.components[0];
  const t = (c.components || []).find((x) => x.type === 10);
  return t ? t.content : '';
};
const panelText = () => edits.length ? payloadText(edits[edits.length - 1]) : payloadText(sends.find((s) => s.flags !== undefined));

test('checklist panel: Marc entry lists Forma ultima, Hoadraeus and imHCIMmortal', async () => {
  reset();
  await cc.addEntry(guild, 'marc', 'None', 'Acolyte');
  const t = panelText();
  assert.ok(t.includes('<@marc> [Forma ultima (active), Hoadraeus, imHCIMmortal]'), t);
});

test('checklist panel: Kenna entry lists sunshine4evr and Laviella', async () => {
  reset();
  await cc.addEntry(guild, 'kenna', 'None', 'Acolyte');
  const t = panelText();
  assert.ok(t.includes('<@kenna> [sunshine4evr (active), Laviella]'), t);
});

test('checklist filing ping carries the full list too', async () => {
  reset();
  await cc.addEntry(guild, 'marc', 'None', 'Acolyte');
  const ping = sends.find((s) => s.content && s.content.includes('New CC update needed'));
  assert.ok(ping, 'ping sent');
  assert.ok(ping.content.includes('[Forma ultima (active), Hoadraeus, imHCIMmortal]'), ping.content);
});

test('checklist card: the entry name carries every linked name', async () => {
  const card = cc.buildCard([
    { id: 'e1', userId: 'marc', name: 'Marc', oldRank: 'Initiate', newRank: 'Acolyte', at: 1700000000, held: false },
    { id: 'e2', userId: 'kenna', name: 'Kenna', oldRank: 'Initiate', newRank: 'Acolyte', at: 1700000000, held: false },
  ], 0, Date.now());
  const names = card.sections[0].groups[0].entries.map((e) => e.name);
  assert.ok(names[0].includes('Forma ultima') && names[0].includes('Hoadraeus') && names[0].includes('imHCIMmortal'), names[0]);
  assert.ok(names[1].includes('sunshine4evr') && names[1].includes('Laviella'), names[1]);
});

test('checklist: a departed person renders the parked case list, not one name', async () => {
  reset();
  await cc.addEntry(guild, 'gone7', 'Member', 'Remove');
  const t = panelText();
  assert.ok(t.includes('[Second Main (active), First Alt]'), t);
});

// ---- Reminders panel rows ---------------------------------------------------
const NOW = Date.parse('2026-12-23T12:00:00Z');

test('reminders: a guest row carries the full list and whoOf prints it', () => {
  const links = { kenna: { rsns: ['Laviella', 'sunshine4evr'], active: 'sunshine4evr' } };
  const rows = reminderPanel.computeRows({
    members: [{ id: 'kenna', bot: false, roleIds: new Set(), joinedAtMs: NOW - 10 * 86400000, displayName: 'Kenna' }],
    membership: { kenna: { standing: 'guest', at: NOW - 10 * 86400000 } },
    joinDateFor: () => null,
    rsnFor: (id) => rsnLinks.activeRsnOf(id, links),
    rsnsFor: (id) => rsnLinks.rsnListTextOf(id, links),
    now: NOW,
  });
  assert.strictEqual(rows.guests.length, 1);
  assert.strictEqual(rows.guests[0].rsns, 'sunshine4evr (active), Laviella');
  const who = reminderPanel.whoOf(rows.guests[0]);
  assert.ok(who.includes('[sunshine4evr (active), Laviella]'), who);
});

test('reminders: a gone-quiet row carries the full list, and the card prints it', () => {
  const links = { marc: { rsns: ['Forma ultima', 'Hoadraeus', 'imHCIMmortal'], active: 'Forma ultima' } };
  const rows = reminderPanel.computeGoneQuiet({
    sections: { members: [{ userId: 'marc', name: 'Marc', lastActive: '2026-10-01' }], guests: [], friends: [] },
    membership: { marc: { standing: 'member', at: NOW - 100 * 86400000 } },
    joinMsFor: () => null,
    rsnFor: (id) => rsnLinks.activeRsnOf(id, links),
    rsnsFor: (id) => rsnLinks.rsnListTextOf(id, links),
    now: NOW,
  });
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].rsns, 'Forma ultima (active), Hoadraeus, imHCIMmortal');
  const card = staffCard.goneQuietCard({ notApplied: [], guests: [], goneQuiet: rows }, {}, NOW);
  const entry = card.sections[0].groups
    .flatMap((g) => g.entries)
    .find((e) => e.name.includes('Marc'));
  assert.ok(entry, 'quiet entry on the card');
  assert.ok(entry.name.includes('Hoadraeus') && entry.name.includes('imHCIMmortal'), entry.name);
});

// ---- Card population guard ---------------------------------------------------

test('guard: divergence is the tracked names with no built card', () => {
  assert.deepStrictEqual(guard.divergence(['Alpha', 'Bravo', 'Charlie'], new Set(['alpha', 'charlie'])), ['Bravo']);
  assert.deepStrictEqual(guard.divergence([], new Set()), []);
});

test('guard: a divergence alerts once per spell, heals silently, re-arms', async () => {
  const alerts = [];
  let state = {};
  let built = { alpha: true, bravo: false };
  const deps = {
    trackedNames: async () => ['Alpha', 'Bravo'],
    probeCard: async (rsn) => built[rsn.toLowerCase()],
    alert: async (text) => { alerts.push(text); return true; },
    loadState: () => state,
    saveState: (s) => { state = s; },
  };
  const r1 = await guard.checkCardPopulation({}, deps);
  assert.deepStrictEqual(r1.missing, ['Bravo']);
  assert.strictEqual(alerts.length, 1);
  assert.ok(alerts[0].includes('Bravo'), alerts[0]);
  const r2 = await guard.checkCardPopulation({}, deps);
  assert.deepStrictEqual(r2.missing, ['Bravo']);
  assert.strictEqual(alerts.length, 1, 'the same spell does not re-alert');
  built = { alpha: true, bravo: true };
  const r3 = await guard.checkCardPopulation({}, deps);
  assert.deepStrictEqual(r3.missing, []);
  assert.strictEqual(alerts.length, 1, 'healing posts nothing');
  built = { alpha: true, bravo: false };
  await guard.checkCardPopulation({}, deps);
  assert.strictEqual(alerts.length, 2, 'a fresh spell alerts again');
});

test('guard: an unanswerable probe skips the run and alerts nothing', async () => {
  const alerts = [];
  const deps = {
    trackedNames: async () => ['Alpha'],
    probeCard: async () => { throw new Error('site card HTTP 503'); },
    alert: async (text) => { alerts.push(text); return true; },
    loadState: () => ({}),
    saveState: () => {},
  };
  const r = await guard.checkCardPopulation({}, deps);
  assert.strictEqual(r.skipped, true);
  assert.strictEqual(alerts.length, 0);
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
