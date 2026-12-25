// Tests for bug hunt pass 3 (Dec 21, 2026): the files the member
// commands batch changed, re-read line by line, plus a sibling sweep
// for the four shapes passes 1-2 found (marker stamped before the
// action it guards, check read before an await and acted on after,
// guard keyed to the wrong bucket, record dropped before the
// irreversible step succeeds).
// Run with: node test/bug-hunt-pass3-tests.js
// Runs against the sandbox copy's data/ under tools/run-suites.sh.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// ---- Stubs, in place before the modules under test load --------------
let identImpl = async () => null;
const wom = require('../src/cards/wom');
Object.assign(wom, {
  getStats: async () => null,
  getCachedStats: () => null,
  statsFetchedAt: () => 0,
  getPlayerIdentity: (rsn) => identImpl(rsn),
});
const rp = require('../src/cards/runeprofile');
Object.assign(rp, {
  hasCachedClogPages: () => true,
  getCachedClogTotal: () => ({ obtained: 1, total: 2, fresh: true }),
  getClogPageWithItems: async () => ({ notFound: true }),
  getClogPages: async () => null,
  getClogTotal: async () => null,
  getClogSummary: async () => null,
  getProfile: async () => null,
  getCachedClogPage: () => null,
  getCachedClogPageItems: () => null,
  seedCollectionLog: async () => ({ pages: 0 }),
});
const icons = require('../src/cards/item-icons');
Object.assign(icons, { getItemIcon: async () => null });
// No network in these tests: every fetch fails at once, so card and
// site calls fall back the way they do in an outage.
global.fetch = async () => { throw new TypeError('pass3 tests run offline'); };

