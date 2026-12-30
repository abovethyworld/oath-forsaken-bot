// Tests for the reminder panel (src/reminders/reminder-panel.js) and modmail
// (src/conversations/modmail.js). Run with: node test/reminder-modmail-tests.js
// Pure logic only. No Discord connection needed.

const assert = require('node:assert');
process.env.REMINDERS_PING_USER_ID = '100000000000000001'; // synthetic fixture ids (real ids live in env, Dec 23, 2026)
process.env.REMINDERS_EXCLUDE_USER_IDS = '100000000000000002';
process.env.MODMAIL_OWNER_USER_ID = '100000000000000001';
process.env.MODMAIL_THREAD_ADD_EXCLUDED_USER_IDS = '100000000000000003,100000000000000004';
const config = require('../src/config');
const {
  stageFor,
  computeRows,
  newStagePings,
  prunePinged,
  recordContact,
  contactedStage,
  pruneContacted,
  visibleRows,
  canMarkContact,
  contactButtonId,
  modmailButtonId,
  modmailButtonLabel,
  buildContactRows,
  buildModmailRows,
  trackedPeople,
  PER_PAGE,
  panelPage,
  buildPanelRows,
  NOT_APPLIED_STAGES,
  GUEST_STAGES,
  GONE_QUIET_MARKS,
  goneQuietMark,
  computeGoneQuiet,
  newGoneQuietPings,
  goneQuietSentFromRows,
  buildGoneQuietPingMessage,
  fmtDayLong,
} = require('../src/reminders/reminder-panel');
const {
  shouldRelayThreadMessage,
  relayText,
  threadNameFor,
  conversationForThread,
  modmailLogChannelId,
  modmailHistory,
  buildTranscript,
  buildOpenedDmEmbed,
  buildClosingLogEmbed,
  buildStaffDmEmbed,
  buildStaffThreadEmbed,
  buildUserRelayEmbed,
  buildHeaderEmbed,
  replaceWithStaffEmbed,
  panelPayload,
  TEXT,
  STAFF_COLOR,
  USER_COLOR,
} = require('../src/conversations/modmail');
const { buildEmbed, buildGoneQuietEmbed, buildPingMessage, PANEL_COLOR, whoOf, displayNameOf, pingTarget, remindersViewOf, goneQuietViewOf, buttonNameOf, GONE_QUIET_TITLE } = require('../src/reminders/reminder-panel');

const DAY = 24 * 3600 * 1000;
const NOW = 1766000000000;
const MARKER = config.roles.notInClanYetId;
const OWNER = config.modmail.ownerUserId;
const ALT = config.reminders.excludeUserIds[0];

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ---- stageFor -----------------------------------------------------------
check('stageFor picks the highest crossed stage', () => {
  assert.strictEqual(stageFor(NOW - 12 * 3600 * 1000, NOT_APPLIED_STAGES, NOW), 0);
  // The joiner ladder is one stage (Dec 30, 2026, the rules fix):
  // nothing at day 1 or day 3 any more - the day 5 reach-out,
  // before the day 7 kick point, is the only stage there is, and
  // a joiner long past it still sits on that one stage.
  assert.strictEqual(stageFor(NOW - 1 * DAY, NOT_APPLIED_STAGES, NOW), 0);
  assert.strictEqual(stageFor(NOW - 4 * DAY, NOT_APPLIED_STAGES, NOW), 0);
  assert.strictEqual(stageFor(NOW - 5 * DAY, NOT_APPLIED_STAGES, NOW), 5);
  assert.strictEqual(stageFor(NOW - 30 * DAY, NOT_APPLIED_STAGES, NOW), 5);
  // The guest cadence (Dec 30, 2026): one check-in at day 14, the
  // reach-out at day 30 - nothing at day 3 or 7 any more.
  assert.strictEqual(stageFor(NOW - 7 * DAY, GUEST_STAGES, NOW), 0);
  assert.strictEqual(stageFor(NOW - 13 * DAY, GUEST_STAGES, NOW), 0);
  assert.strictEqual(stageFor(NOW - 14 * DAY, GUEST_STAGES, NOW), 14);
  assert.strictEqual(stageFor(NOW - 29 * DAY, GUEST_STAGES, NOW), 14);
  assert.strictEqual(stageFor(NOW - 30 * DAY, GUEST_STAGES, NOW), 30);
  assert.strictEqual(stageFor(null, GUEST_STAGES, NOW), 0);
});

// ---- computeRows ----------------------------------------------------------
const member = (id, roleIds, extra = {}) => ({
  id, bot: false, roleIds: new Set(roleIds), joinedAtMs: NOW - 2 * DAY, ...extra,
});

check('computeRows: marker holder with no record is not-applied', () => {
  const rows = computeRows({
    members: [member('u1', [MARKER])],
    membership: {},
    joinDateFor: () => NOW - 6 * DAY,
    now: NOW,
  });
  assert.strictEqual(rows.notApplied.length, 1);
  assert.strictEqual(rows.notApplied[0].userId, 'u1');
  // First-ever join date wins over joinedAt: the join date (day 6)
  // has crossed the day 5 reach-out, the member's joinedAt (day 2)
  // has crossed nothing.
  assert.strictEqual(rows.notApplied[0].stage, 5);
  assert.strictEqual(rows.guests.length, 0);
});

