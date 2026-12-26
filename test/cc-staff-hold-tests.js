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
  'u-owner': { rsns: ['Owner Main', 'Owner Alt'], active: 'Owner Main' },
};
// The published Wise Old Man group list, as loadGroupNames reads
// it ([{ rsn }]). Null stands for an unreadable list (the loader
// hands back a non-array, which the reader reads as "no list").
let GROUP = null;
const groupFixture = () => (GROUP === null ? { notAList: true } : JSON.parse(JSON.stringify(GROUP)));
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f) => (String(f).includes('rsn-links') ? JSON.parse(JSON.stringify(LINKS)) : (String(f).includes('wom-group') ? groupFixture() : JSON.parse(JSON.stringify(disk)))),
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
const OWNER_ID = '1558578603359207555';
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
const ownerMember = fakeMember('u-owner', [[OWNER_ID, 'Lord of Chaos']], 'Owner Person');
const memberById = { 'u-staff': staffMember, 'u-plain': plainMember, 'u-owner': ownerMember };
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
  GROUP = ['Main Name', 'Alt Name', 'Plain Name', 'Owner Main', 'Owner Alt'].map((rsn) => ({ rsn }));
  membershipFixture = {
    'u-staff': { standing: 'member', at: 1, via: 'test' },
    'u-plain': { standing: 'member', at: 1, via: 'test' },
    'u-owner': { standing: 'member', at: 1, via: 'test' },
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

test('the hold entry renders the link list, main and alt', async () => {
  reset();
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  const text = cc.listTextOf(disk.entries[0]);
  assert.ok(text.includes('Main Name'), `active name renders: ${text}`);
  assert.ok(text.includes('Alt Name'), `alt renders: ${text}`);
});

test('the hold list drops a linked account outside the group', async () => {
  reset();
  GROUP = [{ rsn: 'Main Name' }];
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  const text = cc.listTextOf(disk.entries[0]);
  assert.ok(text.includes('Main Name'), `in-group account renders: ${text}`);
  assert.ok(!text.includes('Alt Name'), `out-of-group account stays off: ${text}`);
});

test('the hold list matches group names on the shared fold', async () => {
  reset();
  GROUP = [{ rsn: 'main_name' }, { rsn: 'ALT NAME' }];
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  const text = cc.listTextOf(disk.entries[0]);
  assert.ok(text.includes('Main Name'), `fold-matched main renders: ${text}`);
  assert.ok(text.includes('Alt Name'), `fold-matched alt renders: ${text}`);
});

test('an unreadable group list falls back to the full linked list', async () => {
  reset();
  GROUP = null;
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  const text = cc.listTextOf(disk.entries[0]);
  assert.ok(text.includes('Main Name') && text.includes('Alt Name'), `full list renders: ${text}`);
});

test('a non-staff entry keeps its full list under the group rule', async () => {
  reset();
  GROUP = [{ rsn: 'Main Name' }]; // Plain Name stands outside the group
  await cc.addEntry(guild, 'u-plain', 'Initiate', 'Acolyte', undefined, { ping: false });
  const text = cc.listTextOf(disk.entries[0]);
  assert.ok(text.includes('Plain Name'), `ladder entry list untouched: ${text}`);
});

test('a staff person with no in-group accounts holds an empty list', async () => {
  reset();
  GROUP = [{ rsn: 'Someone Else' }];
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  assert.deepStrictEqual(s.filed, ['u-staff']);
  assert.strictEqual(holdEntries().length, 1);
  assert.strictEqual(cc.listTextOf(disk.entries[0]), null);
  const embed = cc.buildEmbed(disk.entries, 0);
  assert.ok(embed.data.description.includes('Inquisitor'), `the hold still renders: ${embed.data.description}`);
});

test('the owner hold files flagged and renders the key ranks per account', async () => {
  reset();
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-owner', staffRank: 'Lord of Chaos', oldRank: 'Acolyte', ownerHold: true }]);
  assert.deepStrictEqual(s.filed, ['u-owner']);
  const e = holdEntries()[0];
  assert.strictEqual(e.ownerHold, true);
  assert.strictEqual(e.newRank, 'Lord of Chaos', 'the stored target keeps the role name');
  const target = cc.targetDisplayOf(e);
  assert.strictEqual(target, 'Gold key (Owner) on Owner Main, silver key (Deputy Owner) on Owner Alt');
  const embed = cc.buildEmbed(disk.entries, 0);
  assert.ok(embed.data.description.includes('Gold key (Owner) on Owner Main'), `embed names the gold key: ${embed.data.description}`);
  assert.ok(!embed.data.description.includes('Lord of Chaos'), 'the role name is not the rendered target');
  const card = cc.buildCard(disk.entries, 0, Date.now());
  const facts = card.sections[0].groups[0].entries[0].facts;
  assert.ok(facts.includes('Gold key (Owner) on Owner Main'), `card names the gold key: ${facts}`);
  assert.ok(facts.includes('silver key (Deputy Owner) on Owner Alt'), `card names the silver key: ${facts}`);
});

test('the owner key wording names only the in-group accounts', async () => {
  reset();
  GROUP = [{ rsn: 'Owner Main' }];
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-owner', staffRank: 'Lord of Chaos', oldRank: 'Acolyte', ownerHold: true }]);
  const e = holdEntries()[0];
  assert.strictEqual(cc.targetDisplayOf(e), 'Gold key (Owner) on Owner Main');
  assert.strictEqual(cc.listTextOf(e), 'Owner Main');
});

test('the owner hold with no in-group accounts still stands', async () => {
  reset();
  GROUP = [];
  const s = await cc.reconcileStaffHolds(guild, [{ userId: 'u-owner', staffRank: 'Lord of Chaos', oldRank: 'Acolyte', ownerHold: true }]);
  assert.deepStrictEqual(s.filed, ['u-owner']);
  const e = holdEntries()[0];
  assert.strictEqual(cc.listTextOf(e), null);
  assert.strictEqual(cc.targetDisplayOf(e), 'Gold key (Owner)');
});

test('the owner flag converges on a standing hold, both ways', async () => {
  reset();
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-owner', staffRank: 'Lord of Chaos', oldRank: 'Acolyte' }]);
  assert.ok(!holdEntries()[0].ownerHold, 'filed without the flag');
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-owner', staffRank: 'Lord of Chaos', oldRank: 'Acolyte', ownerHold: true }]);
  assert.strictEqual(holdEntries().length, 1, 'no duplicate filed');
  assert.strictEqual(holdEntries()[0].ownerHold, true, 'the flag landed');
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-owner', staffRank: 'Lord of Chaos', oldRank: 'Acolyte', ownerHold: false }]);
  assert.strictEqual(holdEntries().length, 1);
  assert.ok(!holdEntries()[0].ownerHold, 'the flag came off');
});

test('a non-owner hold target stays the staff rank name', async () => {
  reset();
  await cc.reconcileStaffHolds(guild, [{ userId: 'u-staff', staffRank: 'Inquisitor', oldRank: 'Acolyte' }]);
  assert.strictEqual(cc.targetDisplayOf(disk.entries[0]), cc.newRankDisplay('Inquisitor'));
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
