// Tests for the leaver case cards, the departure log, and the
// proof-driven close (Dec 24, 2026, leaver tracking design B):
// every departure the leave handler sees writes a log line with
// the outcome and the gate's reason; a case opens with a card
// whose bot-owned legs are Proven from the open's own writes and
// whose live-read legs wait on named owners; the group leg proves
// only from a live group read; a Waiting leg past its age limit
// reads Stuck and posts one Bot Health entry per spell; the
// day-7 sweep closes a case only when every leg reads Proven
// (the tombstone carries a proof time per leg), and a thirty-day
// case with unproven legs hard-archives with the legs recorded;
// a restore opens a Returned section on the same card and the
// return legs prove under the same rules. Stubs only:
// require.cache module swaps + fixtures, modelled on
// leaver-friend-gate-tests.js. Live reads are injected through
// the deps seam the walker and the gate accept.
// Run with: node test/leaver-case-card-tests.js
const assert = require('node:assert');
const { Collection, AuditLogEvent } = require('discord.js');

const config = require('../src/config');
const GID = config.guildId;
const realStore = require('../src/store');
const MEMBER_ROLE = '1576431386410221789';
const realRsnLinks = require('../src/rsn-links');

let membershipFixture = {};
let casesFixture = {};
let closedFixture = {};
let linksFixture = {};
let departedFixture = {};
let cardsFixture = {};
let logFixture = { entries: [] };
let friendsFixture = [];
let ccEntriesFixture = [];
const healthCalls = [];
const clone = (x) => JSON.parse(JSON.stringify(x));
function stubModule(rel, exports) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

function routeLoad(file) {
  const name = String(file);
  if (name.includes('cleanup-cases')) return clone(casesFixture);
  if (name.includes('cleanup-closed')) return clone(closedFixture);
  if (name.includes('case-cards')) return clone(cardsFixture);
  if (name.includes('departure-log')) return clone(logFixture);
  if (name.includes('departed')) return clone(departedFixture);
  if (name.includes('friends.json')) return clone(friendsFixture);
  return undefined;
}
stubModule('../src/store', {
  ...realStore,
  getMembership: () => clone(membershipFixture),
  setMembershipStanding: (gid, userId, standing) => { membershipFixture[userId] = { standing, at: Date.now(), via: 'test' }; },
  clearMembershipStanding: (gid, userId) => { delete membershipFixture[userId]; },
  getSeniorityAssigned: () => ({}),
  clearSeniorityAssigned: () => {},
  loadJsonSafe: (file, fallback) => {
    const v = routeLoad(file);
    return v === undefined ? fallback() : v;
  },
  loadJsonPlain: (file, fallback) => {
    const v = routeLoad(file);
    return v === undefined ? fallback() : v;
  },
  atomicWrite: (file, data) => {
    const name = String(file);
    if (name.includes('cleanup-cases')) { casesFixture = clone(data); return; }
    if (name.includes('cleanup-closed')) { closedFixture = clone(data); return; }
    if (name.includes('case-cards')) { cardsFixture = clone(data); return; }
    if (name.includes('departure-log')) { logFixture = clone(data); return; }
    if (name.includes('departed')) { departedFixture = clone(data); }
  },
  setHealthClient: () => {},
});
const normName = (s) => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
stubModule('../src/membership', {
  loadLinks: () => clone(linksFixture),
  normName,
  entryRsns: (e) => (e && Array.isArray(e.rsns) ? e.rsns : []),
  computeOwnerMap: () => new Map(),
});
stubModule('../src/rsn-links', {
  loadLinksSafe: () => clone(linksFixture),
  // case-card folds names through the rsn-links door; the stub
  // passes the real fold through so the tests exercise it. The
  // card titles go through the same door's nameForList rule;
  // the real one passes through too.
  normRsnName: realRsnLinks.normRsnName,
  nameForList: realRsnLinks.nameForList,
});
stubModule('../src/rsn-links', {
  ...require('../src/rsn-links'),
  getRsnEntry: (userId) => {
    const e = linksFixture[userId];
    return e ? clone(e) : { rsns: [], active: null, verified: [], womIds: {} };
  },
  mutateRsnLinks: (fn) => { fn(linksFixture); },
  normRsnName: normName,
});
stubModule('../src/cc-checklist', {
  load: () => ({ entries: clone(ccEntriesFixture), messageId: null, page: 0 }),
  addEntry: async () => {},
  addRsEntry: async () => {},
  addEntriesBatch: async () => [],
  removeEntriesForUser: async () => 0,
  dropWomEntries: async () => 0,
  refreshChecklist: async () => {},
});
stubModule('../src/website/plugin-connect', { revokeCodeFor: () => {}, archiveRecordsFor: () => {} });
stubModule('../src/competitions/comp-roster', { scheduleRefresh: () => {} });
stubModule('../src/staff/role-watch', {
  ACCESS_ROLE_IDS: [MEMBER_ROLE, '1558540445611728997'],
  roleIdsOf: (member) => new Set(member && member.roles && member.roles.cache ? [...member.roles.cache.keys()] : []),
});
stubModule('../src/guild-cache', {
  getMembersStrict: async () => new Map(),
  getLastMembersFetchError: () => null,
});
stubModule('../src/bot-health', {
  alertHealth: async (client, key, text) => { healthCalls.push({ key, text }); return true; },
});
stubModule('../src/actionable', { presenceOf: async () => 'unknown' });

