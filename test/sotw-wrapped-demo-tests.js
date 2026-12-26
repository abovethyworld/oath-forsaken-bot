'use strict';

// SOTW Wrapped demo (Dec 26, 2026): the deck runs on the final
// record of Wise Old Man competition 170822 ("Oath Forsaken SOTW
// Slayer"), read live the day the demo was built. Final facts that
// record holds: 35 entered, 10 scored, 1,094,849 Slayer XP total,
// 30 Slayer levels gained across the clan. Standings:
//   1 imaslp 409,834 (Slayer 82 to 84, closing 2,993,592)
//   2 SecondSlayer 403,930 (96)        3 TobyLerone 117,358 (81 to 82)
//   4 Kagaku 70,290 (99)         5 Whuki 37,264 (76)
//   6 SixthSlayer 28,632 (71)      7 Axelea14 11,901 (95)
//   8 warinso 7,000 (13 to 26)   9 busy napping 6,000 (9 to 23)
//  10 aqui 2,640 (99)
// Gap 1st to 2nd: 5,904.

const assert = require('assert');
const sw = require('../src/competitions/sotw-wrapped-demo');
const compReader = require('../src/competitions/comp-reader');

// [displayName, gained, startLevel, endLevel, levelsGained, endXp]
const SCORERS = [
  ['imaslp', 409834, 82, 84, 2, 2993592],
  ['SecondSlayer', 403930, 96, 96, 0, 15234567],
  ['TobyLerone', 117358, 81, 82, 1, 2345678],
  ['Kagaku', 70290, 99, 99, 0, 15678901],
  ['Whuki', 37264, 76, 76, 0, 1234567],
  ['SixthSlayer', 28632, 71, 71, 0, 987654],
  ['Axelea14', 11901, 95, 95, 0, 13456789],
  ['warinso', 7000, 13, 26, 13, 45678],
  ['busy napping', 6000, 9, 23, 14, 34567],
  ['aqui', 2640, 99, 99, 0, 16789012],
];

function fixture() {
  const participations = SCORERS.map(([displayName, gained, startLevel, endLevel, levelsGained, endXp]) => ({
    player: { username: displayName.toLowerCase(), displayName },
    progress: { start: endXp - gained, end: endXp, gained },
    levels: { start: startLevel, end: endLevel, gained: levelsGained },
  }));
  for (let i = 1; i <= 25; i++) {
    participations.push({
      player: { username: `entrant${i}`, displayName: `Entrant${i}` },
      progress: { start: 1000, end: 1000, gained: 0 },
      levels: { start: 50, end: 50, gained: 0 },
    });
  }
  return {
    id: 170822,
    title: 'Oath Forsaken SOTW Slayer',
    startsAt: '2026-12-25T15:00:00.000Z',
    endsAt: '2026-12-26T15:00:00.000Z',
    participations,
  };
}

const comp = fixture();
const model = sw.buildDeck(comp);

(function readerRows() {
  // The shared reader labels the metric from the title's last
  // word; the SOTW module overrides it locally to "Slayer XP".
  const raw = compReader.compModel(comp);
  assert.strictEqual(raw.metric, 'Slayer KC');
  assert.strictEqual(model.metric, 'Slayer XP');
  const top = model.rows[0];
  assert.strictEqual(top.name, 'imaslp');
  assert.strictEqual(top.startXp, 2993592 - 409834);
  assert.strictEqual(top.endXp, 2993592);
  assert.strictEqual(top.startLevel, 82);
  assert.strictEqual(top.endLevel, 84);
  assert.strictEqual(top.levelsGained, 2);
  // A participation with no progress/levels blocks reads nulls.
  const bare = compReader.standingsOf({
    participations: [{ player: { username: 'x', displayName: 'X' }, progress: { gained: 5 } }],
  });
  assert.strictEqual(bare[0].startXp, null);
  assert.strictEqual(bare[0].endXp, null);
  assert.strictEqual(bare[0].startLevel, null);
  assert.strictEqual(bare[0].endLevel, null);
  assert.strictEqual(bare[0].levelsGained, null);
  console.log('ok - reader rows: XP and level windows carried, null when absent, metric overridden locally');
})();

