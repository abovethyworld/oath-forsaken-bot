// Tests for the quiet roster (src/staff/quiet-roster.js + the rosterStats
// aggregation in src/cards/activity.js): standing read from the membership
// record (Friend = no record + Friend role), quietest-first sort,
// last-active derivation, coverage floors, window math, paging, card
// body shape, button state, and the owner gate on both doors.
// Run with: node test/quiet-roster-tests.js
// Stubs only: no Discord, no network (the card fetch falls back when
// no stub service answers), no writes to the real data/ (the suite
// runner sandboxes the tree).
const assert = require('node:assert');
const { Collection } = require('discord.js');
const config = require('../src/config');
const qr = require('../src/staff/quiet-roster');
const activity = require('../src/cards/activity');
const T = activity._test;

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

const FRIEND_ROLE = config.roles.friend;
const OWNER_ROLE = config.roles.owner;
const person = (id, name, extra = {}) => ({
  id, name, bot: false, roles: [], ...extra,
});

// ---- resolveSection: standing comes from the record ------------------
test('resolveSection: a member record lands in Members', () => {
  const m = { U1: { standing: 'member', at: 1, via: 'approval' } };
  assert.strictEqual(qr.resolveSection(person('U1', 'A'), m, FRIEND_ROLE), 'members');
});
test('resolveSection: a guest record lands in Guests', () => {
  const m = { U1: { standing: 'guest', at: 1, via: 'approval' } };
  assert.strictEqual(qr.resolveSection(person('U1', 'A'), m, FRIEND_ROLE), 'guests');
});
test('resolveSection: no record + Friend role lands in Friends (the system rule)', () => {
  assert.strictEqual(qr.resolveSection(person('U1', 'A', { roles: [FRIEND_ROLE] }), {}, FRIEND_ROLE), 'friends');
});
test('resolveSection: a record beats the Friend role (record wins)', () => {
  const m = { U1: { standing: 'member', at: 1, via: 'panel' } };
  assert.strictEqual(qr.resolveSection(person('U1', 'A', { roles: [FRIEND_ROLE] }), m, FRIEND_ROLE), 'members');
  const g = { U1: { standing: 'guest', at: 1, via: 'approval' } };
  assert.strictEqual(qr.resolveSection(person('U1', 'A', { roles: [FRIEND_ROLE] }), g, FRIEND_ROLE), 'guests');
});
test('resolveSection: a left record is excluded, even holding the Friend role', () => {
  const m = { U1: { standing: 'left', at: 1, via: 'cleanup' } };
  assert.strictEqual(qr.resolveSection(person('U1', 'A', { roles: [FRIEND_ROLE] }), m, FRIEND_ROLE), null);
});
test('resolveSection: no record and no Friend role is not on the roster', () => {
  assert.strictEqual(qr.resolveSection(person('U1', 'Newcomer'), {}, FRIEND_ROLE), null);
  assert.strictEqual(qr.resolveSection(person('U1', 'A', { roles: ['999'] }), {}, FRIEND_ROLE), null);
});
test('resolveSection: bots are never on the roster', () => {
  const m = { B1: { standing: 'member', at: 1, via: 'panel' } };
  assert.strictEqual(qr.resolveSection(person('B1', 'Bot', { bot: true }), m, FRIEND_ROLE), null);
  assert.strictEqual(qr.resolveSection(person('B1', 'Bot', { bot: true, roles: [FRIEND_ROLE] }), {}, FRIEND_ROLE), null);
});
test('resolveSection: an unrecognized standing with a record is excluded (record exists, Friend rule needs none)', () => {
  const m = { U1: { standing: 'banned', at: 1, via: 'panel' } };
  assert.strictEqual(qr.resolveSection(person('U1', 'A', { roles: [FRIEND_ROLE] }), m, FRIEND_ROLE), null);
});

// ---- buildRoster: grouping + zero-fill --------------------------------
test('buildRoster groups all three sections and zero-fills people the store never counted', () => {
  const people = [
    person('M1', 'Member One'),
    person('G1', 'Guest One'),
    person('F1', 'Friend One', { roles: [FRIEND_ROLE] }),
    person('X1', 'No Standing'),
    person('L1', 'Left Already'),
  ];
  const membership = {
    M1: { standing: 'member' }, G1: { standing: 'guest' }, L1: { standing: 'left' },
  };
  const stats = {
    users: {
      M1: { m: 50, v: 3600, lastActive: '2026-12-10', d28: { m: 40, v: 3600 }, d14: { m: 20, v: 1800 } },
    },
  };
  const r = qr.buildRoster({ people, membership, friendRoleId: FRIEND_ROLE, stats });
  assert.deepStrictEqual(r.members.map((e) => e.userId), ['M1']);
  assert.deepStrictEqual(r.guests.map((e) => e.userId), ['G1']);
  assert.deepStrictEqual(r.friends.map((e) => e.userId), ['F1']);
  assert.strictEqual(r.members[0].all.m, 50);
  assert.strictEqual(r.guests[0].all.m, 0, 'uncounted person zero-filled');
  assert.strictEqual(r.guests[0].lastActive, null);
  assert.strictEqual(r.friends[0].d14.v, 0);
});

// ---- rosterStats: last-active, coverage, windows -----------------------
const H = 3600 * 1000;
const D = 24 * H;
// A fixed "now": Dec 12, 2026, 12:00 UTC.
const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

