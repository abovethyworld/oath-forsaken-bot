// Tests for the test-account ping exclusion as a class (owner
// ruling, Dec 26, 2026, after a bounty test claim pinged the owner
// and the Inquisitor for real: "You pinged staff again" / "Stop
// it"). The standing rule: a claim, a conversation, or anything
// else standing under the test account (the permission-audit
// canary, AUDIT_CANARY_USER_ID) pings NOBODY, ever, on any path -
// and every path reads the one door, conversations.isTestAccount.
// The bounty claim road itself is proven end to end in
// bounty-engine-tests.js and bounty-claim-ping-tests.js; the
// application decision payload in accept-ping-tests.js. This file
// pins the sibling paths fixed in the same pass: the WOM Sync
// panel's case ping, the reminder and gone-quiet rows (a test row
// crossing a stage is what pings the owner), the CC checklist
// filing pings, and - by source, where the send sits inside a
// handler no unit harness drives - the legacy modmail lane's
// opening ping, the three welcome posts, the staff-link log post,
// and the engine's opening-ping override door.
// Run with: node test/canary-ping-exclusion-tests.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CANARY = '200000000000000099';
const REAL = '200000000000000001';
const OWNER_ROLE = '1558578603359207555'; // Lord of Chaos, the WOM Sync ping role

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

async function withCanary(fn) {
  const saved = process.env.AUDIT_CANARY_USER_ID;
  process.env.AUDIT_CANARY_USER_ID = CANARY;
  try { return await fn(); } finally {
    if (saved === undefined) delete process.env.AUDIT_CANARY_USER_ID; else process.env.AUDIT_CANARY_USER_ID = saved;
  }
}

// ─── Stubs, installed before the modules under test load ─────────
// The checklist store and the RSN link store live in memory, and
// the checklist thread records its sends (the cc-ping-flow harness
// shape). These must land first: the WOM Sync and reminder trees
// pull the checklist module in, and a module loaded before the
// stub would keep the real store.
let ccDisk = { entries: [], messageId: null, page: 0 };
let ccLinks = {};
const sent = [];
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (f, fb) => {
    if (String(f).includes('cc-checklist')) return JSON.parse(JSON.stringify(ccDisk));
    if (String(f).includes('rsn-links')) return JSON.parse(JSON.stringify(ccLinks));
    return fb();
  },
  atomicWrite: (f, d) => { if (String(f).includes('cc-checklist')) ccDisk = JSON.parse(JSON.stringify(d)); },
  setHealthClient: () => {},
};
const thread = {
  send: async (p) => { sent.push(p); return { id: `m${sent.length}`, edit: async () => {}, delete: async () => {} }; },
  messages: { fetch: async () => ({ edit: async () => {}, delete: async () => {} }) },
};
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, needChannel: async () => thread };
const womPath = require.resolve('../src/cards/wom');
require.cache[womPath] = { id: womPath, filename: womPath, loaded: true, exports: { getGroupCompetitions: async () => [], getCompetition: async () => null } };

// ─── WOM Sync panel case pings ───────────────────────────────────
const womAlerts = require('../src/wom-sync/wom-sync-alerts');

test('wom sync: a real member case ping names the ping role', () => {
  const p = womAlerts.buildPingPayload({ key: `applicant:${REAL}`, kind: 'applicant', userId: REAL, text: 'case text', line: 'case line' });
  assert.deepStrictEqual(p.allowedMentions, { roles: [OWNER_ROLE] });
  assert.ok(p.content.includes(`<@&${OWNER_ROLE}>`));
});

test('wom sync: a test account applicant case stands with no ping', async () => {
  await withCanary(() => {
    const p = womAlerts.buildPingPayload({ key: `applicant:${CANARY}`, kind: 'applicant', userId: CANARY, text: 'case text', line: 'case line' });
    assert.deepStrictEqual(p.allowedMentions, { parse: [] });
    assert.ok(!p.content.includes('<@&'), 'no role mention stands in the ping post');
    assert.strictEqual(p.content, 'case text', 'the case words still post');
  });
});

