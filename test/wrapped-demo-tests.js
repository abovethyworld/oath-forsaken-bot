'use strict';

// Wrapped demo (Dec 19, 2026): the slide math runs on the real
// BOTW that ended Dec 18, 2026 (WOM comps 169934 + 169731, pulled
// the day the demo was built). Final facts those comps hold:
// Zulrah High Tier, 32 in, 80 KC total, Bax Da Boy 76, InventedIron 4,
// nobody else scored. Barrows Low Tier, 32 in (the same 32), 6
// chests total, Ben Lad Iron 6, nobody else scored.

const assert = require('assert');
const wd = require('../src/competitions/wrapped-demo');

// One roster of 32: the same people were in both tiers, most with 0.
const ROSTER = ['Bax Da Boy', 'InventedIron', 'Ben Lad Iron'];
while (ROSTER.length < 32) ROSTER.push(`Zero${ROSTER.length}`);
function comp(title, gainsByName, id) {
  return {
    id,
    title,
    startsAt: '2026-12-11T15:00:00.000Z',
    endsAt: '2026-12-18T15:00:00.000Z',
    participations: ROSTER.map((displayName) => ({
      player: { username: displayName.toLowerCase(), displayName },
      progress: { gained: gainsByName[displayName] || 0 },
    })),
  };
}

const high = wd.compModel(comp('Oath Forsaken HT BOTW Zulrah', { 'Bax Da Boy': 76, InventedIron: 4 }, 169934));
const low = wd.compModel(comp('Oath Forsaken LT BOTW Barrows', { 'Ben Lad Iron': 6 }, 169731));
const model = wd.buildModel(high, low);

(function winners() {
  assert.strictEqual(high.tier, 'High Tier');
  assert.strictEqual(high.boss, 'Zulrah');
  assert.strictEqual(high.metric, 'Zulrah KC');
  assert.strictEqual(high.total, 80);
  assert.strictEqual(high.winner.name, 'Bax Da Boy');
  assert.strictEqual(low.winner.name, 'Ben Lad Iron');
  assert.strictEqual(low.total, 6);
  const s1 = model.slides[0];
  assert.strictEqual(s1.color, 'crimson');
  assert.strictEqual(s1.theme, 'osrs');
  assert.strictEqual(s1.art, 'zulrah-serpentine');
  assert.strictEqual(s1.art2, 'barrows-lineup');
  assert.strictEqual(s1.hero.value, '76');
  assert.ok(s1.hero.sub.includes('Bax Da Boy'), s1.hero.sub);
  assert.strictEqual(s1.second.value, '6');
  assert.ok(s1.second.sub.includes('Ben Lad Iron'), s1.second.sub);
  console.log('ok - winners slide: real winners, real totals');
})();

(function clanWeek() {
  const s2 = model.slides[1];
  assert.strictEqual(s2.hero.value, '80');
  const tiles = s2.tiles.map((t) => `${t.value} ${t.label}`);
  assert.ok(tiles.some((t) => t.startsWith('6 ') && t.includes('Barrows chests')), tiles.join(' | '));
  assert.ok(tiles.some((t) => t.startsWith('32 ')), tiles.join(' | '));
  assert.ok(tiles.some((t) => t.startsWith('3 ') && t.includes('scored at all')), tiles.join(' | '));
  console.log('ok - clan week: totals, 32 took part, 3 scored');
})();

(function closeCalls() {
  const s3 = model.slides[2];
  assert.strictEqual(s3.hero.value, '2nd');
  assert.ok(s3.hero.sub.includes('InventedIron') && s3.hero.sub.includes('72 behind Bax Da Boy'), s3.hero.sub);
  assert.ok(s3.note.includes('took all 6 Barrows chests'), s3.note);
  console.log('ok - close calls: Owner 2nd in High Tier, Low Tier plain about no other scorers');
})();

(function yourCard() {
  const mine = wd.yourCardModel(model, 'InventedIron');
  assert.strictEqual(mine.theme, 'osrs');
  assert.strictEqual(mine.art, 'zulrah-serpentine');
  assert.strictEqual(mine.hero.value, '2nd');
  assert.ok(mine.hero.sub.includes('4 Zulrah KC') && mine.hero.sub.includes('2nd of 32'), mine.hero.sub);
  assert.ok(mine.tiles[0].label.includes('no score'), JSON.stringify(mine.tiles));
  const unlinked = wd.yourCardModel(model, null);
  assert.ok(unlinked.headline.includes('No name linked'));
  const absent = wd.yourCardModel(model, 'Not In Comp');
  assert.strictEqual(absent.headline, 'You sat this one out.');
  console.log('ok - your card: place and gains per tier, plain when absent or unlinked');
})();

