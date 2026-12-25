// Tests for the community surfaces in Discord's new card style
// (Surface 14): the bounty board post and claim thread post, the
// bump tool panel and reminder, the suggestions panels and
// suggestion post, the event roster post, and the role-sync render
// behind the Owner Controls Sync seniority answer. Every payload
// carries flag 32768, no embeds, no content field beside the flag,
// one house-red container, every word carried from its classic
// source, and its buttons inside the frame on their standing ids.
// Run with: node test/community-v2-tests.js
// Stubs only: no Discord, no network, no data/ reads or writes.
const assert = require('node:assert');

const bounty = require('../src/community/bounty');
const bump = require('../src/community/bump-tool');
const sugg = require('../src/community/suggestions');
const roster = require('../src/community/roster');
const roleSync = require('../src/ranks/role-sync-panel');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const containerOf = (p) => p.components[0].toJSON();
const textsOf = (p) => containerOf(p).components.filter((x) => x.type === 10).map((x) => x.content);
const rowsOf = (p) => containerOf(p).components.filter((x) => x.type === 1);
const buttonIds = (p) => rowsOf(p).flatMap((r) => r.components.map((b) => b.custom_id));

function assertCardShape(p, allowedMentions) {
  assert.strictEqual(p.flags, 32768, 'Components V2 flag');
  assert.deepStrictEqual(p.embeds, [], 'no embeds (the empty field also clears old embeds on an edit)');
  assert.ok(!p.content, 'no content field beside the flag');
  const c = containerOf(p);
  assert.strictEqual(c.type, 17);
  assert.strictEqual(c.accent_color, 0xA31621, 'house red frame');
  if (allowedMentions) assert.deepStrictEqual(p.allowedMentions, allowedMentions);
}

// ---- Bounty ---------------------------------------------------------------
const BOUNTY = {
  target: 'Infernal Cape', location: 'The Inferno', threat: 'Easy', lane: 'PvM',
  winners: 1, proof: { type: 'drop', target: 'Infernal cape', amount: null },
  pet: false, blurb: null, winLine: null, days: 7,
  wiki: 'https://oldschool.runescape.wiki/w/Infernal_cape', image: null,
  active: true, winnerId: null, winnerIds: [], createdAt: 1700000000000,
  expiresAt: 1700604800000, createdBy: '111',
};

test('bounty board payload, poster up: ping line first, words, poster in gallery, buttons inside', () => {
  const p = bounty.boardPayload(BOUNTY, { bountyId: '222', png: Buffer.from([0x89, 0x50]), rewardRoleId: '333' });
  assertCardShape(p, { roles: ['1566342297082269787'] });
  const texts = textsOf(p);
  assert.strictEqual(texts[0], '<@&1566342297082269787>', 'the notify ping line is the frame first text');
  const all = texts.join('\n');
  assert.ok(all.includes('⛧ **A new contract: Infernal Cape** ⛧'));
  assert.ok(all.includes('The drop has to be earned after the contract posts. First hunter back with the drop takes the title.'));
  assert.ok(all.includes('Reward: <@&333>'));
  assert.ok(all.includes('⏳ Closes <t:1700604800:R>'));
  const gallery = containerOf(p).components.find((x) => x.type === 12);
  assert.ok(gallery, 'the poster stands in the gallery');
  assert.strictEqual(gallery.items[0].media.url, 'attachment://bounty-poster.png');
  assert.strictEqual(p.files[0].name, 'bounty-poster.png');
  assert.deepStrictEqual(buttonIds(p), ['bounty:claim:222', undefined]);
  const wiki = rowsOf(p)[0].components[1];
  assert.strictEqual(wiki.url, BOUNTY.wiki);
  assert.strictEqual(wiki.label, 'Wiki Link');
});

test('bounty board payload, card down and closed: words as text, stamp at the foot, no buttons', () => {
  const p = bounty.boardPayload(BOUNTY, { bountyId: '222', png: null, statusText: 'Contract closed.', close: true, rewardRoleId: '333' });
  assertCardShape(p);
  assert.deepStrictEqual(p.files, []);
  assert.deepStrictEqual(p.attachments, []);
  const texts = textsOf(p);
  assert.strictEqual(texts[texts.length - 1], '-# Contract closed.');
  assert.deepStrictEqual(buttonIds(p), [], 'a close carries no buttons');
});

