// Tests for the member card family and command reply embeds in
// Discord's new card style (Surface 15 of the card-style run): the
// card commands' shared card-down fallback, the /profile family's
// answers, /activity, /character, the /help setup card, the Bot
// status and Application Stats answers, and the Find a Team family.
// Every payload: flag 32768, no embeds, no content field beside the
// flag (the payload's own mirrors aside, which are never sent beside
// the flag by the paths that read them), house red container, every
// word carried, buttons inside the frame on their standing ids.
// Run with: node test/member-cards-v2-tests.js
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const containerOf = (p) => (p.components[0].toJSON ? p.components[0].toJSON() : p.components[0]);
const textsOf = (p) => containerOf(p).components.filter((x) => x.type === 10).map((x) => x.content);
const rowsOf = (p) => containerOf(p).components.filter((x) => x.type === 1);
const buttonIds = (p) => rowsOf(p).flatMap((r) => r.components.map((b) => b.custom_id || b.url || ''));
const galleryOf = (p) => containerOf(p).components.find((x) => x.type === 12);

function assertCardShape(p, { mirrorContent = false } = {}) {
  assert.strictEqual(p.flags, 32768, 'Components V2 flag');
  assert.deepStrictEqual(p.embeds, [], 'no embeds');
  if (!mirrorContent) assert.ok(!p.content, 'no content field beside the flag');
  const c = containerOf(p);
  assert.strictEqual(c.type, 17, 'one container');
  assert.strictEqual(c.accent_color, 0xA31621, 'house red frame');
}

const showoff = require('../src/cards/showoff');

test('cardDownEmbed: the fallback stands as container text, words word for word', () => {
  const p = showoff.cardDownEmbed({ title: 'Casey: Zulrah', lines: ['**Kill count:** 729', '**Clan rank:** #17 of 53'] });
  assertCardShape(p);
  const all = textsOf(p).join('\n');
  assert.ok(all.startsWith('## Casey: Zulrah'));
  assert.ok(all.includes('**Kill count:** 729'));
  assert.ok(all.includes('**Clan rank:** #17 of 53'));
  const last = textsOf(p)[textsOf(p).length - 1];
  assert.strictEqual(last, '-# The card service is down right now, so this is the plain version.');
  assert.ok(!p.files || p.files.length === 0, 'no picture files ride a text-only payload');
});

test('cardDownEmbed: nothing to show keeps the plain card-down line', () => {
  assert.deepStrictEqual(showoff.cardDownEmbed({ title: 'X', lines: [] }), showoff.CARD_DOWN);
  assert.deepStrictEqual(showoff.cardDownEmbed(null), showoff.CARD_DOWN);
});

test('profileTextPayload: the text answers stand as container text with their content mirror', () => {
  const p = showoff.profileTextPayload(showoff.PROFILE_NOT_READY);
  assertCardShape(p, { mirrorContent: true });
  assert.strictEqual(p.content, showoff.PROFILE_NOT_READY);
  assert.ok(textsOf(p).join('\n').includes(showoff.PROFILE_NOT_READY));
});

test('siteCardPayload shape: a built payload carries the gallery and the link mirror', async () => {
  // No network in the suite: the payload builder is exercised through
  // its V2 picture helper, the same shape siteCardPayload returns.
  const p = showoff.v2PictureFields({ fileName: 'profile.png', firstText: '<https://oathforsaken.cc/members/casey.html>' });
  assert.strictEqual(p.flags, 32768);
  assert.ok(galleryOf(p), 'gallery stands');
  assert.strictEqual(galleryOf(p).items[0].media.url, 'attachment://profile.png');
  assert.ok(textsOf(p).join('\n').includes('<https://oathforsaken.cc/members/casey.html>'));
});

const activity = require('../src/cards/activity');

test('hubMsg: the posting door strips the content mirror, keeps flag, picture and frame', () => {
  const payload = { ...showoff.v2PictureFields({ fileName: 'profile.png', firstText: '<https://example.com/x>' }), content: '<https://example.com/x>', files: [{ name: 'profile.png' }] };
  const posted = showoff.hubMsg(payload);
  assert.strictEqual(posted.flags, 32768);
  assert.ok(!('content' in posted), 'no content field beside the flag (the live API rejects the pairing)');
  assert.deepStrictEqual(posted.files.map((f) => f.name), ['profile.png']);
  assert.strictEqual(posted.components.length, 1);
  const classic = showoff.hubMsg({ content: 'line', components: [] });
  assert.strictEqual(classic.content, 'line', 'classic payloads pass through unchanged');
});

test('activity fallback: the words stand as container text with the footer at the foot', () => {
  const body = {
    view: 'mine', name: 'Casey', msgRank: '#2', voiceRank: '#3',
    messages: { d1: 5, d7: 40, d14: 70 }, voice: { d1: 0, d7: 3600, d14: 7200 },
    cc: null, topText: [], topVoice: null,
  };
  const c = activity._test.activityContainer(body, false).toJSON();
  const texts = c.components.filter((x) => x.type === 10).map((x) => x.content).join('\n');
  assert.ok(texts.includes('## Casey — Activity'));
  assert.ok(texts.includes('**Message rank:** #2'));
  assert.ok(texts.includes('-# The card service is down right now, so this is the plain version.'));
});

test('activity card form: the picture stands in the gallery', () => {
  const c = activity._test.activityContainer({}, true).toJSON();
  const gallery = c.components.find((x) => x.type === 12);
  assert.ok(gallery, 'gallery stands');
  assert.strictEqual(gallery.items[0].media.url, 'attachment://activity.png');
});

const character = require('../src/character/character');