const teams = require('../src/teams');
const rsnLinks = require('../src/rsn-links');
const pc = require('../src/website/plugin-connect');
const S = require('../src/cards/showoff');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack}`); } });

const DATA = path.join(__dirname, '..', 'data');

// ─── 1. Team expiry sweep: state survives a failed listing delete ────
// sweepExpiredTeams promises (its own comment) that when a listing
// delete fails, the state entry survives and the next sweep retries.
// The mutation dropped every expired entry unconditionally, so a
// failed delete orphaned the listing message for good.
test('team sweep keeps the state of a team whose listing delete fails', async () => {
  const now = Date.now();
  const old = now - 25 * 3600 * 1000;
  const seedTeam = (id, channelId) => ({
    status: 'open', channelId, messageId: id, organizerId: 'pass3-org',
    createdAt: old, size: 5, members: {}, memberNames: {},
  });
  await teams.mutateTeams((s) => {
    if (!s.teams) s.teams = {}; // the fixture file starts as a bare {}
    s.teams['pass3-sweep-fail'] = seedTeam('pass3-sweep-fail', 'pass3-chan-fail');
    s.teams['pass3-sweep-ok'] = seedTeam('pass3-sweep-ok', 'pass3-chan-ok');
    s.teams['pass3-sweep-gone'] = seedTeam('pass3-sweep-gone', 'pass3-chan-gone');
  });
  try {
    const permErr = new Error('Missing Permissions'); permErr.code = 50013;
    const goneErr = new Error('Unknown Message'); goneErr.code = 10008;
    const chan = (del) => ({ isTextBased: () => true, messages: { delete: del } });
    const client = {
      channels: {
        fetch: async (id) => {
          if (id === 'pass3-chan-fail') return chan(async () => { throw permErr; });
          if (id === 'pass3-chan-ok') return chan(async () => ({}));
          if (id === 'pass3-chan-gone') return chan(async () => { throw goneErr; });
          throw new Error(`pass3 fake: unknown channel ${id}`);
        },
      },
    };
    await teams.sweepExpiredTeams(client);
    const ids = await teams.mutateTeams((s) => Object.keys(s.teams || {}));
    assert.ok(ids.includes('pass3-sweep-fail'),
      'a failed delete keeps the team in state so the next sweep retries');
    assert.ok(!ids.includes('pass3-sweep-ok'),
      'a deleted listing drops its state');
    assert.ok(!ids.includes('pass3-sweep-gone'),
      'a listing that is already gone drops its state');
  } finally {
    await teams.mutateTeams((s) => {
      if (!s.teams) return;
      delete s.teams['pass3-sweep-fail'];
      delete s.teams['pass3-sweep-ok'];
      delete s.teams['pass3-sweep-gone'];
    });
  }
});

// ─── 2. Plugin reconcile: a sync landing mid-lookup is not erased ────
// reconcileVerifiedLinks reads a member record, awaits the WOM
// identity lookup, then wrote the whole pre-lookup record back with
// the womId stamped. The site plugin API writes the same record on
// every sync, so a sync landing during the lookup was clobbered.
test('reconcile stamps womId without erasing a sync that landed mid-lookup', async () => {
  const membersDir = path.join(DATA, 'plugin-sync', 'members');
  fs.mkdirSync(membersDir, { recursive: true });
  const recFile = path.join(membersDir, 'pass3-racer.json');
  fs.writeFileSync(recFile, JSON.stringify({
    rsn: 'Pass3 Racer', discordId: 'pass3-user', collectionLog: { items: {} },
  }));
  let resolveIdent = null;
  let identCalled = false;
  identImpl = (rsn) => (rsn === 'Pass3 Racer'
    ? new Promise((res) => { identCalled = true; resolveIdent = res; })
    : Promise.resolve(null));
  try {
    const done = pc.reconcileVerifiedLinks();
    for (let i = 0; i < 200 && !identCalled; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(identCalled, 'the identity lookup fired for the unstamped record');
    // The plugin syncs while the lookup is away: fresh data lands on
    // the same record file, the way the site API writes it.
    fs.writeFileSync(recFile, JSON.stringify({
      rsn: 'Pass3 Racer', discordId: 'pass3-user', collectionLog: { items: { 123: 1 } },
    }));
    resolveIdent({ id: 424242 });
    await done;
    const after = JSON.parse(fs.readFileSync(recFile, 'utf8'));
    assert.strictEqual(after.womId, 424242, 'the womId stamp landed');
    assert.strictEqual(after.collectionLog.items['123'], 1,
      'the sync data written during the lookup survived the stamp');
  } finally {
    identImpl = async () => null;
    try { fs.unlinkSync(recFile); } catch { /* already gone */ }
    try { rsnLinks.removeRsn('pass3-user', 'Pass3 Racer'); } catch { /* cleanup only */ }
  }
});

// ─── 3. Slash cooldown gate reads the bucket the builders write ──────
// The payload builders record a use under their command family
// (noteUse(userId, 'kc') and friends), and the !-commands check the
// same family. The slash commands checked option names instead
// ('player', 'player_b', 'skill', 'period', 'board') - buckets
// nothing ever writes - so the slash-side cooldown notice was dead
// and every repeat slash command fired a full lookup.
function slashIx(uid, opts) {
  const ix = {
    user: { id: uid, username: 'Pass3', bot: false },
    commandName: 'pass3',
    options: {
      getString: (n) => (Object.prototype.hasOwnProperty.call(opts, n) ? opts[n] : null),
      getUser: () => null,
      getFocused: () => '',
    },
    replies: [],
    deferred: false,
    reply: async (p) => { ix.replies.push(p); },
    deferReply: async () => { ix.deferred = true; },
    editReply: async () => {},
  };
  return ix;
}

const SLASH_CASES = [
  ['kc', 'kc', { player: 'Zezima', activity: 'zulrah' }],
  ['clog', 'clog', { player: 'Zezima', activity: 'total' }],
  ['profile', 'profile', { player: 'Zezima', tab: null }],
  ['dry', 'dry', { player: 'Zezima', activity: null }],
  ['skills', 'skills', { player: 'Zezima', skill: null }],
  ['gains', 'gains', { player: 'Zezima', period: null }],
  ['compare', 'compare', { player_a: 'Zezima', player_b: 'Lynx Titan' }],
  ['leaderboard', 'leaderboard', { board: null }],
  ['total', 'total', { player: 'Zezima' }],
];
for (const [name, family, opts] of SLASH_CASES) {
  test(`/${name} slash command honours the ${family} cooldown`, async () => {
    const cmd = S.commands.find((c) => c.data.name === name);
    assert.ok(cmd, `/${name} command exists`);
    const uid = `pass3-cd-${name}`;
    S.noteUse(uid, family);
    const ix = slashIx(uid, opts);
    await cmd.run(ix);
    assert.ok(ix.replies.length && /^Too many lookups at once\./.test(ix.replies[0].content || ''),
      `/${name} answered with the cooldown notice (got ${JSON.stringify(ix.replies[0] || null)})`);
    assert.ok(!ix.deferred, `/${name} stopped at the gate instead of building the card`);
  });
}

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
