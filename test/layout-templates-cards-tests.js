// Tests for the card-family surfaces wired into the layout store
// (src/layouts): the showoff card frames and the profile hub frame,
// the card-down plain reply, the character card, the /help menu and
// setup card, the quiet roster and the /comp answer.
//   (a) with an empty store each builder posts exactly what it built
//       before the store existed (checked against the same builder
//       with the layout door switched off), and
//   (b) the templates pack's version of each surface, stored, posts
//       with its slots filled from the builder's live values, or is
//       refused (built-in posts, the refusal is logged) where the
//       template cannot route like the built-in card.
// The pack templates are copied inline (the pack lives outside the
// repo). No network and no data-file writes: the stats read, the
// card service and the cold-seed markers are stubbed below.
// Run with: node test/layout-templates-cards-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// ---- stubs, before any card module loads ---------------------------------
const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
let cardServiceUp = true;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const u = String(url);
  // The card service is the production path or, in the sandbox
  // runner, the CARD_API_URL stub; both go down together here.
  const isCard = u.includes('/api/cards/') || (process.env.CARD_API_URL && u.startsWith(process.env.CARD_API_URL));
  if (isCard && !cardServiceUp) {
    return { ok: false, status: 500, headers: { get: () => null } };
  }
  return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.length) };
};
const wom = require('../src/cards/wom');
const STATS = {
  skills: { overall: { level: 1500 }, attack: { level: 70 }, strength: { level: 72 } },
  kc: {},
};
wom.getStats = async () => STATS;
wom.statsFetchedAt = () => null;
const store = require('../src/store');
const realLoadJsonPlain = store.loadJsonPlain;
// Every name reads as already seeded, so no cold sync runs (and no
// marker is written).
store.loadJsonPlain = (file, fallback) => (String(file).endsWith('cold-seeds.json')
  ? new Proxy({}, { get: (t, k) => (typeof k === 'string' ? Date.now() : undefined) })
  : realLoadJsonPlain(file, fallback));

const layouts = require('../src/layouts');
const showoff = require('../src/cards/showoff');
const character = require('../src/character/character');
const guide = require('../src/guide/guide');
const qr = require('../src/staff/quiet-roster');
const compHub = require('../src/competitions/comp-hub');

let passed = 0;
let failed = 0;
const queue = [];
const test = (name, fn) => queue.push({ name, fn });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-cards-'));
let health = [];
function reset() {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  health = [];
  layouts._setStoreDirForTest(dir);
  layouts._setHealthSinkForTest((key, text) => health.push({ key, text }));
}

// The same builder with the layout door switched off: what the
// builder posted before the store existed.
async function withoutStore(build) {
  const real = layouts.applyLayout;
  layouts.applyLayout = (name, built) => built;
  try { return await build(); } finally { layouts.applyLayout = real; }
}
const json = (p) => JSON.parse(JSON.stringify(p));
const box = (p) => json(p).components[0];
const idsOf = (o) => {
  const out = [];
  const walk = (x) => {
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (!x || typeof x !== 'object') return;
    if (typeof x.custom_id === 'string') out.push(x.custom_id);
    Object.values(x).forEach(walk);
  };
  walk(json(o).components);
  return out;
};
const textOf = (p) => JSON.stringify(json(p));
const refusals = () => health.filter((h) => /was refused/.test(h.text));
const unfilled = () => health.filter((h) => /names a slot the bot does not fill/.test(h.text)).map((h) => /\[([^\]]+)\]\. It was/.exec(h.text)[1]);

// Empty store: deep-equal to the door-off build, and the door itself
// reports the built-in source for the builder's own payload.
async function assertUnchanged(surface, build) {
  reset();
  const before = await withoutStore(build);
  const after = await build();
  assert.deepStrictEqual(json(after), json(before), `${surface}: unchanged with an empty store`);
  assert.strictEqual(layouts.resolveLayout(surface, after).source, 'built-in');
  assert.strictEqual(health.length, 0, `${surface}: nothing logged`);
  return after;
}