const lc = require('../src/leavers/leaver-cleanup');
const cc = require('../src/leavers/case-card');
const dlog = require('../src/leavers/departure-log');

let memberFetchImpl = async () => { const e = new Error('Unknown Member'); e.code = 10007; throw e; };
const guild = {
  id: GID,
  members: { cache: new Collection(), fetch: (id) => memberFetchImpl(id) },
  roles: { cache: new Collection() },
  channels: { cache: new Collection() },
};
const client = { guilds: { cache: new Collection([[GID, guild]]) }, channels: { fetch: async () => null } };
const memberObj = (id, displayName, roleIds) => ({
  id,
  displayName,
  user: { username: `user${id}`, bot: false },
  roles: { cache: new Collection(roleIds.map((r) => [r, { id: r }])) },
});

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });
function reset() {
  membershipFixture = {};
  casesFixture = {};
  closedFixture = {};
  linksFixture = {};
  departedFixture = {};
  cardsFixture = {};
  logFixture = { entries: [] };
  friendsFixture = [];
  ccEntriesFixture = [];
  healthCalls.length = 0;
  memberFetchImpl = async () => { const e = new Error('Unknown Member'); e.code = 10007; throw e; };
}
const MEMBER_LINK = { rsns: ['Case Main'], active: 'Case Main', verified: [], womIds: {} };
const INITIATE_ROLE = (config.seniorityRanks.find((r) => r.name.startsWith('Initiate')) || {}).roleId;
function seedMemberCase(id, openedAt) {
  casesFixture[id] = {
    openedAt, openedBy: 'leave', leaveKind: 'voluntary', name: 'Casey',
    rsns: ['Case Main'], priorStanding: 'member', priorRank: 'Initiate',
    priorLink: clone(MEMBER_LINK), priorRoleIds: [MEMBER_ROLE],
  };
}
const provingDeps = {
  groupNames: ['Someone Else'], cardByName: { 'case main': false },
  trackedNames: [], memberRoles: null,
};

