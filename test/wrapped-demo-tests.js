'use strict';

// Wrapped demo (Dec 19, 2026): the slide math runs on the real
// BOTW that ended Dec 18, 2026 (WOM comps 169934 + 169731, pulled
// the day the demo was built). Final facts those comps hold:
// Zulrah High Tier, 32 in, 80 KC total, Bax Da Boy 76, Ptstud 4,
// nobody else scored. Barrows Low Tier, 32 in (the same 32), 6
// chests total, Ben Lad Iron 6, nobody else scored.

const assert = require('assert');
const wd = require('../src/wrapped-demo');

// One roster of 32: the same people were in both tiers, most with 0.
const ROSTER = ['Bax Da Boy', 'Ptstud', 'Ben Lad Iron'];
while (ROSTER.length < 32) ROSTER.push(`Zero${ROSTER.length}`);
function comp(title, gainsByName) {
  return {
    title,
    startsAt: '2026-12-11T15:00:00.000Z',
    endsAt: '2026-12-18T15:00:00.000Z',
    participations: ROSTER.map((displayName) => ({
      player: { username: displayName.toLowerCase(), displayName },
      progress: { gained: gainsByName[displayName] || 0 },
    })),
  };
}

const high = wd.compModel(comp('Oath Forsaken HT BOTW Zulrah', { 'Bax Da Boy': 76, Ptstud: 4 }));
const low = wd.compModel(comp('Oath Forsaken LT BOTW Barrows', { 'Ben Lad Iron': 6 }));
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
  assert.strictEqual(s1.title, 'BOTW Winners');
  assert.strictEqual(s1.sections[0].groups[0].entries[0].name, 'Bax Da Boy');
  assert.strictEqual(s1.sections[1].groups[0].entries[0].facts, '6 Barrows chests');
  console.log('ok - winners slide: real winners, real totals');
})();

(function clanWeek() {
  const entries = model.slides[1].sections[0].groups[0].entries;
  const names = entries.map((e) => e.name);
  assert.ok(names.includes('80 Zulrah KC'), names.join(' | '));
  assert.ok(names.includes('6 Barrows chests'), names.join(' | '));
  assert.ok(names.includes('32 people'), names.join(' | '));
  const scored = entries.find((e) => e.name === '3 people');
  assert.ok(scored && scored.facts.includes('scored at all'), JSON.stringify(entries));
  console.log('ok - clan week: totals, 32 took part, 3 scored');
})();

(function closeCalls() {
  const s3 = model.slides[2];
  const highEntry = s3.sections[0].groups[0].entries[0];
  assert.strictEqual(highEntry.name, 'Ptstud');
  assert.ok(highEntry.facts.includes('2nd') && highEntry.facts.includes('72 behind Bax Da Boy'), highEntry.facts);
  const lowEntry = s3.sections[1].groups[0].entries[0];
  assert.strictEqual(lowEntry.name, 'Nobody else scored');
  assert.ok(lowEntry.facts.includes('took all 6 Barrows chests'), lowEntry.facts);
  console.log('ok - close calls: the owner 2nd in High Tier, Low Tier plain about no other scorers');
})();

(function yourCard() {
  const mine = wd.yourCardModel(model, 'Ptstud');
  const entries = mine.sections[0].groups[0].entries;
  assert.ok(entries[0].facts.includes('2nd of 32') && entries[0].facts.includes('4 Zulrah KC'), entries[0].facts);
  assert.ok(entries[1].facts.includes('no score'), entries[1].facts);
  const unlinked = wd.yourCardModel(model, null);
  assert.ok(unlinked.verdict.includes('No RuneScape name is linked'));
  const absent = wd.yourCardModel(model, 'Not In Comp');
  assert.strictEqual(absent.verdict, 'You were not in this BOTW.');
  console.log('ok - your card: place and gains per tier, plain when absent or unlinked');
})();

(function announcement() {
  const mentions = wd.mentionMap({
    111: { rsns: ['Bax Da Boy'], active: 'Bax Da Boy' },
    222: { rsns: ['Ben Lad Iron'], active: 'Ben Lad Iron' },
    333: { rsns: ['Ptstud'], active: 'Ptstud' },
  });
  const text = wd.announcementText(model, mentions);
  assert.ok(text.startsWith('# <:botwwinner:1559070945400987740> BOSS OF THE WEEK WINNERS'), text.split('\n')[0]);
  assert.ok(text.includes('**First Place: <@111> (Bax Da Boy)**'), text);
  assert.ok(text.includes('**First Place: <@222> (Ben Lad Iron)**'), text);
  assert.ok(text.includes('**76 Zulrah KC.**'), text);
  assert.ok(text.includes('**Clan total: 80 Zulrah KC**'), text);
  assert.ok(text.includes('**Clan total: 6 Barrows chests**'), text);
  assert.ok(text.includes('<@333> (Ptstud)') && text.includes('2nd in High Tier'), text);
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

console.log('wrapped-demo-tests: 6 groups passed');