const PACK = {
  "/comp Answer": {"name":"/comp Answer (template)","payload":{"flags":32768,"embeds":[],"components":[{"type":17,"accent_color":11158049,"components":[{"type":12,"items":[{"media":{"url":"attachment://comp.png"},"description":"[Picture]"}]},{"type":14},{"type":1,"components":[{"type":2,"custom_id":"comphub:refresh:[Member ID]","label":"Refresh","style":2}]}]}],"allowed_mentions":{"parse":[]}}},
  "Quiet Roster": {"name":"Quiet Roster (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":11158049,"components":[{"type":12,"items":[{"media":{"url":"attachment://quiet-roster.png"},"description":"[Picture]"}]},{"type":10,"content":"**[Section label]** · [Window label] · Page [Page] of [Pages] · [People count] people\n• [Member name] ([Standing]) — [Message count] messages · [Clan chat count] clan chat · [Voice time] · last active [Date]"},{"type":14},{"type":1,"components":[{"type":2,"custom_id":"quiet:s:friends:[Window]:1","label":"Friends of the Clan","style":2},{"type":2,"custom_id":"quiet:s:guests:[Window]:1","label":"Guests","style":2},{"type":2,"custom_id":"quiet:s:members:[Window]:1","label":"Members","style":1},{"type":2,"custom_id":"quiet:s:gonequiet:[Window]:1","label":"Gone Quiet","style":2}]},{"type":1,"components":[{"type":2,"custom_id":"quiet:w:[Section]:[Window]:[Page]","label":"[Window label]","style":2},{"type":2,"custom_id":"quiet:p:[Section]:[Window]:[Page]","label":"Prev","style":2,"emoji":{"name":"◀️"}},{"type":2,"custom_id":"quiet:n:[Section]:[Window]:[Page]","label":"Next","style":2,"emoji":{"name":"▶️"}},{"type":2,"custom_id":"quiet:r:[Section]:[Window]:[Page]","label":"Refresh","style":2}]}]}],"allowed_mentions":{"parse":[]}}},
  "Character Card": {"name":"Character Card (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":10,"content":"## Character\n**[Member name]**\n**Total level:** [Total level]\n**Combat:** [Combat]\n**Total XP:** [Total XP]"},{"type":12,"items":[{"media":{"url":"[Picture]"}}]},{"type":10,"content":"-# Pet equipped"},{"type":14,"spacing":1,"divider":true},{"type":1,"components":[{"type":2,"style":1,"custom_id":"char:edit","label":"Edit character"}]}]}]}},
  "Cards — /compare Answer Frame": {"name":"Cards — /compare Answer Frame (template)","payload":{"files":[{"filename":"compare.png","description":"[Picture]"}],"components":[{"type":1,"components":[{"type":2,"custom_id":"cmp:overall:-:[Pair]","label":"Overall","style":4,"disabled":true},{"type":2,"custom_id":"cmp:bossbase:-:[Pair]","label":"PvM","style":2},{"type":2,"custom_id":"cmp:skills:-:[Pair]","label":"Skills","style":2},{"type":2,"custom_id":"cmp:clogs:-:[Pair]","label":"Clogs","style":2},{"type":2,"custom_id":"cmpswap:overall:-:[Pair]","label":"Change players","style":2}]},{"type":1,"components":[{"type":2,"custom_id":"prof:overview:-:[RSN]","label":"[RSN]'s profile","style":2},{"type":2,"custom_id":"prof:overview:-:[RSN B]","label":"[RSN B]'s profile","style":2}]}]}},
  "Character Maker — Editor": {"name":"Character Maker — Editor (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":10,"content":"## Edit character\n**[Slot name]** — page [Page] of [Pages]. Pick a slot, then a piece."},{"type":12,"items":[{"media":{"url":"[Picture]"}}]},{"type":14,"spacing":1,"divider":true},{"type":1,"components":[{"type":3,"custom_id":"char:sec:[Session]","placeholder":"Section","options":[{"label":"Gear equipped","value":"gear","default":true},{"label":"Design — style","value":"style"},{"label":"Design — colours","value":"colours"},{"label":"Pet","value":"pet"}]}]},{"type":1,"components":[{"type":3,"custom_id":"char:slot:[Session]","placeholder":"Choose a slot","options":[{"label":"[Slot name]","value":"[Slot]"}]}]},{"type":1,"components":[{"type":3,"custom_id":"char:piece:[Session]","placeholder":"Choose a piece","options":[{"label":"Nothing worn","value":"0","default":true},{"label":"[Piece name]","value":"[Piece]"}]}]},{"type":1,"components":[{"type":2,"style":2,"custom_id":"char:page:[Session]:prev","label":"◀ Pieces","disabled":true},{"type":2,"style":2,"custom_id":"char:page:[Session]:next","label":"Pieces ▶"},{"type":2,"style":3,"custom_id":"char:save:[Session]","label":"Save"},{"type":2,"style":2,"custom_id":"char:cancel:[Session]","label":"Cancel"},{"type":2,"style":2,"custom_id":"char:refresh:[Session]","label":"Refresh preview"}]}]}]}},
  "/help Menu": {"name":"/help Menu (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":12,"items":[{"media":{"url":"[Picture]"}}]},{"type":9,"components":[{"type":10,"content":"## Help Menu"},{"type":10,"content":"Guides for everything are in the [Bot Guide](https://oathforsaken.cc/guide)."}],"accessory":{"type":11,"media":{"url":"https://oathforsaken.cc/assets/server-icon-helm.gif"},"size":2}},{"type":10,"content":"**Look up a player**\n</profile:[Command ID]> - Posts the profile card for you or another player.\n</character:[Command ID]> - Posts the character card for you or another player, and opens the maker on your own.\n</skills:[Command ID]> - Posts the skill levels card for you or another player.\n</total:[Command ID]> - Posts the in-game skills tab card for you or another player.\n</gains:[Command ID]> - Posts the XP and KC gained over the last day, week, month, or year.\n</compare:[Command ID]> - Compares two players on one card."},{"type":10,"content":"**Bosses and drops**\n</kc:[Command ID]> - Posts the kill count and collection log card for a boss.\n</clog:[Command ID]> - Posts your collection log card, or one page of it.\n</dry:[Command ID]> - Posts what you are dry on at a boss, and your luck."},{"type":10,"content":"**The clan**\n</comp:[Command ID]> - Shows the running clan comp and where you place in it.\n</leaderboard:[Command ID]> - Posts the clan leaderboards.\n</activity:[Command ID]> - Pulls up your activity card: messages, voice time, clan chat."},{"type":14,"spacing":1,"divider":true},{"type":1,"components":[{"type":2,"style":4,"custom_id":"team:rsn","label":"Link RSN","emoji":{"name":"🔗"}},{"type":2,"style":2,"custom_id":"help:setup","label":"🙋 View Setup Guide"}]},{"type":1,"components":[{"type":2,"style":5,"label":"Bot Guide ↗","url":"https://oathforsaken.cc/guide"}]}]}]}},
  "/help — Setup Card": {"name":"/help — Setup Card (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":10,"content":"## ⛧ Getting started with Oath Forsaken ⛧"},{"type":10,"content":"In four steps:"},{"type":10,"content":"1. Link your RSN. Run /profile and press **Link RSN** on the reply, then type your RSN."},{"type":10,"content":"2. Check your account type. The bot reads it from Wise Old Man; group iron picks by hand with **Account Type**."},{"type":10,"content":"3. Sync your collection log. Install RuneProfile in RuneLite, open your Collection Log, and press the RuneProfile button in the top-left. That is what lets the bot read your log for your cards."},{"type":10,"content":"Stats and KC need nothing else. The bot looks your name up on Wise Old Man."},{"type":10,"content":"4. Set up DropTracker so your drops and achievements post to the clan gallery: https://oathforsaken.cc/guide/setup-droptracker/"},{"type":10,"content":"DropTracker is a separate RuneLite plugin made by other people. It is not the clan bot."},{"type":10,"content":"Install the plugin:"},{"type":10,"content":"1. Open your RuneLite client."},{"type":10,"content":"2. Open the Plugin Hub (bottom of the plugin list)."},{"type":10,"content":"3. Search for DropTracker."},{"type":10,"content":"4. Press Install."},{"type":10,"content":"5. In the DropTracker settings, open the Advanced section and turn on Use API."},{"type":10,"content":"Claim your name:"},{"type":10,"content":"6. Run `/claim-rsn` with your in-game name. /claim-rsn links your name to your Discord."},{"type":10,"content":"7. Get a drop or an achievement with the plugin on. The plugin sends it on its own from there."},{"type":10,"content":"Drops post only for names on the clan's Wise Old Man group."},{"type":10,"content":"We never ask for a Jagex login anywhere. Anything that does is a scam."},{"type":14,"spacing":1,"divider":true},{"type":1,"components":[{"type":2,"style":2,"custom_id":"team:rsn","label":"Link your RSN"},{"type":2,"style":5,"label":"Bot Guide","url":"https://oathforsaken.cc/guide"},{"type":2,"style":5,"label":"Safety","url":"https://oathforsaken.cc/guide/safety/"},{"type":2,"style":5,"label":"Set up DropTracker","url":"https://oathforsaken.cc/guide/setup-droptracker/"}]}]}]}},
  "Cards — /profile Answer Frame": {"name":"Cards — /profile Answer Frame (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":10,"content":"<https://oathforsaken.cc/members/[RSN slug].html>"},{"type":12,"items":[{"media":{"url":"[Picture]"}}]},{"type":14,"spacing":1,"divider":true},{"type":1,"components":[{"type":2,"style":4,"custom_id":"hub:tab:overview:[State]","label":"Overview","disabled":true},{"type":2,"style":2,"custom_id":"hub:tab:skills:[State]","label":"Skills"},{"type":2,"style":2,"custom_id":"hub:tab:pvm:[State]","label":"PvM"},{"type":2,"style":2,"custom_id":"hub:tab:clogs:[State]","label":"Clogs"}]},{"type":1,"components":[{"type":2,"style":2,"custom_id":"hub:tab:dry:[State]","label":"Dry"},{"type":2,"style":2,"custom_id":"hub:tab:gains:[State]","label":"Gains"}]},{"type":1,"components":[{"type":2,"style":2,"custom_id":"hub:lb:[State]","label":"Leaderboard"},{"type":2,"style":2,"custom_id":"hub:cmp:[State]","label":"Compare"},{"type":2,"style":2,"custom_id":"hub:chg:[State]","label":"Change player"},{"type":2,"style":2,"custom_id":"refresh:hub:[State]","label":"Refresh"},{"type":2,"style":4,"custom_id":"hub:unlink:[State]","label":"Unlink my RSN"}]}]}]}},
  "Cards — /total Answer Frame": {"name":"Cards — /total Answer Frame (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":12,"items":[{"media":{"url":"[Picture]"}}]},{"type":14,"spacing":1,"divider":true},{"type":1,"components":[{"type":2,"style":2,"custom_id":"prof:skills:-:[RSN]","label":"Profile"}]}]}]}},
  "Cards — Card Service Down Plain Reply": {"name":"Cards — Card Service Down Plain Reply (template)","payload":{"content":"The card service is down right now. Try again in a bit."}},
};