(function firstOnBoard() {
  const snaps = [
    { compId: 169934, at: '2026-12-11T15:23:17.115Z', ranks: { InventedIron: { gained: 0 }, 'Bax Da Boy': { gained: 0 } } },
    { compId: 169934, at: '2026-12-13T19:36:56.919Z', ranks: { InventedIron: { gained: 4 }, 'Bax Da Boy': { gained: 0 } } },
    { compId: 169934, at: '2026-12-14T06:49:09.979Z', ranks: { InventedIron: { gained: 4 }, 'Bax Da Boy': { gained: 1 } } },
  ];
  const first = wd.firstOnBoard(snaps, 169934);
  assert.strictEqual(first.name, 'InventedIron');
  assert.strictEqual(first.gained, 4);
  assert.ok(first.dayText.includes('Sunday, December 13'), first.dayText);
  assert.strictEqual(wd.firstOnBoard(snaps, 169731), null);
  const withFirst = wd.buildModel(high, low, snaps);
  assert.strictEqual(withFirst.slides.length, 5);
  assert.strictEqual(withFirst.slides[2].hero.value, '1ST');
  assert.strictEqual(withFirst.slides[2].art, 'zulrah-magma');
  assert.strictEqual(withFirst.slides[3].art, 'zulrah-tanzanite');
  assert.strictEqual(withFirst.slides[4].surface, 'parchment');
  assert.ok(withFirst.slides[2].hero.sub.includes('on the board by Sunday, December 13'), withFirst.slides[2].hero.sub);
  assert.ok(withFirst.slides[4].footer.includes('SLIDE 5 OF 5'), withFirst.slides[4].footer);
  assert.strictEqual(model.slides.length, 4, 'no snapshots, no first slide');
  console.log('ok - first on the board: InventedIron by Sunday Dec 13, slide joins the deck');
})();

(function announcement() {
  const mentions = wd.mentionMap({
    111: { rsns: ['Bax Da Boy'], active: 'Bax Da Boy' },
    222: { rsns: ['Ben Lad Iron'], active: 'Ben Lad Iron' },
    333: { rsns: ['InventedIron'], active: 'InventedIron' },
  });
  const text = wd.announcementText(model, mentions);
  assert.ok(text.startsWith('# <:botwwinner:1559070945400987740> BOSS OF THE WEEK WINNERS'), text.split('\n')[0]);
  assert.ok(text.includes('**First Place: <@111> (Bax Da Boy)**'), text);
  assert.ok(text.includes('**First Place: <@222> (Ben Lad Iron)**'), text);
  assert.ok(text.includes('**76 Zulrah KC.**'), text);
  assert.ok(text.includes('**Clan total: 80 Zulrah KC**'), text);
  assert.ok(text.includes('**Clan total: 6 Barrows chests**'), text);
  assert.ok(text.includes('<@333> (InventedIron)') && text.includes('2nd in High Tier'), text);
  assert.ok(text.includes('<t:1797001200:F>') && text.includes('<t:1797606000:F>'), text);
  assert.ok(!text.includes('—'), 'no em dashes in member-facing text');
  assert.ok(text.length < 2000, 'fits one Discord message');
  const noLinks = wd.announcementText(model, new Map());
  assert.ok(noLinks.includes('**First Place: Bax Da Boy**'), noLinks.split('\n').slice(0, 8).join('\n'));
  console.log('ok - announcement: official format, mentions from links, timestamps, no em dashes');
})();

(function buttons() {
  const rows = wd.components(2).map((r) => r.toJSON());
  const ids = rows[0].components.map((c) => c.custom_id);
  assert.deepStrictEqual(ids, ['wrapped:prev:2', 'wrapped:next:2', 'wrapped:mine']);
  console.log('ok - buttons: prev, next, your card');
})();

console.log('wrapped-demo-tests: 7 groups passed');
