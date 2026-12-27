// Members-only skill standings in showoff.js (Dec 27, 2026, the
// owner's ruling: "Friends unranked, members counted against
// members only"). The skills cards' ranks (the skills card's
// overall rank, the single-skill card's rank, and the compare
// skills card's per-side ranks) all read through skillRank, whose
// local skillStandings in src/cards/showoff.js used to count the
// whole merged cache population - Friends and searched strangers
// alongside members. The standings now count the member claims
// only (the RSNs linked to a record with 'member' standing, read
// through the same doors the WOM standings read), so a member's
// skill rank counts members alone and a Friend's skills card
// carries their XP with no clan rank. The cache population itself
// does not narrow: a Friend's own numbers still read back whole.
// Fixtures are written into the sandbox data dir and restored
// afterwards. Run with: node test/members-only-skill-repoint-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, '..', 'data');
const config = require('../src/config');
const showoff = require('../src/cards/showoff');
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
    const MEMBER_ID = '999300111222333';
    const GUEST_ID = '999300888999000';
    const LEFT_ID = '999300999000111';
    const FRIEND_ID = '999300444555666';
    write('rsn-links.json', {
      [MEMBER_ID]: { rsns: ['Repoint Member', 'Repoint Alt'], active: 'Repoint Member' },
      [GUEST_ID]: { rsns: ['Repoint Guest'], active: 'Repoint Guest' },
      [LEFT_ID]: { rsns: ['Repoint Left'], active: 'Repoint Left' },
      [FRIEND_ID]: { rsns: ['Repoint Friend'], active: 'Repoint Friend' },
    });
    // A Friend holds a link but no membership record at all; the
    // guest and the leaver hold records that are not 'member'.
    write('membership.json', { [config.guildId]: {
      [MEMBER_ID]: { standing: 'member', at: 1, via: 'test' },
      [GUEST_ID]: { standing: 'guest', at: 1, via: 'test' },
      [LEFT_ID]: { standing: 'left', at: 1, via: 'test' },
    } });
    // Cached numbers: the Friend, the stranger, the guest and the
    // leaver all outscore the member in Slayer and overall. In the
    // old standings the member would have stood below all of them;
    // in the members-only standings none of them is counted.
    const now = Date.now();
    const entry = (skills) => ({ fetchedAt: now, stats: { kc: {}, skills } });
    write('wom-cache-v3.json', {
      'repoint member': entry({
        slayer: { xp: 1000, level: 99 }, overall: { xp: 5000, level: 2000 },
        runecrafting: { xp: 700, level: 80 },
      }),
      'repoint alt': entry({
        slayer: { xp: 500, level: 90 }, overall: { xp: 2000, level: 1500 },
      }),
      'repoint friend': entry({
        slayer: { xp: 9000, level: 99 }, overall: { xp: 9000, level: 2200 },
        runecrafting: { xp: 5000, level: 99 },
      }),
      'repoint guest': entry({ slayer: { xp: 7000, level: 99 } }),
      'repoint left': entry({ slayer: { xp: 6000, level: 99 } }),
      'repoint stranger': entry({ slayer: { xp: 8000, level: 99 } }),
    });
    write('player-vault.json', {});

    // The standings are exactly the member claims, best first.
    assert.deepStrictEqual(
      showoff.skillStandings('slayer').map((r) => r.name),
      ['repoint member', 'repoint alt'],
      'skill standings hold the member claims only');
    assert.deepStrictEqual(
      showoff.skillStandings('overall').map((r) => r.name),
      ['repoint member', 'repoint alt'],
      'overall standings hold the member claims only');

    // A member's skill rank counts members only, with the
    // higher-XP Friend standing in the cache outside the count.
    assert.strictEqual(showoff.skillRank('Repoint Member', 'slayer'), 1,
      'member ranks #1 in Slayer against members only');
    assert.strictEqual(showoff.skillRank('Repoint Alt', 'slayer'), 2,
      'the member alt ranks behind the member, members only');
    assert.strictEqual(showoff.skillRank('Repoint Member', 'overall'), 1,
      'member ranks #1 overall against members only');

    // The runecraft -> runecrafting key map still holds: the
    // Friend's 5,000 runecrafting XP never enters the count, so
    // the member's 700 stands #1 among members.
    assert.strictEqual(showoff.skillRank('Repoint Member', 'runecraft'), 1,
      'runecraft rank reads the runecrafting row, members only');

    // A Friend has no clan rank on any skill, while their own
    // numbers still read back whole from the merged population.
    assert.strictEqual(showoff.skillRank('Repoint Friend', 'slayer'), null,
      'a Friend carries no clan rank in Slayer');
    assert.strictEqual(showoff.skillRank('Repoint Friend', 'overall'), null,
      'a Friend carries no clan rank overall');
    assert.strictEqual(showoff.skillRank('Repoint Stranger', 'slayer'), null,
      'a searched stranger carries no clan rank');
    const friendEntry = wom.mergedPlayers()['repoint friend'];
    assert.ok(friendEntry, 'the Friend still stands in the merged population');
    assert.strictEqual(friendEntry.stats.skills.slayer.xp, 9000,
      'the Friend\'s own Slayer XP reads back whole');

    console.log('members-only-skill-repoint-tests: all passed');
  } finally {
    for (const f of FILES) {
      const p = path.join(DATA, f);
      if (saved[f] === null) { try { fs.unlinkSync(p); } catch { /* already gone */ } }
      else fs.writeFileSync(p, saved[f]);
    }
  }
})().catch((e) => { console.error(e); process.exit(1); });
