// Stage 6 tests: the trunk event bus (src/events.js). Every
// subscriber on the checklist must fire for its event, only for
// its event, and a failing subscriber must never break the
// announcer or the other subscribers. Sibling modules are stubbed
// in the require cache before the bus is loaded; the bus
// lazy-requires them at fire time, exactly like production.
// Run with: node test/events-tests.js
const assert = require('node:assert');

const calls = [];
let failClearDeparture = false;
const stubs = {
  '../src/ranks/seniority': {
    seedOnApproval: async (guild, target, type) => { calls.push(`seed:${target.id}:${type}`); },
  },
  '../src/leavers/departed': {
    clearDeparture: (userId) => {
      calls.push(`clearDeparture:${userId}`);
      if (failClearDeparture) throw new Error('boom');
    },
  },
  '../src/reminders/not-in-clan': {
    removeMarkerOnApproval: async (target) => { calls.push(`marker:${target.id}`); },
  },
  '../src/competitions/comp-roster': {
    scheduleRefresh: (guild) => { calls.push(`roster:${guild.id}`); },
  },
  '../src/competitions/champions': {
    clearFiledGuardsForRemoved: (removed) => { calls.push(`champClear:${removed.length}`); return removed.length; },
  },
  '../src/wom-sync/wom-sync-alerts': {
    clearApplicantNameCase: async (client, userId) => { calls.push(`clearApplicant:${userId}`); return true; },
    refreshPanel: async () => { calls.push('refreshPanel'); return true; },
    onClanRemove: async (client, info) => { calls.push(`clanRemove:${info.userId}`); },
  },
};
for (const [rel, exports] of Object.entries(stubs)) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}
delete require.cache[require.resolve('../src/events')];
const events = require('../src/events');

const client = { user: { id: 'bot' } };
const guild = { id: 'g1' };
const target = { id: 'u1' };

(async () => {
  // The checklist itself: every named subscriber is wired.
  assert.deepStrictEqual(events.subscribers('application.decided'), [
    'seniority.seedOnApproval',
    'leavers.clearDeparture',
    'reminders.removeMarker',
    'competitions.compRosterRefresh',
    'womSync.clearApplicantCase',
  ]);
  assert.deepStrictEqual(events.subscribers('member.left'), [
    'womSync.refreshPanel',
    'womSync.clanRemoveCase',
    'competitions.compRosterRefresh',
    'champions.clearFiledGuards',
    'womSync.clearApplicantCase',
  ]);
  assert.deepStrictEqual(events.subscribers('member.returned'), [
    'womSync.refreshPanel',
    'competitions.compRosterRefresh',
  ]);
  assert.deepStrictEqual(events.subscribers('standing.changed'), [
    'competitions.compRosterRefresh',
    'womSync.clearApplicantCase',
    'womSync.refreshPanel',
    'champions.clearFiledGuards',
  ]);
  console.log('checklist: ok');

  // Approve (member): seed, departed clear, marker, roster fire;
  // the applicant-case clear does NOT (it is a denial leg).
  calls.length = 0;
  await events.emit('application.decided', { client, guild, userId: 'u1', type: 'iron', decision: 'approve', target });
  assert.ok(calls.includes('seed:u1:iron'), 'tenure seed fired');
  assert.ok(calls.includes('clearDeparture:u1'), 'departed clear fired');
  assert.ok(calls.includes('marker:u1'), 'marker removal fired');
  assert.ok(calls.includes('roster:g1'), 'comp roster refresh fired');
  assert.ok(!calls.some((c) => c.startsWith('clearApplicant')), 'no applicant clear on approve');
  console.log('application.decided approve: ok');

  // Approve (guest): the seed is still announced (it clears the
  // seniority marker for every approval; the ladder seed inside
  // skips guests), and a deny-only leg stays quiet.
  calls.length = 0;
  await events.emit('application.decided', { client, guild, userId: 'u2', type: 'guest', decision: 'approve', target: { id: 'u2' } });
  assert.ok(calls.includes('seed:u2:guest'), 'seed announced for guest approval');
  assert.ok(calls.includes('marker:u2'), 'marker removal fired for guest');
  console.log('application.decided guest approve: ok');

  // Deny: only the applicant-case clear fires.
  calls.length = 0;
  await events.emit('application.decided', { client, guild, userId: 'u3', type: 'main', decision: 'deny', target: null });
  assert.deepStrictEqual(calls, ['clearApplicant:u3']);
  console.log('application.decided deny: ok');

  // A failing subscriber never breaks the emit or the others.
  calls.length = 0;
  failClearDeparture = true;
  await events.emit('application.decided', { client, guild, userId: 'u1', type: 'iron', decision: 'approve', target });
  failClearDeparture = false;
  assert.ok(calls.includes('seed:u1:iron'), 'seed still fired');
  assert.ok(calls.includes('marker:u1'), 'marker still fired after the failure');
  assert.ok(calls.includes('roster:g1'), 'roster still fired after the failure');
  console.log('subscriber failure isolation: ok');

  // member.left by server leave: panel refresh, roster refresh
  // and the applicant-case clear (a no-op for a recorded member).
  // Swept entries on the announcement clear their champions guards.
  calls.length = 0;
  await events.emit('member.left', { client, guild, userId: 'u1', via: 'leave', sweptEntries: [{ newRank: 'Zealot' }] });
  assert.deepStrictEqual(calls, ['refreshPanel', 'roster:g1', 'champClear:1', 'clearApplicant:u1']);
  // member.left by panel removal (the case-open announcement):
  // refresh only; the snapshot announcement then files the WOM
  // case without a second refresh of panel or roster.
  calls.length = 0;
  await events.emit('member.left', { client, guild, userId: 'u1', via: 'panel', opened: { name: 'N', rsns: ['R'] }, skipPanelRefresh: true });
  assert.deepStrictEqual(calls, ['clanRemove:u1', 'clearApplicant:u1']);
  console.log('member.left: ok');

  // member.returned: panel refresh and roster refresh.
  calls.length = 0;
  await events.emit('member.returned', { client, guild, userId: 'u1' });
  assert.deepStrictEqual(calls, ['refreshPanel', 'roster:g1']);
  console.log('member.returned: ok');

  // standing.changed to member: the clear runs and its result
  // rides back in the results map; to guest it does not run.
  calls.length = 0;
  let res = await events.emit('standing.changed', { client, guild, userId: 'u1', to: 'member' });
  assert.strictEqual(res['womSync.clearApplicantCase'], true, 'clear result rides back');
  assert.ok(calls.includes('clearApplicant:u1') && calls.includes('refreshPanel'));
  calls.length = 0;
  res = await events.emit('standing.changed', { client, guild, userId: 'u1', to: 'guest' });
  assert.strictEqual(res['womSync.clearApplicantCase'], false);
  assert.ok(!calls.some((c) => c.startsWith('clearApplicant')));
  assert.ok(calls.includes('refreshPanel'), 'panel still recomputes on an away swap');
  assert.ok(calls.includes('roster:g1'), 'roster refreshes on a standing swap');
  // Grant entries closed by the reconcile ride the announcement
  // and clear their champions guards through the same bus path.
  calls.length = 0;
  res = await events.emit('standing.changed', { client, guild, userId: 'u1', to: 'guest', removedEntries: [{ newRank: 'Zealot' }, { newRank: 'Initiate' }] });
  assert.ok(calls.includes('champClear:2'), 'champions guards cleared on an away swap');
  console.log('standing.changed: ok');

  console.log('events-tests: all ok');
})().catch((e) => { console.error(e); process.exit(1); });