test('departure log records a case opening and a gate refusal with its reason', async () => {
  reset();
  membershipFixture = { 'u-mem': { standing: 'member', at: 1, via: 'test' } };
  linksFixture = { 'u-mem': clone(MEMBER_LINK) };
  const opened = await lc.openCase(client, guild, {
    userId: 'u-mem', via: 'leave', member: memberObj('u-mem', 'Casey', [MEMBER_ROLE]), leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  let lines = dlog.loadLog();
  assert.strictEqual(lines.length, 1, 'one log line for the opening');
  assert.strictEqual(lines[0].outcome, 'case-opened');
  assert.strictEqual(lines[0].userId, 'u-mem');

  // A record reappearing while the case is open passes the
  // presence gate and hits the already-open check.
  membershipFixture['u-mem'] = { standing: 'member', at: 2, via: 'test' };
  const again = await lc.openCase(client, guild, {
    userId: 'u-mem', via: 'leave', member: memberObj('u-mem', 'Casey', [MEMBER_ROLE]), leaveKind: 'voluntary',
  });
  assert.strictEqual(again, null, 'second open refused');
  lines = dlog.loadLog();
  assert.strictEqual(lines.at(-1).outcome, 'already-open');

  const none = await lc.openCase(client, guild, {
    userId: 'u-stranger', via: 'leave', member: memberObj('u-stranger', 'Passing', []), leaveKind: 'voluntary',
  });
  assert.strictEqual(none, null, 'no case for a stranger');
  lines = dlog.loadLog();
  const refusal = lines.at(-1);
  assert.strictEqual(refusal.outcome, 'no-case');
  assert.ok(/no tracked presence/.test(refusal.reason), 'the gate reason is recorded');
});

test('departure log records a leave skipped because the member already returned', async () => {
  reset();
  memberFetchImpl = async (id) => memberObj(id, 'Casey', [MEMBER_ROLE]);
  const member = memberObj('u-back', 'Casey', [MEMBER_ROLE]);
  member.guild = guild;
  const handled = await lc.onMemberLeave(client, member, {});
  assert.strictEqual(handled, false, 'no case opened');
  const lines = dlog.loadLog();
  assert.strictEqual(lines.length, 1);
  assert.strictEqual(lines[0].outcome, 'skipped-returned');
  assert.ok(/already back/.test(lines[0].reason));
});

test('classifyLeave reads a ban as a ban and a kick as a kick', async () => {
  reset();
  const member = { id: 'u-x', guild: { fetchAuditLogs: async () => ({ entries: new Map() }) } };
  const entry = { target: { id: 'u-x' }, createdTimestamp: Date.now() };
  const banOnly = async ({ type }) => ({
    entries: new Map(type === AuditLogEvent.MemberBanAdd ? [['1', entry]] : []),
  });
  assert.strictEqual(await lc.classifyLeave(member, { fetchAuditLogs: banOnly, auditDelayMs: 0 }), 'ban');
  const kickOnly = async ({ type }) => ({
    entries: new Map(type === AuditLogEvent.MemberKick ? [['1', entry]] : []),
  });
  assert.strictEqual(await lc.classifyLeave(member, { fetchAuditLogs: kickOnly, auditDelayMs: 0 }), 'kick');
  const neither = async () => ({ entries: new Map() });
  assert.strictEqual(await lc.classifyLeave(member, { fetchAuditLogs: neither, auditDelayMs: 0 }), 'voluntary');
  assert.strictEqual(lc.staffGatedKind('ban'), true, 'a ban is staff-gated at restore, like a kick');
});

test('a case opens with a card: bot legs proven, live-read legs waiting on named owners', async () => {
  reset();
  membershipFixture = { 'u-mem': { standing: 'member', at: 1, via: 'test' } };
  linksFixture = { 'u-mem': clone(MEMBER_LINK) };
  ccEntriesFixture = [{ userId: 'u-mem', newRank: 'Remove', rsn: 'Case Main' }];
  const opened = await lc.openCase(client, guild, {
    userId: 'u-mem', via: 'leave', member: memberObj('u-mem', 'Casey', [MEMBER_ROLE, INITIATE_ROLE]), leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  assert.strictEqual(opened.priorRank, 'Initiate', 'the case snapshots the held rank');
  const card = cc.getCard('u-mem');
  assert.ok(card, 'card written at case open');
  for (const key of ['record', 'link', 'connectCode', 'seniority', 'roles']) {
    assert.strictEqual(card.legs[key].state, 'Proven', `${key} proven from the open's own writes`);
  }
  assert.strictEqual(card.legs.ccRank.state, 'Waiting', 'CC leg waits while the Remove entry is open');
  assert.strictEqual(card.legs.ccRank.owner, 'CC Updaters');
  assert.strictEqual(card.legs.group.state, 'Waiting', 'group leg waits for a live read');
  assert.strictEqual(card.legs.group.owner, 'the owner', 'the group leg names the owner as its owner');
  const text = cc.renderCard(card);
  assert.ok(text.includes('Wise Old Man group — Waiting'), 'the render shows the group leg waiting');
  assert.ok(text.includes('owner: the owner'), 'the render names the group leg owner');
});

test('legs prove from live reads: group read, checklist closure, card probe, tracked set', async () => {
  reset();
  seedMemberCase('u-mem', Date.now());
  ccEntriesFixture = [{ userId: 'u-mem', newRank: 'Remove', rsn: 'Case Main' }];
  let card = await cc.refreshCase(client, guild, 'u-mem', {
    groupNames: ['Case Main'], cardByName: { 'case main': true }, trackedNames: ['Case Main'], memberRoles: null,
  });
  assert.strictEqual(card.legs.group.state, 'Waiting', 'still in the live group: waiting');
  assert.ok(/still in the group/.test(card.legs.group.note));
  assert.strictEqual(card.legs.ccRank.state, 'Waiting');
  assert.strictEqual(card.legs.website.state, 'Waiting');
  assert.strictEqual(card.legs.trackedSet.state, 'Waiting');

  ccEntriesFixture = []; // the checklist entry closed
  card = await cc.refreshCase(client, guild, 'u-mem', provingDeps);
  assert.strictEqual(card.legs.group.state, 'Proven', 'a live read with the name gone proves the group leg');
  assert.ok(/Live group read/.test(card.legs.group.proof));
  assert.strictEqual(card.legs.ccRank.state, 'Proven', 'the closed checklist entry proves the CC leg');
  assert.strictEqual(card.legs.website.state, 'Proven');
  assert.strictEqual(card.legs.trackedSet.state, 'Proven');
  assert.ok(cc.allProven(card.legs), 'every leg proven');
});

test('a stuck leg surfaces once per spell on Bot Health and renders as Stuck', async () => {
  reset();
  seedMemberCase('u-mem', Date.now() - 3 * 24 * 3600 * 1000); // group limit is 2 days
  const deps = { groupNames: ['Case Main'], cardByName: { 'case main': false }, trackedNames: [], memberRoles: null };
  const card = await cc.refreshCase(client, guild, 'u-mem', deps);
  assert.strictEqual(card.legs.group.state, 'Waiting', 'the stored state stays Waiting; Stuck is the aged read');
  assert.ok(cc.isStuck('group', card.legs.group, Date.now()), 'past the age limit reads stuck');
  const stuckCalls = healthCalls.filter((h) => h.key === 'case-leg-u-mem-group');
  assert.strictEqual(stuckCalls.length, 1, 'one Bot Health entry for the stuck spell');
  assert.ok(/the owner/.test(stuckCalls[0].text), 'the entry names the owner');
  const text = cc.renderCard(card);
  assert.ok(/Wise Old Man group — Stuck/.test(text), 'the render shows the leg as Stuck');
  await cc.refreshCase(client, guild, 'u-mem', deps);
  assert.strictEqual(healthCalls.filter((h) => h.key === 'case-leg-u-mem-group').length, 1,
    'no second entry for the same spell');
});

test('the day-7 sweep holds a case with an unproven leg, then closes it when every leg proves', async () => {
  reset();
  const now = Date.now();
  seedMemberCase('u-mem', now - 8 * 24 * 3600 * 1000);
  let closed = await lc.closeExpiredCases(client, guild, now, {
    groupNames: ['Case Main'], cardByName: { 'case main': false }, trackedNames: [], memberRoles: null,
  });
  assert.deepStrictEqual(closed, [], 'the timer alone no longer closes the case');
  assert.ok(lc.getCase('u-mem'), 'the case stays open');

  closed = await lc.closeExpiredCases(client, guild, now, provingDeps);
  assert.deepStrictEqual(closed, ['u-mem'], 'all legs proven: the case closes');
  const tomb = closedFixture['u-mem'];
  assert.ok(tomb, 'tombstone written');
  assert.ok(tomb.legs && typeof tomb.legs.group.at === 'number', 'the tombstone carries the group leg proof time');
  assert.ok(/Live group read/.test(tomb.legs.group.proof), 'the tombstone carries the group leg proof');
  assert.ok(typeof tomb.legs.record.at === 'number', 'bot legs carry proof times too');
  const card = cc.getCard('u-mem');
  assert.strictEqual(card.closeKind, 'proven');
  assert.ok(/every leg proven/.test(cc.renderCard(card)), 'the card renders its proven close');
});

test('a thirty-day case with an unproven leg hard-archives with the legs recorded', async () => {
  reset();
  const now = Date.now();
  seedMemberCase('u-mem', now - 31 * 24 * 3600 * 1000);
  const closed = await lc.closeExpiredCases(client, guild, now, {
    groupNames: ['Case Main'], cardByName: { 'case main': false }, trackedNames: [], memberRoles: null,
  });
  assert.deepStrictEqual(closed, ['u-mem'], 'the hard archive closes the case');
  const tomb = closedFixture['u-mem'];
  assert.ok(tomb.unprovenLegs && tomb.unprovenLegs.includes('group'), 'the unproven legs are recorded on the tombstone');
  assert.ok(healthCalls.some((h) => h.key === 'case-hard-archive-u-mem'), 'one Bot Health entry for the hard archive');
  assert.strictEqual(cc.getCard('u-mem').closeKind, 'hard-archive');
});

test('a restore opens the Returned section and the return legs prove under the same rules', async () => {
  reset();
  membershipFixture = { 'u-mem': { standing: 'member', at: 1, via: 'test' } };
  linksFixture = { 'u-mem': clone(MEMBER_LINK) };
  const opened = await lc.openCase(client, guild, {
    userId: 'u-mem', via: 'leave', member: memberObj('u-mem', 'Casey', [MEMBER_ROLE]), leaveKind: 'voluntary',
  });
  assert.ok(opened, 'case opened');
  const back = {
    id: 'u-mem', displayName: 'Casey',
    user: { username: 'casey', bot: false },
    roles: { cache: new Collection(), add: async () => {} },
  };
  const restored = await lc.restoreCase(client, guild, 'u-mem', back);
  assert.strictEqual(restored, true, 'restore ran');
  let card = cc.getCard('u-mem');
  assert.ok(card.returned, 'the Returned section opened on the same card');
  assert.strictEqual(card.returned.legs.linkState.state, 'Proven', 'the restored link proves the link leg');
  assert.strictEqual(card.returned.legs.groupAdd.state, 'Waiting', 'the group add waits');
  assert.strictEqual(card.returned.legs.groupAdd.owner, 'the owner', 'the group add names the owner');
  let text = cc.renderCard(card);
  assert.ok(text.includes('**Returned**'), 'the render shows the Returned section');

  card = await cc.refreshCase(client, guild, 'u-mem', {
    groupNames: ['Case Main'], cardByName: { 'case main': true }, trackedNames: [], memberRoles: [],
  });
  assert.strictEqual(card.returned.legs.groupAdd.state, 'Proven', 'a live read proves the group add');
  assert.strictEqual(card.returned.legs.rankState.state, 'Proven', 'a live role read with no rank role proves the rank leg');
  assert.strictEqual(card.returned.legs.cardBuild.state, 'Proven', 'the built card proves the card leg at member standing');
  text = cc.renderCard(card);
  assert.ok(text.includes('Return complete'), 'the render closes the return out');
});

test('migration: a named proof override stays the recorded proof over a later live read', async () => {
  reset();
  seedMemberCase('u-mem', Date.now() - 5 * 24 * 3600 * 1000);
  const namedAt = Date.now() - 3600 * 1000;
  const done = await cc.ensureCardsForOpenCases(client, guild, {
    ...provingDeps,
    legProofOverrides: {
      'u-mem': { group: { at: namedAt, proof: 'Live group read at 8:35 PM ET: name out of the group' } },
    },
  });
  assert.deepStrictEqual(done, ['u-mem'], 'the open case gained a card');
  const card = cc.getCard('u-mem');
  assert.strictEqual(card.legs.group.state, 'Proven');
  assert.strictEqual(card.legs.group.at, namedAt, 'the override time is the proof time');
  assert.ok(/8:35 PM ET/.test(card.legs.group.proof), 'the named read is the recorded proof, not the refresh read');

  // A walker refresh never overwrites the recorded proof.
  const walked = await cc.refreshCase(client, guild, 'u-mem', provingDeps);
  assert.ok(/8:35 PM ET/.test(walked.legs.group.proof), 'the refresh kept the named proof');
  // And the override is the proof of record even when a walker
  // read already proved the leg with its own later read.
  cardsFixture['u-mem'].legs.group = cc.proven(Date.now(), 'Live group read: a later walker confirmation');
  const done2 = await cc.ensureCardsForOpenCases(client, guild, {
    ...provingDeps,
    legProofOverrides: {
      'u-mem': { group: { at: namedAt, proof: 'Live group read at 8:35 PM ET: name out of the group' } },
    },
  });
  assert.deepStrictEqual(done2, ['u-mem']);
  const after = cc.getCard('u-mem');
  assert.strictEqual(after.legs.group.at, namedAt, 'the named earlier read wins over the walker confirmation');
  assert.ok(/8:35 PM ET/.test(after.legs.group.proof));
});

async function openMemberCard() {
  reset();
  membershipFixture = { 'u-mem': { standing: 'member', at: 1, via: 'test' } };
  linksFixture = { 'u-mem': clone(MEMBER_LINK) };
  await lc.openCase(client, guild, {
    userId: 'u-mem', via: 'leave', member: memberObj('u-mem', 'Casey', [MEMBER_ROLE]), leaveKind: 'voluntary',
  });
  return cc.getCard('u-mem');
}

test('the staff card is short: open legs only, owners named, never a raw id', async () => {
  const card = await openMemberCard();
  for (const key of ['ccRank', 'website', 'trackedSet']) card.legs[key] = cc.proven(Date.now(), 'done');
  card.legs.group = cc.waiting('the owner', Date.now(), 'Case Main still in the group');
  const text = cc.renderStaffCard(card);
  const lines = text.split('\n');
  assert.ok(lines[0].startsWith('**Casey'), 'the name comes first and biggest');
  assert.ok(!/u-mem/.test(text), 'no raw user id anywhere on the card');
  assert.ok(/Wise Old Man group — Waiting/.test(text), 'the open leg shows with its state');
  assert.ok(/owner: the owner/.test(text), 'the open leg names its owner');
  assert.ok(!/Membership record/.test(text), 'proven legs do not appear');
  assert.ok(!/Remove CC rank entry closed/.test(text), 'proof lines stay in the record, not the thread');
  assert.strictEqual(lines.length, 3, 'header, facts, and the one open leg only');
});

test('the staff card falls back to the RSN when the recorded name is only an id', async () => {
  const card = await openMemberCard();
  card.who.name = 'user 1222683261457797121';
  card.who.rsns = ['Ferric Niko'];
  const text = cc.renderStaffCard(card);
  assert.ok(text.startsWith('**Ferric Niko**'), 'the RSN carries the card');
  assert.ok(!/1222683261457797121/.test(text), 'the raw id never renders');
});

function titleCard(name, rsns) {
  return {
    who: { name, rsns, openedAt: Date.now(), openedBy: 'leave', leaveKind: 'voluntary', banned: false, priorStanding: 'member', priorRank: 'Initiate' },
    createdAt: Date.now(), messageId: null,
    legs: {}, returned: null, closedAt: null, closeKind: null, unprovenLegs: null,
  };
}

test('card titles carry one bracket group: a nickname name sheds its own bracket', async () => {
  // The recorded name is the clan nickname form, "Nickname
  // [RSN]": the title used to print the RSN twice, once in the
  // name's brackets and once in the list. Through the shared
  // nameForList rule the name's bracket comes off and the list
  // is the one bracket group, on both renders.
  const card = titleCard('Imoen [ImoenImoen]', ['ImoenImoen']);
  assert.strictEqual(cc.renderStaffCard(card).split('\n')[0], '**Imoen (ImoenImoen)**',
    'the staff title prints the RSN once');
  const full = cc.renderCard(card);
  assert.strictEqual(full.split('\n')[0], '**Leaver case — Imoen (ImoenImoen)**',
    'the full title prints the RSN once');
  assert.ok(!/\[ImoenImoen\]/.test(full), 'no bracketed copy of the RSN survives');

  const multi = titleCard('Marc [Forma ultima]', ['Forma ultima', 'Hoadraeus']);
  assert.strictEqual(cc.renderStaffCard(multi).split('\n')[0], '**Marc (Forma ultima, Hoadraeus)**',
    'the one bracket group carries the full list');

  const plain = titleCard('Wolf', ['Rolitin']);
  assert.strictEqual(cc.renderStaffCard(plain).split('\n')[0], '**Wolf (Rolitin)**',
    'a plain name renders as it always did');
  assert.strictEqual(cc.renderCard(plain).split('\n')[0], '**Leaver case — Wolf (Rolitin)**');
});

test('the full render falls back like the staff render when the recorded name is only an id', async () => {
  const card = titleCard('user 1222683261457797121', ['Ferric Niko']);
  const full = cc.renderCard(card);
  assert.strictEqual(full.split('\n')[0], '**Leaver case — Ferric Niko**',
    'the RSN carries the full title, with no list doubling it');
  assert.ok(!/1222683261457797121/.test(full), 'the raw id never renders on the full card either');
});

test('a fully proven case posts as one closing line on the staff card', async () => {
  const card = await openMemberCard();
  const proven = await cc.refreshCase(client, guild, 'u-mem', provingDeps);
  const text = cc.renderStaffCard(proven);
  const lines = text.split('\n');
  assert.strictEqual(lines.length, 3, 'header, facts, and the one closing line');
  assert.ok(/Every step proven/.test(lines[2]));
  assert.ok(!/Proven ·/.test(text), 'no per-leg proof wall');
});

test('the staff card shows open return legs and closes the return in one line', async () => {
  const card = await openMemberCard();
  for (const key of Object.keys(card.legs)) card.legs[key] = cc.proven(Date.now(), 'done');
  card.returned = { at: Date.now(), standing: 'member', legs: {
    groupAdd: cc.waiting('the owner', Date.now(), 'Name is out of the group'),
    rankState: cc.proven(Date.now(), 'ok'), cardBuild: cc.proven(Date.now(), 'ok'), linkState: cc.proven(Date.now(), 'ok'),
  } };
  let text = cc.renderStaffCard(card);
  assert.ok(/\*\*Returned\*\*/.test(text), 'the return shows while a return leg is open');
  assert.ok(/Group add/.test(text), 'the open return leg shows');
  card.returned.legs.groupAdd = cc.proven(Date.now(), 'ok');
  text = cc.renderStaffCard(card);
  assert.ok(/Returned .*every return step proven/.test(text), 'a finished return is one closing line');
});

test('a guest return owes no card: the card leg proves with the reason', async () => {
  reset();
  seedMemberCase('u-mem', Date.now());
  cardsFixture['u-mem'] = {
    who: { name: 'Casey', rsns: ['Case Main'], openedAt: Date.now(), openedBy: 'leave', leaveKind: 'voluntary', banned: false, priorStanding: 'member', priorRank: 'Initiate' },
    createdAt: Date.now(), messageId: null,
    legs: {}, returned: { at: Date.now(), legs: {} }, closedAt: null, closeKind: null, unprovenLegs: null,
  };
  membershipFixture = { 'u-mem': { standing: 'guest', at: 2, via: 'test' } };
  const card = await cc.refreshCase(client, guild, 'u-mem', {
    groupNames: ['Someone Else'], cardByName: { 'case main': false }, trackedNames: [], memberRoles: [],
  });
  assert.strictEqual(card.returned.legs.cardBuild.state, 'Proven');
  assert.ok(/No card owed at guest standing/.test(card.returned.legs.cardBuild.proof),
    'a guest off the group list owes no card, by the site rule');
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