test('rosterStats: last active is the latest day with a message OR voice', () => {
  T.reset(); T.ensureLoaded(NOW);
  const U = 'U100';
  T.recordMessage(U, 'C1', NOW - 3 * D); // messages 3 days ago
  T.accrueVoice(U, 'C2', NOW - 1 * D, 1800); // voice yesterday
  const s = T.rosterStats(NOW);
  assert.strictEqual(s.users[U].lastActive, dayOf(NOW - 1 * D));
  assert.strictEqual(s.users[U].m, 1);
  assert.strictEqual(s.users[U].v, 1800);
});
test('rosterStats: coverage floors are per-kind — messages reach back, voice starts at first voice', () => {
  T.reset(); T.ensureLoaded(NOW);
  T.recordMessage('U1', 'C1', NOW - 22 * D); // Nov 20: backfill-floor-shaped
  T.recordMessage('U1', 'C1', NOW - 2 * D);
  T.accrueVoice('U2', 'C2', NOW - 1 * D, 600); // first voice yesterday
  const s = T.rosterStats(NOW);
  assert.strictEqual(s.coverage.messagesSince, dayOf(NOW - 22 * D));
  assert.strictEqual(s.coverage.voiceSince, dayOf(NOW - 1 * D));
});
test('rosterStats: days folded into the rollup still count for last-active and coverage', () => {
  T.reset(); T.ensureLoaded(NOW);
  const U = 'U200';
  T.recordMessage(U, 'C1', NOW - 40 * D); // older than the 35d hourly window
  T.rollup(NOW);
  const s = T.rosterStats(NOW);
  assert.strictEqual(s.users[U].lastActive, dayOf(NOW - 40 * D));
  assert.strictEqual(s.coverage.messagesSince, dayOf(NOW - 40 * D));
  assert.strictEqual(s.users[U].m, 1, 'all-time total survives the rollup');
});
test('rosterStats: windows — 20-day-old activity is in All-time and 28d but not 14d', () => {
  T.reset(); T.ensureLoaded(NOW);
  const U = 'U300';
  T.recordMessage(U, 'C1', NOW - 20 * D);
  T.recordMessage(U, 'C1', NOW - 2 * D);
  T.accrueVoice(U, 'C2', NOW - 20 * D, 3600);
  const s = T.rosterStats(NOW);
  assert.strictEqual(s.users[U].m, 2);
  assert.strictEqual(s.users[U].d28.m, 2);
  assert.strictEqual(s.users[U].d14.m, 1);
  assert.strictEqual(s.users[U].d28.v, 3600);
  assert.strictEqual(s.users[U].d14.v, 0);
});
test('rosterStats: an empty store reports null coverage and no users', () => {
  T.wipe();
  const s = T.rosterStats(NOW);
  assert.strictEqual(s.coverage.messagesSince, null);
  assert.strictEqual(s.coverage.voiceSince, null);
  assert.deepStrictEqual(s.users, {});
});

// ---- sortEntries: quietest first ---------------------------------------
const entry = (name, lastActive, all, extra = {}) => ({
  userId: name, name, lastActive,
  all, d28: extra.d28 || all, d14: extra.d14 || all,
});
test('sortEntries: never-active first, then least-recently active', () => {
  const rows = [
    entry('Recent', '2026-12-11', { m: 5, v: 0 }),
    entry('Never', null, { m: 0, v: 0 }),
    entry('Stale', '2026-11-25', { m: 90, v: 0 }),
    entry('Mid', '2026-12-01', { m: 2, v: 0 }),
  ];
  assert.deepStrictEqual(qr.sortEntries(rows, 'all').map((e) => e.name),
    ['Never', 'Stale', 'Mid', 'Recent']);
});
test('sortEntries: same last-active day breaks on the window totals, then name', () => {
  const rows = [
    entry('Beta', '2026-12-01', { m: 9, v: 0 }),
    entry('Alpha', '2026-12-01', { m: 9, v: 0 }),
    entry('Quiet', '2026-12-01', { m: 1, v: 0 }),
  ];
  assert.deepStrictEqual(qr.sortEntries(rows, 'all').map((e) => e.name),
    ['Quiet', 'Alpha', 'Beta']);
});
test('sortEntries: the window flip re-sorts on that window', () => {
  const rows = [
    entry('OldLoud', '2026-12-10', { m: 500, v: 0 }, { d14: { m: 0, v: 0 } }),
    entry('NewQuiet', '2026-12-10', { m: 3, v: 0 }, { d14: { m: 2, v: 0 } }),
  ];
  // Same last-active day: all-time puts NewQuiet first (3 < 500);
  // the 14d window puts OldLoud first (0 < 2 in-window).
  assert.deepStrictEqual(qr.sortEntries(rows, 'all').map((e) => e.name), ['NewQuiet', 'OldLoud']);
  assert.deepStrictEqual(qr.sortEntries(rows, 'd14').map((e) => e.name), ['OldLoud', 'NewQuiet']);
});

