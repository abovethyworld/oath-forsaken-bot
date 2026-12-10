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
  NOT_APPLIED_STAGES,
  GUEST_STAGES,
} = require('../src/reminder-panel');
const {
  shouldRelayThreadMessage,
  relayText,
  threadNameFor,
  conversationForThread,
  buildStaffDmEmbed,
  buildStaffThreadEmbed,
  buildUserRelayEmbed,
  buildHeaderEmbed,
  STAFF_COLOR,
  USER_COLOR,
} = require('../src/modmail');
const { buildEmbed, buildPingMessage, PANEL_COLOR } = require('../src/reminder-panel');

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

check('header embed carries the user info the reference bots show', () => {
  const e = buildHeaderEmbed({
    user: { id: '42', username: 'someone', avatarUrl: 'https://x/a.png', createdTimestamp: 1700000000000 },
    member: { joinedTimestamp: 1790000000000, roleMentions: ['<@&1>'] },
    standing: { standing: 'guest', at: 1796000000000 },
    openedBy: 'staff',
  }).toJSON();
  const names = e.fields.map((f) => f.name);
  for (const want of ['Member', 'User ID', 'Account created', 'Joined server', 'Roles', 'Standing']) {
    assert.ok(names.includes(want), `missing field ${want}`);
  }
  assert.strictEqual(e.thumbnail.url, 'https://x/a.png');
  assert.strictEqual(e.author.name, 'someone');
});

check('reminder panel embed: house colour, field sections, short footer, no timestamp', () => {
  const e = buildEmbed({
    notApplied: [{ userId: '111', stage: 1, since: NOW - DAY }],
    guests: [{ userId: '222', stage: 3, since: NOW - 3 * DAY }],
  }).toJSON();
  assert.strictEqual(e.color, PANEL_COLOR);
  assert.strictEqual(e.color, 0xA31621); // WOM Sync house red
  assert.deepStrictEqual(e.fields.map((f) => f.name), ['Not applied yet', 'Guests to check in with']);
  assert.strictEqual(e.footer.text, 'Nothing is sent to these members.');
  assert.strictEqual(e.timestamp, undefined);
  assert.strictEqual(e.description, undefined);
});

check('grouped ping: one message, owner mentioned once, tracked people never mentioned', () => {
  const pings = [
    { key: 'na:1', kind: 'na', userId: '1', stage: 1 },
    { key: 'guest:2', kind: 'guest', userId: '2', stage: 3 },
  ];
  const msg = buildPingMessage(pings, '999', (id) => ({ 1: 'Fresh', 2: 'Gamma' }[id]));
  assert.strictEqual((msg.match(/<@999>/g) || []).length, 1);
  assert.ok(!msg.includes('<@1>') && !msg.includes('<@2>'));
  assert.ok(msg.includes('Fresh (not applied, day 1)'));
  assert.ok(msg.includes('Gamma (guest check-in, day 3)'));
  assert.strictEqual(buildPingMessage([], '999', () => 'x'), null);
});

console.log(`\n${passed} reminder/modmail checks passed.`);
