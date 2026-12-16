// Tests for the reminder panel (src/reminder-panel.js) and modmail
// (src/modmail.js). Run with: node test/reminder-modmail-tests.js
// Pure logic only. No Discord connection needed.

const assert = require('node:assert');
const config = require('../src/config');
const {
  stageFor,
  computeRows,
  newStagePings,
  prunePinged,
  recordContact,
  contactedStage,
  pruneContacted,
  canMarkContact,
  contactButtonId,
  buildContactRows,
  trackedPeople,
  NOT_APPLIED_STAGES,
  GUEST_STAGES,
  GONE_QUIET_MARKS,
  goneQuietMark,
  computeGoneQuiet,
  newGoneQuietPings,
  goneQuietSentFromRows,
  buildGoneQuietPingMessage,
  fmtDayLong,
} = require('../src/reminder-panel');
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
} = require('../src/modmail');
const { buildEmbed, buildPingMessage, PANEL_COLOR, whoOf, displayNameOf, pingTarget } = require('../src/reminder-panel');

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
  assert.strictEqual(stageFor(NOW - 1 * DAY, NOT_APPLIED_STAGES, NOW), 1);
  assert.strictEqual(stageFor(NOW - 5 * DAY, NOT_APPLIED_STAGES, NOW), 3);
  assert.strictEqual(stageFor(NOW - 30 * DAY, NOT_APPLIED_STAGES, NOW), 7);
  assert.strictEqual(stageFor(NOW - 13 * DAY, GUEST_STAGES, NOW), 7);
  assert.strictEqual(stageFor(NOW - 14 * DAY, GUEST_STAGES, NOW), 14);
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
    joinDateFor: () => NOW - 4 * DAY,
    now: NOW,
  });
  assert.strictEqual(rows.notApplied.length, 1);
  assert.strictEqual(rows.notApplied[0].userId, 'u1');
  assert.strictEqual(rows.notApplied[0].stage, 3); // first-ever join date wins over joinedAt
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
  assert.strictEqual(rows.guests[0].stage, 7);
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
    notApplied: [{ userId: '264600770576384000', stage: 1, since: NOW - DAY }],
    guests: [],
  }).toJSON();
  assert.ok(e.description.includes('**1.** **264600770576384000** — day 1'));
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
check('newStagePings fires each crossed stage once, then never again', () => {
  const rows = { notApplied: [{ userId: 'u1', stage: 3 }], guests: [{ userId: 'g1', stage: 14 }] };
  const first = newStagePings(rows, {});
  assert.deepStrictEqual(first.map((p) => `${p.key}:${p.stage}`), ['na:u1:1', 'na:u1:3', 'guest:g1:3', 'guest:g1:7', 'guest:g1:14']);
  const pinged = { 'na:u1': [1, 3], 'guest:g1': [3, 7, 14] };
  assert.strictEqual(newStagePings(rows, pinged).length, 0);
  const later = newStagePings({ notApplied: [{ userId: 'u1', stage: 7 }], guests: [] }, pinged);
  assert.deepStrictEqual(later.map((p) => p.stage), [7]);
});

check('prunePinged drops people no longer tracked', () => {
  const rows = { notApplied: [{ userId: 'u1', stage: 1 }], guests: [] };
  const out = prunePinged(rows, { 'na:u1': [1], 'na:gone': [1, 3], 'guest:gone': [3] });
  assert.deepStrictEqual(out, { 'na:u1': [1] });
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
check('staff DM embed: red, server author, typed words only, no staff identity', () => {
  const e = buildStaffDmEmbed({ guildName: 'Oath Forsaken', guildIcon: 'https://x/i.png', text: 'hello there' }).toJSON();
  assert.strictEqual(e.color, STAFF_COLOR);
  assert.strictEqual(e.author.name, 'Oath Forsaken Staff');
  assert.strictEqual(e.author.icon_url, 'https://x/i.png');
  assert.strictEqual(e.description, 'hello there');
  assert.strictEqual(e.footer.text, 'Oath Forsaken');
  assert.ok(e.timestamp);
  assert.ok(!JSON.stringify(e).includes('the owner'));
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
    notApplied: [{ userId: '111', name: 'NoBody', rsn: null, stage: 1, since: NOW - DAY }],
    guests: [{ userId: '222', name: 'Gamma', rsn: 'Bud Curzon', stage: 3, since: NOW - 3 * DAY }],
  }).toJSON();
  assert.strictEqual(e.color, PANEL_COLOR);
  assert.strictEqual(e.color, 0x6b0e0e); // Zamorak red, the CC Rank Checklist panel's colour
  assert.strictEqual(e.fields, undefined);
  // One line per person, every fact folded in; numbering runs
  // continuously across the two button-bearing sections, so the
  // guest is entry 2 here, not a second entry 1.
  assert.strictEqual(e.description, [
    '**Not applied yet**',
    `**1.** **NoBody** <@111> — day 1 · joined <t:${Math.floor((NOW - DAY) / 1000)}:R>`,
    '',
    '**Guests to check in with**',
    `**2.** **Gamma** <@222> [Bud Curzon] — day 3 · guest since <t:${Math.floor((NOW - 3 * DAY) / 1000)}:R>`,
  ].join('\n'));
  assert.strictEqual(e.footer, undefined); // the checklist carries no instruction footer; neither does this panel
  assert.strictEqual(e.timestamp, undefined);
});