// ---- paginate ------------------------------------------------------------
test('paginate: slices pages and clamps out-of-range pages', () => {
  const rows = Array.from({ length: 25 }, (_, i) => i + 1);
  assert.deepStrictEqual(qr.paginate(rows, 1).rows, rows.slice(0, 10));
  assert.strictEqual(qr.paginate(rows, 3).rows.length, 5);
  assert.strictEqual(qr.paginate(rows, 3).pages, 3);
  assert.strictEqual(qr.paginate(rows, 99).page, 3, 'too-high page clamps to the last');
  assert.strictEqual(qr.paginate(rows, 0).page, 1, 'page 0 clamps to the first');
  assert.strictEqual(qr.paginate([], 5).pages, 1, 'an empty section still has one page');
});

// ---- buildCardBody ---------------------------------------------------------
test('buildCardBody: labels, coverage, zero and never flags', () => {
  const roster = {
    friends: [entry('Zero Friend', null, { m: 0, v: 0 }), entry('Active Friend', '2026-12-11', { m: 7, v: 3660 })],
    guests: [],
    members: [],
  };
  const body = qr.buildCardBody({
    guildName: 'Oath Forsaken', section: 'friends', window: 'all', page: 1,
    roster, coverage: { messagesSince: '2026-11-20', voiceSince: '2026-12-11' },
  });
  assert.strictEqual(body.view, 'quiet-roster');
  assert.strictEqual(body.sectionLabel, 'Friends of the Clan');
  assert.strictEqual(body.windowLabel, 'All-time');
  assert.strictEqual(body.messagesSince, 'November 20, 2026');
  assert.strictEqual(body.voiceSince, 'December 11, 2026');
  assert.strictEqual(body.total, 2);
  assert.strictEqual(body.rows[0].name, 'Zero Friend', 'quietest first on the card');
  assert.strictEqual(body.rows[0].zero, true);
  assert.strictEqual(body.rows[0].never, true);
  assert.strictEqual(body.rows[0].lastActive, null);
  assert.strictEqual(body.rows[1].lastActive, 'December 11, 2026');
  assert.strictEqual(body.rows[1].voiceSeconds, 3660);
});
test('buildCardBody: a window flip reads that window’s numbers', () => {
  const roster = {
    friends: [], guests: [],
    members: [entry('M', '2026-12-10', { m: 100, v: 7200 }, { d14: { m: 4, v: 0 } })],
  };
  const body = qr.buildCardBody({
    guildName: 'G', section: 'members', window: 'd14', page: 1,
    roster, coverage: { messagesSince: null, voiceSince: null },
  });
  assert.strictEqual(body.rows[0].messages, 4);
  assert.strictEqual(body.rows[0].voiceSeconds, 0);
  assert.strictEqual(body.rows[0].zero, false, 'not zero: 4 messages in window');
  assert.strictEqual(body.messagesSince, null, 'no coverage claim when the store has none');
});

