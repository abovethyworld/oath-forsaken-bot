// Tests for presses on posted game cards (src/cards/showoff.js, Dec 21, 2026,
// member commands pass): every press answers Discord before it draws,
// nothing but a finished picture replaces a card, every message stays
// inside Discord's five rows with its way back, and compare names a
// misspelled player in every view.
// Run with: node test/card-press-tests.js
// Stubs only: no Discord, no network, no data/ reads or writes.
const assert = require('node:assert');
const fs = require('node:fs');

// ---- Stubs, in place before showoff.js is loaded ----------------------
const wom = require('../src/cards/wom');
const rp = require('../src/cards/runeprofile');
const teams = require('../src/teams');
const rsnLinks = require('../src/rsn-links');
const icons = require('../src/cards/item-icons');
const OWNER = '111';
const STRANGER = '222';
const NAMES = Array.from({ length: 60 }, (_, i) => `Player ${i + 1}`);
const ME = 'Player 1';
const world = { womDown: false, cardDown: false, crash: false, site: 'png', clicks: [], cold: false };

const skills = { overall: { level: 1500, xp: 9e7 } };
for (const k of ['attack', 'defence', 'strength', 'hitpoints', 'ranged', 'prayer', 'magic', 'cooking', 'woodcutting', 'fletching', 'fishing', 'firemaking', 'crafting', 'smithing', 'mining', 'herblore', 'agility', 'thieving', 'slayer', 'farming', 'runecrafting', 'hunter', 'construction', 'sailing']) skills[k] = { level: 70, xp: 8e5 };
const statsOf = (rsn) => ({
  accountType: 'regular', combat: 100, skills,
  kc: { zulrah: 500, vorkath: 20, tombs_of_amascut: 50, tombs_of_amascut_expert: 9, clue_scrolls_all: 40, clue_scrolls_hard: 40, wintertodt: 90, dagannoth_rex: 10, dagannoth_prime: 5, dagannoth_supreme: 5 },
  rsn,
});
const known = (rsn) => !/^nobody/i.test(rsn);
const getStats = async (rsn) => {
  if (world.crash) throw new TypeError('boom');
  if (world.womDown) return null;
  return known(rsn) ? statsOf(rsn) : { notFound: true };
};
Object.assign(wom, {
  getStats,
  getCachedStats: (rsn) => (known(rsn) ? { stats: statsOf(rsn), fresh: true } : null),
  statsFetchedAt: () => Date.now(),
  kcStandings: () => NAMES.map((n, i) => ({ name: n.toLowerCase(), kc: 600 - i })),
  mergedPlayers: () => Object.fromEntries(NAMES.map((n) => [n.toLowerCase(), { stats: statsOf(n) }])),
  getPlayerGains: async (rsn) => (/^new/i.test(rsn) ? null : { totalXp: 5, totalKc: 1, skills: [], bosses: [] }),
  getGainsTotals: () => ({ xp: 1000, kc: 10 }),
  updatePlayer: async () => true,
});
const pageItems = (tab, title) => ({
  obtained: 0, total: 3, tab, title,
  items: [{ id: 12922, name: 'Tanzanite fang', quantity: 0 }, { id: 12932, name: 'Magic fang', quantity: 0 }, { id: 13200, name: 'Tanzanite mutagen', quantity: 0 }],
});
Object.assign(rp, {
  getClogPageWithItems: async (rsn, tab, title) => (known(rsn) ? pageItems(tab, title) : { notFound: true }),
  getClogPages: async (rsn) => (known(rsn) && !/^unsynced/i.test(rsn) ? { pages: { Zulrah: pageItems('Bosses', 'Zulrah') } } : null),
  getClogTotal: async () => ({ obtained: 10, total: 1600 }),
  getClogSummary: async () => ({ obtained: 10, total: 1600, tabs: [] }),
  getProfile: async (rsn) => (known(rsn) ? { account: { username: rsn } } : { notFound: true }),
  getCachedClogTotal: () => ({ obtained: 10, total: 1600, fresh: true }),
  getCachedClogPage: (rsn, tab, title) => ({ ...pageItems(tab, title), fresh: true }),
  getCachedClogPageItems: (rsn, tab, title) => (/^dryless/i.test(rsn) || !['Zulrah', 'Hard Treasure Trails'].includes(title) ? null : pageItems(tab, title)),
  seedCollectionLog: async () => ({ pages: 1 }),
  hasCachedClogPages: () => !world.cold,
});
const links = { [OWNER]: { rsns: [ME, 'Player 2'], active: ME } };
Object.assign(teams, {
  getStatedBadge: () => 'main',
  badgeForAccount: () => null,
});
Object.assign(rsnLinks, {
  getRsn: (uid) => (links[uid] ? links[uid].active : null),
  getRsnEntry: (uid) => links[uid] || { rsns: [], active: null },
  loadRsnLinks: () => links,
});
Object.assign(icons, { getItemIcon: async () => null });
const store = require('../src/store');
store.atomicWrite = () => {};
// The ranked pool is the member claims since the Dec 27, 2026
// members-only ruling, so this world records one standing member
// per player, each claiming their own name. Before the ruling the
// boards ran on the group list alone and these two files could
// stay unreadable; now the claims are the boards' only source.
const guildId = require('../src/config').guildId;
const memberLinks = {};
const memberRecs = {};
NAMES.forEach((rsn, i) => {
  const uid = `900${i}`;
  memberLinks[uid] = { rsns: [rsn], active: rsn };
  memberRecs[uid] = { standing: 'member', at: 1, via: 'test' };
});
const realRead = fs.readFileSync;
fs.readFileSync = (file, ...rest) => {
  const f = String(file);
  if (f.endsWith('wom-group.json')) return JSON.stringify(NAMES.map((rsn) => ({ rsn })));
  if (f.endsWith('membership.json')) return JSON.stringify({ [guildId]: memberRecs });
  if (f.endsWith('rsn-links.json')) return JSON.stringify(memberLinks);
  if (/(lb-extras|friends|cold-seeds)\.json$/.test(f)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
  return realRead(file, ...rest);
};
const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13]);
const answer = (ok, bytes, status) => ({ ok, status: status || (ok ? 200 : 503), headers: { get: () => null }, arrayBuffer: async () => new Uint8Array(bytes).buffer });
global.fetch = async (url) => {
  const u = String(url);
  if (/-card\.png$/.test(u)) {
    if (world.site === 'png') return answer(true, PNG);
    if (world.site === 'html') return answer(true, Buffer.from('<!doctype html><html></html>'));
    if (world.site === '404') return answer(false, [], 404);
    if (world.site === '500') return answer(false, [], 502);
    throw new TypeError('site down');
  }
  if (world.cardDown) return answer(false, []);
  return answer(true, PNG);
};

