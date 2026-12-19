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
  assert.strictEqual(high.metric, 'Zulrah kills');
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
  assert.ok(names.includes('80 Zulrah kills'), names.join(' | '));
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
  assert.ok(entries[0].facts.includes('2nd of 32') && entries[0].facts.includes('4 Zulrah kills'), entries[0].facts);
  assert.ok(entries[1].facts.includes('no score'), entries[1].facts);
  const unlinked = wd.yourCardModel(model, null);
  assert.ok(unlinked.verdict.includes('No RuneScape name is linked'));
  const absent = wd.yourCardModel(model, 'Not In Comp');
  assert.strictEqual(absent.verdict, 'You were not in this BOTW.');
  console.log('ok - your card: place and gains per tier, plain when absent or unlinked');
})();

(function buttons() {
  const rows = wd.components(2).map((r) => r.toJSON());
  const ids = rows[0].components.map((c) => c.custom_id);
  assert.deepStrictEqual(ids, ['wrapped:prev:2', 'wrapped:next:2', 'wrapped:mine']);
  console.log('ok - buttons: prev, next, your card');
})();

console.log('wrapped-demo-tests: 5 groups passed');