check('computeRows: any standing record clears the not-applied row', () => {
  const rows = computeRows({
    members: [member('u1', [MARKER])],
    membership: { u1: { standing: 'member', at: NOW - DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.strictEqual(rows.notApplied.length, 0);
  assert.strictEqual(rows.guests.length, 0);
});

check('computeRows: guest record rows up with the approval-age stage', () => {
  const rows = computeRows({
    members: [member('g1', [])],
    membership: { g1: { standing: 'guest', at: NOW - 8 * DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.strictEqual(rows.guests.length, 1);
  // Day 8 is before the one check-in now: no stage until day 14.
  assert.strictEqual(rows.guests[0].stage, 0);
  const later = computeRows({
    members: [member('g1', [])],
    membership: { g1: { standing: 'guest', at: NOW - 20 * DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.strictEqual(later.guests[0].stage, 14);
  const reach = computeRows({
    members: [member('g1', [])],
    membership: { g1: { standing: 'guest', at: NOW - 35 * DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.strictEqual(reach.guests[0].stage, 30);
});

check('computeRows: bots, the owner and the excluded alt never appear', () => {
  const rows = computeRows({
    members: [
      member('b1', [MARKER], { bot: true }),
      member(OWNER, [MARKER]),
      member(ALT, [MARKER]),
      member(ALT, [], {}),
    ],
    membership: { [ALT]: { standing: 'guest', at: NOW - 20 * DAY } },
    joinDateFor: () => NOW - 20 * DAY,
    now: NOW,
  });
  assert.strictEqual(rows.notApplied.length, 0);
  assert.strictEqual(rows.guests.length, 0);
});

check('computeRows: rows capture the display name and RSN snapshot', () => {
  const rows = computeRows({
    members: [
      member('u1', [MARKER], { displayName: 'NoBody' }),
      member('g1', [], { displayName: 'Gamma' }),
    ],
    membership: { g1: { standing: 'guest', at: NOW - 8 * DAY } },
    joinDateFor: () => null,
    rsnFor: (id) => ({ g1: 'Bud Curzon' }[id] || null),
    now: NOW,
  });
  assert.strictEqual(rows.notApplied[0].name, 'NoBody');
  assert.strictEqual(rows.notApplied[0].rsn, null);
  assert.strictEqual(rows.guests[0].name, 'Gamma');
  assert.strictEqual(rows.guests[0].rsn, 'Bud Curzon');
});

check('whoOf: name-first, RSN bracket, and the fallback chain never leaves a bare mention', () => {
  assert.strictEqual(whoOf({ userId: '1', name: 'Gamma', rsn: 'Bud Curzon' }), '**Gamma** <@1> [Bud Curzon]');
  assert.strictEqual(whoOf({ userId: '2', name: 'NoBody', rsn: null }), '**NoBody** <@2>');
  assert.strictEqual(whoOf({ userId: '3', name: null, rsn: 'haaqo' }), '**haaqo** <@3>');
  assert.strictEqual(whoOf({ userId: '4', name: null, rsn: null }), '**4**');
  assert.strictEqual(whoOf({ userId: '5' }), '**5**');
});

check('displayNameOf strips markdown so a nickname cannot corrupt the panel', () => {
  assert.strictEqual(displayNameOf({ displayName: 'Ga**mma' }), 'Gamma');
  assert.strictEqual(displayNameOf({ user: { username: 'wheat_deity' } }), 'wheat_deity');
  assert.strictEqual(displayNameOf(null), null);
  assert.strictEqual(displayNameOf({}), null);
});

check('reminder panel embed: a row with no recorded name renders the ID as text, never a bare mention', () => {
  const e = buildEmbed({
    notApplied: [{ userId: '264600770576384000', stage: 5, since: NOW - 5 * DAY }],
    guests: [],
  }).toJSON();
  assert.ok(e.description.includes('**1.** **264600770576384000** — Not Applied, Day 5 Reach-Out'));
  assert.ok(!e.description.includes('<@264600770576384000>'));
});

check('computeRows: a guest who left the server has no row', () => {
  const rows = computeRows({
    members: [],
    membership: { g1: { standing: 'guest', at: NOW - 20 * DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.strictEqual(rows.guests.length, 0);
});

// ---- stage ping dedup -------------------------------------------------------
check('newStagePings fires once per person, for the highest crossed stage, then never again', () => {
  const rows = { notApplied: [{ userId: 'u1', stage: 5 }], guests: [{ userId: 'g1', stage: 14 }] };
  const first = newStagePings(rows, {});
  assert.deepStrictEqual(first.map((p) => `${p.key}:${p.stage}`), ['na:u1:5', 'guest:g1:14']);
  const pinged = { 'na:u1': [5], 'guest:g1': [14] };
  assert.strictEqual(newStagePings(rows, pinged).length, 0);
  // A later stage still pings after the earlier one was sent -
  // the guest ladder carries the case now (the joiner's one
  // stage is already sent above).
  const later = newStagePings({ notApplied: [], guests: [{ userId: 'g1', stage: 30 }] }, pinged);
  assert.deepStrictEqual(later.map((p) => p.stage), [30]);
});

check('prunePinged drops people no longer tracked', () => {
  // The tracked person's sent stage is the standing day 5 (the
  // Dec 30, 2026 ladder): a cut stage in the memory reconciles
  // out in prunePinged, covered in reminder-ping-reconcile-tests.
  const rows = { notApplied: [{ userId: 'u1', stage: 5 }], guests: [] };
  const out = prunePinged(rows, { 'na:u1': [5], 'na:gone': [1, 3], 'guest:gone': [3] });
  assert.deepStrictEqual(out, { 'na:u1': [5] });
});

// ---- modmail ------------------------------------------------------------------
check('shouldRelayThreadMessage: staff only, notes and bots never relay', () => {
  assert.strictEqual(shouldRelayThreadMessage({ staff: true, isBot: false, content: 'hello' }), true);
  assert.strictEqual(shouldRelayThreadMessage({ staff: false, isBot: false, content: 'hello' }), false);
  assert.strictEqual(shouldRelayThreadMessage({ staff: true, isBot: true, content: 'hello' }), false);
  assert.strictEqual(shouldRelayThreadMessage({ staff: true, isBot: false, content: '// internal note' }), false);
  assert.strictEqual(shouldRelayThreadMessage({ staff: true, isBot: false, content: '  // note' }), false);
});

check('relayText is anonymous: the payload is the typed text only, no author identity', () => {
  // relayText takes no author argument at all, so a staff name or
  // avatar can never leak into the DM a user receives.
  assert.strictEqual(relayText.length, 2); // (content, attachments) - no author parameter
  assert.strictEqual(relayText('hello there', []), 'hello there');
});

check('relayText keeps the staff text word for word and appends attachment URLs', () => {
  assert.strictEqual(relayText('typed by hand', []), 'typed by hand');
  assert.strictEqual(relayText('see this', [{ url: 'https://example.com/a.png' }]), 'see this\nhttps://example.com/a.png');
  assert.strictEqual(relayText('', [{ url: 'https://example.com/a.png' }]), 'https://example.com/a.png');
});

check('threadNameFor is thread-safe and capped', () => {
  assert.strictEqual(threadNameFor('some user!'), 'Modmail - some user');
  assert.ok(threadNameFor('x'.repeat(300)).length <= 100);
});

check('conversationForThread finds the owner of a thread', () => {
  const state = { conversations: { u1: { threadId: 't1' }, u2: { threadId: 't2' } } };
  assert.strictEqual(conversationForThread(state, 't2').userId, 'u2');
  assert.strictEqual(conversationForThread(state, 'nope'), null);
});

// ---- presentation rework (Dec 10, 2026) --------------------------------------
check('staff DM embed: red, server author, typed words only, no staff identity, no author icon, no name in the footer', () => {
  const e = buildStaffDmEmbed({ guildName: 'Oath Forsaken', text: 'hello there' }).toJSON();
  assert.strictEqual(e.color, STAFF_COLOR);
  assert.strictEqual(e.author.name, 'Oath Forsaken Staff');
  assert.strictEqual(e.author.icon_url, undefined);
  assert.strictEqual(e.description, 'hello there');
  assert.strictEqual(e.footer, undefined);
  assert.ok(e.timestamp);
  assert.ok(!JSON.stringify(e).includes('Staff Person'));
});

check('staff thread embed keeps the staff author on the staff side', () => {
  const e = buildStaffThreadEmbed({ staffName: 'Louie', staffAvatar: 'https://x/l.png', text: 'hi' }).toJSON();
  assert.strictEqual(e.color, STAFF_COLOR);
  assert.strictEqual(e.author.name, 'Louie');
});

check('user relay embed: gold, user author/avatar, opposite colour to staff', () => {
  const e = buildUserRelayEmbed({ user: { id: '42', username: 'someone', avatarUrl: 'https://x/a.png' }, text: 'hi staff' }).toJSON();
  assert.strictEqual(e.color, USER_COLOR);
  assert.notStrictEqual(USER_COLOR, STAFF_COLOR);
  assert.strictEqual(e.author.name, 'someone');
  assert.strictEqual(e.author.icon_url, 'https://x/a.png');
  assert.strictEqual(e.footer.text, 'User ID: 42');
});

check('relay embed: first image attachment becomes the embed image, url not duplicated', () => {
  const e = buildUserRelayEmbed({
    user: { id: '42', username: 'someone', avatarUrl: undefined },
    text: 'look',
    attachments: [{ url: 'https://x/pic.png', contentType: 'image/png' }],
  }).toJSON();
  assert.strictEqual(e.image.url, 'https://x/pic.png');
  assert.strictEqual(e.description, 'look');
});

check('header embed is the trimmed card: member, standing, past modmails only', () => {
  const e = buildHeaderEmbed({
    user: { id: '42', username: 'someone', avatarUrl: 'https://x/a.png', createdTimestamp: 1700000000000 },
    member: { joinedTimestamp: 1790000000000, roleMentions: ['<@&1>'] },
    standing: { standing: 'guest', at: 1796000000000 },
    openedBy: 'staff',
  }).toJSON();
  const names = e.fields.map((f) => f.name);
  assert.deepStrictEqual(names, ['Member', 'Standing', 'Past modmails']);
  for (const gone of ['User ID', 'Opened by', 'Account created', 'Joined server', 'Roles']) {
    assert.ok(!names.includes(gone), `dropped field ${gone} is still present`);
  }
  assert.strictEqual(e.thumbnail.url, 'https://x/a.png');
  assert.strictEqual(e.author.name, 'someone');
});

check('reminder panel embed: CC checklist shape - Zamorak red, one description, one line per person, no footer', () => {
  const e = buildEmbed({
    notApplied: [{ userId: '111', name: 'NoBody', rsn: null, stage: 5, since: NOW - 5 * DAY }],
    guests: [{ userId: '222', name: 'Gamma', rsn: 'Bud Curzon', stage: 14, since: NOW - 14 * DAY }],
  }).toJSON();
  assert.strictEqual(e.color, PANEL_COLOR);
  assert.strictEqual(e.color, 0x6b0e0e); // Zamorak red, the CC Rank Checklist panel's colour
  assert.strictEqual(e.fields, undefined);
  // One line per person, every fact folded in; numbering runs
  // continuously across the two stage sections, so the guest is
  // entry 2 here, not a second entry 1. Each row leads with its
  // reason in plain words (Dec 24, 2026, the split).
  assert.strictEqual(e.description, [
    '**Not Applied Yet**',
    `**1.** **NoBody** <@111> — Not Applied, Day 5 Reach-Out · Joined <t:${Math.floor((NOW - 5 * DAY) / 1000)}:R>`,
    '',
    '**Guests To Check In With**',
    `**2.** **Gamma** <@222> [Bud Curzon] — Guest Day 14 Check-In · Guest Since <t:${Math.floor((NOW - 14 * DAY) / 1000)}:R>`,
  ].join('\n'));
  assert.strictEqual(e.footer, undefined); // the checklist carries no instruction footer; neither does this panel
  assert.strictEqual(e.timestamp, undefined);
});

check('reminder panel embed: empty state is the one-line CC-style all-clear', () => {
  const e = buildEmbed({ notApplied: [], guests: [] }).toJSON();
  assert.strictEqual(e.description, '⛧ All Caught Up. Nobody Is Waiting On A Check-In.');
  assert.strictEqual(e.fields, undefined);
});

check('grouped ping: one message, ping target mentioned once, tracked people never mentioned', () => {
  const pings = [
    { key: 'na:1', kind: 'na', userId: '1', stage: 5 },
    { key: 'guest:2', kind: 'guest', userId: '2', stage: 14 },
  ];
  const msg = buildPingMessage(pings, '<@999>', (id) => ({ 1: 'Fresh', 2: 'Gamma' }[id]));
  assert.strictEqual((msg.match(/<@999>/g) || []).length, 1);
  assert.ok(!msg.includes('<@1>') && !msg.includes('<@2>'));
  assert.ok(msg.includes('Fresh (not applied reach-out, day 5)'));
  assert.ok(msg.includes('Gamma (guest check-in, day 14)'));
  assert.strictEqual(buildPingMessage([], '<@999>', () => 'x'), null);
});

check('ping target: owner only - no role is configured for reminders (Dec 17, 2026)', () => {
  const owner = config.reminders.pingUserId;
  assert.ok(owner, 'the live config carries the owner ping id');
  assert.ok(!config.reminders.pingRoleId, 'no ping role is configured for reminders');
  // With no role set, the target is the owner alone, whatever the member map says.
  const t = pingTarget(new Map());
  assert.strictEqual(t.lead, `<@${owner}>`);
  assert.deepStrictEqual(t.allowedMentions, { users: [owner] });
  // Dec 22, 2026: the repoint switch itself is deleted, so no
  // config value can point these pings at a role again.
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'reminders', 'reminder-panel.js'), 'utf8');
  assert.ok(!src.includes('config.reminders.pingRoleId'), 'the repoint switch is out of the source');
});

// ---- gone quiet (Dec 15, 2026) ----------------------------------------------
const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);

check('goneQuietMark picks the highest crossed mark', () => {
  assert.strictEqual(goneQuietMark(0), 0);
  assert.strictEqual(goneQuietMark(29), 0);
  assert.strictEqual(goneQuietMark(30), 30);
  assert.strictEqual(goneQuietMark(65), 60);
  assert.strictEqual(goneQuietMark(90), 90);
  assert.strictEqual(goneQuietMark(200), 90);
  assert.deepStrictEqual(GONE_QUIET_MARKS, [30, 60, 90]);
});

check('computeGoneQuiet: marks, clocks and standings across all three groups', () => {
  const guestAt = NOW - 70 * DAY;
  const friendJoin = NOW - 95 * DAY;
  const rows = computeGoneQuiet({
    sections: {
      members: [
        { userId: 'm1', name: 'Berk', lastActive: dayStr(NOW - 45 * DAY) },
        { userId: 'm2', name: 'Recent', lastActive: dayStr(NOW - 10 * DAY) },
        { userId: ALT, name: 'Excluded', lastActive: dayStr(NOW - 120 * DAY) },
      ],
      guests: [
        { userId: 'g1', name: 'Gamma', lastActive: null },
      ],
      friends: [
        { userId: 'f1', name: 'Limp', lastActive: null },
      ],
    },
    membership: { g1: { standing: 'guest', at: guestAt } },
    joinMsFor: (id) => (id === 'f1' ? friendJoin : null),
    rsnFor: (id) => ({ m1: 'Berkawits', g1: 'Bud Curzon', f1: 'sheslimp' }[id] || null),
    now: NOW,
  });
  // Longest quiet first; the 10-day member and the excluded id are out.
  assert.deepStrictEqual(rows.map((r) => r.userId), ['f1', 'g1', 'm1']);
  const [f1, g1, m1] = rows;
  assert.strictEqual(f1.standing, 'Friend of the Clan');
  assert.strictEqual(f1.days, 95, 'a never-counted Friend runs from the join date (no record exists)');
  assert.strictEqual(f1.mark, 90);
  assert.strictEqual(f1.spell, `a:${friendJoin}`);
  assert.strictEqual(g1.standing, 'Guest');
  assert.strictEqual(g1.days, 70, 'a never-counted Guest runs from the approval date in the record');
  assert.strictEqual(g1.mark, 60);
  assert.strictEqual(g1.spell, `a:${guestAt}`);
  assert.strictEqual(m1.standing, 'Member');
  assert.strictEqual(m1.days, 45);
  assert.strictEqual(m1.mark, 30);
  assert.strictEqual(m1.spell, `l:${dayStr(NOW - 45 * DAY)}`);
  assert.strictEqual(m1.rsn, 'Berkawits');
});

check('newGoneQuietPings: once per crossing per spell, highest new mark named', () => {
  const row = { userId: 'm1', standing: 'Member', days: 65, mark: 60, spell: 'l:2025-10-13' };
  // First sight at 65 days: one ping, naming 60 (not one per mark).
  assert.deepStrictEqual(newGoneQuietPings([row], {}), [{ userId: 'm1', standing: 'Member', mark: 60 }]);
  // Both marks already sent for this spell: silent.
  assert.deepStrictEqual(newGoneQuietPings([row], { m1: { spell: 'l:2025-10-13', marks: [30, 60] } }), []);
  // Same spell, 90 crossed later: pings for 90.
  assert.deepStrictEqual(
    newGoneQuietPings([{ ...row, days: 92, mark: 90 }], { m1: { spell: 'l:2025-10-13', marks: [30, 60] } }),
    [{ userId: 'm1', standing: 'Member', mark: 90 }]);
  // A new spell (they were active, then went quiet again) starts clean.
  assert.deepStrictEqual(
    newGoneQuietPings([{ ...row, spell: 'l:2026-01-01' }], { m1: { spell: 'l:2025-10-13', marks: [30, 60] } }),
    [{ userId: 'm1', standing: 'Member', mark: 60 }]);
});

check('goneQuietSentFromRows: memory mirrors the listed rows and their spells', () => {
  const sent = goneQuietSentFromRows([
    { userId: 'm1', days: 65, spell: 'l:2025-10-13' },
    { userId: 'g1', days: 31, spell: 'a:123' },
  ]);
  assert.deepStrictEqual(sent, {
    m1: { spell: 'l:2025-10-13', marks: [30, 60] },
    g1: { spell: 'a:123', marks: [30] },
  });
});

check('gone-quiet ping: one message, ping target mentioned once, the quiet person never mentioned', () => {
  const msg = buildGoneQuietPingMessage(
    [{ userId: 'm1', standing: 'Member', mark: 60 }, { userId: 'f1', standing: 'Friend of the Clan', mark: 90 }],
    '<@999>',
    (id) => ({ m1: 'Berk', f1: 'Limp' }[id]),
  );
  assert.strictEqual((msg.match(/<@999>/g) || []).length, 1);
  assert.ok(!msg.includes('<@m1>') && !msg.includes('<@f1>'));
  assert.ok(msg.includes('Berk (Member, 60 days quiet)'));
  assert.ok(msg.includes('Limp (Friend of the Clan, 90 days quiet)'));
  assert.strictEqual(buildGoneQuietPingMessage([], '<@999>', () => 'x'), null);
});

check('gone quiet card embed: the quiet list renders name-first with standing and last active, reason first', () => {
  const lastActive = dayStr(NOW - 60 * DAY);
  const e = buildGoneQuietEmbed({
    notApplied: [],
    guests: [],
    goneQuiet: [{
      userId: '333', name: 'Berk', rsn: 'Berkawits', standing: 'Member',
      days: 60, mark: 60, lastActive, spell: `l:${lastActive}`,
    }, {
      userId: '444', name: 'Limp', rsn: 'sheslimp', standing: 'Friend of the Clan',
      days: 95, mark: 90, lastActive: null, spell: 'a:1',
    }],
  }).toJSON();
  assert.strictEqual(e.title, GONE_QUIET_TITLE);
  assert.strictEqual(e.description, [
    '**Gone Quiet**',
    `**1.** **Berk** <@333> [Berkawits] — Quiet 60 Days (Last Active ${fmtDayLong(lastActive)}) · Member`,
    `**2.** **Limp** <@444> [sheslimp] — Quiet 95 Days (Never Active) · Friend of the Clan`,
  ].join('\n'));
});

check('reminder panel embed: no rows at all, the one-line all-clear', () => {
  const e = buildEmbed({ notApplied: [], guests: [], goneQuiet: [] }).toJSON();
  assert.strictEqual(e.description, '⛧ All Caught Up. Nobody Is Waiting On A Check-In.');
  const gq = buildGoneQuietEmbed({ notApplied: [], guests: [], goneQuiet: [] }).toJSON();
  assert.strictEqual(gq.description, '⛧ All Caught Up. Nobody Is On The Quiet List.');
});

// ---- panel restyle (Dec 11, 2026) -------------------------------------------
check('modmail panel: card style - blood red frame, the words as text, Start button intact', () => {
  const p = panelPayload();
  assert.strictEqual(p.flags, 32768, 'the new-style flag');
  assert.strictEqual(p.embeds, undefined, 'no embeds');
  const c = p.components[0].toJSON();
  assert.strictEqual(c.accent_color, 0xA31621); // house blood red, the modmail identity colour - NOT Zamorak red
  assert.strictEqual(c.accent_color, STAFF_COLOR);
  const texts = c.components.filter((x) => x.type === 10).map((x) => x.content);
  assert.strictEqual(texts[0], '## ⛧ Modmail ⛧');
  const expected = [
    TEXT.panelBody,
    '',
    TEXT.waitingUnavailable,
    '',
    `**${TEXT.panelHowTitle}**`,
    '⛧ Type in the thread and it goes to their DMs.',
    '',
    '⛧ Their replies come back to the same thread.',
    '',
    '⛧ Lines starting with // stay in the thread.',
  ].join('\n');
  assert.strictEqual(`${texts[1]}\n\n${texts[2]}\n\n${texts[3]}`, expected);
  assert.strictEqual(texts[texts.length - 1], '-# Messages are anonymous to the member.');
  const btn = c.components.filter((x) => x.type === 1)[0].components[0];
  assert.strictEqual(btn.custom_id, 'modmail:start');
  assert.strictEqual(btn.label, 'Start Modmail');
});

// ---- four upgrades (Dec 10, 2026) -------------------------------------------
check('modmail log channel is the real Mod-Log, never the channels.modLog trap', () => {
  assert.strictEqual(modmailLogChannelId(), '1558881164452696105');
  assert.notStrictEqual(modmailLogChannelId(), config.channels.modLog);
});

check('opened DM embed: server author, the one approved system text, staff colour, no author icon', () => {
  const e = buildOpenedDmEmbed({ guildName: 'Oath Forsaken' }).toJSON();
  assert.strictEqual(e.color, STAFF_COLOR);
  assert.strictEqual(e.author.name, 'Oath Forsaken');
  assert.strictEqual(e.author.icon_url, undefined);
  assert.strictEqual(e.description, TEXT.openedDmBody);
});

check('modmailHistory counts closed conversations and the last close date', () => {
  const log = {
    u1: [
      { at: 1000, from: 'system', text: 'Conversation opened (by user).' },
      { at: 2000, from: 'user', text: 'hi' },
      { at: 3000, from: 'system', text: 'Conversation closed by staff.' },
      { at: 4000, from: 'system', text: 'Conversation opened (by staff).' },
      { at: 5000, from: 'system', text: 'Conversation closed by staff.' },
    ],
  };
  assert.deepStrictEqual(modmailHistory(log, 'u1'), { count: 2, lastClosedAt: 5000 });
  assert.deepStrictEqual(modmailHistory(log, 'nobody'), { count: 0, lastClosedAt: null });
  assert.deepStrictEqual(modmailHistory({}, 'u1'), { count: 0, lastClosedAt: null });
});

check('header embed shows past modmails when history is passed', () => {
  const withHistory = buildHeaderEmbed({
    user: { id: '42', username: 'someone', createdTimestamp: 1700000000000 },
    openedBy: 'user',
    history: { count: 2, lastClosedAt: 1796000000000 },
  }).toJSON();
  const field = withHistory.fields.find((f) => f.name === 'Past modmails');
  assert.ok(field, 'missing Past modmails field');
  assert.strictEqual(field.value, '2');
  const none = buildHeaderEmbed({
    user: { id: '42', username: 'someone' }, openedBy: 'user',
    history: { count: 0, lastClosedAt: null },
  }).toJSON();
  assert.strictEqual(none.fields.find((f) => f.name === 'Past modmails').value, 'None');
});

check('buildTranscript renders one conversation with speakers and times', () => {
  const md = buildTranscript({
    username: 'someone',
    userId: '42',
    entries: [
      { at: 1700000000000, from: 'system', text: 'Conversation opened (by user).' },
      { at: 1700000060000, from: 'user', text: 'hello staff' },
      { at: 1700000120000, from: 'staff', text: 'hello back' },
    ],
    openedAt: 1700000000000,
    closedAt: 1700000180000,
    closedBy: 'Louie',
  });
  assert.ok(md.includes('# Modmail transcript - someone'));
  assert.ok(md.includes('User ID: 42'));
  assert.ok(md.includes('Closed by: Louie'));
  assert.ok(md.includes('hello staff') && md.includes('hello back'));
  assert.ok(md.includes('Staff:'));
});

check('closing log embed carries member, times and closer', () => {
  const e = buildClosingLogEmbed({
    username: 'someone', userId: '42',
    openedAt: 1700000000000, closedAt: 1700000180000, closedBy: 'Louie',
  }).toJSON();
  const byName = Object.fromEntries(e.fields.map((f) => [f.name, f.value]));
  assert.strictEqual(byName.Member, '<@42>');
  assert.strictEqual(byName['Closed by'], 'Louie');
  assert.ok(byName.Opened.includes('<t:1700000000:R>'));
});

// ---- Mark contacted (Dec 11, 2026) ------------------------------------------
check('recordContact stores stage and date under the track key; a re-tap updates both', () => {
  const first = recordContact({}, 'na', 'u1', 1, NOW - DAY);
  assert.deepStrictEqual(first, { 'na:u1': { stage: 1, at: NOW - DAY } });
  const second = recordContact(first, 'na', 'u1', 3, NOW);
  assert.deepStrictEqual(second['na:u1'], { stage: 3, at: NOW });
  assert.strictEqual(contactedStage(second, 'na:u1'), 3);
  assert.strictEqual(contactedStage(second, 'guest:u1'), 0);
  assert.strictEqual(contactedStage(null, 'na:u1'), 0);
  assert.strictEqual(contactedStage({}, 'na:nobody'), 0);
});

check('a contacted stage never pings, even when it had not fired yet', () => {
  const rows = { notApplied: [{ userId: 'u1', stage: 3 }], guests: [] };
  const contacted = recordContact({}, 'na', 'u1', 3, NOW);
  assert.deepStrictEqual(newStagePings(rows, {}, contacted), []);
  // The tap also covers the earlier unsent stage below the handled one.
  assert.deepStrictEqual(newStagePings(rows, { 'na:u1': [] }, contacted), []);
});

check('later stages still ping after a contact mark', () => {
  const contacted = recordContact({}, 'na', 'u1', 3, NOW);
  const later = newStagePings({ notApplied: [{ userId: 'u1', stage: 7 }], guests: [] }, {}, contacted);
  // The joiner ladder tops out at the day 5 reach-out (Dec 30,
  // 2026): a row past it pings for that one stage.
  assert.deepStrictEqual(later.map((p) => p.stage), [5]);
  const guestContacted = recordContact({}, 'guest', 'g1', 3, NOW);
  const guestLater = newStagePings({ notApplied: [], guests: [{ userId: 'g1', stage: 14 }] }, {}, guestContacted);
  assert.deepStrictEqual(guestLater.map((p) => p.stage), [14]);
});

check('contact marks compose with the pinged memory, not instead of it', () => {
  const contacted = recordContact({}, 'na', 'u1', 1, NOW);
  const out = newStagePings({ notApplied: [{ userId: 'u1', stage: 7 }], guests: [] }, { 'na:u1': [3] }, contacted);
  assert.deepStrictEqual(out.map((p) => p.stage), [5]);
});

check('pruneContacted drops people no longer tracked', () => {
  const rows = { notApplied: [{ userId: 'u1', stage: 1 }], guests: [] };
  const out = pruneContacted(rows, { 'na:u1': { stage: 1, at: NOW }, 'guest:gone': { stage: 3, at: NOW } });
  assert.deepStrictEqual(out, { 'na:u1': { stage: 1, at: NOW } });
});

check('only the owner the pings go to can mark contacted', () => {
  const REMINDER_OWNER = config.reminders.pingUserId;
  assert.ok(REMINDER_OWNER);
  assert.strictEqual(canMarkContact(REMINDER_OWNER), true);
  assert.strictEqual(canMarkContact('123456789'), false);
  assert.strictEqual(canMarkContact(ALT), false);
  assert.strictEqual(canMarkContact(null), false);
});

check('contact buttons carry kind and userId, the label is the person\'s name, five to a row', () => {
  assert.strictEqual(contactButtonId('guest', '42'), 'remind:contact:guest:42');
  const people = [
    { kind: 'na', userId: '1', name: 'Ana' }, { kind: 'na', userId: '2', name: 'Bo' }, { kind: 'guest', userId: '3', name: 'Cy' },
    { kind: 'guest', userId: '4', name: 'Di' }, { kind: 'guest', userId: '5', name: 'Ed' }, { kind: 'guest', userId: '6', name: 'Fi' },
  ];
  const rows = buildContactRows(people).map((r) => r.toJSON());
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].components.length, 5);
  assert.strictEqual(rows[1].components.length, 1);
  const first = rows[0].components[0];
  assert.strictEqual(first.custom_id, 'remind:contact:na:1');
  assert.strictEqual(first.label, 'Ana');
  // The house per-person shape: the name with a check (the CC
  // checklist's and WOM Sync's done-action shape), grey since
  // the owner's Dec 27, 2026 colour ruling.
  assert.strictEqual(first.style, 2); // ButtonStyle.Secondary
  assert.strictEqual(first.emoji.name, '✅');
  assert.strictEqual(rows[0].components[2].label, 'Cy');
  assert.strictEqual(rows[1].components[0].label, 'Fi');
  // No name on the row: the plain action label, never a raw ID.
  const bare = buildContactRows([{ kind: 'guest', userId: '9' }]).map((r) => r.toJSON());
  assert.strictEqual(bare[0].components[0].label, 'Mark Contacted');
  assert.deepStrictEqual(buildContactRows([]), []);
});

check('trackedPeople lists not-applied then guests, in panel order, numbered as the panel prints them', () => {
  const rows = { notApplied: [{ userId: 'a' }, { userId: 'b' }], guests: [{ userId: 'c' }] };
  assert.deepStrictEqual(trackedPeople(rows), [
    { kind: 'na', userId: 'a', num: 1 }, { kind: 'na', userId: 'b', num: 2 }, { kind: 'guest', userId: 'c', num: 3 },
  ]);
});

check('button names and panel names agree, person for person', () => {
  const rows = {
    notApplied: [{ userId: 'a', name: 'Fresh', rsn: null, stage: 1, since: NOW - DAY }],
    guests: [
      { userId: 'b', name: 'Gamma', rsn: 'Bud Curzon', stage: 3, since: NOW - 3 * DAY },
      { userId: 'c', name: 'haaqo', rsn: 'haaqo', stage: 1, since: NOW - DAY },
    ],
  };
  const desc = buildEmbed(rows).toJSON().description;
  assert.ok(desc.includes('**1.** **Fresh** <@a>'));
  assert.ok(desc.includes('**2.** **Gamma** <@b>'));
  assert.ok(desc.includes('**3.** **haaqo** <@c>'));
  const labels = buildPanelRows(rows, 0).flatMap((r) => r.toJSON().components.map((c) => c.label));
  assert.deepStrictEqual(labels, ['Fresh', 'Gamma', 'haaqo', 'Start Modmail — Fresh', 'Start Modmail — Gamma', 'Start Modmail — haaqo', 'Extend Guest — Gamma', 'Extend Guest — haaqo'],
    'the named buttons in panel order, then one named Start Modmail per person in the same order, then one Extend Guest per guest (Dec 30, 2026)');
});

check('buttonNameOf: the cleaned display name, then the RSN, never the ID', () => {
  assert.strictEqual(buttonNameOf({ name: 'Casval [casval8]', rsns: 'casval8 (active), Casval7' }), 'Casval');
  assert.strictEqual(buttonNameOf({ name: 'Marc', rsn: 'Forma ultima' }), 'Marc');
  assert.strictEqual(buttonNameOf({ name: null, rsn: 'SoloRsn' }), 'SoloRsn');
  assert.strictEqual(buttonNameOf({ name: null, rsn: null }), null);
  assert.strictEqual(buttonNameOf({ userId: '42' }), null);
});

check('panel rows fold the contacted state into the same line, only for marked people', () => {
  // The marked guest has resurfaced past the handled stage (marked
  // at 3, now at 7): the row renders again and the note rides its
  // line. At the handled stage itself the row is off the panel -
  // the visibleRows pins below carry that half.
  const contacted = recordContact({}, 'guest', '222', 3, NOW - 2 * DAY);
  const e = buildEmbed({
    notApplied: [{ userId: '111', stage: 1, since: NOW - DAY }],
    guests: [{ userId: '222', stage: 7, since: NOW - 7 * DAY }],
  }, contacted).toJSON();
  const desc = e.description;
  assert.ok(desc.includes(`· contacted <t:${Math.floor((NOW - 2 * DAY) / 1000)}:R>`));
  assert.strictEqual((desc.match(/contacted/g) || []).length, 1);
  assert.ok(!desc.includes('\nContacted')); // no second line: the note rides the entry's own line
});

// ---- Handled names leave the panel (Dec 24, 2026) ---------------------------
// visibleRows is the sweep's render cut: a person handled at the
// stage or mark they are sitting on is not rendered; crossing the
// next stage or mark brings the row back.
check('visibleRows: a guest handled at their current stage is off the panel, back at the next stage', () => {
  const rows = {
    notApplied: [],
    guests: [
      { userId: 'g1', stage: 7, since: NOW - 7 * DAY },
      { userId: 'g2', stage: 3, since: NOW - 3 * DAY },
    ],
    goneQuiet: [],
  };
  const contacted = recordContact({}, 'guest', 'g1', 7, NOW);
  assert.deepStrictEqual(visibleRows(rows, contacted).guests.map((r) => r.userId), ['g2'],
    'handled at the stage she sits on: hidden');
  const resurfaced = {
    ...rows,
    guests: [{ userId: 'g1', stage: 14, since: NOW - 7 * DAY }, rows.guests[1]],
  };
  assert.deepStrictEqual(visibleRows(resurfaced, contacted).guests.map((r) => r.userId), ['g1', 'g2'],
    'a higher stage than the handled one: back on the panel');
  // A record from a lower stage never hides; no record never hides.
  const lower = recordContact({}, 'guest', 'g2', 1, NOW);
  assert.deepStrictEqual(visibleRows(rows, lower).guests.map((r) => r.userId), ['g1', 'g2']);
  assert.deepStrictEqual(visibleRows(rows, {}).guests.map((r) => r.userId), ['g1', 'g2']);
  // The not-applied section follows the same rule.
  const naRows = { notApplied: [{ userId: 'n1', stage: 3, since: NOW - 3 * DAY }], guests: [], goneQuiet: [] };
  const naContacted = recordContact({}, 'na', 'n1', 3, NOW);
  assert.deepStrictEqual(visibleRows(naRows, naContacted).notApplied, []);
});

check('visibleRows: a gone-quiet name handled at its mark is off the panel for that spell, back at a higher mark', () => {
  const row = {
    userId: 'q1', name: 'Quiet', rsn: null, standing: 'Member',
    days: 47, mark: 30, lastActive: null, spell: 'a:1000',
  };
  const rows = { notApplied: [], guests: [], goneQuiet: [row] };
  const contacted = recordContact({}, 'gq', 'q1', 30, NOW, 'a:1000');
  assert.deepStrictEqual(visibleRows(rows, contacted).goneQuiet, [],
    'handled at the mark he sits on, same spell: hidden');
  const higher = { ...rows, goneQuiet: [{ ...row, days: 65, mark: 60 }] };
  assert.deepStrictEqual(visibleRows(higher, contacted).goneQuiet.map((r) => r.userId), ['q1'],
    'a higher mark than the handled one: back on the panel');
  // A mark recorded against an older spell hides nothing now.
  const stale = recordContact({}, 'gq', 'q1', 30, NOW, 'a:older');
  assert.deepStrictEqual(visibleRows(rows, stale).goneQuiet.map((r) => r.userId), ['q1']);
});

check('a contacted record survives a sweep for a person the view hides (the prune trap)', () => {
  // pruneContacted reads the UNFILTERED rows: the hidden guest is
  // still tracked, so her record - the thing keeping her hidden -
  // survives the sweep that hides her.
  const rows = {
    notApplied: [],
    guests: [{ userId: 'g1', stage: 7, since: NOW - 7 * DAY }],
    goneQuiet: [{ userId: 'q1', mark: 30, spell: 'a:1000' }],
  };
  const contacted = {
    ...recordContact({}, 'guest', 'g1', 7, NOW),
    ...recordContact({}, 'gq', 'q1', 30, NOW, 'a:1000'),
  };
  assert.deepStrictEqual(visibleRows(rows, contacted), { notApplied: [], guests: [], guestExt: [], memberReach: [], goneQuiet: [] },
    'both handled people are off the panel');
  assert.deepStrictEqual(pruneContacted(rows, contacted), contacted,
    'and both records survive pruning against the unfiltered rows');
});

// ---- CC-pattern paging (Dec 23, 2026) ---------------------------------------
const bigRows = () => ({
  notApplied: Array.from({ length: 12 }, (_, i) => ({ userId: `na${i}`, stage: 1, since: NOW - DAY })),
  guests: Array.from({ length: 8 }, (_, i) => ({ userId: `g${i}`, stage: 3, since: NOW - 3 * DAY })),
  goneQuiet: Array.from({ length: 7 }, (_, i) => ({
    userId: `q${i}`, name: `Quiet${i}`, rsn: null, standing: 'Member',
    days: 40 + i, mark: 30, lastActive: null, spell: 'l:x',
  })),
});

check('panelPage cuts the full list into checklist pages; every person lands on exactly one page', () => {
  const rows = bigRows();
  assert.strictEqual(PER_PAGE, 5); // the CC Rank Checklist page size
  const first = panelPage(rows, 0);
  assert.strictEqual(first.total, 27);
  assert.strictEqual(first.totalPages, 6);
  const keys = [];
  for (let p = 0; p < first.totalPages; p += 1) {
    const pg = panelPage(rows, p);
    keys.push(...[...pg.notApplied, ...pg.guests, ...pg.goneQuiet].map((e) => `${e.kind}:${e.userId}`));
  }
  assert.strictEqual(keys.length, 27, 'no page drops or repeats a person');
  assert.strictEqual(new Set(keys).size, 27);
  // Panel-wide numbers survive the cut: not-applied run 1-12, guests
  // 13-20, gone quiet 1-7 within their own section.
  assert.deepStrictEqual(panelPage(rows, 0).notApplied.map((e) => e.num), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual(panelPage(rows, 2).guests.map((e) => e.num), [13, 14, 15]);
  assert.deepStrictEqual(panelPage(rows, 5).goneQuiet.map((e) => e.num), [6, 7]);
  // Out-of-range pages clamp instead of rendering a blank page.
  assert.strictEqual(panelPage(rows, 99).page, 5);
  assert.strictEqual(panelPage(rows, -3).page, 0);
});

check('whoOf: one bracket group per row, the full list, active tagged (Dec 23, 2026)', () => {
  // The live shapes from the owner's screenshot: the recorded
  // display name carries its own bracket (the approval nickname
  // is "Nickname [RSN]"), and the row used to print it AND the
  // list bracket. Marc's row - a name with no bracket - already
  // read right and is the control.
  assert.strictEqual(
    whoOf({ userId: '1', name: 'Casval [casval8]', rsns: 'casval8 (active), Casval7' }),
    '**Casval** <@1> [casval8 (active), Casval7]',
  );
  assert.strictEqual(
    whoOf({ userId: '2', name: 'Pearls [Dr.Tim]', rsns: 'PearlsToo' }),
    '**Pearls** <@2> [PearlsToo]',
    'a name bracket that is not the RSN comes off too: the list group is the one group',
  );
  assert.strictEqual(
    whoOf({ userId: '3', name: 'Marc', rsns: 'Forma ultima (active), Hoadraeus, imHCIMmortal' }),
    '**Marc** <@3> [Forma ultima (active), Hoadraeus, imHCIMmortal]',
    'the control row renders exactly as before',
  );
  assert.strictEqual(
    whoOf({ userId: '4', name: 'Kenna [sunshine4evr]', rsn: 'sunshine4evr' }),
    '**Kenna** <@4> [sunshine4evr]',
    'a single-RSN row drops the repeated bracket too',
  );
  assert.strictEqual(
    whoOf({ userId: '5', name: 'Pearls [Dr.Tim]', rsn: null }),
    '**Pearls [Dr.Tim]** <@5>',
    'no list follows, so the name keeps its own bracket',
  );
});

check('panel buttons: one page of named buttons, the Start Modmail row, plus the checklist Prev/Next row, per card', () => {
  const rows = bigRows();
  // The Reminders card pages the stage view alone (20 people, 4
  // pages); its page buttons carry the card's view name.
  const stageView = remindersViewOf(rows);
  const page0 = buildPanelRows(stageView, 0).map((r) => r.toJSON());
  assert.strictEqual(page0.length, 3); // contact row + modmail row + nav row
  assert.deepStrictEqual(
    page0[0].components.map((c) => c.custom_id),
    ['remind:contact:na:na0', 'remind:contact:na:na1', 'remind:contact:na:na2', 'remind:contact:na:na3', 'remind:contact:na:na4'],
  );
  // bigRows carries no names: the buttons fall back to the plain
  // action label, never a number and never an ID.
  assert.deepStrictEqual(
    page0[0].components.map((c) => c.label),
    ['Mark Contacted', 'Mark Contacted', 'Mark Contacted', 'Mark Contacted', 'Mark Contacted'],
  );
  // The modmail row names the same five people in the same order.
  assert.deepStrictEqual(
    page0[1].components.map((c) => c.custom_id),
    ['remind:modmail:na:na0', 'remind:modmail:na:na1', 'remind:modmail:na:na2', 'remind:modmail:na:na3', 'remind:modmail:na:na4'],
  );
  assert.deepStrictEqual(
    page0[1].components.map((c) => c.label),
    ['Start Modmail', 'Start Modmail', 'Start Modmail', 'Start Modmail', 'Start Modmail'],
  );
  const nav0 = page0[2].components;
  assert.strictEqual(nav0[0].custom_id, 'remind:page:reminders:prev');
  assert.strictEqual(nav0[0].disabled, true);
  assert.strictEqual(nav0[1].custom_id, 'remind:page:reminders:next');
  assert.ok(!nav0[1].disabled);
  const lastStage = buildPanelRows(stageView, 3).map((r) => r.toJSON());
  // The last stage page is all guests (g3-g7), so the Extend
  // Guest row stands between the modmail row and the nav row
  // (Dec 30, 2026), one button per guest in page order.
  assert.strictEqual(lastStage.length, 4);
  assert.deepStrictEqual(
    lastStage[2].components.map((c) => c.custom_id),
    ['remind:extend:guest:g3', 'remind:extend:guest:g4', 'remind:extend:guest:g5', 'remind:extend:guest:g6', 'remind:extend:guest:g7'],
  );
  assert.strictEqual(lastStage[3].components[1].disabled, true); // Next off on the last page
  // The Gone Quiet card pages its own view alone (7 people, 2
  // pages), with its own view name on the page buttons.
  const gqView = goneQuietViewOf(rows);
  const gqLast = buildPanelRows(gqView, 1, 'gq').map((r) => r.toJSON());
  assert.strictEqual(gqLast.length, 3);
  assert.deepStrictEqual(gqLast[0].components.map((c) => c.custom_id), ['remind:contact:gq:q5', 'remind:contact:gq:q6']);
  assert.deepStrictEqual(gqLast[0].components.map((c) => c.label), ['Quiet5', 'Quiet6']);
  assert.deepStrictEqual(gqLast[1].components.map((c) => c.custom_id), ['remind:modmail:gq:q5', 'remind:modmail:gq:q6']);
  assert.strictEqual(gqLast[2].components[0].custom_id, 'remind:page:gq:prev');
  assert.strictEqual(gqLast[2].components[1].custom_id, 'remind:page:gq:next');
  assert.strictEqual(gqLast[2].components[1].disabled, true);
  assert.ok(!gqLast[2].components[0].disabled);
  // A one-page list carries no nav row at all.
  const small = buildPanelRows({ notApplied: [{ userId: 'a', stage: 1, since: NOW - DAY }], guests: [], goneQuiet: [] }, 0);
  assert.strictEqual(small.length, 2); // contact row + modmail row, no nav
  // No people, no rows.
  assert.deepStrictEqual(buildPanelRows({ notApplied: [], guests: [], goneQuiet: [] }, 0), []);
});

check('modmail buttons: the id carries kind and userId, the label carries the words and the name, grey, five to a row', () => {
  assert.strictEqual(modmailButtonId('gq', '42'), 'remind:modmail:gq:42');
  const people = [
    { kind: 'na', userId: '1', name: 'Ana' }, { kind: 'na', userId: '2', name: 'Bo' }, { kind: 'guest', userId: '3', name: 'Cy' },
    { kind: 'guest', userId: '4', name: 'Di' }, { kind: 'guest', userId: '5', name: 'Ed' }, { kind: 'guest', userId: '6', name: 'Fi' },
  ];
  const rows = buildModmailRows(people).map((r) => r.toJSON());
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].components.length, 5);
  assert.strictEqual(rows[1].components.length, 1);
  const first = rows[0].components[0];
  assert.strictEqual(first.custom_id, 'remind:modmail:na:1');
  // The words plus the person's name, so each button says whose
  // conversation it opens (Dec 27, 2026, the owner's ruling on
  // the nameless first shape); never an ID; grey, and no emoji -
  // the door's own button carries none.
  assert.strictEqual(first.label, 'Start Modmail — Ana');
  assert.deepStrictEqual(
    rows.flatMap((r) => r.components.map((c) => c.label)),
    ['Start Modmail — Ana', 'Start Modmail — Bo', 'Start Modmail — Cy', 'Start Modmail — Di', 'Start Modmail — Ed', 'Start Modmail — Fi'],
  );
  assert.strictEqual(first.style, 2); // ButtonStyle.Secondary
  assert.strictEqual(first.emoji, undefined);
  assert.deepStrictEqual(buildModmailRows([]), []);
});

check('modmail button label: the name leads when it would crowd the words out, both always stand, 80 at most', () => {
  assert.strictEqual(modmailButtonLabel('Grub'), 'Start Modmail — Grub');
  assert.strictEqual(modmailButtonLabel(null), 'Start Modmail');
  assert.strictEqual(modmailButtonLabel(''), 'Start Modmail');
  const long = 'A'.repeat(70);
  const label = modmailButtonLabel(long);
  assert.strictEqual(label, `${'A'.repeat(64)} — Start Modmail`);
  assert.strictEqual(label.length, 80);
  assert.ok(label.endsWith('Start Modmail'), 'the words stand even for a long name');
  // A nameless row keeps the plain words on the built button.
  const bare = buildModmailRows([{ kind: 'guest', userId: '9' }]).map((r) => r.toJSON());
  assert.strictEqual(bare[0].components[0].label, 'Start Modmail');
});

check('the modmail tap runs the engine staff-start door with the contacted write as its post-open hook, on the opened outcome only', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'reminders', 'reminder-panel.js'), 'utf8');
  assert.ok(src.includes("if (parts[1] === 'modmail')"), 'the button router carries the modmail branch');
  assert.ok(src.includes('await handleStartForUser(interaction, userId, {'), 'the tap hands the named person to the standing door');
  assert.ok(src.includes("onOpen: (outcome) => (outcome === 'opened'"),
    'the hook reads the outcome the door reports');
  assert.ok(src.includes('? recordModmailContact(interaction.client, kind, userId)'),
    'the contacted write rides the door as its post-open hook, on the opened outcome only: a cancelled confirm records nothing, and a confirm that joins a conversation already standing open records nothing either (Dec 27, 2026, the owner\'s ruling on Grub\'s tap)');
  // The door's own staff gate answers for this button: the
  // panel's owner-only Mark contacted gate must not wrap it.
  const branch = src.slice(src.indexOf('async function handleModmailButton'));
  assert.ok(!branch.slice(0, branch.indexOf('\n}')).includes('canMarkContact'),
    'handleModmailButton never applies the owner-only gate');
});

check('gone quiet people carry named buttons of their own on their own card', () => {
  const rows = {
    notApplied: [], guests: [],
    goneQuiet: [
      { userId: 'q1', name: 'Berk', days: 50, mark: 30, standing: 'Member', lastActive: null, spell: 'l:a' },
      { userId: 'q2', name: 'Limp', days: 40, mark: 30, standing: 'Guest', lastActive: null, spell: 'l:b' },
    ],
  };
  const comps = buildPanelRows(goneQuietViewOf(rows), 0, 'gq').flatMap((r) => r.toJSON().components);
  assert.deepStrictEqual(comps.map((c) => c.custom_id), [
    'remind:contact:gq:q1', 'remind:contact:gq:q2',
    'remind:modmail:gq:q1', 'remind:modmail:gq:q2',
  ]);
  assert.deepStrictEqual(comps.map((c) => c.label), ['Berk', 'Limp', 'Start Modmail — Berk', 'Start Modmail — Limp']);
});

check('trackedPeople includes gone quiet, numbered within their own section', () => {
  const rows = { notApplied: [{ userId: 'a' }], guests: [], goneQuiet: [{ userId: 'q1' }, { userId: 'q2' }] };
  assert.deepStrictEqual(trackedPeople(rows), [
    { kind: 'na', userId: 'a', num: 1 },
    { kind: 'gq', userId: 'q1', num: 1 },
    { kind: 'gq', userId: 'q2', num: 2 },
  ]);
});

check('a gone-quiet contact mark silences that mark and below for the spell; higher marks and new spells still ping', () => {
  const row = { userId: 'm1', standing: 'Member', days: 65, mark: 60, spell: 'l:2025-10-13' };
  const contacted = recordContact({}, 'gq', 'm1', 60, NOW, 'l:2025-10-13');
  assert.deepStrictEqual(contacted['gq:m1'], { stage: 60, at: NOW, spell: 'l:2025-10-13' });
  assert.deepStrictEqual(newGoneQuietPings([row], {}, contacted), []);
  // The 90-day mark is above the handled one: it still pings.
  assert.deepStrictEqual(
    newGoneQuietPings([{ ...row, days: 95, mark: 90 }], {}, contacted),
    [{ userId: 'm1', standing: 'Member', mark: 90 }]);
  // A mark recorded against an older spell handles nothing now.
  const stale = recordContact({}, 'gq', 'm1', 60, NOW, 'l:older-spell');
  assert.deepStrictEqual(newGoneQuietPings([row], {}, stale), [{ userId: 'm1', standing: 'Member', mark: 60 }]);
  // A plain recordContact without a spell stores no spell key (the
  // na/guest record shape is unchanged).
  assert.deepStrictEqual(recordContact({}, 'na', 'u1', 1, NOW), { 'na:u1': { stage: 1, at: NOW } });
});

check('pruneContacted keeps gone-quiet records for listed people only', () => {
  const rows = { notApplied: [], guests: [], goneQuiet: [{ userId: 'q1' }] };
  const out = pruneContacted(rows, {
    'gq:q1': { stage: 30, at: NOW, spell: 'l:x' },
    'gq:gone': { stage: 30, at: NOW, spell: 'l:y' },
  });
  assert.deepStrictEqual(Object.keys(out), ['gq:q1']);
});

check('a marked gone-quiet row folds the contacted note into its own line', () => {
  const lastActive = dayStr(NOW - 60 * DAY);
  // Marked at the 30-day mark, now sitting on the 60-day mark:
  // resurfaced, so the row renders and the note rides its line.
  // At the handled mark itself the row is off the panel (the
  // visibleRows pins above carry that half).
  const contacted = recordContact({}, 'gq', '333', 30, NOW - 2 * DAY, `l:${lastActive}`);
  const e = buildGoneQuietEmbed({
    notApplied: [], guests: [],
    goneQuiet: [{
      userId: '333', name: 'Berk', rsn: 'Berkawits', standing: 'Member',
      days: 60, mark: 60, lastActive, spell: `l:${lastActive}`,
    }],
  }, contacted).toJSON();
  assert.ok(e.description.includes(`**1.** **Berk** <@333> [Berkawits] — Quiet 60 Days (Last Active ${fmtDayLong(lastActive)}) · Member · contacted <t:${Math.floor((NOW - 2 * DAY) / 1000)}:R>`));
});

// ---- the split (Dec 24, 2026): two cards -------------------------------------
// The hub's Reminders button opens the stage card only; the Gone
// Quiet button opens the quiet card only. Each view renders its
// own group, pages on its own page state, and carries the
// handled-name rule.

const splitRows = () => ({
  notApplied: [{ userId: 'na1', name: 'Fresh', rsn: null, stage: 1, since: NOW - DAY }],
  guests: [{ userId: 'g1', name: 'Gamma', rsn: 'Bud Curzon', stage: 3, since: NOW - 3 * DAY }],
  goneQuiet: [{
    userId: 'both', name: 'Dual', rsn: 'DualRsn', standing: 'Member',
    days: 40, mark: 30, lastActive: null, spell: 'l:dual',
  }, {
    userId: 'q2', name: 'QuietOnly', rsn: null, standing: 'Guest',
    days: 25, mark: 21, lastActive: null, spell: 'l:q2',
  }],
});

check('split: each view renders only its own group', () => {
  const rows = splitRows();
  const stageDesc = buildEmbed(remindersViewOf(rows)).toJSON().description;
  assert.ok(stageDesc.includes('**Fresh**'));
  assert.ok(stageDesc.includes('**Gamma**'));
  assert.ok(!stageDesc.includes('Dual'), stageDesc);
  assert.ok(!stageDesc.includes('QuietOnly'), stageDesc);
  const quietDesc = buildGoneQuietEmbed(goneQuietViewOf(rows)).toJSON().description;
  assert.ok(quietDesc.includes('**Dual**'));
  assert.ok(quietDesc.includes('**QuietOnly**'));
  assert.ok(!quietDesc.includes('Fresh'), quietDesc);
  assert.ok(!quietDesc.includes('Gamma'), quietDesc);
});

check('split: a person in both groups appears once on each card', () => {
  // 'both' sits on the stage card as a guest and on the quiet card
  // as a quiet member - the same person, one row on each card.
  const rows = splitRows();
  rows.guests.push({ userId: 'both', name: 'Dual', rsn: 'DualRsn', stage: 7, since: NOW - 7 * DAY });
  const stageDesc = buildEmbed(remindersViewOf(rows)).toJSON().description;
  assert.strictEqual(stageDesc.split('**Dual**').length - 1, 1);
  const quietDesc = buildGoneQuietEmbed(goneQuietViewOf(rows)).toJSON().description;
  assert.strictEqual(quietDesc.split('**Dual**').length - 1, 1);
});

check('split: the handled-name rule holds on both cards', () => {
  const rows = splitRows();
  let contacted = recordContact({}, 'guest', 'g1', 3, NOW);
  contacted = recordContact(contacted, 'gq', 'q2', 21, NOW, 'l:q2');
  const view = visibleRows(rows, contacted);
  const stageDesc = buildEmbed(remindersViewOf(view)).toJSON().description;
  assert.ok(!stageDesc.includes('Gamma'), stageDesc);
  assert.ok(stageDesc.includes('Fresh'), stageDesc);
  const quietDesc = buildGoneQuietEmbed(goneQuietViewOf(view)).toJSON().description;
  assert.ok(!quietDesc.includes('QuietOnly'), quietDesc);
  assert.ok(quietDesc.includes('Dual'), quietDesc);
  // A higher quiet mark in the same spell brings the name back.
  const rows2 = splitRows();
  rows2.goneQuiet[1].days = 35; rows2.goneQuiet[1].mark = 30;
  const quiet2 = buildGoneQuietEmbed(goneQuietViewOf(visibleRows(rows2, contacted))).toJSON().description;
  assert.ok(quiet2.includes('QuietOnly'), quiet2);
});

check('split: page state is independent per view', () => {
  const rows = bigRows();
  const stageView = remindersViewOf(rows);
  const gqView = goneQuietViewOf(rows);
  const stageP0 = panelPage(stageView, 0);
  const stageP2 = panelPage(stageView, 2);
  const gqP0 = panelPage(gqView, 0);
  assert.strictEqual(stageP0.totalPages, 4); // 20 stage people
  assert.strictEqual(gqP0.totalPages, 2);    // 7 quiet people
  assert.strictEqual(stageP2.notApplied.length + stageP2.guests.length, PER_PAGE);
  assert.strictEqual(gqP0.goneQuiet.length, PER_PAGE);
  // Turning one card's page never moves the other's entries.
  assert.deepStrictEqual(
    [...stageP0.notApplied, ...stageP0.guests].map((e) => e.userId),
    ['na0', 'na1', 'na2', 'na3', 'na4'],
  );
  assert.deepStrictEqual(gqP0.goneQuiet.map((e) => e.userId), ['q0', 'q1', 'q2', 'q3', 'q4']);
  const gqButtons = buildPanelRows(gqView, 0, 'gq').map((r) => r.toJSON());
  const stageButtons = buildPanelRows(stageView, 0, 'reminders').map((r) => r.toJSON());
  // The nav row stands last on each card, under the contact row
  // and the Start Modmail row.
  assert.strictEqual(gqButtons[2].components[1].custom_id, 'remind:page:gq:next');
  assert.strictEqual(stageButtons[2].components[1].custom_id, 'remind:page:reminders:next');
});

check('split: row reasons lead each row on both cards', () => {
  const rows = splitRows();
  const stageDesc = buildEmbed(remindersViewOf(rows)).toJSON().description;
  assert.ok(stageDesc.includes('— Not Applied, Day 1 Check-In'), stageDesc);
  assert.ok(stageDesc.includes('— Guest Day 3 Check-In'), stageDesc);
  const quietDesc = buildGoneQuietEmbed(goneQuietViewOf(rows)).toJSON().description;
  assert.ok(quietDesc.includes('— Quiet 40 Days'), quietDesc);
  assert.ok(quietDesc.includes('— Quiet 25 Days'), quietDesc);
});

check('buildEmbed pages: the second page of a long list shows its entries with their panel-wide numbers', () => {
  const rows = {
    notApplied: Array.from({ length: 8 }, (_, i) => ({ userId: `u${i + 1}`, name: `P${i + 1}`, rsn: null, stage: 1, since: NOW - DAY })),
    guests: [], goneQuiet: [],
  };
  const e = buildEmbed(rows, {}, 1).toJSON();
  assert.ok(e.description.includes('**6.** **P6** <@u6>'));
  assert.ok(e.description.includes('**8.** **P8** <@u8>'));
  assert.ok(!e.description.includes('**5.**'));
  // Page 0 is unchanged from the unpaged render for a short list.
  const short = buildEmbed({ notApplied: rows.notApplied.slice(0, 2), guests: [], goneQuiet: [] }, {}, 0).toJSON();
  assert.ok(short.description.includes('**1.** **P1** <@u1>'));
  assert.ok(short.description.includes('**2.** **P2** <@u2>'));
});

// ---- The new clan rules (Dec 30, 2026) --------------------------------------
const { computeMemberReachOut, TEXT: PANEL_TEXT } = require('../src/reminders/reminder-panel');

check('new rules: a guest pings once at day 14, then once at day 30, and old-cadence memory never re-pings', () => {
  const at14 = computeRows({
    members: [member('g1', [])],
    membership: { g1: { standing: 'guest', at: NOW - 15 * DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  // The old cadence's sent memory ([3, 7]) does not cover the new
  // day 14 check-in: it fires, once, for 14.
  const first = newStagePings(at14, { 'guest:g1': [3, 7] }, {});
  assert.deepStrictEqual(first.map((p) => `${p.key}:${p.stage}`), ['guest:g1:14']);
  assert.strictEqual(newStagePings(at14, { 'guest:g1': [3, 7, 14] }, {}).length, 0);
  // Contacted at 14: silent at 14, and the day 30 reach-out fires.
  const contacted = recordContact({}, 'guest', 'g1', 14, NOW);
  assert.strictEqual(newStagePings(at14, { 'guest:g1': [3, 7, 14] }, contacted).length, 0);
  const at30 = computeRows({
    members: [member('g1', [])],
    membership: { g1: { standing: 'guest', at: NOW - 31 * DAY } },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.deepStrictEqual(newStagePings(at30, { 'guest:g1': [3, 7, 14] }, contacted).map((p) => p.stage), [30]);
});

check('new rules: the Gamma shape - day 14 handled by hand, no duplicate, day 30 lands Jan 3, 2027', () => {
  // Guest since Dec 4, 2026 (00:17 ET); the owner hand-sent the
  // day 14 check-in on Dec 30, 2026 and the record carries it.
  const guestAt = Date.UTC(2026, 11, 4, 5, 17);
  const dec30 = Date.UTC(2026, 11, 30, 12, 0);
  const jan3 = Date.UTC(2027, 0, 3, 12, 0);
  const contacted = recordContact({}, 'guest', 'gamma', 14, dec30);
  const pinged = { 'guest:gamma': [3, 7, 14] };
  const rowsNow = computeRows({
    members: [member('gamma', [])],
    membership: { gamma: { standing: 'guest', at: guestAt } },
    joinDateFor: () => null,
    now: dec30,
  });
  assert.strictEqual(rowsNow.guests[0].stage, 14);
  assert.strictEqual(visibleRows(rowsNow, contacted).guests.length, 0, 'handled at 14: off the panel');
  assert.strictEqual(newStagePings(rowsNow, pinged, contacted).length, 0, 'no duplicate day 14 ping');
  const rowsJan3 = computeRows({
    members: [member('gamma', [])],
    membership: { gamma: { standing: 'guest', at: guestAt } },
    joinDateFor: () => null,
    now: jan3,
  });
  assert.strictEqual(rowsJan3.guests[0].stage, 30, 'the day 30 reach-out stands on Jan 3, 2027');
  assert.strictEqual(visibleRows(rowsJan3, contacted).guests.length, 1, 'and the row is back on the panel');
  assert.deepStrictEqual(newStagePings(rowsJan3, pinged, contacted).map((p) => p.stage), [30]);
});

check('new rules: the joiner day 5 row reads as the reach-out, day 7 stays the check-in line', () => {
  const e = buildEmbed({
    notApplied: [
      { userId: 'u5', name: 'Five', stage: 5, since: NOW - 5 * DAY },
      { userId: 'u7', name: 'Seven', stage: 7, since: NOW - 7 * DAY },
    ],
    guests: [],
  }).toJSON();
  assert.ok(e.description.includes('Not Applied, Day 5 Reach-Out'), e.description);
  assert.ok(e.description.includes('Not Applied, Day 7 Check-In'), e.description);
  const g = buildEmbed({
    notApplied: [],
    guests: [{ userId: 'g30', name: 'Thirty', stage: 30, since: NOW - 30 * DAY }],
  }).toJSON();
  assert.ok(g.description.includes('Guest Day 30 Reach-Out'), g.description);
});

check('new rules: an extended guest holds the reach-out, lands the extension check-in, then reaches out when the time is up', () => {
  const start = NOW - 20 * DAY;
  const deadline = NOW + 10 * DAY; // extended 30 days past the normal run
  const rec = { standing: 'guest', at: start, guestExtendedUntil: deadline };
  const rows = computeRows({
    members: [member('g1', [])],
    membership: { g1: rec },
    joinDateFor: () => null,
    now: NOW,
  });
  assert.strictEqual(rows.guests[0].stage, 14, 'day 30 held while the extension runs');
  assert.strictEqual(rows.guestExt.length, 0, 'no check-in ten days out');
  const near = computeRows({
    members: [member('g1', [])],
    membership: { g1: rec },
    joinDateFor: () => null,
    now: deadline - 2 * DAY,
  });
  assert.strictEqual(near.guestExt.length, 1, 'the check-in lands inside the last three days');
  assert.strictEqual(near.guestExt[0].spell, `x:${deadline}`);
  assert.deepStrictEqual(newStagePings(near, {}, {}).filter((p) => p.kind === 'ext').map((p) => p.stage), [1]);
  // Handled for this deadline: off the panel, and silent.
  const contacted = recordContact({}, 'ext', 'g1', 1, deadline - 2 * DAY, `x:${deadline}`);
  assert.strictEqual(visibleRows(near, contacted).guestExt.length, 0);
  assert.strictEqual(newStagePings(near, {}, contacted).filter((p) => p.kind === 'ext').length, 0);
  // A new deadline is a new spell: the check-in can land again.
  const moved = computeRows({
    members: [member('g1', [])],
    membership: { g1: { ...rec, guestExtendedUntil: deadline + 10 * DAY } },
    joinDateFor: () => null,
    now: deadline + 8 * DAY,
  });
  assert.strictEqual(visibleRows(moved, contacted).guestExt.length, 1);
  // Once the extended time is up, the day 30 reach-out stands.
  const after = computeRows({
    members: [member('g1', [])],
    membership: { g1: rec },
    joinDateFor: () => null,
    now: deadline + DAY,
  });
  assert.strictEqual(after.guests[0].stage, 30);
  assert.strictEqual(after.guestExt.length, 0);
});

check('new rules: the member reach-out takes quiet members and Friends, and only them', () => {
  const sections = {
    members: [
      { userId: 'm1', name: 'Quiet Member', lastActive: '2025-09-08' },
      { userId: 'm2', name: 'Gaining Member', lastActive: '2025-09-08' },
      { userId: 'm3', name: 'Break Member', lastActive: '2025-09-08' },
      { userId: 'm4', name: 'Recent Member', lastActive: '2025-12-07' },
    ],
    guests: [{ userId: 'g1', name: 'Quiet Guest', lastActive: '2025-09-08' }],
    friends: [{ userId: 'f1', name: 'Quiet Friend', lastActive: null }],
  };
  const rows = computeMemberReachOut({
    sections,
    membership: {
      m1: { standing: 'member', at: NOW - 200 * DAY },
      f1: undefined,
    },
    joinMsFor: (id) => (id === 'f1' ? NOW - 120 * DAY : null),
    gainsFor: (id) => (id === 'm2' ? 5000 : 0),
    breakFor: (id) => id === 'm3',
    now: NOW,
  });
  assert.deepStrictEqual(rows.map((r) => r.userId), ['f1', 'm1'],
    'the gaining member, the break member, the recent member and the guest all stay off');
  const friend = rows.find((r) => r.userId === 'f1');
  assert.strictEqual(friend.standing, 'Friend of the Clan', 'Friends sit in the member bucket');
  assert.strictEqual(friend.stage, 90);
  // No gains data at all (null) still counts as no gains.
  const noData = computeMemberReachOut({
    sections: { members: [{ userId: 'm9', name: 'No Data', lastActive: '2025-09-08' }], friends: [] },
    membership: {},
    joinMsFor: () => null,
    gainsFor: () => null,
    breakFor: () => false,
    now: NOW,
  });
  assert.strictEqual(noData.length, 1);
});

check('new rules: the member reach-out pings once per spell and a contacted record hides the row for that spell only', () => {
  const mk = (lastActive) => ({
    notApplied: [], guests: [], guestExt: [],
    memberReach: [{ userId: 'm1', name: 'Quiet', stage: 90, days: 100, lastActive, spell: `l:${lastActive}`, standing: 'Member', since: NOW - 100 * DAY }],
    goneQuiet: [],
  });
  const rows = mk('2025-09-08');
  assert.deepStrictEqual(newStagePings(rows, {}, {}).map((p) => `${p.key}:${p.stage}`), ['m90:m1:90']);
  assert.strictEqual(newStagePings(rows, { 'm90:m1': [90] }, {}).length, 0);
  const contacted = recordContact({}, 'm90', 'm1', 90, NOW, 'l:2025-09-08');
  assert.strictEqual(visibleRows(rows, contacted).memberReach.length, 0);
  const newSpell = mk('2025-09-22');
  assert.strictEqual(visibleRows(newSpell, contacted).memberReach.length, 1, 'a new spell stands again');
});

check('new rules: ping lines for the new stages read back through the bare-post parse', () => {
  assert.strictEqual(PANEL_TEXT.pingItem('Gamma', 'guest', 30), 'Gamma (guest reach-out, day 30)');
  assert.strictEqual(PANEL_TEXT.pingItem('Gamma', 'guest', 14), 'Gamma (guest check-in, day 14)');
  assert.strictEqual(PANEL_TEXT.pingItem('Quiet', 'm90', 90), 'Quiet (member reach-out, 90 days inactive)');
  const extLine = PANEL_TEXT.pingItem('Busy', 'ext', 1, NOW + 2 * DAY);
  assert.ok(/^Busy \(guest extension, ends .+\)$/.test(extLine), extLine);
});

// Async mirror checks (kept out of the sync check() flow above)
(async () => {
  let sent = null;
  const okMsg = {
    content: 'typed words',
    author: { username: 'Louie', displayAvatarURL: () => 'https://x/l.png' },
    attachments: new Map(),
    deleted: false,
    async delete() { this.deleted = true; },
    channel: { async send(payload) { sent = payload; } },
  };
  assert.strictEqual(await replaceWithStaffEmbed(okMsg), 'replaced');
  assert.ok(okMsg.deleted);
  assert.strictEqual(sent.flags, 32768, 'the mirror carries the new-style flag');
  const mc = sent.components[0].toJSON();
  assert.strictEqual(mc.accent_color, STAFF_COLOR);
  const mtexts = [];
  const mwalk = (x) => { if (x.type === 10) mtexts.push(x.content); (x.components || []).forEach(mwalk); };
  mc.components.forEach(mwalk);
  assert.strictEqual(mtexts[0], '**Louie**');
  assert.strictEqual(mtexts[1], 'typed words');
  assert.ok(mtexts[mtexts.length - 1].startsWith('-# Staff'), 'the Staff foot line rides at the foot');

  let sentOnFailure = null;
  const failMsg = {
    content: 'keep me',
    author: { username: 'Louie', displayAvatarURL: () => undefined },
    attachments: new Map(),
    async delete() { throw new Error('Missing Permissions'); },
    channel: { async send(payload) { sentOnFailure = payload; } },
  };
  assert.strictEqual(await replaceWithStaffEmbed(failMsg), 'kept');
  assert.strictEqual(sentOnFailure, null); // never double-posted

  passed += 1;
  console.log('ok - replaceWithStaffEmbed deletes then mirrors; a failed delete keeps the original');
  console.log(`\n${passed} reminder/modmail checks passed.`);
})().catch((err) => { console.error(err); process.exit(1); });
