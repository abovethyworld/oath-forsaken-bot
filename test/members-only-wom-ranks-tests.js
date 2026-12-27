// Members-only WOM standings (Dec 27, 2026, the owner's ruling:
// "Friends unranked, members counted against members only").
// kcStandings in src/cards/wom.js used to count every player in
// the merged cache and vault - Friends and searched strangers
// alongside members - so the !kc card's clan rank and clan total,
// the compare cards' ranks, and the compare picker's boss totals
// all counted the whole cache population. The standings now count
// the member claims only (the RSNs linked to a record with
// 'member' standing, read through the same doors the ranked pool
// reads), and the new skillStandings door in wom.js counts the
// same way. The cache population itself does not narrow: a
// Friend's own numbers still read back whole, they just carry no
// clan rank. Fixtures are written into the sandbox data dir and
// restored afterwards. Run with: node test/members-only-wom-ranks-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, '..', 'data');
const config = require('../src/config');
const wom = require('../src/cards/wom');

const FILES = ['rsn-links.json', 'membership.json', 'wom-cache-v3.json', 'player-vault.json'];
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
    const MEMBER_ID = '999200111222333';
    const NEW_ID = '999200333444555';
    const VAULT_ID = '999200222333444';
    const GUEST_ID = '999200888999000';
    const LEFT_ID = '999200999000111';
    const FRIEND_ID = '999200444555666';
    write('rsn-links.json', {
      [MEMBER_ID]: { rsns: ['Stands Member', 'Stands Alt'], active: 'Stands Member' },
      [NEW_ID]: { rsns: ['Stands Newcomer'], active: 'Stands Newcomer' },
      [VAULT_ID]: { rsns: ['Stands Vaultmate'], active: 'Stands Vaultmate' },
      [GUEST_ID]: { rsns: ['Stands Guest'], active: 'Stands Guest' },
      [LEFT_ID]: { rsns: ['Stands Left'], active: 'Stands Left' },
      [FRIEND_ID]: { rsns: ['Stands Friend'], active: 'Stands Friend' },
    });
    // A Friend holds a link but no membership record at all; the
    // guest and the leaver hold records that are not 'member'.
    write('membership.json', { [config.guildId]: {
      [MEMBER_ID]: { standing: 'member', at: 1, via: 'test' },
      [NEW_ID]: { standing: 'member', at: 1, via: 'test' },
      [VAULT_ID]: { standing: 'member', at: 1, via: 'test' },
      [GUEST_ID]: { standing: 'guest', at: 1, via: 'test' },
      [LEFT_ID]: { standing: 'left', at: 1, via: 'test' },
    } });
    // Cached numbers: the Friend, the stranger, the guest and the
    // leaver all outscore the member at Zulrah and in Slayer. In
    // the old standings the member would have stood below all of
    // them; in the members-only standings none of them is counted.
    const now = Date.now();
    const entry = (kc, skills) => ({ fetchedAt: now, stats: { kc, skills } });
    write('wom-cache-v3.json', {
      'stands member': entry({ zulrah: 500 }, {
        slayer: { xp: 1000, level: 99 }, overall: { xp: 5000, level: 2000 },
        runecrafting: { xp: 700, level: 80 },
      }),
      'stands alt': entry({ zulrah: 300 }, {
        slayer: { xp: 500, level: 90 }, overall: { xp: 2000, level: 1500 },
      }),
      'stands friend': entry({ zulrah: 900 }, {
        slayer: { xp: 9000, level: 99 }, overall: { xp: 9000, level: 2200 },
        runecrafting: { xp: 5000, level: 99 },
      }),
      'stands guest': entry({ zulrah: 700 }, { slayer: { xp: 7000, level: 99 } }),
      'stands left': entry({ zulrah: 600 }, { slayer: { xp: 6000, level: 99 } }),
      'stands stranger': entry({ zulrah: 800 }, { slayer: { xp: 8000, level: 99 } }),
      // A member with no Zulrah kills at all: no place in the
      // standings, but the claim stands.
      'stands newcomer': entry({ vorkath: 10 }, {}),
    });
    // A second member stands in the vault only: the standings read
    // the merged population (cache and vault together), filtered
    // by the claims.
    write('player-vault.json', {
      'stands vaultmate': entry({ zulrah: 400 }, { slayer: { xp: 750, level: 95 } }),
    });

    // The KC standings are the member claims alone, best first.
    const kc = wom.kcStandings('zulrah');
    assert.deepStrictEqual(kc, [
      { name: 'stands member', kc: 500 },
      { name: 'stands vaultmate', kc: 400 },
      { name: 'stands alt', kc: 300 },
    ], 'kcStandings counts the member claims only, vault member included');

    // A member's rank counts members only: four higher cached
    // scores stand outside the count, so the member is #1.
    assert.strictEqual(kc.findIndex((r) => r.name === 'stands member') + 1, 1,
      'the member ranks #1 against members only, ahead of the higher-KC Friend in the cache');

    // The clan total the callers sum from the rows counts members
    // only: 500 + 400 + 300, none of the outsiders' kills.
    assert.strictEqual(kc.reduce((s, r) => s + r.kc, 0), 1200,
      'the clan total summed from the standings counts members only');

    // A Friend's card carries no clan rank: the rank lookup over
    // the standings misses for them, the way the card reads it.
    assert.strictEqual(kc.findIndex((r) => r.name === 'stands friend'), -1,
      'no Friend row in the standings, so the !kc rank lookup misses for a Friend');
    assert.strictEqual(kc.findIndex((r) => r.name === 'stands stranger'), -1,
      'no stranger row in the standings');
    assert.strictEqual(kc.findIndex((r) => r.name === 'stands guest'), -1,
      'no guest row in the standings');

    // The population itself did not narrow: the Friend's and the
    // stranger's own numbers still read back whole for their own
    // cards, and the merged population still holds them.
    const friendCached = wom.getCachedStats('Stands Friend');
    assert.ok(friendCached && friendCached.stats && friendCached.stats.kc
      && friendCached.stats.kc.zulrah === 900,
      'a Friend keeps their own KC numbers for their own card');
    const merged = wom.mergedPlayers();
    assert.ok(merged['stands friend'] && merged['stands stranger'],
      'the merged cache population still holds Friends and strangers');

    // The skill standings door counts the same claims: the member
    // stands first in Slayer with the Friend's 9,000 XP outside
    // the count, and the runecraft key still maps to runecrafting.
    assert.deepStrictEqual(wom.skillStandings('slayer'), [
      { name: 'stands member', xp: 1000 },
      { name: 'stands vaultmate', xp: 750 },
      { name: 'stands alt', xp: 500 },
    ], 'skillStandings counts the member claims only');
    assert.deepStrictEqual(wom.skillStandings('runecraft'), [
      { name: 'stands member', xp: 700 },
    ], 'skillStandings keeps the runecraft -> runecrafting key map, members only');
    assert.deepStrictEqual(wom.skillStandings('overall').map((r) => r.name),
      ['stands member', 'stands alt'],
      'the overall standings count members only');

    // The !kc card body (kcCardBody in showoff.js): the clan
    // facts ride the body only for a member claim. A Friend's
    // body carries their own kills and no rank, no clan total,
    // no member count - so the drawn card carries no clan total
    // line and no share-of-clan tile. A member's body keeps all
    // of them, and a member with no kills on the boss keeps the
    // clan total line too: the test is the claim, not a place in
    // the standings.
    const showoff = require('../src/cards/showoff');
    const zulrah = showoff.kcEntry('zulrah');
    const friendBody = showoff.kcCardBody('Stands Friend', zulrah,
      { kc: { zulrah: 900 } }, null, null, null);
    assert.strictEqual(friendBody.kcValue, 900, 'a Friend keeps their own kills on their card body');
    assert.strictEqual(friendBody.rank, null, 'a Friend body carries no clan rank');
    assert.strictEqual(friendBody.clanTotal, null, 'a Friend body carries no clan total');
    assert.strictEqual(friendBody.members, null, 'a Friend body carries no member count');
    assert.strictEqual(friendBody.rankOf, null, 'a Friend body carries no "of N" count');
    const memberBody = showoff.kcCardBody('Stands Member', zulrah,
      { kc: { zulrah: 500 } }, null, null, null);
    assert.strictEqual(memberBody.rank, 1, 'a member body carries their members-only rank');
    assert.strictEqual(memberBody.clanTotal, 1200, 'a member body carries the members-only clan total');
    assert.strictEqual(memberBody.members, 3, 'a member body carries the member count');
    assert.strictEqual(memberBody.rankOf, 3, 'a member body carries the "of N" count');
    const newcomerBody = showoff.kcCardBody('Stands Newcomer', zulrah,
      { kc: { vorkath: 10 } }, null, null, null);
    assert.strictEqual(newcomerBody.rank, null, 'a member with no kills on the boss holds no rank on it');
    assert.strictEqual(newcomerBody.clanTotal, 1200,
      'a member with no kills on the boss still carries the clan total: the test is the claim');
    assert.strictEqual(newcomerBody.members, 3, 'the newcomer body carries the member count');

    console.log('members-only-wom-ranks-tests: all ok');
  } finally {
    for (const f of FILES) {
      const p = path.join(DATA, f);
      if (saved[f] === null) { try { fs.unlinkSync(p); } catch { /* already gone */ } }
      else fs.writeFileSync(p, saved[f]);
    }
  }
})().catch((e) => { console.error(e); process.exit(1); });
