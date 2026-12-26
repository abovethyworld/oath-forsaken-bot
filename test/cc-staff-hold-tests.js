// CC checklist tests for the staff rank hold (Dec 26, 2026 ruling):
// while a person holds a staff role, their clan chat rank is
// their staff rank - one standing checklist entry targets it,
// covering the main account and every linked alt; the entry
// stands until a Done tap confirms the rank was set, comes back
// when the record drifts, and releases when the staff role goes.
// Ladder entries never file or stand for a staff holder.
// Harness follows test/cc-checklist-rsn-tests.js: in-memory store,
// fake thread, no Discord, no data/ writes.
// Run with: node test/cc-staff-hold-tests.js
const assert = require('node:assert');
const { Collection } = require('discord.js');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

let disk = { entries: [], messageId: null, page: 0 };
let membershipFixture = {};
const LINKS = {
  'u-staff': { rsns: ['Main Name', 'Alt Name'], active: 'Main Name' },
  'u-plain': { rsns: ['Plain Name'], active: 'Plain Name' },
};
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f) => (String(f).includes('rsn-links') ? JSON.parse(JSON.stringify(LINKS)) : JSON.parse(JSON.stringify(disk))),
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) disk = JSON.parse(JSON.stringify(d)); },
  setHealthClient: () => {},
  getMembership: () => membershipFixture,
};
const sends = [];
const posted = new Map();
const thread = {
  send: async (m) => {
    const id = `m${sends.push(m)}`;
    const msg = { id, edit: async () => {}, delete: async () => {} };
    posted.set(id, msg);
    return msg;
  },
  members: { add: async () => {}, fetch: async () => new Collection() },
  messages: {
    fetch: async (arg) => {
      if (arg && typeof arg === 'object') return [];
      return posted.get(arg) || { edit: async () => {}, delete: async () => {} };
    },
  },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };

const cc = require('../src/cc-checklist');
require('../src/cards/showoff').fetchCard = async () => null;

const INQUISITOR_ID = '1558578613404696596';
function fakeMember(id, rolePairs, displayName) {
  const cache = new Collection(rolePairs.map(([rid, name]) => [rid, { id: rid, name }]));
  return {
    id,
    displayName,
    user: { id, bot: false, username: displayName },
    roles: { cache },
  };
}
const staffMember = fakeMember('u-staff', [[INQUISITOR_ID, 'Inquisitor']], 'Staff Person');
const plainMember = fakeMember('u-plain', [], 'Plain Person');
const memberById = { 'u-staff': staffMember, 'u-plain': plainMember };
const guild = {
  id: 'g',
  client: { channels: { fetch: async () => null } },
  members: {
    cache: new Collection(Object.entries(memberById)),
    fetch: async (id) => memberById[id] || null,
  },
};
const reset = () => {
  disk = { entries: [], messageId: null, page: 0 };
  sends.length = 0; posted.clear();
  membershipFixture = {
    'u-staff': { standing: 'member', at: 1, via: 'test' },
    'u-plain': { standing: 'member', at: 1, via: 'test' },
  };
};
const pingSends = () => sends.filter((m) => typeof m.content === 'string' && m.content.includes('<@&'));
const holdEntries = () => disk.entries.filter((e) => e.staffHold);

test('reconcile files one quiet hold entry at the staff rank', async () => {
  reset();
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  assert.deepStrictEqual(s.filed, ['u-staff']);
  assert.strictEqual(disk.entries.length, 1);
  const e = disk.entries[0];
  assert.strictEqual(e.staffHold, true);
  assert.strictEqual(e.newRank, 'Inquisitor');
  assert.strictEqual(e.oldRank, 'Acolyte');
  assert.deepStrictEqual(disk.staffHolds['u-staff'], { rank: 'Inquisitor', confirmedAt: null });
  assert.strictEqual(pingSends().length, 0, 'the hold files quietly');
});

test('the hold entry renders the full link list, main and alt', async () => {
  reset();
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  const text = cc.listTextOf(disk.entries[0]);
  assert.ok(text.includes('Main Name'), `active name renders: ${text}`);
  assert.ok(text.includes('Alt Name'), `alt renders: ${text}`);
});

test('a second reconcile files no duplicate', async () => {
  reset();
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  assert.deepStrictEqual(s.filed, []);
  assert.strictEqual(holdEntries().length, 1);
});

test('a wiped hold entry comes back (the record drifted)', async () => {
  reset();
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  disk.entries = []; // a Clear All took the panel; no confirmation was recorded
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  assert.deepStrictEqual(s.filed, ['u-staff']);
  assert.strictEqual(holdEntries().length, 1);
});