// ---- Cards — /total Answer Frame ------------------------------------------
test('/total frame: empty store posts the built card unchanged', async () => {
  const p = await assertUnchanged('Cards — /total Answer Frame', () => showoff.totalPayload('Lay Out', null));
  assert.strictEqual(p.files[0].name, 'total.png');
  assert.deepStrictEqual(idsOf(p), ['prof:skills:-:Lay_Out']);
});
test('/total frame: the pack template (new style) is refused on this classic, edited-in-place card', async () => {
  reset();
  layouts.saveLayout('Cards — /total Answer Frame', PACK['Cards — /total Answer Frame']);
  const p = await showoff.totalPayload('Lay Out', null);
  assert.ok(!p.flags, 'the built-in classic card posts');
  assert.deepStrictEqual(idsOf(p), ['prof:skills:-:Lay_Out']);
  assert.strictEqual(refusals().length, 1);
  assert.match(refusals()[0].text, /changes the message style/);
});
test('/total frame: a same-style stored layout posts with [RSN] and the picture filled', async () => {
  reset();
  layouts.saveLayout('Cards — /total Answer Frame', { payload: {
    content: 'Skills tab for [RSN]',
    embeds: [{ title: 'Total', image: { url: '[Picture]' } }],
    components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: 'prof:skills:-:[RSN]', label: 'Open profile' }] }],
  } });
  const p = await showoff.totalPayload('Lay Out', null);
  assert.strictEqual(p.content, 'Skills tab for Lay_Out');
  assert.strictEqual(json(p).embeds[0].image.url, 'attachment://total.png');
  assert.deepStrictEqual(idsOf(p), ['prof:skills:-:Lay_Out']);
  assert.strictEqual(json(p).components[0].components[0].label, 'Open profile');
  assert.strictEqual(p.files[0].name, 'total.png', 'the built-in file rides along');
  assert.strictEqual(health.length, 0);
});