// ---- Gone Quiet: the cross-section view -------------------------------------
const gqEntry = (name, section, lastActive, all, extra = {}) => ({
  userId: name, name, section, lastActive,
  all, d28: extra.d28 || all, d14: extra.d14 || all,
});
test('goneQuietEntries: All-time is exactly the never-active, across all sections', () => {
  const roster = {
    friends: [gqEntry('Never Friend', 'friends', null, { m: 0, v: 0, c: 0 })],
    guests: [gqEntry('Never Guest', 'guests', null, { m: 0, v: 0, c: 0 })],
    members: [
      gqEntry('Active Once', 'members', '2026-11-21', { m: 40, v: 0, c: 0 }),
      gqEntry('Never Member', 'members', null, { m: 0, v: 0, c: 0 }),
    ],
  };
  assert.deepStrictEqual(qr.goneQuietEntries(roster, 'all').map((e) => e.name),
    ['Never Friend', 'Never Guest', 'Never Member'],
    'only the never-active, from every section; name order breaks the never tie');
});
test('goneQuietEntries: a window admits anyone silent in it on ALL three signals', () => {
  const roster = {
    friends: [], guests: [],
    members: [
      // Loud all-time, silent for 20 days: gone quiet on d14, not on d28.
      gqEntry('Stale Loud', 'members', '2026-11-22', { m: 300, v: 7200, c: 12 },
        { d28: { m: 9, v: 0, c: 1 }, d14: { m: 0, v: 0, c: 0 } }),
      // One CC line inside 14d is enough to stay off the list.
      gqEntry('Cc Only Recent', 'members', '2026-12-11', { m: 0, v: 0, c: 5 },
        { d28: { m: 0, v: 0, c: 5 }, d14: { m: 0, v: 0, c: 2 } }),
      // Voice alone inside the window also keeps a person off.
      gqEntry('Voice Recent', 'members', '2026-12-10', { m: 0, v: 3600, c: 0 },
        { d28: { m: 0, v: 3600, c: 0 }, d14: { m: 0, v: 1800, c: 0 } }),
      gqEntry('Never', 'members', null, { m: 0, v: 0, c: 0 }),
    ],
  };
  assert.deepStrictEqual(qr.goneQuietEntries(roster, 'd14').map((e) => e.name),
    ['Never', 'Stale Loud'], 'never first, then longest quiet');
  assert.deepStrictEqual(qr.goneQuietEntries(roster, 'd28').map((e) => e.name),
    ['Never'], 'the 28d window still hears Stale Loud');
});
test('buildCardBody: Gone Quiet rows name the standing; sections rows carry none', () => {
  const roster = {
    friends: [gqEntry('Never Friend', 'friends', null, { m: 0, v: 0, c: 0 })],
    guests: [],
    members: [gqEntry('Stale Member', 'members', '2026-11-22', { m: 12, v: 0, c: 0 },
      { d14: { m: 0, v: 0, c: 0 } })],
  };
  const body = qr.buildCardBody({
    guildName: 'G', section: 'gonequiet', window: 'd14', page: 1,
    roster, coverage: { messagesSince: '2026-11-20', voiceSince: '2026-12-11', ccSince: '2026-11-16' },
  });
  assert.strictEqual(body.sectionLabel, 'Gone Quiet');
  assert.strictEqual(body.total, 2);
  assert.strictEqual(body.rows[0].name, 'Never Friend');
  assert.strictEqual(body.rows[0].standing, 'Friends of the Clan');
  assert.strictEqual(body.rows[0].never, true);
  assert.strictEqual(body.rows[1].standing, 'Members');
  assert.strictEqual(body.rows[1].lastActive, 'November 22, 2026');
  assert.strictEqual(body.emptyText, 'No one is gone quiet in this window.');
  const sec = qr.buildCardBody({
    guildName: 'G', section: 'members', window: 'all', page: 1,
    roster, coverage: {},
  });
  assert.strictEqual(sec.rows[0].standing, null, 'section rows are headed by their section instead');
  assert.strictEqual(sec.emptyText, null);
});
test('buildCardBody: an empty Gone Quiet view still renders one page with its empty text', () => {
  const roster = {
    friends: [], guests: [],
    members: [gqEntry('Active', 'members', '2026-12-12', { m: 3, v: 0, c: 0 })],
  };
  const body = qr.buildCardBody({
    guildName: 'G', section: 'gonequiet', window: 'all', page: 1, roster, coverage: {},
  });
  assert.strictEqual(body.total, 0);
  assert.deepStrictEqual(body.rows, []);
  const emb = qr.quietFallbackEmbed(body).toJSON();
  assert.ok(emb.description.includes('No one is gone quiet in this window.'));
  assert.ok(emb.description.includes('longest quiet first'));
});
test('quietFallbackEmbed: Gone Quiet rows show the standing beside the name', () => {
  const roster = {
    friends: [gqEntry('Never Friend', 'friends', null, { m: 0, v: 0, c: 0 })],
    guests: [], members: [],
  };
  const body = qr.buildCardBody({
    guildName: 'G', section: 'gonequiet', window: 'all', page: 1, roster, coverage: {},
  });
  const emb = qr.quietFallbackEmbed(body).toJSON();
  assert.ok(emb.description.includes('Never Friend (Friends of the Clan)'));
  assert.ok(emb.description.includes('last active never'));
});
test('buildRoster: entries carry their section for the Gone Quiet standing label', () => {
  const people = [
    person('M1', 'Member One'), person('F1', 'Friend One', { roles: [FRIEND_ROLE] }),
  ];
  const membership = { M1: { standing: 'member' } };
  const r = qr.buildRoster({ people, membership, friendRoleId: FRIEND_ROLE, stats: { users: {} } });
  assert.strictEqual(r.members[0].section, 'members');
  assert.strictEqual(r.friends[0].section, 'friends');
});

// ---- buttons + state -------------------------------------------------------
test('buttonsFor: section row marks the current section; paging disables at the edges', () => {
  const rows = qr.buttonsFor({ section: 'guests', window: 'all', page: 1, pages: 1 }).map((r) => r.toJSON());
  const sec = rows[0].components;
  assert.deepStrictEqual(sec.map((c) => c.label), ['Friends of the Clan', 'Guests', 'Members', 'Gone Quiet']);
  assert.strictEqual(sec[1].style, 1, 'current section is Primary');
  assert.strictEqual(sec[0].style, 2);
  assert.strictEqual(sec[3].custom_id, 'quiet:s:gonequiet:all:1', 'the Gone Quiet view rides the same switch');
  const nav = rows[1].components;
  assert.strictEqual(nav[0].label, 'All-time');
  assert.strictEqual(nav[1].disabled, true, 'no Prev on page 1');
  assert.strictEqual(nav[2].disabled, true, 'no Next on the only page');
  // House shape (Dec 24, 2026): plain Prev/Next labels, arrows as
  // button emoji, the same as every other paged staff card.
  assert.strictEqual(nav[1].label, 'Prev');
  assert.strictEqual(nav[1].emoji.name, '◀️');
  assert.strictEqual(nav[2].label, 'Next');
  assert.strictEqual(nav[2].emoji.name, '▶️');
});
test('parseButtonState: section switch resets the page; window cycles all → d28 → d14 → all', () => {
  assert.deepStrictEqual(qr.parseButtonState('quiet:s:members:d14:3'.split(':')),
    { section: 'members', window: 'd14', page: 1 });
  assert.deepStrictEqual(qr.parseButtonState('quiet:w:friends:all:2'.split(':')),
    { section: 'friends', window: 'd28', page: 2 });
  assert.deepStrictEqual(qr.parseButtonState('quiet:w:friends:d28:2'.split(':')),
    { section: 'friends', window: 'd14', page: 2 });
  assert.deepStrictEqual(qr.parseButtonState('quiet:w:friends:d14:2'.split(':')),
    { section: 'friends', window: 'all', page: 2 });
  assert.deepStrictEqual(qr.parseButtonState('quiet:n:guests:all:1'.split(':')),
    { section: 'guests', window: 'all', page: 2 });
  assert.deepStrictEqual(qr.parseButtonState('quiet:p:guests:all:1'.split(':')),
    { section: 'guests', window: 'all', page: 1 }, 'Prev never goes below page 1');
  assert.deepStrictEqual(qr.parseButtonState('quiet:s:gonequiet:d14:2'.split(':')),
    { section: 'gonequiet', window: 'd14', page: 1 }, 'switching to Gone Quiet keeps the window, resets the page');
  assert.deepStrictEqual(qr.parseButtonState('quiet:w:gonequiet:d14:1'.split(':')),
    { section: 'gonequiet', window: 'all', page: 1 }, 'the window flip cycles inside Gone Quiet too');
  assert.deepStrictEqual(qr.parseButtonState('quiet:s:bogus:all:1'.split(':')),
    { section: 'friends', window: 'all', page: 1 }, 'an unknown view falls back to Friends');
});