test('a changed staff rank retargets the standing hold', async () => {
  reset();
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Warmonger', oldRank: 'Acolyte' }]);
  assert.deepStrictEqual(s.retargeted, ['u-staff']);
  assert.strictEqual(holdEntries().length, 1);
  assert.strictEqual(holdEntries()[0].newRank, 'Warmonger');
  assert.deepStrictEqual(disk.staffHolds['u-staff'], { rank: 'Warmonger', confirmedAt: null });
});

test('a confirmed hold files nothing', async () => {
  reset();
  disk.staffHolds = { 'u-staff': { rank: 'Inquisitor', confirmedAt: 1798000000 } };
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  assert.deepStrictEqual(s.confirmed, ['u-staff']);
  assert.strictEqual(disk.entries.length, 0);
});

test('losing the staff role releases the hold, entry and record', async () => {
  reset();
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: null }]);
  assert.deepStrictEqual(s.released, ['u-staff']);
  assert.strictEqual(disk.entries.length, 0);
  assert.strictEqual(disk.staffHolds['u-staff'], undefined);
});

test('the reconcile closes a standing ladder entry, spares title work', async () => {
  reset();
  await cc.addEntry(guild, 'u-staff', 'SOTW Winner', 'Acolyte', undefined, { ping: false }); // a title removal shape on file
  disk.entries.push({ id: 'x-ladder', userId: 'u-staff', oldRank: 'Initiate', newRank: 'Devout', at: 1, held: false });
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  assert.deepStrictEqual(s.closedLadder, ['u-staff']);
  const kinds = disk.entries.map((e) => `${e.oldRank}->${e.newRank}`);
  assert.ok(kinds.includes('SOTW Winner->Acolyte'), `title removal spared: ${kinds}`);
  assert.ok(!kinds.includes('Initiate->Devout'), `ladder entry closed: ${kinds}`);
  assert.strictEqual(holdEntries().length, 1);
});

test('addEntry converts a ladder filing for a staff holder into the hold', async () => {
  reset();
  await cc.addEntry(guild, 'u-staff', 'Initiate', 'Acolyte');
  assert.strictEqual(disk.entries.length, 1);
  assert.strictEqual(disk.entries[0].staffHold, true);
  assert.strictEqual(disk.entries[0].newRank, 'Inquisitor');
  assert.strictEqual(pingSends().length, 0, 'the converted filing is quiet');
});

test('addEntry still files a ladder entry for a non-staff member (control)', async () => {
  reset();
  await cc.addEntry(guild, 'u-plain', 'Initiate', 'Acolyte', undefined, { ping: false });
  assert.strictEqual(disk.entries.length, 1);
  assert.strictEqual(disk.entries[0].newRank, 'Acolyte');
  assert.ok(!disk.entries[0].staffHold);
});

test('Done on the hold entry writes the confirmation; Undo reopens it', async () => {
  reset();
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  const entry = holdEntries()[0];
  const tapper = {
    roles: { cache: new Collection([[INQUISITOR_ID, { id: INQUISITOR_ID, name: 'Inquisitor' }]]) },
    permissions: { has: () => false },
  };
  const doneInteraction = {
    customId: `cc:done:${entry.id}`,
    user: { id: 'u-tapper' },
    member: tapper,
    guild,
    client: guild.client,
    deferReply: async () => {},
    deferUpdate: async () => {},
    editReply: async () => {},
    reply: async () => {},
    update: async () => {},
  };
  await cc.handleCcButton(doneInteraction);
  assert.strictEqual(disk.entries.length, 0, 'the entry cleared');
  assert.strictEqual(disk.staffHolds['u-staff'].rank, 'Inquisitor');
  assert.ok(typeof disk.staffHolds['u-staff'].confirmedAt === 'number', 'confirmation stamped');
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  assert.deepStrictEqual(s.confirmed, ['u-staff'], 'a confirmed hold stays filed as done');
  assert.strictEqual(disk.entries.length, 0);
  const undoInteraction = { ...doneInteraction, customId: `cc:undoclear:${entry.id}` };
  await cc.handleCcButton(undoInteraction);
  assert.strictEqual(holdEntries().length, 1, 'undo restored the entry');
  assert.strictEqual(disk.staffHolds['u-staff'].confirmedAt, null, 'undo reopened the record');
});

(async () => { for (const f of queue) await f(); console.log(`Results: ${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