test('bounty claim thread payload: ping line first with owner and Inquisitor, words, four review buttons', () => {
  const p = bounty.claimThreadPayload({
    bounty: BOUNTY, claimerId: '444', pingUserId: '555', pingRoleId: '1558578613404696596', threadId: '666',
  });
  assertCardShape(p, { users: ['444', '555'], roles: ['1558578613404696596'] });
  const texts = textsOf(p);
  assert.strictEqual(texts[0], '<@555> New bounty claim. <@&1558578613404696596>');
  const all = texts.join('\n');
  assert.ok(all.includes('<@444> is submitting proof for **Infernal Cape**.'));
  assert.ok(all.includes('Post your screenshot here. The drop has to be from after the contract was posted.'));
  assert.ok(all.includes('Proof: Drop: Infernal cape (the drop must land after the post date)'));
  assert.ok(all.includes('Press Done - Check My Proof and the bot checks the clan feeds for the drop. Staff cross-check and make the final call.'));
  assert.deepStrictEqual(buttonIds(p), ['bounty:done:666', 'bounty:grant:666', 'bounty:reject:666', 'bounty:lock:666']);
  const labels = rowsOf(p)[0].components.map((b) => b.label);
  assert.deepStrictEqual(labels, ['Done - Check My Proof', 'Grant Winnings', 'Reject', 'Lock & Archive Thread']);
});

test('bounty claim thread payload, no pings configured: no ping line, claimer mention only', () => {
  const p = bounty.claimThreadPayload({
    bounty: { ...BOUNTY, proof: null }, claimerId: '444', pingUserId: null, pingRoleId: null, threadId: '666',
  });
  assertCardShape(p, { users: ['444'], roles: [] });
  assert.ok(textsOf(p)[0].startsWith('<@444> is submitting proof'));
});

// ---- Bump tool --------------------------------------------------------------
const BUMP_STATE = {
  lastBumpedAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
  lastBumpedBy: 'u1',
  counts: { u1: 14, u2: 11 },
  names: { u1: 'InventedIron', u2: 'Kagaku' },
};

test('bump panel payload: every word from the embed source, button inside the frame', () => {
  const p = bump.publicPanelPayload(BUMP_STATE);
  assertCardShape(p, { parse: [] });
  const emb = bump.publicPanelEmbed(BUMP_STATE).toJSON();
  const all = textsOf(p).join('\n');
  assert.ok(all.startsWith(`## ${emb.title}`));
  assert.ok(all.includes(emb.description), 'the description carries word for word');
  assert.ok(all.includes('Status: \u{1F7E2} **Ready to bump**'));
  assert.deepStrictEqual(buttonIds(p), ['bump:done']);
});

test('bump reminder payload: ping line first, the words, the button, mentions as before', () => {
  const p = bump.reminderPayload('1575970815638241321', null);
  assertCardShape(p, { roles: ['1575970815638241321'] });
  const texts = textsOf(p);
  assert.strictEqual(texts[0], '<@&1575970815638241321>');
  assert.ok(texts.join('\n').includes('**Bump time.** Open the clan thread and check the last post is at least 2 hours old.'));
  assert.ok(texts.join('\n').includes('Invite link: https://discord.gg/GWyKhrJwHH'));
  assert.deepStrictEqual(buttonIds(p), ['bump:done']);
  const noPing = bump.reminderPayload(undefined, undefined);
  assertCardShape(noPing, { parse: [] });
  assert.ok(textsOf(noPing)[0].startsWith('\u{1F4E3} **Bump time.**'));
});

// ---- Suggestions --------------------------------------------------------------
test('suggestions panel payload: heading, body word for word, both buttons inside', () => {
  const p = sugg.suggestPanelPayload();
  assertCardShape(p, { parse: [] });
  const all = textsOf(p).join('\n');
  assert.ok(all.startsWith('## ⛧ Suggestions ⛧'));
  assert.ok(all.includes('Got an idea for the clan? Events, channels, bots, anything.\n\nThe clan votes on it.'));
  assert.deepStrictEqual(buttonIds(p), ['suggest:open', 'suggest:open:anon']);
});