// ---- Cards — Card Service Down Plain Reply --------------------------------
test('card-down plain reply: empty store posts the shared line; the pack template posts', async () => {
  cardServiceUp = false;
  try {
    const p = await assertUnchanged('Cards — Card Service Down Plain Reply', () => showoff.totalPayload('Lay Out', null));
    assert.strictEqual(p, showoff.CARD_DOWN, 'the shared constant itself, untouched');
    reset();
    layouts.saveLayout('Cards — Card Service Down Plain Reply', PACK['Cards — Card Service Down Plain Reply']);
    const r = layouts.resolveLayout('Cards — Card Service Down Plain Reply', showoff.CARD_DOWN);
    assert.strictEqual(r.source, 'stored');
    const q = await showoff.totalPayload('Lay Out', null);
    assert.strictEqual(q.content, 'The card service is down right now. Try again in a bit.');
    assert.deepStrictEqual(q.allowedMentions, { parse: [] });
    assert.strictEqual(showoff.CARD_DOWN.content, 'The card service is down right now. Try again in a bit.', 'the shared constant is never changed');
    assert.strictEqual(showoff.cardDownEmbed(null), showoff.CARD_DOWN, 'cardDownEmbed (read by the comp hub) stays outside the store');
  } finally { cardServiceUp = true; }
});

