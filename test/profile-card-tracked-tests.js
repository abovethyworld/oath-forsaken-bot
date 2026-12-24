// /profile card promise population (Dec 23, 2026): the "card isn't
// ready yet" answer may only go to a name the website actually
// builds cards for. cardTrackedNames() is that population as the
// bot can know it, and it follows standing (Dec 24, 2026), the
// same rule the site exporter builds the roster by: member
// records' linked RSNs are in; a guest record is neither a member
// nor a friend source, so a guest's names are in only when the
// WOM group list carries them; the friends file is in; a departed
// name whose leaver flow has processed is out even while the
// group list still carries it; a returner is in or out by the
// standing they came back at. A name whose only claim is the
// lb-extras hand file (a leaderboard extra the site has never
// read) must NOT be in it, or /profile promises a card that can
// never build. Fixtures are written into the sandbox data dir and
// restored afterwards. Run with:
// node test/profile-card-tracked-tests.js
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
    const BACK_ID = '999000777888999';
    const GUEST_ID = '999000888999000';
    write('wom-group.json', [{ rsn: 'Cardgap Group' }, { rsn: 'Cardgap Gone' },
      { rsn: 'Cardgap Open' }, { rsn: 'Cardgap Back' }, { rsn: 'Cardgap Guestgroup' }]);
    write('friends.json', [{ rsn: 'Cardgap Friend', discordId: '999000444555666' }]);
    write('lb-extras.json', { members: [], friends: ['Cardgap Handonly'] });
    write('rsn-links.json', {
      [MEMBER_ID]: { rsns: ['Cardgap Member', 'Cardgap Back'], active: 'Cardgap Member' },
      [GUEST_ID]: { rsns: ['Cardgap Guest', 'Cardgap Guestgroup'], active: 'Cardgap Guest' },
    });
    write('membership.json', { [config.guildId]: {
      [MEMBER_ID]: { standing: 'member', at: 1, via: 'test' },
      [GUEST_ID]: { standing: 'guest', at: 1, via: 'test' },
    } });
    // The leaver machinery's snapshots (Dec 24, 2026): the WOM
    // group list still carries all three departed names, because
    // group removal is a hand step that lags the departure. Gone's
    // case ran to the day-7 close; Open's case is still open;
    // Back's snapshot name is live-linked to a standing member
    // again, so a live claim holds it.
    write('departed.json', {
      [GONE_ID]: { name: 'Gone', rsns: ['Cardgap Gone'], at: 1, via: 'leave', womIds: {} },
      [OPEN_ID]: { name: 'Open', rsns: ['Cardgap Open'], at: 1, via: 'leave', womIds: {} },
      [BACK_ID]: { name: 'Back', rsns: ['Cardgap Back'], at: 1, via: 'leave', womIds: {} },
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
    assert.ok(names.includes('cardgap group'), 'WOM group name is card-tracked');
    assert.ok(names.includes('cardgap friend'), 'friends-file name is card-tracked');
    assert.ok(names.includes('cardgap member'), 'standing member link is card-tracked');
    assert.ok(!names.includes('cardgap handonly'), 'lb-extras hand-file-only name is NOT card-tracked');
    assert.ok(!names.includes('cardgap gone'),
      'departed name with a finished (day-7 closed) leaver flow is NOT card-tracked');
    assert.ok(!names.includes('cardgap open'),
      'departed name with a case still open is NOT card-tracked: the departure is processed at case open, so no card can build');
    assert.ok(names.includes('cardgap back'),
      'departed snapshot name with a live link claim stays card-tracked');
    // The standing rule (Dec 24, 2026): a guest record is neither
    // a member nor a friend source, so a returner who came back
    // as a guest is out of the set by standing, not by departure -
    // unless the WOM group list carries the name, which is the
    // site's own member source and builds the card there too.
    assert.ok(!names.includes('cardgap guest'),
      'guest record name not on the group list is NOT card-tracked (the guest rule)');
    assert.ok(names.includes('cardgap guestgroup'),
      'guest name carried by the WOM group list IS card-tracked, like the site roster');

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
