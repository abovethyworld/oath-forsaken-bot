// /profile card promise population (Dec 23, 2026): the "card isn't
// ready yet" answer may only go to a name the website actually
// builds cards for. cardTrackedNames() is that population as the
// bot can know it: the WOM group, the friends file, and the RSNs
// linked to members with recorded standing. A name whose only
// claim is the lb-extras hand file (a leaderboard extra the site
// has never read) must NOT be in it, or /profile promises a card
// that can never build. Fixtures are written into the sandbox
// data dir and restored afterwards. Run with:
// node test/profile-card-tracked-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, '..', 'data');
const config = require('../src/config');
const showoff = require('../src/cards/showoff');

const FILES = ['wom-group.json', 'friends.json', 'lb-extras.json', 'rsn-links.json', 'membership.json'];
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
    const MEMBER_ID = '999000111222333';
    write('wom-group.json', [{ rsn: 'Cardgap Group' }]);
    write('friends.json', [{ rsn: 'Cardgap Friend', discordId: '999000444555666' }]);
    write('lb-extras.json', { members: [], friends: ['Cardgap Handonly'] });
    write('rsn-links.json', { [MEMBER_ID]: { rsns: ['Cardgap Member'], active: 'Cardgap Member' } });
    write('membership.json', { [config.guildId]: { [MEMBER_ID]: { standing: 'member', at: 1, via: 'test' } } });

    const names = (await showoff.cardTrackedNames()).map((n) => n.toLowerCase());
    assert.ok(names.includes('cardgap group'), 'WOM group name is card-tracked');
    assert.ok(names.includes('cardgap friend'), 'friends-file name is card-tracked');
    assert.ok(names.includes('cardgap member'), 'standing member link is card-tracked');
    assert.ok(!names.includes('cardgap handonly'), 'lb-extras hand-file-only name is NOT card-tracked');

    // Unreadable group list (file gone): the population is
    // unknowable, so the answer must be null - the caller turns
    // that into "isn't ready yet", never "not tracked". A member
    // was told he was not tracked when a transient store failure
    // emptied the lists during a deploy (Dec 23, 2026).
    fs.unlinkSync(path.join(DATA, 'wom-group.json'));
    assert.strictEqual(await showoff.cardTrackedNames(), null,
      'unreadable WOM group list reads as null (no evidence), not an empty population');

    console.log('profile-card-tracked-tests: all ok');
  } finally {
    for (const f of FILES) {
      const p = path.join(DATA, f);
      if (saved[f] === null) { try { fs.unlinkSync(p); } catch { /* already gone */ } }
      else fs.writeFileSync(p, saved[f]);
    }
  }
})().catch((e) => { console.error(e); process.exit(1); });
