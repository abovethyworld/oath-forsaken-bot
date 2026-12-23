// Tests for the departed-registry prune fix (Dec 14, 2026):
// collectIssues used to delete a registry entry whenever its
// snapshot RSNs matched nothing in the live WOM group. That
// condition resolves the removal ALERT, but the registry is also
// the durable departed record behind the departed gate - the
// prune wiped departed people who were never in the group at all
// (Tigershrimp, Dec 12, 2026; Not Niko, Dec 14, 2026) while their
// cases were still open. The prune now ends a server-leave entry
// only when the person is back in the guild; panel-removal
// entries keep their Dec 9, 2026 lifecycle (out of the group, or
// restore / rejoin) and stay exempt from the presence prune.
// Stubs only: in-memory registry, fake group, fake presence.
// Run with: node test/departed-registry-tests.js
const assert = require('node:assert');
const { Collection } = require('discord.js');

const config = require('../src/config');
const GID = config.guildId;
const realStore = require('../src/store');
const clone = (x) => JSON.parse(JSON.stringify(x));
function stubModule(rel, exports) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

let REGISTRY = {};
stubModule('../src/leavers/departed', {
  loadDeparted: () => clone(REGISTRY),
  saveDeparted: (m) => { REGISTRY = clone(m); },
  recordDeparture: () => {},
  clearDeparture: (id) => { delete REGISTRY[String(id)]; },
  womIdsFromLinkEntry: () => ({}),
});
// The live group, steered per test. By default neither departed
// RSN is in it (the exact live condition that wiped the real
// server-leave entries).
let GROUP_ROWS = [
  { name: 'InventedIron', playerId: 101 },
  { name: 'Some Member', playerId: 102 },
];
stubModule('../src/cards/wom', {
  getGroupMemberIds: async () => GROUP_ROWS,
  getGroupMembers: async () => GROUP_ROWS.map((r) => r.name),
  getGroupCompetitions: async () => [],
  getCompetition: async () => null,
});
stubModule('../src/store', {
  ...realStore,
  getMembership: () => ({}),
  loadJsonSafe: (f, fallback) => fallback(),
  atomicWrite: () => {},
  setHealthClient: () => {},
});
const normName = (s) => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
stubModule('../src/membership', {
  normName,
  entryRsns: (e) => (e && Array.isArray(e.rsns) ? e.rsns : []),
  loadLinks: () => ({}),
});
stubModule('../src/wom-sync/sync-settled', {
  loadSettled: () => ({ userIds: new Set(), rsns: new Set() }),
  settleRsns: () => {},
});
stubModule('../src/staff/role-watch', { runSweep: async () => {} });
stubModule('../src/cc-checklist', {
  load: () => ({ entries: [], messageId: null, page: 0 }),
  addEntry: async () => {},
  refreshChecklist: async () => {},
  removeEntriesForUser: async () => 0,
});
let presentMembers = new Collection();
// When true, both member fetches fail, so guildPresence falls back
// to the roles snapshot file - the stale answer the Dec 15, 2026
// B10 fix refuses to prune against.
let fetchFails = false;
stubModule('../src/guild-cache', {
  getMembers: async () => (fetchFails ? null : presentMembers),
  getMembersStrict: async () => (fetchFails ? null : presentMembers),
  getLastMembersFetchError: () => (fetchFails ? 'boom' : null),
});

const womSync = require('../src/wom-sync/wom-sync-alerts');
const guild = { id: GID };
const client = { guilds: { cache: new Collection([[GID, guild]]) } };

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
const reset = () => {
  REGISTRY = {}; presentMembers = new Collection(); fetchFails = false;
  GROUP_ROWS = [
    { name: 'InventedIron', playerId: 101 },
    { name: 'Some Member', playerId: 102 },
  ];
};

test('a departed entry whose RSN is not in the WOM group SURVIVES the sweep pass', async () => {
  reset();
  REGISTRY = {
    'u-gone': { name: 'legtatoo', rsns: ['TigerShrimp'], at: 1, via: 'leave', womIds: {} },
  };
  const issues = await womSync.collectIssues(client);
  assert.ok(Array.isArray(issues), 'the pass computed an issue list');
  assert.ok(REGISTRY['u-gone'], 'the registry entry persists');
  assert.deepStrictEqual(REGISTRY['u-gone'].rsns, ['TigerShrimp']);
  assert.ok(!issues.some((i) => i.userId === 'u-gone'), 'and it raises no removal issue - the alert side is unchanged');
});

test('the back-in-guild backstop still prunes: a leave entry for a present member ends', async () => {
  reset();
  REGISTRY = {
    'u-back': { name: 'Returner', rsns: ['BackRsn'], at: 1, via: 'leave', womIds: {} },
  };
  presentMembers = new Collection([['u-back', { id: 'u-back', displayName: 'Returner' }]]);
  await womSync.collectIssues(client);
  assert.ok(!REGISTRY['u-back'], 'entry pruned once the person is back');
});

test('a panel-removal entry is exempt from the presence prune while its names are in the group', async () => {
  reset();
  GROUP_ROWS = [...GROUP_ROWS, { name: 'PanelRsn', playerId: 103 }];
  REGISTRY = {
    'u-panel': { name: 'Removed By Staff', rsns: ['PanelRsn'], at: 1, via: 'panel', womIds: {} },
  };
  presentMembers = new Collection([['u-panel', { id: 'u-panel', displayName: 'Removed By Staff' }]]);
  await womSync.collectIssues(client);
  assert.ok(REGISTRY['u-panel'], 'panel entry kept: that person is expected to still be in the guild');
});

test('a panel-removal entry keeps its Dec 9 lifecycle: it ends once its names are out of the group', async () => {
  reset();
  REGISTRY = {
    'u-panel': { name: 'Removed By Staff', rsns: ['PanelRsn'], at: 1, via: 'panel', womIds: {} },
  };
  presentMembers = new Collection([['u-panel', { id: 'u-panel', displayName: 'Removed By Staff' }]]);
  await womSync.collectIssues(client);
  assert.ok(!REGISTRY['u-panel'], 'panel entry ends when the names leave the group, as designed Dec 9, 2026');
});

test('a failed member fetch never prunes a leave entry, even when the stale snapshot shows the person present (B10)', async () => {
  reset();
  REGISTRY = {
    'u-gone': { name: 'legtatoo', rsns: ['TigerShrimp'], at: 1, via: 'leave', womIds: {} },
  };
  fetchFails = true;
  // The roles snapshot still lists the leaver (it is minutes old) -
  // exactly the answer that used to delete the brand-new entry.
  const fs = require('node:fs');
  const path = require('node:path');
  const snapFile = path.join(__dirname, '..', 'data', 'plugin-sync', 'roles-snapshot.json');
  const hadSnap = fs.existsSync(snapFile);
  const oldSnap = hadSnap ? fs.readFileSync(snapFile, 'utf8') : null;
  fs.mkdirSync(path.dirname(snapFile), { recursive: true });
  fs.writeFileSync(snapFile, JSON.stringify({ members: { 'u-gone': {} } }));
  try {
    const issues = await womSync.collectIssues(client);
    assert.ok(Array.isArray(issues), 'the pass still computes issues from the snapshot');
    assert.ok(REGISTRY['u-gone'], 'the leave entry survives: presence was not live');
  } finally {
    if (hadSnap) fs.writeFileSync(snapFile, oldSnap); else fs.unlinkSync(snapFile);
  }
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