// ---- Cards — /profile Answer Frame (the card hub) -------------------------
const HUB_ST = 'overview|Lay_Out|-|-|-|-';
test('hub frame: empty store posts the built hub unchanged', async () => {
  const p = await assertUnchanged('Cards — /profile Answer Frame', () => showoff.hubPayload('Lay Out', null));
  assert.strictEqual(p.files[0].name, 'profile.png');
  assert.deepStrictEqual(idsOf(p), [
    `hub:tab:overview:${HUB_ST}`, `hub:tab:skills:${HUB_ST}`, `hub:tab:pvm:${HUB_ST}`, `hub:tab:clogs:${HUB_ST}`,
    `hub:tab:dry:${HUB_ST}`, `hub:tab:gains:${HUB_ST}`,
    `hub:lb:${HUB_ST}`, `hub:cmp:${HUB_ST}`, `hub:chg:${HUB_ST}`, `refresh:hub:${HUB_ST}`,
  ]);
});
test('hub frame: the pack template is refused (new style on a classic hub edited in place)', async () => {
  reset();
  layouts.saveLayout('Cards — /profile Answer Frame', PACK['Cards — /profile Answer Frame']);
  const p = await showoff.hubPayload('Lay Out', null);
  assert.ok(!p.flags);
  assert.strictEqual(idsOf(p).length, 10);
  assert.match(refusals()[0].text, /changes the message style/);
});
test('hub frame: a same-style stored layout fills [State], [RSN slug] and the picture', async () => {
  reset();
  const t = json(PACK['Cards — /profile Answer Frame'].payload);
  const rows = t.components[0].components.filter((c) => c.type === 1);
  rows[2].components = rows[2].components.filter((b) => !b.custom_id.startsWith('hub:unlink:'));
  layouts.saveLayout('Cards — /profile Answer Frame', { payload: {
    content: '<https://oathforsaken.cc/members/[RSN slug].html>',
    embeds: [{ image: { url: '[Picture]' } }],
    components: rows,
  } });
  const p = await showoff.hubPayload('Lay Out', null);
  assert.strictEqual(p.content, '<https://oathforsaken.cc/members/lay-out.html>');
  assert.strictEqual(json(p).embeds[0].image.url, 'attachment://profile.png');
  assert.ok(idsOf(p).includes(`hub:tab:overview:${HUB_ST}`) && idsOf(p).includes(`refresh:hub:${HUB_ST}`));
  assert.strictEqual(health.length, 0);
  // The pack template with Unlink kept is refused for a viewer who
  // has no Unlink button (the built hub shows it only on your own RSN).
  reset();
  layouts.saveLayout('Cards — /profile Answer Frame', { payload: { content: 'x', components: json(PACK['Cards — /profile Answer Frame'].payload).components[0].components.filter((c) => c.type === 1) } });
  await showoff.hubPayload('Lay Out', null);
  assert.match(refusals()[0].text, /does not answer \(hub:unlink:/);
});

// ---- Character Card -------------------------------------------------------
const RECORD = { exists: true, name: 'Casey', look: 'abc', pet: 123 };
const STATS_C = { rsn: 'Casey', totalLevel: 1500, combat: 100, totalXp: 12345678 };
test('character card: empty store posts the built card unchanged', async () => {
  const p = await assertUnchanged('Character Card', () => character.cardPayload(RECORD, { stats: STATS_C }));
  assert.deepStrictEqual(idsOf(p), ['char:edit']);
});
test('character card: the pack template posts with each number under its own name', async () => {
  reset();
  layouts.saveLayout('Character Card', PACK['Character Card']);
  const built = await withoutStore(() => character.cardPayload(RECORD, { stats: STATS_C }));
  const portrait = box(built).components.find((c) => c.type === 12).items[0].media.url;
  const p = character.cardPayload(RECORD, { stats: STATS_C });
  const c = box(p);
  assert.strictEqual(c.accent_color, 10688033, 'the template look posts');
  // Three different numbers (1500 / 100 / 12,345,678): each stands
  // in its own spot, none borrowed from another.
  assert.strictEqual(c.components[0].content,
    '## Character\n**Casey**\n**Total level:** 1500\n**Combat:** 100\n**Total XP:** 12,345,678');
  assert.strictEqual(c.components[1].items[0].media.url, portrait);
  assert.deepStrictEqual(idsOf(p), ['char:edit']);
  assert.deepStrictEqual(unfilled(), []);
  assert.strictEqual(refusals().length, 0);
  // Someone else's card has no Edit button, so the template (which
  // carries one) is refused there.
  character.cardPayload(RECORD, { self: false, stats: STATS_C });
  assert.match(refusals()[0].text, /does not answer \(char:edit\)/);
});

// ---- Cards — /compare Answer Frame -----------------------------------------
test('/compare: the pack template routes like the live card, each profile button on its own player', async () => {
  reset();
  layouts.saveLayout('Cards — /compare Answer Frame', PACK['Cards — /compare Answer Frame']);
  const built = await withoutStore(() => showoff.compareOverallPayload('Alpha One', 'Beta Two', null, null));
  const p = await showoff.compareOverallPayload('Alpha One', 'Beta Two', null, null);
  // [RSN] fills player A and [RSN B] player B, so the filled
  // template's ids are the live card's own, both profile buttons
  // standing apart (the v2 template used one id twice and was
  // refused every time).
  assert.deepStrictEqual(idsOf(p).sort(), idsOf(built).sort());
  assert.ok(idsOf(p).includes('prof:overview:-:Alpha_One'));
  assert.ok(idsOf(p).includes('prof:overview:-:Beta_Two'));
  const labels = [];
  const walk = (x) => {
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (!x || typeof x !== 'object') return;
    if (typeof x.label === 'string') labels.push(x.label);
    Object.values(x).forEach(walk);
  };
  walk(json(p).components);
  assert.ok(labels.includes("Alpha_One's profile"), JSON.stringify(labels));
  assert.ok(labels.includes("Beta_Two's profile"), JSON.stringify(labels));
  assert.strictEqual(refusals().length, 0, JSON.stringify(health));
  assert.deepStrictEqual(unfilled(), []);
});

// ---- Character Maker — Editor ----------------------------------------------
test('character editor: the pack template posts with the page and the page count filled apart', async () => {
  reset();
  layouts.saveLayout('Character Maker — Editor', PACK['Character Maker — Editor']);
  const items = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: `Piece ${i + 1}` }));
  const catalogue = { slots: [{ slot: 0, name: 'Head', items }] };
  const s = { token: 'tok1', ownerId: 'u1', section: 'gear', slot: 0, outfit: [0, 0, 0, 0, 0, 0, 0, 0], page: 1, portrait: 'https://example.com/p.png' };
  const p = character.editorPayload(s, catalogue);
  const c = box(p);
  assert.strictEqual(c.components[0].content, '## Edit character\n**Head** — page 2 of 2. Pick a slot, then a piece.');
  assert.deepStrictEqual(idsOf(p).sort(), ['char:cancel:tok1', 'char:page:tok1:next', 'char:page:tok1:prev', 'char:piece:tok1', 'char:refresh:tok1', 'char:save:tok1', 'char:sec:tok1', 'char:slot:tok1'].sort());
  assert.deepStrictEqual(unfilled(), []);
  assert.strictEqual(refusals().length, 0, JSON.stringify(health));
});