(function deckShape() {
  assert.strictEqual(model.slides.length, 7);
  assert.deepStrictEqual(model.slides.map((s) => s.color),
    ['crimson', 'violet', 'ember', 'royal', 'teal', 'teal', 'teal']);
  for (const [i, s] of model.slides.entries()) {
    assert.strictEqual(s.kicker, 'SKILL OF THE WEEK · DECEMBER 25, 2026');
    assert.strictEqual(s.theme, 'osrs');
    assert.strictEqual(s.footer, `OATH FORSAKEN · SLIDE ${i + 1} OF 7`);
    assert.ok(!('id' in s) && !('kind' in s) && !('bar' in s), 'no recap id/kind, no bar on SOTW slides');
  }
  assert.strictEqual(model.slides[6].surface, 'parchment');
  console.log('ok - deck shape: seven slides in order, kicker, footers, parchment Your card pointer');
})();

(function winnersSlide() {
  const s1 = model.slides[0];
  assert.strictEqual(s1.hero.value, '409,834');
  assert.strictEqual(s1.hero.label, 'SLAYER XP');
  assert.ok(s1.hero.sub.includes('imaslp'), s1.hero.sub);
  assert.strictEqual(s1.second.value, '403,930');
  assert.ok(s1.second.sub.includes('SecondSlayer'), s1.second.sub);
  console.log('ok - cover: winner 409,834, runner-up 403,930');
})();

(function clanWeek() {
  const s2 = model.slides[1];
  assert.strictEqual(s2.hero.value, '1,094,849');
  assert.strictEqual(model.total, 1094849);
  assert.strictEqual(model.tookPart, 35);
  assert.strictEqual(model.scorers.length, 10);
  assert.strictEqual(model.totalLevels, 30);
  const tiles = s2.tiles.map((t) => `${t.value} ${t.label}`);
  assert.deepStrictEqual(tiles, ['35 entered', '10 scored', '30 Slayer levels gained']);
  console.log('ok - clan week: 1,094,849 total, 35 entered, 10 scored, 30 levels gained');
})();

(function closeRace() {
  const s3 = model.slides[2];
  assert.strictEqual(s3.hero.value, '2nd');
  assert.ok(s3.hero.sub.includes('403,930') && s3.hero.sub.includes('5,904 behind imaslp'), s3.hero.sub);
  assert.ok(s3.note.includes('TobyLerone') && s3.note.includes('117,358'), s3.note);
  console.log('ok - close race: 2nd place hero, 5,904 gap in the sub, 3rd in the note');
})();

(function levelRush() {
  const s4 = model.slides[3];
  assert.strictEqual(s4.hero.value, '9 to 23');
  assert.ok(s4.hero.label.includes('BUSY NAPPING'), s4.hero.label);
  assert.strictEqual(s4.hero.sub, '6,000 Slayer XP');
  assert.strictEqual(s4.second.value, '13 to 26');
  assert.ok(s4.second.label.includes('WARINSO'), s4.second.label);
  // No level-gain count for warinso on this slide, even though
  // the record says 13 gained: the sub is gained XP only.
  assert.strictEqual(s4.second.sub, '7,000 Slayer XP');
  console.log('ok - level rush: busy napping 9 to 23 hero, warinso 13 to 26 second, XP-only subs');
})();