test('character card: name, stats, portrait and the Edit button inside the frame', () => {
  const p = character.cardPayload(
    { exists: true, name: 'Casey', portraitUrl: 'https://example.invalid/p.png', pet: 7 },
    { self: true, stats: { totalLevel: 1500, combat: 100, totalXp: 12345678 } },
  );
  assertCardShape(p);
  const all = textsOf(p).join('\n');
  assert.ok(all.includes('## Character'));
  assert.ok(all.includes('**Casey**'));
  assert.ok(all.includes('**Total level:** 1500'));
  assert.ok(all.includes('**Combat:** 100'));
  assert.ok(all.includes('**Total XP:** 12,345,678'));
  assert.ok(all.includes('-# Pet equipped'));
  assert.strictEqual(galleryOf(p).items[0].media.url, 'https://example.invalid/p.png');
  assert.deepStrictEqual(buttonIds(p), ['char:edit']);
});

test('character card: no record shows the default words and portrait, no stats block', () => {
  const p = character.cardPayload({ exists: false }, { self: false });
  assertCardShape(p);
  const all = textsOf(p).join('\n');
  assert.ok(all.includes('No character yet'));
  assert.ok(!all.includes('Total level'));
  assert.ok(galleryOf(p).items[0].media.url.endsWith('/portrait/default.png'));
  assert.deepStrictEqual(buttonIds(p), []);
});

test('character closing answers stand as container text', () => {
  const p = character.textPayload('No changes saved.');
  assertCardShape(p);
  assert.ok(textsOf(p).join('\n').includes('No changes saved.'));
});

const guide = require('../src/guide/guide');

test('setup card: title as heading, guide words in order, four buttons inside the frame', () => {
  const p = guide.setupPayload();
  assertCardShape(p);
  const embed = guide.setupEmbed().toJSON();
  const all = textsOf(p).join('\n');
  assert.ok(all.startsWith(`## ${embed.title}`));
  for (const part of embed.description.split('\n\n')) {
    assert.ok(all.includes(part), `setup words carried: ${part.slice(0, 40)}`);
  }
  const ids = buttonIds(p);
  assert.deepStrictEqual(ids, [
    'team:rsn',
    'https://oathforsaken.cc/guide/',
    'https://oathforsaken.cc/guide/safety/',
    'https://oathforsaken.cc/guide/setup-droptracker/',
  ]);
});

test('setup handler answers in the new style', async () => {
  let got = null;
  await guide.handleHelpButton({ customId: 'help:setup', user: { id: '1' }, reply: async (p) => { got = p; } });
  assert.ok(got, 'the handler replied');
  assert.strictEqual(got.flags, 32768);
  assert.strictEqual(got.ephemeral, true);
});

const recruit = require('../src/applications/recruit');

test('apply stats: no decisions in the window keeps the null answer', () => {
  assert.strictEqual(recruit.buildApplyStatsPayload('no-such-guild', 30), null);
});

const teams = require('../src/teams');

test('team panel: title, words and the five buttons inside the frame', () => {
  const p = teams.teamPanelPayload();
  assertCardShape(p);
  const all = textsOf(p).join('\n');
  assert.ok(all.includes('## ⛧ Find a Team ⛧'));
  assert.ok(all.includes('⛧ Link RSN ⛧'));
  assert.ok(all.includes('⛧ My Teams ⛧'));
  assert.deepStrictEqual(buttonIds(p), ['team:create', 'team:rsn', 'team:specs', 'team:settings', 'team:myteams']);
});

test('team settings popup: defaults words and buttons inside the frame', () => {
  const p = teams.settingsPanelPayload('test-user-no-defaults', true);
  assertCardShape(p);
  const all = textsOf(p).join('\n');
  assert.ok(all.includes('## ⛧ Team Settings ⛧'));
  assert.ok(all.includes('Your defaults. New teams you post use these.'));
  const ids = buttonIds(p);
  assert.ok(ids.includes('team:defregion'));
  assert.ok(ids.includes('team:clearall'), 'staff shape carries Clear All Teams');
  const member = teams.settingsPanelPayload('test-user-no-defaults', false);
  assert.ok(!buttonIds(member).includes('team:clearall'));
});

test('team listing: words from buildTeamEmbed, buttons inside the frame, ping line first', () => {
  const team = {
    activity: 'zulrah', organizerId: '111', members: {}, roles: null, roleMode: false,
    status: 'open', messageId: '222', channelId: '333', world: 302, region: 'US East',
    memberNames: { 111: 'Casey' },
  };
  const p = teams.listingPayload(team, { pingRoleId: '444' });
  assertCardShape(p);
  const all = textsOf(p).join('\n');
  const embed = teams.buildTeamEmbed(team, {}).toJSON();
  assert.ok(all.startsWith('<@&444>'), 'the ping line stands first');
  assert.ok(all.includes(`## ${embed.title}`));
  assert.ok(all.includes(embed.description.split('\n')[0]));
  assert.deepStrictEqual(p.allowedMentions, { roles: ['444'] });
  const ids = buttonIds(p);
  assert.ok(ids.includes('team:join:222'));
  assert.ok(ids.includes('team:close:222'));
});

test('team listing refresh form: no ping line, attachments cleared when no board draws', () => {
  const team = {
    activity: 'zulrah', organizerId: '111', members: {}, roles: null, roleMode: false,
    status: 'open', messageId: '222', channelId: '333', memberNames: { 111: 'Casey' },
  };
  const p = teams.listingPayload(team, {});
  assertCardShape(p);
  assert.ok(!textsOf(p).join('\n').includes('<@&'));
  assert.deepStrictEqual(p.attachments, []);
  assert.deepStrictEqual(p.allowedMentions, { parse: [] });
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nmember-cards-v2-tests: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