// ---- /help Menu -----------------------------------------------------------
const helpFiles = () => [{ name: 'help.png', attachment: PNG }];
test('/help menu: empty store posts the built reply unchanged', async () => {
  const p = await assertUnchanged('/help Menu', () => guide.helpReplyPayload(helpFiles()));
  assert.strictEqual(p.ephemeral, true);
  assert.deepStrictEqual(idsOf(p), ['team:rsn', 'help:setup']);
  await assertUnchanged('/help Menu', () => guide.helpReplyPayload(null));
});
test('/help menu: the pack template posts with the banner filled; [Command ID] is left and logged', async () => {
  reset();
  layouts.saveLayout('/help Menu', PACK['/help Menu']);
  const p = guide.helpReplyPayload(helpFiles());
  assert.strictEqual(p.ephemeral, true, 'still ephemeral');
  assert.strictEqual(p.files[0].name, 'help.png');
  assert.strictEqual(box(p).components[0].items[0].media.url, 'attachment://help.png');
  assert.deepStrictEqual(idsOf(p), ['team:rsn', 'help:setup']);
  assert.deepStrictEqual(unfilled(), ['Command ID'], 'one id per command; the template uses one name for all');
  // No banner (card service slow): the template's picture has nothing
  // to show, so it is refused and the built menu posts.
  const plain = guide.helpReplyPayload(null);
  assert.strictEqual(box(plain).components[0].type, 9, 'the built menu (no gallery)');
  assert.match(refusals()[0].text, /no usable picture URL/);
});