test('event suggestions panel payload: heading, body word for word, both buttons inside', () => {
  const p = sugg.eventSuggestPanelPayload();
  assertCardShape(p, { parse: [] });
  const emb = sugg.eventSuggestPanelEmbed().toJSON();
  const all = textsOf(p).join('\n');
  assert.ok(all.includes(emb.description), 'the description carries word for word');
  assert.deepStrictEqual(buttonIds(p), ['suggest:open:events', 'suggest:open:events:anon']);
});

test('suggestion post payload: title heading, details, footer line and time at the foot, no buttons', () => {
  const p = sugg.suggestionPayload({ title: 'More bank space', details: 'We need it for the clan bank.', anon: false, displayName: 'InventedIron', at: 1700000000000 });
  assertCardShape(p, { parse: [] });
  const texts = textsOf(p);
  assert.ok(texts[0].startsWith('## More bank space'));
  assert.ok(texts[0].includes('We need it for the clan bank.'));
  assert.strictEqual(texts[texts.length - 1], '-# Suggested by InventedIron · <t:1700000000:f>');
  assert.deepStrictEqual(buttonIds(p), []);
  const anon = sugg.suggestionPayload({ title: 'Secret', details: 'Shh.', anon: true, displayName: 'InventedIron', at: 1700000000000 });
  assert.ok(textsOf(anon)[textsOf(anon).length - 1].startsWith('-# Submitted anonymously'));
});

// ---- Roster --------------------------------------------------------------
test('roster payload: heading, role lines and total word for word, five buttons inside', () => {
  const p = roster.rosterPayload('Friday Mass', { u1: 'Tank', u2: 'DPS', u3: null }, 'abc123');
  assertCardShape(p, { parse: [] });
  const emb = roster.rosterEmbed('Friday Mass', { u1: 'Tank', u2: 'DPS', u3: null }).toJSON();
  const all = textsOf(p).join('\n');
  assert.ok(all.startsWith(`## ${emb.title}`));
  assert.ok(all.includes(emb.description), 'the description carries word for word');
  assert.ok(all.includes('**Tank** (1): <@u1>'));
  assert.ok(all.includes('**Unassigned** (1): <@u3>'));
  assert.ok(all.includes('*3 signed up - click to join, pick your role*'));
  assert.deepStrictEqual(buttonIds(p), ['roster:join:abc123', 'roster:role:abc123:tank', 'roster:role:abc123:dps', 'roster:role:abc123:learner', 'roster:leave:abc123']);
});

// ---- Role sync --------------------------------------------------------------
test('role-sync payload: all-clear words, footer at the foot, no buttons', () => {
  const state = { version: 2, messageId: null, channelId: null, page: 0, open: {}, recent: [] };
  const p = roleSync.buildPayload(state, 1700000000, 'Seniority ranks synced.');
  assertCardShape(p, { parse: [] });
  const texts = textsOf(p);
  assert.strictEqual(texts[0], 'Seniority ranks synced.');
  const all = texts.join('\n');
  assert.ok(all.includes('## ⛧ Role Sync ⛧'));
  assert.ok(all.includes('All caught up. Roles and records match.'));
  assert.strictEqual(texts[texts.length - 1], '-# Fix opens their record. A row clears once roles and record agree.');
  assert.deepStrictEqual(buttonIds(p), []);
});

test('role-sync payload: an open flag line and its Fix button inside the frame', () => {
  const state = {
    version: 2, messageId: null, channelId: null, page: 0,
    open: { 'demotion:u9': { action: 'demotion', userId: 'u9', since: 1699999900 } },
    recent: [{ action: 'promote', userId: 'u8', at: 1699999950, rankRemoved: false }],
  };
  const p = roleSync.buildPayload(state, 1700000000);
  assertCardShape(p, { parse: [] });
  const all = textsOf(p).join('\n');
  assert.ok(all.includes(roleSync.TEXT.flag.demotion(1, 'u9', 1699999900)));
  assert.ok(all.includes(roleSync.TEXT.recent.promote('u8', 1699999950)));
  assert.deepStrictEqual(buttonIds(p), ['rsync:fix:u9']);
  const btn = rowsOf(p)[0].components[0];
  assert.strictEqual(btn.label, 'Fix 1');
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
