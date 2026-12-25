// Tests for the Quiet Roster's new card style (Dec 24, 2026,
// Surface 5 of the card-style run): the roster post stands as a
// Components V2 container, the card-service-down fallback carries
// the roster's exact words as container text, a tap on a converted
// post edits it in place, and the first tap on a pre-style post
// deletes it and posts the converted roster fresh in its place.
// Run with: node test/quiet-roster-v2-tests.js
// Stubs only: fake interactions and messages, no Discord writes,
// no writes to the real data/ (the suite runner sandboxes the tree).
const assert = require('node:assert');
const { Collection, MessageFlags } = require('discord.js');
const config = require('../src/config');
const qr = require('../src/staff/quiet-roster');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

const OWNER_ROLE = config.roles.owner;

function containerOf(payload) {
  assert.strictEqual(payload.flags, MessageFlags.IsComponentsV2, 'the post carries the new-style flag');
  assert.strictEqual(payload.embeds, undefined, 'no embeds ride on a new-style post');
  assert.strictEqual(payload.components.length, 1, 'one container');
  const c = payload.components[0].toJSON();
  assert.strictEqual(c.accent_color, 0xA31621, 'the frame is house red');
  return c;
}

function rowButtons(containerJson) {
  return containerJson.components
    .filter((part) => part.type === 1)
    .flatMap((row) => row.components.map((b) => ({
      id: b.custom_id, label: b.label, style: b.style,
      disabled: !!b.disabled, emoji: b.emoji ? b.emoji.name : null,
    })));
}

function expectedButtons(state) {
  return qr.buttonsFor(state).flatMap((r) => r.toJSON().components.map((b) => ({
    id: b.custom_id, label: b.label, style: b.style,
    disabled: !!b.disabled, emoji: b.emoji ? b.emoji.name : null,
  })));
}

const entry = (name, section, lastActive, all) => ({
  userId: name, name, section, lastActive, all, d28: all, d14: all,
});
const ROSTER = {
  friends: [entry('Never Friend', 'friends', null, { m: 0, v: 0, c: 0 })],
  guests: [],
  members: [entry('Stale Member', 'members', '2026-11-22', { m: 12, v: 3600, c: 2 })],
};
const COVERAGE = { messagesSince: '2026-11-20', voiceSince: '2026-12-11', ccSince: '2026-11-16' };
const bodyFor = (section = 'members', page = 1) => qr.buildCardBody({
  guildName: 'Oath Forsaken', section, window: 'all', page, roster: ROSTER, coverage: COVERAGE,
});

test('card payload: picture in the gallery slot, divider, the same buttons buttonsFor makes', () => {
  const body = bodyFor('members');
  const files = [{ name: 'quiet-roster.png' }];
  const state = { section: body.section, window: body.window, page: body.page, pages: body.pages };
  const payload = qr.buildPayload(body, files, qr.buttonsFor(state));
  assert.strictEqual(payload.files, files, 'the card picture rides as the file');
  const c = containerOf(payload);
  assert.strictEqual(c.components[0].type, 12, 'first part is the media gallery');
  assert.strictEqual(c.components[0].items[0].media.url, 'attachment://quiet-roster.png');
  assert.strictEqual(c.components[1].type, 14, 'a divider under the picture');
  assert.deepStrictEqual(rowButtons(c), expectedButtons(state), 'every button stands, in order');
});

test('buttons inside the container: the active tab is Primary, Prev/Next carry their emoji and edge disabling', () => {
  const body = bodyFor('guests');
  const state = { section: 'guests', window: 'all', page: 1, pages: 3 };
  const c = containerOf(qr.buildPayload(body, [{ name: 'quiet-roster.png' }], qr.buttonsFor(state)));
  const btns = rowButtons(c);
  assert.deepStrictEqual(btns.slice(0, 4).map((b) => b.label),
    ['Friends of the Clan', 'Guests', 'Members', 'Gone Quiet']);
  assert.strictEqual(btns[1].style, 1, 'the active Guests tab is Primary');
  assert.strictEqual(btns[0].style, 2, 'an inactive tab is Secondary');
  assert.strictEqual(btns[3].id, 'quiet:s:gonequiet:all:1');
  const nav = btns.slice(4);
  assert.deepStrictEqual(nav.map((b) => b.label), ['All-time', 'Prev', 'Next', 'Refresh']);
  assert.strictEqual(nav[1].emoji, '◀️');
  assert.strictEqual(nav[1].disabled, true, 'no Prev on page 1');
  assert.strictEqual(nav[2].emoji, '▶️');
  assert.strictEqual(nav[2].disabled, false, 'Next is live when more pages stand');
  const last = rowButtons(containerOf(qr.buildPayload(body, [{ name: 'x.png' }],
    qr.buttonsFor({ section: 'guests', window: 'all', page: 3, pages: 3 })))).slice(4);
  assert.strictEqual(last[1].disabled, false, 'Prev is live on the last page');
  assert.strictEqual(last[2].disabled, true, 'no Next on the last page');
});