check('reminder panel embed: empty state is the one-line CC-style all-clear', () => {
  const e = buildEmbed({ notApplied: [], guests: [] }).toJSON();
  assert.strictEqual(e.description, '⛧ All caught up. Nobody is waiting on a check-in.');
  assert.strictEqual(e.fields, undefined);
});

check('grouped ping: one message, ping target mentioned once, tracked people never mentioned', () => {
  const pings = [
    { key: 'na:1', kind: 'na', userId: '1', stage: 1 },
    { key: 'guest:2', kind: 'guest', userId: '2', stage: 3 },
  ];
  const msg = buildPingMessage(pings, '<@999>', (id) => ({ 1: 'Fresh', 2: 'Gamma' }[id]));
  assert.strictEqual((msg.match(/<@999>/g) || []).length, 1);
  assert.ok(!msg.includes('<@1>') && !msg.includes('<@2>'));
  assert.ok(msg.includes('Fresh (not applied, day 1)'));
  assert.ok(msg.includes('Gamma (guest check-in, day 3)'));
  assert.strictEqual(buildPingMessage([], '<@999>', () => 'x'), null);
});

check('ping target: the configured role leads; the owner joins only when he lacks the role', () => {
  const owner = config.reminders.pingUserId;
  const roleId = config.reminders.pingRoleId;
  assert.ok(owner && roleId, 'the live config carries both ping ids');
  const memberWith = (has) => ({ roles: { cache: { has: (id) => id === roleId && has } } });
  // Owner holds the role: role mention only.
  let t = pingTarget(new Map([[owner, memberWith(true)]]));
  assert.strictEqual(t.lead, `<@&${roleId}>`);
  assert.deepStrictEqual(t.allowedMentions, { roles: [roleId] });
  // Owner lacks the role: role + owner mentions.
  t = pingTarget(new Map([[owner, memberWith(false)]]));
  assert.strictEqual(t.lead, `<@&${roleId}> <@${owner}>`);
  assert.deepStrictEqual(t.allowedMentions, { roles: [roleId], users: [owner] });
  // Membership unreadable: owner mentioned too, rather than risk silence.
  t = pingTarget(new Map());
  assert.strictEqual(t.lead, `<@&${roleId}> <@${owner}>`);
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

check('reminder panel embed: the Gone quiet section renders name-first with standing and last active', () => {
  const lastActive = dayStr(NOW - 60 * DAY);
  const e = buildEmbed({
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
  assert.strictEqual(e.description, [
    '**Gone quiet**',
    `**1.** **Berk** <@333> [Berkawits] — 60 days quiet (last active ${fmtDayLong(lastActive)}) · Member`,
    `**2.** **Limp** <@444> [sheslimp] — 95 days quiet (never active) · Friend of the Clan`,
  ].join('\n'));
});

check('reminder panel embed: no Gone quiet rows, no Gone quiet section', () => {
  const e = buildEmbed({ notApplied: [], guests: [], goneQuiet: [] }).toJSON();
  assert.strictEqual(e.description, '⛧ All caught up. Nobody is waiting on a check-in.');
});

// ---- panel restyle (Dec 11, 2026) -------------------------------------------
check('modmail panel: CC Updater shape - blood red kept, one description, no fields, Start button intact', () => {
  const p = panelPayload();
  const e = p.embeds[0].toJSON();
  assert.strictEqual(e.color, 0xA31621); // house blood red, the modmail identity colour - NOT Zamorak red
  assert.strictEqual(e.color, STAFF_COLOR);
  assert.strictEqual(e.title, '⛧ Modmail ⛧');
  assert.ok(!e.fields || !e.fields.length, 'panel must carry no embed fields');
  const expected = [
    TEXT.panelBody,
    '',
    `**${TEXT.panelHowTitle}**`,
    '⛧ Type in the thread and it goes to their DMs.',
    '',
    '⛧ Their replies come back to the same thread.',
    '',
    '⛧ Lines starting with // stay in the thread.',
  ].join('\n');
  assert.strictEqual(e.description, expected);
  assert.strictEqual(e.footer.text, 'Messages are anonymous to the member.');
  assert.ok(!e.timestamp, 'panel carries no timestamp, like the family panels');
  const btn = p.components[0].components[0].toJSON();
  assert.strictEqual(btn.custom_id, 'modmail:start');
  assert.strictEqual(btn.label, 'Start modmail');
});

// ---- four upgrades (Dec 10, 2026) -------------------------------------------
check('modmail log channel is the real Mod-Log, never the channels.modLog trap', () => {
  assert.strictEqual(modmailLogChannelId(), '1558881164452696105');
  assert.notStrictEqual(modmailLogChannelId(), config.channels.modLog);
});

check('opened DM embed: server author, the one approved system text, staff colour', () => {
  const e = buildOpenedDmEmbed({ guildName: 'Oath Forsaken', guildIcon: 'https://x/i.png' }).toJSON();
  assert.strictEqual(e.color, STAFF_COLOR);
  assert.strictEqual(e.author.name, 'Oath Forsaken');
  assert.strictEqual(e.author.icon_url, 'https://x/i.png');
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
  assert.deepStrictEqual(later.map((p) => p.stage), [7]);
  const guestContacted = recordContact({}, 'guest', 'g1', 3, NOW);
  const guestLater = newStagePings({ notApplied: [], guests: [{ userId: 'g1', stage: 14 }] }, {}, guestContacted);
  assert.deepStrictEqual(guestLater.map((p) => p.stage), [7, 14]);
});

check('contact marks compose with the pinged memory, not instead of it', () => {
  const contacted = recordContact({}, 'na', 'u1', 1, NOW);
  const out = newStagePings({ notApplied: [{ userId: 'u1', stage: 7 }], guests: [] }, { 'na:u1': [3] }, contacted);
  assert.deepStrictEqual(out.map((p) => p.stage), [7]);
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

check('contact buttons carry kind and userId, label carries the entry number, five to a row', () => {
  assert.strictEqual(contactButtonId('guest', '42'), 'remind:contact:guest:42');
  const people = [
    { kind: 'na', userId: '1', num: 1 }, { kind: 'na', userId: '2', num: 2 }, { kind: 'guest', userId: '3', num: 3 },
    { kind: 'guest', userId: '4', num: 4 }, { kind: 'guest', userId: '5', num: 5 }, { kind: 'guest', userId: '6', num: 6 },
  ];
  const rows = buildContactRows(people).map((r) => r.toJSON());
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].components.length, 5);
  assert.strictEqual(rows[1].components.length, 1);
  const first = rows[0].components[0];
  assert.strictEqual(first.custom_id, 'remind:contact:na:1');
  assert.strictEqual(first.label, 'Mark contacted 1');
  assert.strictEqual(rows[0].components[2].label, 'Mark contacted 3');
  assert.strictEqual(rows[1].components[0].label, 'Mark contacted 6');
  // No number supplied: the plain label, never a dangling number.
  const bare = buildContactRows([{ kind: 'guest', userId: '9' }]).map((r) => r.toJSON());
  assert.strictEqual(bare[0].components[0].label, 'Mark contacted');
  assert.deepStrictEqual(buildContactRows([]), []);
});

check('trackedPeople lists not-applied then guests, in panel order, numbered as the panel prints them', () => {
  const rows = { notApplied: [{ userId: 'a' }, { userId: 'b' }], guests: [{ userId: 'c' }] };
  assert.deepStrictEqual(trackedPeople(rows), [
    { kind: 'na', userId: 'a', num: 1 }, { kind: 'na', userId: 'b', num: 2 }, { kind: 'guest', userId: 'c', num: 3 },
  ]);
});

check('button numbers and panel line numbers agree, entry for entry', () => {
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
  const labels = buildContactRows(trackedPeople(rows)).flatMap((r) => r.toJSON().components.map((c) => c.label));
  assert.deepStrictEqual(labels, ['Mark contacted 1', 'Mark contacted 2', 'Mark contacted 3']);
});

check('panel rows fold the contacted state into the same line, only for marked people', () => {
  const contacted = recordContact({}, 'guest', '222', 3, NOW - 2 * DAY);
  const e = buildEmbed({
    notApplied: [{ userId: '111', stage: 1, since: NOW - DAY }],
    guests: [{ userId: '222', stage: 3, since: NOW - 3 * DAY }],
  }, contacted).toJSON();
  const desc = e.description;
  assert.ok(desc.includes(`· contacted <t:${Math.floor((NOW - 2 * DAY) / 1000)}:R>`));
  assert.strictEqual((desc.match(/contacted/g) || []).length, 1);
  assert.ok(!desc.includes('\nContacted')); // no second line: the note rides the entry's own line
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
  const embed = sent.embeds[0].toJSON();
  assert.strictEqual(embed.color, STAFF_COLOR);
  assert.strictEqual(embed.author.name, 'Louie');
  assert.strictEqual(embed.description, 'typed words');
  assert.strictEqual(embed.footer.text, 'Staff');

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
