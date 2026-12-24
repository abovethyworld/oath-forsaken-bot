// /profile for a name the website does not track (Dec 23, 2026):
// the overview is drawn on demand by the bot's card service from
// the same live sources the other tabs use, and posted as the
// reply's picture. Nothing is written to the website: no roster
// row, no member page, no saved card file. A tracked name keeps
// the website card and the "isn't ready yet" answer exactly as
// before; a name the game has never seen keeps the name error.
// Run with: node test/profile-general-card-tests.js
// Stubs only: no Discord, no network, no real data/ reads or writes.
const assert = require('node:assert');
const fs = require('node:fs');

// ---- Stubs, in place before showoff.js is loaded ----------------------
const wom = require('../src/cards/wom');
const rp = require('../src/cards/runeprofile');
const teams = require('../src/teams');
const icons = require('../src/cards/item-icons');
const PRESSER = '424242';
const TRACKED = ['Clan Member', 'Clan Friend'];
const world = { womDown: false, cardDown: false, site: 'html', posts: [] };

const skills = { overall: { level: 1500, xp: 90000000 } };
for (const k of ['attack', 'defence', 'strength', 'hitpoints', 'ranged', 'prayer', 'magic', 'cooking', 'woodcutting', 'fletching', 'fishing', 'firemaking', 'crafting', 'smithing', 'mining', 'herblore', 'agility', 'thieving', 'slayer', 'farming', 'runecrafting', 'hunter', 'construction', 'sailing']) {
  skills[k] = { level: k === 'attack' ? 99 : 70, xp: 800000 };
}
const statsOf = (rsn) => ({
  accountType: 'regular', combat: 100, skills,
  kc: { zulrah: 500, clue_scrolls_all: 40 },
  username: rsn, displayName: rsn,
});
const known = (rsn) => !/^nobody/i.test(rsn);
Object.assign(wom, {
  getStats: async (rsn) => {
    if (world.womDown) return null;
    return known(rsn) ? statsOf(rsn) : { notFound: true };
  },
  getCachedStats: (rsn) => (known(rsn) ? { stats: statsOf(rsn), fresh: true } : null),
  statsFetchedAt: () => Date.now(),
  kcStandings: () => [],
  mergedPlayers: () => ({}),
  getPlayerGains: async () => null,
  getGainsTotals: () => ({ xp: 0, kc: 0 }),
  updatePlayer: async () => true,
});
Object.assign(rp, {
  getClogPageWithItems: async (rsn, tab, title) => (known(rsn)
    ? { obtained: 12, total: 45, items: [] }
    : { notFound: true }),
  getClogPages: async () => null,
  getClogTotal: async (rsn) => (known(rsn) ? { obtained: 300, total: 1600 } : { notFound: true }),
  getClogSummary: async () => null,
  getProfile: async (rsn) => (known(rsn) ? {
    account: { username: rsn, quests: { completed: 150, total: 180, earnedPoints: 300, totalPoints: 400 } },
    ca: { done: 200, total: 500 },
    diaries: { done: 400, total: 492 },
  } : { notFound: true }),
  getCachedClogTotal: () => ({ obtained: 300, total: 1600, fresh: true }),
  getCachedClogPage: () => null,
  getCachedClogPageItems: () => null,
  seedCollectionLog: async () => ({ pages: 1 }),
  hasCachedClogPages: () => true,
});
Object.assign(teams, {
  getRsn: () => null,
  getRsnEntry: () => ({ rsns: [], active: null }),
  loadRsnLinks: () => ({}),
  getStatedBadge: () => null,
  badgeForAccount: () => 'ironman',
});
Object.assign(icons, { getItemIcon: async () => null });
const store = require('../src/store');
store.atomicWrite = () => {};
const config = require('../src/config');
const realRead = fs.readFileSync;
fs.readFileSync = (file, ...rest) => {
  const f = String(file);
  if (f.endsWith('wom-group.json')) return JSON.stringify(TRACKED.map((rsn) => ({ rsn })));
  // Live claims for the tracked names (Dec 24, 2026, leaver
  // tracking design C): 'Clan Member' is tracked through a
  // member record and its live link, 'Clan Friend' through the
  // friends file. The group list above carries both names too,
  // but the group list alone is never a claim.
  if (f.endsWith('membership.json')) return JSON.stringify({ [config.guildId]: { '111222': { standing: 'member', at: 1, via: 'test' } } });
  if (f.endsWith('rsn-links.json')) return JSON.stringify({ '111222': { rsns: ['Clan Member'], active: 'Clan Member' } });
  if (f.endsWith('friends.json')) return JSON.stringify([{ rsn: 'Clan Friend', discordId: '333444' }]);
  if (/(lb-extras|cold-seeds)\.json$/.test(f)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
  return realRead(file, ...rest);
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const answer = (ok, bytes, status) => ({ ok, status: status || (ok ? 200 : 503), headers: { get: () => null }, arrayBuffer: async () => new Uint8Array(bytes).buffer });
global.fetch = async (url, opts) => {
  const u = String(url);
  if (/-card\.png$/.test(u)) {
    if (world.site === 'png') return answer(true, PNG);
    if (world.site === 'html') return answer(true, Buffer.from('<!doctype html><html></html>'));
    if (world.site === '404') return answer(false, [], 404);
    throw new TypeError('site down');
  }
  // Card service POST: record the body, answer a PNG unless down.
  let body = null;
  try { body = JSON.parse(opts && opts.body || 'null'); } catch { /* recorded as null */ }
  world.posts.push({ url: u, body });
  if (world.cardDown) return answer(false, []);
  return answer(true, PNG);
};

const S = require('../src/cards/showoff');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  Object.assign(world, { womDown: false, cardDown: false, site: 'html', posts: [] });
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack}`); }
});
const profilePosts = () => world.posts.filter((p) => p.url.endsWith('/profile'));

// ---- Routing through profilePayload ------------------------------------
test('untracked name with no website card gets a drawn overview card', async () => {
  const p = await S.profilePayload('Outsider', PRESSER);
  assert.ok(p.files && p.files.length === 1, `expected one attachment, got ${JSON.stringify(p)}`);
  assert.strictEqual(p.files[0].name, 'profile.png');
  assert.ok(!p.content || !/only made for clan members/.test(p.content), 'never the members-only line');
  const posts = profilePosts();
  assert.strictEqual(posts.length, 1, 'exactly one /profile render was posted');
  const body = posts[0].body;
  assert.strictEqual(body.rsn, 'Outsider');
  assert.strictEqual(body.totalLevel, 1500);
  assert.strictEqual(body.totalXp, 90000000);
  assert.strictEqual(body.combat, 100);
  assert.strictEqual(body.cluesTotal, 40);
  assert.deepStrictEqual(body.clog, { done: 300, total: 1600 });
  assert.deepStrictEqual(body.quests, { done: 150, total: 180 });
  assert.deepStrictEqual(body.combatTasks, { done: 200, total: 500 });
  assert.deepStrictEqual(body.achievements, { done: 400, total: 492 });
  assert.deepStrictEqual(body.pets, { done: 12, total: 45 });
  assert.strictEqual(body.badgeWord, 'Ironman');
  assert.ok(typeof body.badge === 'string' && body.badge.length > 100, 'badge icon rides along');
  assert.ok(!('clan' in body), 'no clan line for a stranger');
});

test('tracked name with no website card keeps the not-ready answer, no render posted', async () => {
  const p = await S.profilePayload('Clan Member', PRESSER);
  assert.strictEqual(p.content, S.PROFILE_NOT_READY);
  assert.ok(!p.files);
  assert.strictEqual(profilePosts().length, 0, 'member behaviour unchanged: no on-demand render');
});

test('a website card still wins wherever one exists', async () => {
  world.site = 'png';
  const p = await S.profilePayload('Outsider', PRESSER);
  assert.ok(p.files && p.files.length === 1);
  assert.match(p.content || '', /oathforsaken\.cc\/members\/outsider\.html/);
  assert.strictEqual(profilePosts().length, 0, 'the site card is used, not a redraw');
});

test('a name the game has never seen keeps the name error', async () => {
  const p = await S.profilePayload('Nobody Real', PRESSER);
  assert.strictEqual(p.content, 'Could not find the RuneScape name **Nobody Real**. Check the spelling and try again.');
  assert.ok(!p.files);
  assert.strictEqual(profilePosts().length, 0);
});

test('stats service down on an untracked name says so, never members-only', async () => {
  world.womDown = true;
  const p = await S.profilePayload('Outsider', PRESSER);
  assert.strictEqual(p.content, 'Could not reach the stats service right now. Try again in a bit.');
  assert.strictEqual(profilePosts().length, 0);
});

test('card service down on an untracked name says so', async () => {
  world.cardDown = true;
  const p = await S.profilePayload('Outsider', PRESSER);
  assert.strictEqual(p.content, 'The card service is down right now. Try again in a bit.');
  assert.ok(!p.files);
});

// ---- Data assembly (deps seam) ------------------------------------------
const bareStats = {
  accountType: 'regular', combat: 87,
  skills: { attack: { level: 99, xp: 13034431 }, defence: { level: 40, xp: 37224 }, runecrafting: { level: 99, xp: 13034431 } },
  kc: {},
};
test('assembly: totals fall back to the skill sum, 99s counted, runecraft mapped', async () => {
  const data = await S.generalProfileCardData('Some One', bareStats, {
    getProfile: async () => ({ notFound: true }),
    getClogTotal: async () => ({ notFound: true }),
    getClogPageWithItems: async () => ({ notFound: true }),
    driestItemUnit: () => null,
  });
  assert.strictEqual(data.totalLevel, 99 + 40 + 99);
  assert.strictEqual(data.totalXp, 13034431 + 37224 + 13034431);
  assert.strictEqual(data.n99, 2);
  assert.strictEqual(data.skillsTotal, 24);
  assert.strictEqual(data.combat, 87);
  assert.strictEqual(data.cluesTotal, null);
  for (const k of ['quests', 'combatTasks', 'achievements', 'clog', 'pets', 'luckUnit']) {
    assert.ok(!(k in data), `${k} stays off the card when its source has nothing`);
  }
});

test('assembly: a failed source leaves its section off, the rest still render', async () => {
  const data = await S.generalProfileCardData('Some One', bareStats, {
    getProfile: async () => { throw new Error('rp down'); },
    getClogTotal: async () => ({ obtained: 5, total: 100 }),
    getClogPageWithItems: async () => null,
    driestItemUnit: () => null,
  });
  assert.deepStrictEqual(data.clog, { done: 5, total: 100 });
  assert.ok(!('quests' in data) && !('pets' in data));
});

test('assembly: the luck unit rides with its icon when one can be drawn', async () => {
  const unit = { name: 'Tanzanite fang', id: 12922, score: 10, dryness: 80 };
  const withIcon = await S.generalProfileCardData('Some One', bareStats, {
    getProfile: async () => null,
    getClogTotal: async () => null,
    getClogPageWithItems: async () => null,
    driestItemUnit: () => unit,
    loadClogItems: async () => [{ iconB64: 'QUJD' }],
  });
  assert.deepStrictEqual(withIcon.luckUnit, { name: 'Tanzanite fang', score: 10, dryness: 80, icon: 'QUJD' });
  const noIcon = await S.generalProfileCardData('Some One', bareStats, {
    getProfile: async () => null,
    getClogTotal: async () => null,
    getClogPageWithItems: async () => null,
    driestItemUnit: () => unit,
    loadClogItems: async () => [{ iconB64: null }],
  });
  assert.deepStrictEqual(noIcon.luckUnit, { name: 'Tanzanite fang', score: 10, dryness: 80 });
});

(async () => {
  for (const q of queue) await q();
  console.log(`profile-general-card-tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