test('wom sync: a test account remove case (ID in the key) pings nobody', async () => {
  await withCanary(() => {
    const p = womAlerts.buildPingPayload({ key: `remove:${CANARY}:abc`, kind: 'remove', text: 'case text', line: 'case line' });
    assert.deepStrictEqual(p.allowedMentions, { parse: [] });
  });
});

test('wom sync: an unknown case (no Discord user) still pings the role', async () => {
  await withCanary(() => {
    const p = womAlerts.buildPingPayload({ key: 'unknown:somename', kind: 'unknown', text: 'case text', line: 'case line' });
    assert.deepStrictEqual(p.allowedMentions, { roles: [OWNER_ROLE] });
  });
});

// ─── Reminder + gone-quiet rows ──────────────────────────────────
const reminderPanel = require('../src/reminders/reminder-panel');
const { markerRoleId } = require('../src/reminders/not-in-clan');

test('reminders: the test account never becomes a row; a real member does', async () => {
  await withCanary(() => {
    const now = Date.now();
    const mk = (id) => ({ id, bot: false, roleIds: new Set([markerRoleId()]), joinedAtMs: now - 2 * 24 * 3600 * 1000, displayName: `name-${id}` });
    const rows = reminderPanel.computeRows({
      members: [mk(CANARY), mk(REAL)],
      membership: {},
      joinDateFor: () => null,
      rsnFor: () => null,
      rsnsFor: () => null,
      now,
    });
    const all = [...rows.notApplied, ...rows.guests];
    assert.ok(all.some((r) => r.userId === REAL), 'the real member is a row');
    assert.ok(!all.some((r) => r.userId === CANARY), 'the test account is not a row, so it can never trigger the owner ping');
  });
});

test('gone quiet: the test account never becomes a row; a real member does', async () => {
  await withCanary(() => {
    const now = Date.now();
    const rows = reminderPanel.computeGoneQuiet({
      sections: {
        members: [
          { userId: CANARY, lastActive: '2026-08-01' },
          { userId: REAL, lastActive: '2026-08-01' },
        ],
        guests: [],
        friends: [],
      },
      membership: {},
      joinMsFor: () => null,
      rsnFor: () => null,
      rsnsFor: () => null,
      now,
    });
    assert.ok(rows.some((r) => r.userId === REAL), 'the real member is a gone-quiet row');
    assert.ok(!rows.some((r) => r.userId === CANARY), 'the test account is not a gone-quiet row');
  });
});

// ─── CC checklist filing pings ───────────────────────────────────
const cc = require('../src/cc-checklist');
const guild = { id: 'g', client: {} };
const pingPosts = () => sent.filter((p) => p && typeof p.content === 'string' && p.content.includes('CC update'));
function resetCc() { ccDisk = { entries: [], messageId: null, page: 0 }; sent.length = 0; }

test('cc checklist: a test account entry files and pings nobody', async () => {
  await withCanary(async () => {
    resetCc();
    await cc.addEntry(guild, CANARY, 'None', 'Initiate');
    assert.strictEqual(ccDisk.entries.length, 1, 'the entry files');
    assert.strictEqual(pingPosts().length, 0, 'no filing ping posts');
  });
});

test('cc checklist: a real member entry files and pings the CC Updaters', async () => {
  resetCc();
  await cc.addEntry(guild, REAL, 'None', 'Initiate');
  assert.strictEqual(ccDisk.entries.length, 1, 'the entry files');
  assert.strictEqual(pingPosts().length, 1, 'the filing ping posts');
});

test('cc checklist: an RSN entry for the test account name files silently', async () => {
  await withCanary(async () => {
    resetCc();
    ccLinks = { [CANARY]: { rsns: ['CanaryRsn'], active: 'CanaryRsn' } };
    await cc.addRsEntry(guild, 'CanaryRsn', 'None', 'Initiate');
    assert.strictEqual(ccDisk.entries.length, 1, 'the entry files');
    assert.strictEqual(pingPosts().length, 0, 'no filing ping posts');
    ccLinks = {};
  });
});

