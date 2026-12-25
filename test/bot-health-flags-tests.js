// Tests for the Dec 14, 2026 Bot-Health flag fixes.
//
// Flag 3 (boot config probe): user ids that appear ONLY under an
// exclusion-list path (modmail.threadAddExcludedUserIds,
// reminders.excludeUserIds) name people a flow must not act on. When
// such a person is not a guild member the entry is harmless and the
// probe must not warn; a missing user id on any other path is real
// config rot and must still warn.
//
// Flag 2 (reminder-panel stale flag): the stale watchdog reads
// job-status lastOk against 2x the job period. A boot-time sweep
// success recorded under 'reminder-panel' (the index.js startup step
// now does this) keeps the job out of the stale list at the first
// watchdog tick an hour later, even across restarts.
const assert = require('node:assert');
const { Collection } = require('discord.js');
const jobs = require('../src/jobs');
const { HOUR_MS } = require('../src/utils');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const GONE_A = '100000000000000004';
const GONE_B = '100000000000000003';
const OWNER = '100000000000000001';
const PRESENT = '100000000000000007';

function fakeGuild(presentIds) {
  const cache = new Collection(presentIds.map((id) => [id, { id }]));
  return {
    members: {
      cache,
      fetch: async (id) => {
        const m = cache.get(id);
        if (m) return m;
        const e = new Error('Unknown Member'); e.code = 10007; throw e;
      },
    },
    channels: { cache: new Collection() },
    roles: { cache: new Collection(), fetch: async () => new Collection() },
  };
}
const fakeClient = { channels: { fetch: async () => null } };

const cfg = {
  guildId: '1558390769746845718',
  modmail: { ownerUserId: OWNER, threadAddExcludedUserIds: [GONE_A, GONE_B] },
  reminders: { pingUserId: OWNER, excludeUserIds: [PRESENT] },
};

test('collect: exclusion ids classify as users and land in excludedOnlyUsers', () => {
  const { users, excludedOnlyUsers } = jobs.collectConfigIds(cfg);
  assert.ok(users.has(GONE_A) && users.has(GONE_B), 'exclusion ids collected as users');
  assert.ok(excludedOnlyUsers.has(GONE_A) && excludedOnlyUsers.has(GONE_B), 'both flagged exclusion-only');
  assert.ok(!excludedOnlyUsers.has(OWNER), 'owner id is not exclusion-only');
  assert.ok(excludedOnlyUsers.has(PRESENT), 'reminders.excludeUserIds is an exclusion path too');
});

test('collect: an id on both an exclusion path and a real path is not exclusion-only', () => {
  const mixed = { modmail: { ownerUserId: GONE_A, threadAddExcludedUserIds: [GONE_A] } };
  const { excludedOnlyUsers } = jobs.collectConfigIds(mixed);
  assert.ok(!excludedOnlyUsers.has(GONE_A), 'real-path appearance wins');
});

test('probe: departed exclusion users do not warn; a departed owner still does', async () => {
  const guild = fakeGuild([PRESENT]);
  const res = await jobs.probeConfig(fakeClient, guild, cfg);
  assert.deepStrictEqual(res.missingUsers.map((m) => m.id), [OWNER], 'only the owner warns');
  assert.deepStrictEqual(res.excludedUsers.map((m) => m.id).sort(), [GONE_A, GONE_B].sort(), 'both exclusion ids reported separately');
  assert.strictEqual(jobs.formatProbe(res).includes(GONE_A), false, 'warning text never names exclusion ids');
});

test('probe: exclusion users who are present resolve normally', async () => {
  const guild = fakeGuild([PRESENT, GONE_A, GONE_B, OWNER]);
  const res = await jobs.probeConfig(fakeClient, guild, cfg);
  assert.strictEqual(res.missingUsers.length, 0);
  assert.strictEqual(res.excludedUsers.length, 0);
});

test('stale: a boot-recorded reminder-panel success is not stale at the first watchdog tick', () => {
  const boot = Date.parse('2026-12-13T20:38:00Z');
  const status = { 'reminder-panel': { lastOk: new Date(boot + 4 * 60 * 1000).toISOString() } };
  const stale = jobs.staleJobs(status, { 'reminder-panel': HOUR_MS }, boot + HOUR_MS);
  assert.deepStrictEqual(stale, [], 'not stale one hour after boot');
  const staleLater = jobs.staleJobs(status, { 'reminder-panel': HOUR_MS }, boot + 3 * HOUR_MS);
  assert.deepStrictEqual(staleLater, ['reminder-panel'], 'still flags when a sweep truly stops succeeding');
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
