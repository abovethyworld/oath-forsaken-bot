// Tests for the quiet roster (src/quiet-roster.js + the rosterStats
// aggregation in src/activity.js): standing read from the membership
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
const qr = require('../src/quiet-roster');
const activity = require('../src/activity');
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
  T.reset(); T.ensureLoaded(NOW);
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

// ---- buttons + state -------------------------------------------------------
test('buttonsFor: section row marks the current section; paging disables at the edges', () => {
  const rows = qr.buttonsFor({ section: 'guests', window: 'all', page: 1, pages: 1 }).map((r) => r.toJSON());
  const sec = rows[0].components;
  assert.deepStrictEqual(sec.map((c) => c.label), ['Friends of the Clan', 'Guests', 'Members']);
  assert.strictEqual(sec[1].style, 1, 'current section is Primary');
  assert.strictEqual(sec[0].style, 2);
  const nav = rows[1].components;
  assert.strictEqual(nav[0].label, 'All-time');
  assert.strictEqual(nav[1].disabled, true, 'no Prev on page 1');
  assert.strictEqual(nav[2].disabled, true, 'no Next on the only page');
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
});

// ---- The doors are owner-only ------------------------------------------------
const memberOf = (roleIds) => ({ roles: { cache: new Collection(roleIds.map((r) => [r, { id: r }])) } });
const fakeGuildForIx = () => {
  const cache = new Collection();
  const owner = {
    id: '385447896822054913', displayName: 'the owner',
    user: { bot: false }, roles: { cache: new Collection() },
  };
  cache.set(owner.id, owner);
  return {
    id: config.guildId, name: 'Oath Forsaken',
    members: { cache, fetch: async () => cache },
  };
};
const ixOf = (customId, roleIds, extra = {}) => {
  const log = { replies: [], defers: 0, edits: [], updates: [], sent: [] };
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
    editReply: async (p) => { log.edits.push(p); },
    update: async (p) => { log.updates.push(p); },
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
  assert.strictEqual(ix.log.updates.length, 1);
  const payload = ix.log.updates[0];
  assert.strictEqual(payload.components.length, 2, 'section row + nav row ride the card');
  assert.ok((payload.files && payload.files.length) || (payload.embeds && payload.embeds.length),
    'a card image or the fallback embed is attached');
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

// ---- The Owner Controls panel does NOT carry the button yet -------------------
// the owner sees a rendered proof first (Dec 12, 2026): the handler is
// wired in owner-controls.js, but the panel copy and buttons stay
// exactly as they were until he rules on the proof.
test('the panel button is withheld pending the proof: no quiet line, no octl:quiet button', () => {
  const ownerControls = require('../src/owner-controls');
  assert.ok(!ownerControls.TEXT.lines.some((l) => /quiet/i.test(l)), 'no panel line yet');
  const ids = ownerControls.buildButtons()
    .flatMap((r) => r.toJSON().components.map((c) => c.custom_id));
  assert.ok(!ids.includes('octl:quiet'), 'no panel button yet');
});
test('the wired handler branch routes an owner octl:quiet tap to the roster post', async () => {
  const ownerControls = require('../src/owner-controls');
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

(async () => {
  for (const t of queue) await t();
  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
