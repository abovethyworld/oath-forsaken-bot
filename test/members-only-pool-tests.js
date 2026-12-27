// Members-only ranked pool (Dec 27, 2026, the owner's ruling:
// "Friends unranked, members counted against members only").
// rankedNames() is the pool every board the cards build counts
// over: the leaderboard boards, the clog-total card's rank, the
// driest sweep, the daily WOM sync set. The pool is now the
// member claims only - the RSNs linked to a record with 'member'
// standing, read from the same sources cardTrackedNames reads.
// A Friend's name never stands in it (friends file, group list,
// or hand file alike), a group-only or hand-file-only name drops
// out, and guests stay out as they always were. The card promise
// does NOT narrow with it: cardTrackedNames still claims Friends,
// so a Friend's card keeps building with all their own numbers.
// Fixtures are written into the sandbox data dir and restored
// afterwards. Run with: node test/members-only-pool-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, '..', 'data');
const config = require('../src/config');
const showoff = require('../src/cards/showoff');

const FILES = ['wom-group.json', 'friends.json', 'lb-extras.json', 'rsn-links.json',
  'membership.json', 'wom-cache-v3.json'];
const saved = {};
for (const f of FILES) {
  const p = path.join(DATA, f);
  saved[f] = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
}
function write(f, value) {
  fs.writeFileSync(path.join(DATA, f), JSON.stringify(value, null, 2));
}

(async () => {
  try {
    delete process.env.STORE_BACKEND; // json mode: files are the stores
    const MEMBER_ID = '999100111222333';
    const GUEST_ID = '999100888999000';
    const LEFT_ID = '999100999000111';
    const FRIEND_ID = '999100444555666';
    write('wom-group.json', [{ rsn: 'Pool Member' }, { rsn: 'Pool Group Friend' },
      { rsn: 'Pool Group Only' }]);
    write('friends.json', [{ rsn: 'Pool Friend', discordId: FRIEND_ID },
      { rsn: 'Pool Group Friend', discordId: '999100777888999' }]);
    write('lb-extras.json', { members: ['Pool Hand Member'], friends: ['Pool Hand Friend'] });
    write('rsn-links.json', {
      [MEMBER_ID]: { rsns: ['Pool Member', 'Pool Member Alt'], active: 'Pool Member' },
      [GUEST_ID]: { rsns: ['Pool Guest'], active: 'Pool Guest' },
      [LEFT_ID]: { rsns: ['Pool Left'], active: 'Pool Left' },
      [FRIEND_ID]: { rsns: ['Pool Friend'], active: 'Pool Friend' },
    });
    write('membership.json', { [config.guildId]: {
      [MEMBER_ID]: { standing: 'member', at: 1, via: 'test' },
      [GUEST_ID]: { standing: 'guest', at: 1, via: 'test' },
      [LEFT_ID]: { standing: 'left', at: 1, via: 'test' },
    } });
    // Cached numbers: the Friend outscores the member in Slayer.
    // In the old pool the Friend would stand above the member on
    // the board; in the members-only pool the member's rank counts
    // members only, so the Friend's bigger number never enters it.
    const now = Date.now();
    const stats = (slayerXp, overallXp) => ({
      fetchedAt: now,
      stats: {
        skills: {
          slayer: { xp: slayerXp, level: 99 },
          overall: { xp: overallXp, level: 2000 },
        },
        kc: {},
      },
    });
    write('wom-cache-v3.json', {
      'pool member': stats(1000, 5000),
      'pool member alt': stats(500, 2000),
      'pool friend': stats(9000, 9000),
    });

    const pool = (await showoff.rankedNames()).map((n) => n.toLowerCase());
    assert.ok(pool.includes('pool member'), 'standing member link is in the ranked pool');
    assert.ok(pool.includes('pool member alt'), 'standing member alt is in the ranked pool');
    assert.ok(!pool.includes('pool friend'),
      'friends-file name is NOT in the ranked pool (Friends unranked)');
    assert.ok(!pool.includes('pool group friend'),
      'Friend carried by the group list is NOT in the ranked pool (the group list is not a claim)');
    assert.ok(!pool.includes('pool group only'),
      'group-only name is NOT in the ranked pool (the group list alone never counts)');
    assert.ok(!pool.includes('pool hand member'),
      'hand-file-only name is NOT in the ranked pool (a hand list is not a live record)');
    assert.ok(!pool.includes('pool hand friend'),
      'lb-extras friends name is NOT in the ranked pool');
    assert.ok(!pool.includes('pool guest'), 'guest record name is NOT in the ranked pool');
    assert.ok(!pool.includes('pool left'), 'left record name is NOT in the ranked pool');
    assert.strictEqual(pool.length, 2, 'the pool is exactly the member claims');

    // The card promise did not narrow: Friends still claim cards.
    const tracked = (await showoff.cardTrackedNames()).map((n) => n.toLowerCase());
    assert.ok(tracked.includes('pool friend'),
      'friends-file name is still card-tracked (a Friend keeps their card)');
    assert.ok(tracked.includes('pool group friend'),
      'group-carried Friend is still card-tracked');
    assert.ok(tracked.includes('pool member'), 'member is still card-tracked');
    assert.ok(!tracked.includes('pool hand member'),
      'hand-file-only name is still not card-tracked (unchanged)');

    // A member's rank counts members only: the Friend's higher
    // cached Slayer XP never enters the board, so the member
    // stands first of the two member rows.
    const board = showoff.lbBuildBoard({ v: 'skills', k: 'slayer' },
      await showoff.rankedNames());
    assert.deepStrictEqual(board.rows.map((r) => r.name), ['Pool Member', 'Pool Member Alt'],
      'the skills board rows are the member claims only');
    assert.strictEqual(board.rows.findIndex((r) => r.name === 'Pool Member') + 1, 1,
      'the member ranks #1 against members only, ahead of the higher-XP Friend outside the pool');
    // The clog-total card finds its rank the same way (a findIndex
    // over the clogs board built on this pool), so a Friend's card
    // gets no rank from the pool while their own numbers stand.
    const clogBoard = showoff.lbBuildBoard({ v: 'clogs', k: 'total' },
      await showoff.rankedNames());
    assert.strictEqual(clogBoard.rows.findIndex((r) => r.name.toLowerCase() === 'pool friend'), -1,
      'no Friend row on the clogs board, so the clog-total rank lookup misses for a Friend');

    console.log('members-only-pool-tests: all ok');
  } finally {
    for (const f of FILES) {
      const p = path.join(DATA, f);
      if (saved[f] === null) { try { fs.unlinkSync(p); } catch { /* already gone */ } }
      else fs.writeFileSync(p, saved[f]);
    }
  }
})().catch((e) => { console.error(e); process.exit(1); });