// ---- /help — Setup Card ---------------------------------------------------
test('/help setup card: empty store unchanged; the pack template posts', async () => {
  await assertUnchanged('/help — Setup Card', () => guide.setupPayload());
  reset();
  layouts.saveLayout('/help — Setup Card', PACK['/help — Setup Card']);
  const p = guide.setupPayload();
  assert.strictEqual(box(p).accent_color, 10688033);
  assert.deepStrictEqual(idsOf(p), ['team:rsn']);
  assert.strictEqual(health.length, 0);
});

// ---- Quiet Roster ---------------------------------------------------------
const entry = (name, section, lastActive, all) => ({ userId: name, name, section, lastActive, all, d28: all, d14: all });
const ROSTER = {
  friends: [entry('Never Friend', 'friends', null, { m: 0, v: 0, c: 0 })],
  guests: [],
  members: [entry('Stale Member', 'members', '2026-11-22', { m: 12, v: 3600, c: 2 })],
};
const qrBody = () => qr.buildCardBody({ guildName: 'Oath Forsaken', section: 'members', window: 'all', page: 1, roster: ROSTER, coverage: {} });
const qrBuild = (files) => {
  const b = qrBody();
  return qr.buildPayload(b, files, qr.buttonsFor({ section: b.section, window: b.window, page: b.page, pages: b.pages }));
};
test('quiet roster: empty store posts the built card unchanged', async () => {
  const p = await assertUnchanged('Quiet Roster', () => qrBuild([{ name: 'quiet-roster.png' }]));
  assert.ok(idsOf(p).includes('quiet:w:members:all:1'));
  await assertUnchanged('Quiet Roster', () => qrBuild(null));
});
test('quiet roster: the pack template posts with the labels in the words, the keys in the ids, and the counts filled', async () => {
  reset();
  layouts.saveLayout('Quiet Roster', PACK['Quiet Roster']);
  const p = qrBuild([{ name: 'quiet-roster.png' }]);
  const c = box(p);
  assert.strictEqual(c.components[0].items[0].media.url, 'attachment://quiet-roster.png');
  // The header's words carry the labels, not the routing keys; the
  // head count is the section total; the sample row is the page's
  // first row with its own two counts.
  assert.strictEqual(c.components[1].content,
    '**Members** · All-time · Page 1 of 1 · 1 people\n• Stale Member ([Standing]) — 12 messages · 2 clan chat · 1.0 hours · last active November 22, 2026');
  assert.deepStrictEqual(idsOf(p).sort(), idsOf(qrBuild([{ name: 'quiet-roster.png' }])).sort());
  assert.ok(idsOf(p).includes('quiet:r:members:all:1'));
  assert.deepStrictEqual(p.allowedMentions, { parse: [] });
  // A section row has no standing to show (Gone Quiet rows carry
  // one); that is the one slot left standing.
  assert.deepStrictEqual(unfilled().sort(), ['Standing']);
  // Card down: the template's picture is not attached, so the built
  // text form posts.
  const down = qrBuild(null);
  assert.strictEqual(box(down).components[0].type, 10);
  assert.match(refusals()[0].text, /no usable picture URL/);
});

