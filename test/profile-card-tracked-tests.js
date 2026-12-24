// /profile card promise population (Dec 23, 2026; rule replaced
// Dec 24, 2026 by leaver tracking design C, folded into design
// B): the "card isn't ready yet" answer may only go to a name the
// website actually builds cards for. cardTrackedNames() is that
// population as the bot can know it, and a name counts as tracked
// only while a live claim holds it: the RSNs linked to a record
// with 'member' standing, and the RSNs in the friends file. The
// WOM group list alone is never a claim (it lags both ways and
// the site builds no card from it by itself), a guest record is
// not a claim, a bare link with no member standing behind it is
// not a claim, the leaver machinery's snapshots are not claims,
// and a name whose only claim is the lb-extras hand file (a
// leaderboard extra the site has never read) must NOT be in it,
// or /profile promises a card that can never build. Fixtures are
// written into the sandbox data dir and restored afterwards. Run
// with: node test/profile-card-tracked-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, '..', 'data');
const config = require('../src/config');
const showoff = require('../src/cards/showoff');

const FILES = ['wom-group.json', 'friends.json', 'lb-extras.json', 'rsn-links.json', 'membership.json',
  'departed.json', 'cleanup-cases.json', 'cleanup-closed.json'];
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
    const GONE_ID = '999000555666777';
    const OPEN_ID = '999000666777888';
    const GUEST_ID = '999000888999000';
    const LEFT_ID = '999000999000111';
    const NOREC_ID = '999000222333444';
    write('wom-group.json', [{ rsn: 'Cardgap Group' }, { rsn: 'Cardgap Gone' },
      { rsn: 'Cardgap Open' }, { rsn: 'Cardgap Back' }, { rsn: 'Cardgap Guestgroup' }]);
    write('friends.json', [{ rsn: 'Cardgap Friend', discordId: '999000444555666' }]);
    write('lb-extras.json', { members: [], friends: ['Cardgap Handonly'] });
    write('rsn-links.json', {
      [MEMBER_ID]: { rsns: ['Cardgap Member', 'Cardgap Back'], active: 'Cardgap Member' },
      [GUEST_ID]: { rsns: ['Cardgap Guest', 'Cardgap Guestgroup'], active: 'Cardgap Guest' },
      [LEFT_ID]: { rsns: ['Cardgap Leftlink'], active: 'Cardgap Leftlink' },
      [NOREC_ID]: { rsns: ['Cardgap Norecord'], active: 'Cardgap Norecord' },
    });
    write('membership.json', { [config.guildId]: {
      [MEMBER_ID]: { standing: 'member', at: 1, via: 'test' },
      [GUEST_ID]: { standing: 'guest', at: 1, via: 'test' },
      [LEFT_ID]: { standing: 'left', at: 1, via: 'test' },
    } });
    // The leaver machinery's snapshots: the group list still
    // carries the departed names (group removal is a hand step
    // that lags), Gone's case ran to the day-7 close, Open's case
    // is still open. Under the claim rule none of that matters:
    // a snapshot is not a claim, so both names are out for the
    // same reason - nothing live holds them. Back's snapshot name
    // is live-linked to a standing member, so a claim holds it.
    write('departed.json', {
      [GONE_ID]: { name: 'Gone', rsns: ['Cardgap Gone'], at: 1, via: 'leave', womIds: {} },
      [OPEN_ID]: { name: 'Open', rsns: ['Cardgap Open'], at: 1, via: 'leave', womIds: {} },
    });
    write('cleanup-cases.json', {
      [OPEN_ID]: { openedAt: 1, openedBy: 'leave', name: 'Open', rsns: ['Cardgap Open'],
        priorStanding: 'member', priorLink: { rsns: ['Cardgap Open'], active: 'Cardgap Open' },
        priorRank: 'Initiate', priorRoleIds: [] },
    });
    write('cleanup-closed.json', {
      [GONE_ID]: { name: 'Gone', rsns: ['Cardgap Gone'], priorStanding: 'member',
        priorRank: 'Initiate', openedBy: 'leave', openedAt: 1, closedAt: 2, closedBy: 'day-7 sweep' },
    });

    const names = (await showoff.cardTrackedNames()).map((n) => n.toLowerCase());
    assert.ok(names.includes('cardgap member'), 'standing member link is card-tracked');
    assert.ok(names.includes('cardgap friend'), 'friends-file name is card-tracked');
    assert.ok(names.includes('cardgap back'),
      'departed snapshot name claimed by a live member link stays card-tracked');
    assert.ok(!names.includes('cardgap group'),
      'WOM group name with no live claim is NOT card-tracked (the group list alone is never a claim)');
    assert.ok(!names.includes('cardgap gone'),
      'departed name with a finished leaver flow and no live claim is NOT card-tracked');
    assert.ok(!names.includes('cardgap open'),
      'departed name with a case still open and no live claim is NOT card-tracked');
    assert.ok(!names.includes('cardgap handonly'), 'lb-extras hand-file-only name is NOT card-tracked');
    assert.ok(!names.includes('cardgap guest'),
      'guest record name is NOT card-tracked (a guest record is not a claim)');
    assert.ok(!names.includes('cardgap guestgroup'),
      'guest name carried by the WOM group list is still NOT card-tracked (the group list is not a claim)');
    assert.ok(!names.includes('cardgap leftlink'),
      'name linked under a left record is NOT card-tracked (no member standing behind the link)');
    assert.ok(!names.includes('cardgap norecord'),
      'name linked under no record at all is NOT card-tracked (a bare link is not a claim)');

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