// ---- The doors are owner-only ------------------------------------------------
const memberOf = (roleIds) => ({ roles: { cache: new Collection(roleIds.map((r) => [r, { id: r }])) } });
const fakeGuildForIx = () => {
  const cache = new Collection();
  const ownerMember = {
    id: '100000000000000001', displayName: 'Owner',
    user: { bot: false }, roles: { cache: new Collection() },
  };
  cache.set(ownerMember.id, ownerMember);
  return {
    id: config.guildId, name: 'Oath Forsaken',
    members: { cache, fetch: async () => cache },
  };
};
const ixOf = (customId, roleIds, extra = {}) => {
  const log = { replies: [], defers: 0, defersUpdate: 0, edits: [], updates: [], sent: [], followUps: [], order: [] };
  return {
    log, customId,
    guildId: config.guildId,
    member: memberOf(roleIds),
    user: { id: 'U1', tag: 'tester' },
    client: {},
    guild: extra.guild || fakeGuildForIx(),
    channel: { send: async (p) => { log.sent.push(p); return { id: 'M1' }; } },
    reply: async (p) => { log.replies.push(p); },
    deferReply: async () => { log.defers++; },
    deferUpdate: async () => { log.defersUpdate++; log.order.push('deferUpdate'); },
    editReply: async (p) => { log.edits.push(p); },
    update: async (p) => { log.updates.push(p); },
    followUp: async (p) => { log.followUps.push(p); },
  };
};