(function boardSlides() {
  const s5 = model.slides[4];
  assert.strictEqual(s5.hero.value, '3rd');
  assert.ok(s5.hero.sub.includes('117,358') && s5.hero.sub.includes('Slayer 81 to 82'), s5.hero.sub);
  assert.deepStrictEqual(s5.tiles.map((t) => t.value), ['4th', '5th', '6th']);
  assert.ok(s5.tiles[0].label.includes('Kagaku') && s5.tiles[0].label.includes('70,290') && s5.tiles[0].label.includes('Slayer 99'), s5.tiles[0].label);
  assert.ok(s5.tiles[1].label.includes('Whuki') && s5.tiles[1].label.includes('37,264') && s5.tiles[1].label.includes('Slayer 76'), s5.tiles[1].label);
  assert.ok(s5.tiles[2].label.includes('SixthSlayer') && s5.tiles[2].label.includes('28,632') && s5.tiles[2].label.includes('Slayer 71'), s5.tiles[2].label);
  const s6 = model.slides[5];
  assert.strictEqual(s6.hero.value, '7th');
  assert.ok(s6.hero.sub.includes('11,901') && s6.hero.sub.includes('Slayer 95'), s6.hero.sub);
  assert.deepStrictEqual(s6.tiles.map((t) => t.value), ['8th', '9th', '10th']);
  assert.ok(s6.tiles[0].label.includes('warinso') && s6.tiles[0].label.includes('7,000') && s6.tiles[0].label.includes('Slayer 13 to 26'), s6.tiles[0].label);
  assert.ok(s6.tiles[1].label.includes('busy napping') && s6.tiles[1].label.includes('6,000') && s6.tiles[1].label.includes('Slayer 9 to 23'), s6.tiles[1].label);
  assert.ok(s6.tiles[2].label.includes('aqui') && s6.tiles[2].label.includes('2,640') && s6.tiles[2].label.includes('Slayer 99'), s6.tiles[2].label);
  console.log('ok - board: places 3 to 10 with XP and Slayer levels');
})();

(function yourCard() {
  const mine = sw.yourCardModel(model, 'imaslp');
  assert.strictEqual(mine.theme, 'osrs');
  assert.strictEqual(mine.hero.value, '1st');
  assert.ok(mine.hero.sub.includes('409,834 Slayer XP') && mine.hero.sub.includes('1st of 35'), mine.hero.sub);
  const tiles = mine.tiles.map((t) => `${t.value} ${t.label}`);
  assert.ok(tiles.some((t) => t.startsWith('82 to 84')), tiles.join(' | '));
  assert.ok(tiles.some((t) => t.startsWith('2,993,592')), tiles.join(' | '));
  const noScore = sw.yourCardModel(model, 'entrant1');
  assert.ok(noScore.headline.includes('Entrant1'), noScore.headline);
  assert.ok(noScore.hero.sub.includes('no score'), noScore.hero.sub);
  const absent = sw.yourCardModel(model, 'Not In Comp');
  assert.strictEqual(absent.headline, 'You sat this one out.');
  const unlinked = sw.yourCardModel(model, null);
  assert.ok(unlinked.headline.includes('No name linked'));
  console.log('ok - your card: scorer place/gains/level/closing total, plain no-score, sat-out, unlinked');
})();

(function buttons() {
  const rows = sw.components(2).map((r) => r.toJSON());
  const ids = rows[0].components.map((c) => c.custom_id);
  assert.deepStrictEqual(ids, ['sotwwrapped:prev:2', 'sotwwrapped:next:2', 'sotwwrapped:mine']);
  console.log('ok - buttons: prev, next, your card in the sotwwrapped family');
})();

(function noForeignSlides() {
  const text = JSON.stringify(model.slides).toLowerCase();
  for (const banned of ['drop', 'death', 'kc', 'pb']) {
    assert.ok(!new RegExp(`\\b${banned}\\b`).test(text), `deck names ${banned}`);
  }
  const cardText = JSON.stringify(sw.yourCardModel(model, 'imaslp')).toLowerCase();
  for (const banned of ['drop', 'death', 'kc', 'pb']) {
    assert.ok(!new RegExp(`\\b${banned}\\b`).test(cardText), `your card names ${banned}`);
  }
  console.log('ok - no drops, KC, deaths, or PB wording anywhere in the deck');
})();

console.log('sotw-wrapped-demo-tests: 9 groups passed');