test('text fallback: every word of the fallback embed stands as container text, footer included', () => {
  const body = bodyFor('gonequiet');
  const payload = qr.buildPayload(body, null, qr.buttonsFor({ section: body.section, window: body.window, page: body.page, pages: body.pages }));
  assert.deepStrictEqual(payload.files, [], 'the fallback drops the picture');
  const c = containerOf(payload);
  const text = c.components[0];
  assert.strictEqual(text.type, 10, 'first part is a text display');
  const embed = qr.quietFallbackEmbed(body).toJSON();
  assert.strictEqual(text.content,
    `## ${embed.title}\n\n${embed.description}\n\n${embed.footer.text}`,
    'the words are the fallback embed words, unchanged');
  assert.ok(text.content.includes('Never Friend (Friends of the Clan)'), 'the Gone Quiet row names the standing');
  assert.ok(text.content.includes('last active never'), 'the never-active row reads never');
  assert.ok(text.content.includes('The card service is down right now, so this is the plain version.'), 'the footer line stands');
  assert.strictEqual(c.components[1].type, 14, 'a divider still stands over the buttons');
  assert.strictEqual(rowButtons(c).length, 8, 'the tabs and nav buttons still stand');
});

test('text fallback: an empty section carries its empty line and no RSN anywhere', () => {
  const body = qr.buildCardBody({
    guildName: 'G', section: 'guests', window: 'all', page: 1,
    roster: { friends: [], guests: [], members: [] }, coverage: {},
  });
  const c = containerOf(qr.buildPayload(body, null, qr.buttonsFor({ section: 'guests', window: 'all', page: 1, pages: 1 })));
  assert.ok(c.components[0].content.includes('No one is in this section.'));
});

// ---- The two tap shapes -------------------------------------------------

const memberOf = (roleIds) => ({ roles: { cache: new Collection(roleIds.map((r) => [r, { id: r }])) } });
const fakeGuild = () => {
  const cache = new Collection();
  cache.set('100000000000000001', {
    id: '100000000000000001', displayName: 'Owner',
    user: { bot: false }, roles: { cache: new Collection() },
  });
  return { id: config.guildId, name: 'Oath Forsaken', members: { cache, fetch: async () => cache } };
};
const ixOf = (customId, extra = {}) => {
  const log = { replies: [], edits: [], sent: [], followUps: [], deleted: 0, defersUpdate: 0 };
  return {
    log, customId,
    guildId: config.guildId,
    member: memberOf([OWNER_ROLE]),
    user: { id: 'U1', tag: 'tester' },
    client: {},
    guild: fakeGuild(),
    channel: { send: async (p) => { log.sent.push(p); return { id: 'NEW1' }; } },
    message: extra.message,
    reply: async (p) => { log.replies.push(p); },
    deferReply: async () => {},
    deferUpdate: async () => { log.defersUpdate++; },
    editReply: async (p) => { log.edits.push(p); },
    followUp: async (p) => { log.followUps.push(p); },
  };
};

test('tap on a converted post: edits in place, nothing deleted, nothing posted', async () => {
  const message = {
    flags: { has: (f) => f === MessageFlags.IsComponentsV2 },
    delete: async () => { throw new Error('a converted post is never deleted by a tap'); },
  };
  const ix = ixOf('quiet:s:friends:all:1', { message });
  await qr.handleQuietRosterButton(ix);
  assert.strictEqual(ix.log.defersUpdate, 1, 'the tap is acknowledged first');
  assert.strictEqual(ix.log.edits.length, 1, 'the converted post is edited in place');
  containerOf(ix.log.edits[0]);
  assert.strictEqual(ix.log.sent.length, 0);
  assert.strictEqual(ix.log.followUps.length, 0);
});

test('tap on a pre-style post: deleted once and the converted roster posts fresh in the thread', async () => {
  const log = { deleted: 0 };
  const message = {
    flags: { has: () => false },
    delete: async () => { log.deleted++; },
  };
  const ix = ixOf('quiet:s:guests:all:1', { message });
  await qr.handleQuietRosterButton(ix);
  assert.strictEqual(log.deleted, 1, 'the pre-style post is deleted');
  assert.strictEqual(ix.log.edits.length, 0, 'the new style is never edited into the old post');
  assert.strictEqual(ix.log.sent.length, 1, 'one converted roster posts');
  const c = containerOf(ix.log.sent[0]);
  const btns = rowButtons(c);
  assert.strictEqual(btns[1].style, 1, 'the tap lands on the Guests tab, as the button asked');
});

test('tap on a pre-style post whose delete fails: nothing posts, the failure is a private follow-up', async () => {
  const message = {
    flags: { has: () => false },
    delete: async () => { throw new Error('Missing Permissions'); },
  };
  const ix = ixOf('quiet:s:members:all:1', { message });
  await qr.handleQuietRosterButton(ix);
  assert.strictEqual(ix.log.sent.length, 0, 'no duplicate roster lands');
  assert.strictEqual(ix.log.edits.length, 0);
  assert.strictEqual(ix.log.followUps.length, 1, 'the failure surfaces privately');
  assert.strictEqual(ix.log.followUps[0].ephemeral, true);
});

test('post door: an owner tap posts the roster in the new style and answers posted', async () => {
  const ix = ixOf('octl:quiet');
  ix.deferReply = async () => { ix.log.defers = (ix.log.defers || 0) + 1; };
  ix.editReply = async (p) => { ix.log.edits.push(p); };
  await qr.postQuietRoster(ix);
  assert.strictEqual(ix.log.sent.length, 1, 'one roster message posted to the thread');
  containerOf(ix.log.sent[0]);
  assert.strictEqual(ix.log.edits[0], 'Quiet roster posted.');
});

(async () => {
  for (const t of queue) await t();
  console.log(`\nquiet-roster-v2: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