// ---- /comp Answer ---------------------------------------------------------
const NONE = {
  status: 'none', title: 'Competitions', timeLeft: null, statusLine: 'No comp is running right now.',
  top3: [], boardLine: null, callerLine: null, callerLinked: false,
  pastWinners: [], pastWinnersLine: 'No past winners on record yet.',
};
const RUNNING_UNLINKED = {
  ...NONE, status: 'running', title: 'Skill of the Week: Mining', timeLeft: 'Ends in 2 days', top3: [],
  boardLine: 'No gains yet.', callerLine: 'Link your RSN to see your own place here.', callerLinked: false,
};
const compDeps = (up = true) => ({ fetchCard: async () => (up ? PNG : null), cardDownEmbed: showoff.cardDownEmbed });
test('/comp answer: empty store posts the built card unchanged (card up and card down)', async () => {
  const p = await assertUnchanged('/comp Answer', () => compHub.compCardPayload(NONE, '111', compDeps()));
  assert.deepStrictEqual(idsOf(p), ['comphub:refresh:111']);
  const down = await assertUnchanged('/comp Answer', () => compHub.compCardPayload(NONE, '111', compDeps(false)));
  assert.match(textOf(down), /The card service is down right now, so this is the plain version\./, 'the shared footer still reads back');
});
test('/comp answer: the pack template posts with [Member ID] and [Picture] filled', async () => {
  reset();
  layouts.saveLayout('/comp Answer', PACK['/comp Answer']);
  const p = await compHub.compCardPayload(NONE, '111', compDeps());
  const c = box(p);
  assert.strictEqual(c.accent_color, 11158049);
  assert.strictEqual(c.components[0].items[0].media.url, 'attachment://comp.png');
  assert.deepStrictEqual(idsOf(p), ['comphub:refresh:111']);
  assert.strictEqual(p.files[0].name, 'comp.png');
  assert.deepStrictEqual(p.allowedMentions, { parse: [] }, 'the built mention rules win');
  assert.strictEqual(health.length, 0);
  // The unlinked caller's Link RSN row is not on the template: refused.
  const unlinked = await compHub.compCardPayload(RUNNING_UNLINKED, '999', compDeps());
  assert.ok(idsOf(unlinked).includes('team:rsn'), 'the built card with its Link RSN row posts');
  assert.match(refusals()[0].text, /drops a button or menu the bot needs \(team:rsn\)/);
});

(async () => {
  for (const { name, fn } of queue) {
    try {
      await fn();
      passed += 1;
      console.log(`ok ${passed + failed} - ${name}`);
    } catch (err) {
      failed += 1;
      console.log(`not ok ${passed + failed} - ${name}: ${err && err.stack ? err.stack : err}`);
    }
  }
  globalThis.fetch = realFetch;
  store.loadJsonPlain = realLoadJsonPlain;
  layouts._setStoreDirForTest(null);
  layouts._setHealthSinkForTest(null);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