test('card button: a non-owner press is refused Owner only. and nothing renders', async () => {
  const ix = ixOf('quiet:s:members:all:1', ['1558578613404696596']); // Inquisitor, not owner
  await qr.handleQuietRosterButton(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
  assert.strictEqual(ix.log.updates.length, 0);
});
test('card button: an owner press re-renders the card in place', async () => {
  const ix = ixOf('quiet:s:members:all:1', [OWNER_ROLE]);
  await qr.handleQuietRosterButton(ix);
  assert.strictEqual(ix.log.defersUpdate, 1, 'the tap is acknowledged before any work');
  assert.strictEqual(ix.log.updates.length, 0, 'the deferred reply is edited, never update()');
  assert.strictEqual(ix.log.edits.length, 1);
  const payload = ix.log.edits[0];
  assert.strictEqual(payload.flags, 32768, 'the re-render carries the new-style flag');
  assert.strictEqual(payload.components.length, 1, 'one container rides the card');
  const parts = payload.components[0].toJSON().components;
  assert.strictEqual(parts.filter((p) => p.type === 1).length, 2, 'section row + nav row ride inside the container');
  assert.ok((payload.files && payload.files.length) || parts[0].type === 10,
    'a card image in the gallery slot, or the words as text when the card service is down');
});
// Regression (Dec 15, 2026): the live failure behind the owner's
// screenshot — the roster payload awaited a raw guild.members
// .fetch() (gateway opcode 8) and the button handler never deferred,
// so a rate-limited fetch blew the 3-second ack window and the tap
// showed "Something went wrong" even though the card posted. The
// ack must land FIRST, and a rate-limited member fetch must not
// break the render (the gateway member cache is the fallback).
test('card button: the ack lands before the member fetch, and a rate-limited fetch still renders', async () => {
  const cache = new Collection();
  const ownerMember = {
    id: '100000000000000001', displayName: 'Owner',
    user: { bot: false }, roles: { cache: new Collection() },
  };
  cache.set(ownerMember.id, ownerMember);
  const order = [];
  const guild = {
    // A guild id guild-cache has never served: its cache misses, so
    // the fetch below really runs (and really fails).
    id: '999999999999999999', name: 'Oath Forsaken',
    members: {
      cache,
      fetch: async () => {
        order.push('membersFetch');
        const err = new Error('Request with opcode 8 was rate limited. Retry after 22 seconds.');
        err.name = 'GatewayRateLimitError';
        throw err;
      },
    },
  };
  const ix = ixOf('quiet:s:members:all:1', [OWNER_ROLE], { guild });
  ix.deferUpdate = async () => { ix.log.defersUpdate++; order.push('deferUpdate'); };
  await qr.handleQuietRosterButton(ix);
  // Since Dec 30, 2026 the shared member fetch waits out the
  // rate-limit window this error carries (22 seconds, plus the
  // buffer) and retries ONCE at the guild-cache door before it
  // gives up - so the fetch is attempted twice here, and the
  // render still lands on the gateway-cache fallback after the
  // second failure. The ack still lands before any of it.
  assert.deepStrictEqual(order, ['deferUpdate', 'membersFetch', 'membersFetch'],
    'deferUpdate is recorded before the member fetch is even attempted, and the one rate-limit retry follows it');
  assert.strictEqual(ix.log.edits.length, 1, 'the card still renders from the member cache');
  assert.strictEqual(ix.log.followUps.length, 0, 'no failure was surfaced for a render that worked');
});
// The whole controller set rides the one handler (Dec 15,
// 2026: the Members view failed the same way as the entry tap), so
// every button kind gets the same end-to-end pass: ack first, then
// the re-rendered card edited in, showing the state the button asks
// for. The fake guild holds one recorded member (the owner has no
// record, so sections render empty) — what is pinned here is the
// ack flow and the state each button lands on, read back from the
// button rows riding the edited card.
test('card buttons: every controller kind acks first and lands on its state', async () => {
  const cases = [
    // [customId, expected section in the first section-row button state, expected window label]
    ['quiet:s:friends:all:1', 'friends', 'All-time'],
    ['quiet:s:guests:all:1', 'guests', 'All-time'],
    ['quiet:s:members:all:1', 'members', 'All-time'],
    ['quiet:s:gonequiet:all:1', 'gonequiet', 'All-time'],
    ['quiet:w:members:all:1', 'members', 'Last 28 Days'],
    ['quiet:w:members:d28:1', 'members', 'Last 14 Days'],
    ['quiet:w:members:d14:1', 'members', 'All-time'],
    ['quiet:p:members:all:1', 'members', 'All-time'],
    ['quiet:n:members:all:1', 'members', 'All-time'],
    ['quiet:r:members:all:1', 'members', 'All-time'],
  ];
  for (const [customId, section, windowLabel] of cases) {
    const ix = ixOf(customId, [OWNER_ROLE]);
    await qr.handleQuietRosterButton(ix);
    assert.strictEqual(ix.log.defersUpdate, 1, `${customId}: acked first`);
    assert.strictEqual(ix.log.updates.length, 0, `${customId}: no update()`);
    assert.strictEqual(ix.log.followUps.length, 0, `${customId}: no failure surfaced`);
    assert.strictEqual(ix.log.edits.length, 1, `${customId}: card edited in`);
    const rows = ix.log.edits[0].components[0].toJSON().components.filter((p) => p.type === 1);
    const secBtn = rows[0].components.find((c) => c.custom_id.includes(`:${section}:`));
    assert.ok(secBtn, `${customId}: section state ${section} rides the card`);
    assert.strictEqual(rows[1].components[0].label, windowLabel, `${customId}: window ${windowLabel}`);
  }
});
test('card button: a payload failure after the ack surfaces as a follow-up, never a throw', async () => {
  const ix = ixOf('quiet:s:members:all:1', [OWNER_ROLE]);
  ix.guild = null; // the payload build cannot run at all
  await qr.handleQuietRosterButton(ix);
  assert.strictEqual(ix.log.defersUpdate, 1, 'the tap was still acknowledged first');
  assert.strictEqual(ix.log.edits.length, 0);
  assert.strictEqual(ix.log.followUps.length, 1, 'the failure is a private follow-up, not an escaped error');
  assert.strictEqual(ix.log.followUps[0].ephemeral, true);
});
test('post door: a non-owner tap is refused and nothing posts', async () => {
  const ix = ixOf('octl:quiet', ['1558578613404696596']);
  await qr.postQuietRoster(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
  assert.strictEqual(ix.log.sent.length, 0);
  assert.strictEqual(ix.log.defers, 0);
});
test('post door: an owner tap posts the card into the thread', async () => {
  const ix = ixOf('octl:quiet', [OWNER_ROLE]);
  await qr.postQuietRoster(ix);
  assert.strictEqual(ix.log.sent.length, 1, 'one card message posted to the channel');
  assert.strictEqual(ix.log.edits[0], 'Quiet roster posted.');
});

// ---- The Owner Controls panel carries the button (the owner's go, Dec 12, 2026) ---
// The proofs were ruled on and the button shipped: the panel copy
// gains the Quiet roster line in the panel's style and the button
// rides the second row, routed to the wired handler.
test('the panel carries the Quiet roster line and the octl:quiet button', () => {
  const ownerControls = require('../src/staff/owner-controls');
  assert.ok(ownerControls.TEXT.lines.some((l) => l.startsWith('**Quiet Roster**')), 'panel line present');
  const ids = ownerControls.buildButtons()
    .flatMap((r) => r.toJSON().components.map((c) => c.custom_id));
  assert.ok(ids.includes('octl:quiet'), 'panel button present');
});
test('the wired handler branch routes an owner octl:quiet tap to the roster post', async () => {
  const ownerControls = require('../src/staff/owner-controls');
  const before = qr.postQuietRoster;
  let routed = 0;
  qr.postQuietRoster = async () => { routed++; };
  try {
    const ix = ixOf('octl:quiet', [OWNER_ROLE]);
    await ownerControls.handleOwnerControlsButton(ix);
    assert.strictEqual(routed, 1);
  } finally {
    qr.postQuietRoster = before;
  }
});

// ---- Clan chat: the relay parser --------------------------------------
test('parseCcRsn: the full relay shape gives the speaker', () => {
  assert.strictEqual(T.parseCcRsn('<:rank_owner:1540562272139616416> <:ironman:1555909692172148917> **InventedIron**: 118 kc bruh'), 'InventedIron');
  assert.strictEqual(T.parseCcRsn('<:rank_blood:1540564804962361366> <:group_ironman:1555909688711716904> **Ben Lad Iron**: On the solo'), 'Ben Lad Iron');
});
test('parseCcRsn: one emoji, no emoji, and animated emoji prefixes all parse', () => {
  assert.strictEqual(T.parseCcRsn('<:rank_necromancer:1540565033132490844> **le ranarr**: Gz'), 'le ranarr');
  assert.strictEqual(T.parseCcRsn('**Alkyne**: Lfg'), 'Alkyne');
  assert.strictEqual(T.parseCcRsn('<a:rank_x:123> **muuz**: hi'), 'muuz');
});
test('parseCcRsn: broadcasts in the same channel never parse', () => {
  assert.strictEqual(T.parseCcRsn('<:combat_achievement:1555909685142626414> <:ironman:1555909692172148917> Whuki has completed a medium combat task: Mad Angel Adept.'), null);
  assert.strictEqual(T.parseCcRsn('<:skill_hitpoints:1561702109353877544> <:ironman:1555909692172148917> Whuki has reached Hitpoints level 91.'), null);
  assert.strictEqual(T.parseCcRsn('<:collection_log:1555909684224073808> mambaa4 received a new collection log item: Rune defender (24/1738)'), null);
  // A bold name on a LATER line of a multi-line broadcast is not a chat line.
  assert.strictEqual(T.parseCcRsn('<:npc_royal_titans:1541633479291179129> Bax da boy has achieved a new personal best: 4:17.40\n<:rank_x:1> **Bax da boy**: gg'), null);
  assert.strictEqual(T.parseCcRsn(''), null);
  assert.strictEqual(T.parseCcRsn(null), null);
  assert.strictEqual(T.parseCcRsn('**not closed: hi'), null);
});

// ---- Clan chat: counting, windows, coverage -----------------------------
test('recordCcLine + rosterStats cc: totals, day windows, last-active, floor', () => {
  T.reset(); T.ensureLoaded(NOW);
  T.recordCcLine('InventedIron', NOW - 20 * D); // Nov 22: in d28, not d14
  T.recordCcLine('InventedIron', NOW - 1 * D); // Dec 11
  T.recordCcLine('InventedIron', NOW); // Dec 12
  T.recordCcLine('PT is Free', NOW - 2 * D); // an alt is its own RSN at this layer
  const s = T.rosterStats(NOW);
  const pt = s.cc.byRsn.inventediron;
  assert.strictEqual(pt.all, 3);
  assert.strictEqual(pt.d28, 3);
  assert.strictEqual(pt.d14, 2, 'the 20-day-old line is outside the 14-day window');
  assert.strictEqual(pt.lastActive, dayOf(NOW));
  assert.strictEqual(s.cc.byRsn['pt is free'].all, 1);
  assert.strictEqual(s.coverage.ccSince, dayOf(NOW - 20 * D), 'the floor is the first counted day');
});
test('recordCcLine: RSN keys fold case, underscores and spacing (normName)', () => {
  T.reset(); T.ensureLoaded(NOW);
  T.recordCcLine('Le_Ranarr', NOW);
  T.recordCcLine('le  ranarr', NOW);
  const s = T.rosterStats(NOW);
  assert.strictEqual(s.cc.byRsn['le ranarr'].all, 2);
});
test('rosterStats: an empty store reports a null CC floor and no RSNs', () => {
  T.wipe();
  const s = T.rosterStats(NOW);
  assert.strictEqual(s.coverage.ccSince, null);
  assert.deepStrictEqual(s.cc.byRsn, {});
});

// ---- Clan chat: the one-time backfill merge ------------------------------
test('mergeCcBackfill: imports only days before live CC counting started, exactly once', () => {
  T.wipe(); T.raw().cc.startedAt = NOW; // live CC counting starts today: start day 2026-12-12
  const imp = {
    generatedAt: '2026-12-12T17:00:00.000Z',
    days: {
      '2026-11-16': { inventediron: 5, mambaa4: 2 },
      '2026-12-11': { inventediron: 1 },
      '2026-12-12': { inventediron: 99 }, // the start day itself: live counting owns it
      '2026-12-13': { inventediron: 99 }, // the future: never imported
    },
  };
  const res = T.mergeCcBackfill(imp, NOW);
  assert.strictEqual(res.lines, 8);
  assert.strictEqual(res.days, 2);
  const s = T.rosterStats(NOW);
  assert.strictEqual(s.cc.byRsn.inventediron.all, 6);
  assert.strictEqual(s.coverage.ccSince, '2026-11-16');
  const again = T.mergeCcBackfill(imp, NOW);
  assert.deepStrictEqual(again, { days: 0, lines: 0 }, 'a second merge changes nothing');
  assert.strictEqual(T.rosterStats(NOW).cc.byRsn.inventediron.all, 6);
});

// ---- Clan chat: the live message gate -------------------------------------
const CLAN_CHAT = config.channels.clanChat;
const relayMsg = (content, extra = {}) => ({
  guild: { id: config.guildId },
  author: { id: T.DROPTRACKER_BOT_ID, bot: true },
  channelId: CLAN_CHAT,
  content,
  ...extra,
});
test('onMessage: a relayed chat line tallies under its RSN and is not a member message', () => {
  T.wipe();
  activity.onMessage(relayMsg('<:rank_owner:1> <:ironman:2> **InventedIron**: hello clan'));
  const s = T.rosterStats(Date.now());
  assert.strictEqual(s.cc.byRsn.inventediron.all, 1);
  assert.deepStrictEqual(s.users, {}, 'the relay post counts for no Discord user');
});
test('onMessage: broadcasts, other channels, and other bots never tally as CC', () => {
  T.wipe();
  activity.onMessage(relayMsg('<:collection_log:1> InventedIron received a new collection log item: Shark'));
  activity.onMessage(relayMsg('**InventedIron**: wrong channel', { channelId: '999999999999999999' }));
  activity.onMessage(relayMsg('**InventedIron**: wrong bot', { author: { id: '1558391167413129216', bot: true } }));
  const s = T.rosterStats(Date.now());
  assert.deepStrictEqual(s.cc.byRsn, {});
});

// ---- Clan chat: folding RSNs onto people -----------------------------------
test('ccByUserFromStats: every linked RSN folds onto its owner; unlinked RSNs drop', () => {
  const stats = {
    cc: {
      byRsn: {
        inventediron: { all: 10, d14: 4, d28: 8, lastActive: '2026-12-12' },
        'pt is free': { all: 3, d14: 3, d28: 3, lastActive: '2026-12-10' },
        'in-game guest': { all: 7, d14: 7, d28: 7, lastActive: '2026-12-12' },
      },
    },
  };
  const links = { U1: { rsns: ['InventedIron', 'PT is Free'] }, U2: { rsns: ['Someone Else'] } };
  const out = qr.ccByUserFromStats(stats, links);
  assert.deepStrictEqual(out.U1, { all: 13, d14: 7, d28: 11, lastActive: '2026-12-12' });
  assert.strictEqual(out.U2, undefined, 'a person with no CC lines gets no entry');
  assert.strictEqual(Object.keys(out).length, 1, 'the unlinked guest RSN folds onto nobody');
});
test('buildRoster: CC lines rescue a Discord-silent person from never-active', () => {
  const people = [person('M1', 'Cc Only'), person('M2', 'Truly Quiet')];
  const membership = { M1: { standing: 'member' }, M2: { standing: 'member' } };
  const stats = { users: {} };
  const ccByUser = { M1: { all: 9, d14: 2, d28: 5, lastActive: '2026-12-09' } };
  const r = qr.buildRoster({ people, membership, friendRoleId: FRIEND_ROLE, stats, ccByUser });
  const m1 = r.members.find((e) => e.userId === 'M1');
  assert.strictEqual(m1.all.c, 9);
  assert.strictEqual(m1.d14.c, 2);
  assert.strictEqual(m1.lastActive, '2026-12-09', 'last-active is the CC day when Discord is silent');
  const sorted = qr.sortEntries(r.members, 'all');
  assert.strictEqual(sorted[0].userId, 'M2', 'the truly quiet person still sorts first');
});
test('buildRoster: last-active is the newest of message, voice and CC days', () => {
  const people = [person('M1', 'Mixed')];
  const membership = { M1: { standing: 'member' } };
  const stats = { users: { M1: { m: 3, v: 0, lastActive: '2026-12-01', d28: { m: 3, v: 0 }, d14: { m: 0, v: 0 } } } };
  const ccByUser = { M1: { all: 1, d14: 1, d28: 1, lastActive: '2026-12-11' } };
  const r = qr.buildRoster({ people, membership, friendRoleId: FRIEND_ROLE, stats, ccByUser });
  assert.strictEqual(r.members[0].lastActive, '2026-12-11');
});
test('sortEntries: CC breaks a tie after messages, before voice', () => {
  const rows = [
    entry('ChattyCc', '2026-12-01', { m: 2, v: 0, c: 9 }),
    entry('QuietCc', '2026-12-01', { m: 2, v: 0, c: 1 }),
  ];
  assert.deepStrictEqual(qr.sortEntries(rows, 'all').map((e) => e.name), ['QuietCc', 'ChattyCc']);
});
test('buildCardBody: rows carry CC, ccSince formats, and CC alone defeats the zero flag', () => {
  const roster = {
    friends: [], guests: [],
    members: [entry('Cc Only', '2026-12-09', { m: 0, v: 0, c: 9 })],
  };
  const body = qr.buildCardBody({
    guildName: 'G', section: 'members', window: 'all', page: 1,
    roster, coverage: { messagesSince: '2026-11-20', voiceSince: '2026-12-11', ccSince: '2026-11-16' },
  });
  assert.strictEqual(body.rows[0].cc, 9);
  assert.strictEqual(body.rows[0].zero, false);
  assert.strictEqual(body.rows[0].never, false);
  assert.strictEqual(body.ccSince, 'November 16, 2026');
});

(async () => {
  for (const t of queue) await t();
  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