const S = require('../src/cards/showoff');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  Object.assign(world, { womDown: false, cardDown: false, crash: false, site: 'png', cold: false });
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack}`); }
});

// A press. update() and a late reply() are failures: the press must be
// answered with deferUpdate before anything is drawn.
function press(customId, { components = [], user = OWNER, values, field } = {}) {
  const ix = {
    customId, user: { id: user }, values, message: { components, edit: async (p) => { ix.edited = p; } },
    deferred: false, replied: false, log: [],
    deferUpdate: async () => { ix.deferred = true; ix.log.push('ack'); },
    editReply: async (p) => { ix.card = p; ix.log.push('edit'); },
    followUp: async (p) => { ix.note = p; ix.log.push('note'); },
    reply: async (p) => { ix.replied = true; ix.said = p; ix.log.push('reply'); },
    update: async () => { throw new Error('update() after drawing'); },
    showModal: async () => {},
    channel: { send: async (p) => { ix.sent = p; return { id: 'x' }; } },
    fields: { getTextInputValue: (id) => (field && field[id]) || field || '' },
  };
  return ix;
}
const rowsOf = (p) => ((p && p.components) || []).map((r) => r.toJSON());
// Card style (Surface 15): a card-down note stands as container text.
const noteText = (p) => {
  const c = p && p.components && p.components[0];
  if (!c) return '';
  const j = c.toJSON ? c.toJSON() : c;
  return (j.components || []).filter((x) => x.type === 10).map((x) => x.content).join('\n');
};
const ids = (p) => rowsOf(p).flatMap((r) => r.components.map((c) => c.custom_id || ''));
const has = (p, prefix) => ids(p).some((i) => i.startsWith(prefix));
const find = (p, prefix) => ids(p).find((i) => i.startsWith(prefix));
const optionsOf = (p, prefix) => rowsOf(p).flatMap((r) => r.components).find((c) => (c.custom_id || '').startsWith(prefix)).options;
const inLimits = (p, label) => {
  const rows = rowsOf(p);
  assert.ok(rows.length <= 5, `${label}: ${rows.length} rows`);
  for (const r of rows) assert.ok(r.components.length >= 1 && r.components.length <= 5, `${label}: a row of ${r.components.length}`);
  const all = ids(p).filter(Boolean);
  assert.strictEqual(new Set(all).size, all.length, `${label}: duplicate ids`);
  for (const i of all) assert.ok(i.length <= 100, `${label}: id too long: ${i}`);
};
const isCard = (ix, label) => {
  assert.strictEqual(ix.log[0], 'ack', `${label}: answered first`);
  assert.ok(ix.card && ix.card.files && ix.card.files.length === 1, `${label}: card drawn (${JSON.stringify(ix.note)})`);
  inLimits(ix.card, label);
};
const keptCard = (ix, label) => {
  assert.strictEqual(ix.log[0], 'ack', `${label}: answered first`);
  assert.ok(!ix.card, `${label}: the card was touched`);
  assert.ok(ix.note && ix.note.ephemeral, `${label}: a private answer`);
  assert.ok(ix.note.content || ix.note.embeds, `${label}: the answer says something`);
};
const PAIR = (owner = OWNER) => Buffer.from(`${ME}\nPlayer 2\n${owner}`, 'utf8').toString('base64url');
const HUB = (tab, sub = '-', ui = '-') => `${tab}|Player_1|${sub}|${ui}|${OWNER}|-`;
const LB = 'p|zulrah|0|-|0|-|0|x|7|-';

// Every button and menu that used to draw first, or that could wipe the card.
const PRESSES = [
  ['gains period', () => press('gains:month:Player_1'), S.handleGainsButton],
  ['KC card', () => press('bridge:kc:zulrah:Player_1'), S.handleBridgeButton],
  ['Dry card', () => press('bridge:dry:zulrah:Player_1'), S.handleBridgeButton],
  ['Clues card', () => press('bridge:clues:hard:Player_1'), S.handleBridgeButton],
  ['Leaderboard on a card', () => press('lbswap:boss:zulrah:kc:zulrah:Player_1'), S.handleLbSwapButton],
  ['way back to a KC card', () => press('lbback:kc:zulrah:Player_1'), S.handleLbBackButton],
  ['way back to a compare', () => press(`lbback:cmpboss:zulrah:${PAIR()}`), S.handleLbBackButton],
  ['board tab', () => press(`lbtab:skills:${LB}`), S.handleLeaderboardButton],
  ['board menu', () => press(`lbpick:${LB}`, { values: ['vorkath'] }), S.handleLeaderboardSelect],
  ['Open profile', () => press(`lbprof:${LB}`), S.handleLbProfileButton],
  ['player picked on a board', () => press('lbprofpick:pvm:zulrah', { values: ['Player 3'] }), S.handleLbProfileSelect],
  ['Profile on a card', () => press('prof:pvm:zulrah:Player_1'), S.handleProfileButton],
  ['profile tab', () => press(`hub:tab:skills:${HUB('overview')}`), S.handleHubButton],
  ['Leaderboard on a profile', () => press(`hub:lb:${HUB('skills')}`), S.handleHubButton],
  ['Compare on a profile', () => press(`hub:cmp:overview|Player_9|-|-|${OWNER}|-`), S.handleHubButton],
  ['way back to a profile', () => press(`hubback:${HUB('skills')}`), S.handleHubBackButton],
  ['compare view', () => press(`cmp:skills:-:${PAIR()}`), S.handleCompareButton],
  ['compare boss view', () => press(`cmp:boss:zulrah:${PAIR()}`), S.handleCompareButton],
  ['compare PvM view', () => press(`cmp:bossbase:-:${PAIR()}`), S.handleCompareButton],
  ['compare clogs view', () => press(`cmp:clogs:-:${PAIR()}`), S.handleCompareButton],
  ['dry view', () => press('dryview:full:Player_1'), S.handleDryViewButton],
  ['dry category', () => press('drycat:Bosses:Player_1'), S.handleDryCatButton],
  ['driest list pick', () => press('drypick:uniques:Player_1', { values: ['b:zulrah'] }), S.handleDryPickSelect],
];

// ---- Items 3 and 5 ------------------------------------------------------
for (const [name, make, handler] of PRESSES) {
  test(`${name}: answers first, then draws`, async () => { const ix = make(); await handler(ix); isCard(ix, name); });
  test(`${name}: card service down keeps the card`, async () => {
    world.cardDown = true;
    const ix = make(); await handler(ix); keptCard(ix, name);
    assert.ok(!has(ix.note, 'lb') && !has(ix.note, 'cmp') && !has(ix.note, 'hub'), 'the card\'s controls stay on the card');
  });
  test(`${name}: a crash keeps the card`, async () => {
    world.crash = true;
    const ix = make(); await handler(ix);
    if (ix.card) isCard(ix, name); else keptCard(ix, name); // boards read saved numbers and never crash here
  });
}

test('the plain version reaches the presser from the driest list, the way back and Refresh', async () => {
  world.cardDown = true;
  const pick = press('drypick:uniques:Player_1', { values: ['b:zulrah'] });
  await S.handleDryPickSelect(pick);
  assert.match(noteText(pick.note), /Kill count/);
  const back = press('lbback:kc:zulrah:Player_1');
  await S.handleLbBackButton(back);
  assert.match(noteText(back.note), /500/);
  const refresh = press('refresh:kc:zulrah:Player_1');
  const file = `/tmp/refresh-test-${process.pid}.json`;
  try {
    await S.handleRefreshButton(refresh, { file, updateFn: async () => true });
  } finally { fs.rmSync(file, { force: true }); }
  assert.ok(!refresh.edited, 'the card is left alone');
  assert.match(noteText(refresh.note), /500/);
  assert.match(refresh.card.content, /could not be redrawn/);
  assert.doesNotMatch(refresh.card.content, /^Refreshed/);
});

test('Make my own: answers first and posts the card', async () => {
  const hub = press(`hubmine:${HUB('skills')}`, { user: STRANGER });
  await S.handleHubMineButton(hub);
  assert.strictEqual(hub.log[0], 'ack'); assert.ok(hub.sent.files); assert.match(hub.card.content, /posted/);
  const cmp = press(`cmpmine:overall:-:${PAIR()}`, { user: STRANGER });
  await S.handleCompareMineButton(cmp);
  assert.strictEqual(cmp.log[0], 'ack'); assert.ok(cmp.sent.files); assert.match(cmp.card.content, /posted/);
});

// ---- Item 6: five rows --------------------------------------------------
const GAINS = 'g|-|0|-|0|-|0|x|7|-';
const TOA = 'p|toa|0|-|0|-|0|x|7|-';
for (const [name, st] of [['Gains', GAINS], ['a boss with a Total row', TOA], ['a plain boss', LB], ['Overall', 'o|-|0|-|0|-|0|x|7|-']]) {
  for (const fromHub of [false, true]) {
    test(`Open profile works on ${name}${fromHub ? ', opened from a profile' : ''}`, async () => {
      const view = { g: 'gains', p: 'pvm', o: 'overview' }[st[0]];
      let components = [];
      if (fromHub) {
        const open = press(`hub:lb:${HUB(view, view === 'pvm' ? st.split('|')[1] : '-')}`);
        await S.handleHubButton(open); isCard(open, 'board');
        assert.ok(has(open.card, 'hubback:') && has(open.card, 'lbprof:') && has(open.card, 'lbpage:next'), 'board keeps its way back, Open profile and pages');
        components = open.card.components;
      }
      const ix = press(`lbprof:${st}`, { components });
      await S.handleLbProfileButton(ix); isCard(ix, 'picker');
      assert.strictEqual(optionsOf(ix.card, 'lbprofpick:').length, 25);
      assert.ok(has(ix.card, 'lbpage:next'), 'page flips stay');
      assert.strictEqual(has(ix.card, 'hubback:'), fromHub);
      if (st === GAINS) assert.ok(has(ix.card, 'lbg:kc:') && has(ix.card, 'lbg:pm:'), 'XP/KC and periods stay');
      const flip = press(find(ix.card, 'lbpage:next'), { components: ix.card.components });
      await S.handleLeaderboardButton(flip); isCard(flip, 'flip');
      assert.strictEqual(has(flip.card, 'hubback:'), fromHub, 'the way back survives the flip');
    });
  }
}
test('the Full clog view of a profile keeps its bottom row', async () => {
  const ix = press(`hub:dryview:full:${HUB('dry', 'list')}`);
  await S.handleHubButton(ix); isCard(ix, 'full clog');
  for (const p of ['hub:lb:', 'hub:cmp:', 'hub:chg:', 'refresh:hub:', 'hub:dryview:clues:', 'hub:drycat:', 'hub:drypick:', 'hub:tab:gains:', 'hub:tab:overview:']) assert.ok(has(ix.card, p), p);
});

// ---- Item 2: compare with a bad name --------------------------------------
const VIEWS = {
  overall: (a, b) => S.compareOverallPayload(a, b, null, OWNER),
  skills: (a, b) => S.compareSkillsPayload(a, b, null, OWNER),
  'one skill': (a, b) => S.compareSkillsPayload(a, b, null, OWNER, { skill: 'fishing' }),
  pvm: (a, b) => S.compareBossBasePayload(a, b, null, OWNER),
  boss: (a, b) => S.compareBossPayload('zulrah', a, b, null, OWNER),
  raid: (a, b) => S.compareBossPayload('toa', a, b, null, OWNER),
  clogs: (a, b) => S.compareClogsPayload(a, b, null, OWNER),
};
for (const [view, run] of Object.entries(VIEWS)) {
  test(`compare ${view}: a misspelled name is named, on either side`, async () => {
    for (const [a, b] of [['Nobody x', ME], [ME, 'Nobody x']]) {
      const p = await run(a, b);
      assert.strictEqual(p.content, 'Could not find the RuneScape name **Nobody x**. Check the spelling and try again.');
      assert.ok(!p.files);
    }
  });
  test(`compare ${view}: card service down says so and keeps the views`, async () => {
    world.cardDown = true;
    const p = await run(ME, 'Player 2');
    assert.match(p.content, /\. The card service is down right now\.$/);
    assert.ok(has(p, 'cmpswap:'), 'view buttons stay'); inLimits(p, view);
  });
  if (view !== 'clogs') {
    test(`compare ${view}: Wise Old Man down is not blamed on the name`, async () => {
      world.womDown = true;
      assert.strictEqual((await run(ME, 'Player 2')).content, 'Could not reach the stats service right now. Try again in a bit.');
    });
  }
}
test('compare clogs: a real name with no log still gets the sync steps', async () => {
  assert.match((await S.compareClogsPayload(ME, 'Unsynced', null, OWNER)).content, /not synced for \*\*Unsynced\*\*/);
});

(async () => {
  for (const q of queue) await q();
  console.log(`card-press-tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