test('cc checklist: an RSN entry for a real member name pings', async () => {
  resetCc();
  ccLinks = { [REAL]: { rsns: ['RealRsn'], active: 'RealRsn' } };
  await cc.addRsEntry(guild, 'RealRsn', 'None', 'Initiate');
  assert.strictEqual(ccDisk.entries.length, 1, 'the entry files');
  assert.strictEqual(pingPosts().length, 1, 'the filing ping posts');
  ccLinks = {};
});

test('cc checklist: an all-canary batch files without the batch ping; a mixed batch pings', async () => {
  await withCanary(async () => {
    resetCc();
    await cc.addEntriesBatch(guild, [{ userId: CANARY, oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' }]);
    assert.strictEqual(ccDisk.entries.length, 1, 'the canary entry files');
    assert.strictEqual(pingPosts().length, 0, 'no batch ping for an all-canary batch');
    resetCc();
    await cc.addEntriesBatch(guild, [
      { userId: CANARY, oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
      { userId: REAL, oldRank: 'None', newRank: 'SOTW Winner', what: 'title set (SOTW Winner)' },
    ]);
    assert.strictEqual(ccDisk.entries.length, 2, 'both entries file');
    assert.strictEqual(pingPosts().length, 1, 'the mixed batch pings for the real member');
  });
});

// ─── Source pins for the handler-bound sends ─────────────────────
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('the engine door itself suppresses a caller-supplied opening ping for the test account', () => {
  const src = read('src/conversations/conversations.js');
  assert.ok(src.includes('isTestAccount(user.id) ? { content: \'\', allowedMentions: { parse: [] } } : openingPing'),
    'openConversation replaces an override ping with silence for the test account');
});

test('the legacy modmail lane opening ping reads the same door', () => {
  const src = read('src/conversations/modmail.js');
  assert.ok(src.includes('if (owner && !conversations.isTestAccount(user.id))'),
    'the legacy lane skips its owner + Doorman opening ping for the test account');
});

test('the three welcome posts carry the test-account silence', () => {
  assert.ok(read('src/applications/recruit.js').includes('isTestAccount(userId) ? { parse: [] } : { parse: [\'users\'] }'),
    'the approval welcome');
  assert.ok(read('src/conversations/tickets.js').includes('conversations.isTestAccount(member.id) ? { parse: [] } : { parse: [\'users\'] }'),
    'the Become a Member promotion welcome');
  assert.ok(read('src/staff/role-watch.js').includes('isTestAccount(userId) ? { parse: [] } : { parse: [\'users\'] }'),
    'the role-watch promotion welcome');
});

test('the staff-link log post carries the test-account silence', () => {
  const src = read('src/staff/staff-link.js');
  assert.ok(src.includes('allowedMentions: isTestAccount(targetId) ? { parse: [] }'),
    'a link onto the test account logs without pinging anyone');
});

test('no second copy of the canary ID stands in the fixed files', () => {
  // The ID itself lives only in the env var; the fixed files must
  // read the door, never a literal. (The synthetic ID used by these
  // tests is a fixture, not the real one; this pins the shape.)
  for (const rel of ['src/community/bounty.js', 'src/applications/recruit.js', 'src/reminders/reminder-panel.js', 'src/cc-checklist.js', 'src/wom-sync/wom-sync-alerts.js', 'src/staff/staff-link.js', 'src/staff/role-watch.js']) {
    const src = read(rel);
    assert.ok(!/AUDIT_CANARY_USER_ID/.test(src.replace(/canary ID/g, '')), `${rel} never reads the env var itself`);
    assert.ok(src.includes('isTestAccount'), `${rel} reads the one door`);
  }
});

(async () => {
  for (const f of queue) await f();
  console.log(`\ncanary-ping-exclusion: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
