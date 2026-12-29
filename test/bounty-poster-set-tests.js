// Tests for the bounty poster set wiring (Dec 28, 2026): a set
// contract pays on any one of a named set, and its poster shows
// the whole set side by side, not one member of it. The Any
// Hunter Pet set is the four Hunter pets the owner named off the
// wiki - Baby Chinchompa, Herbi, Quetzin, and Mr McGroot. The
// Chompy chick is not a Hunter pet and is in no set, no proof
// target list, and no poster. The render-side guard (speck and
// set-count checks on real pixels) lives with the card service
// in services/card-service/test_poster.py; this file pins the
// bot-side plumbing: the set rides from the sync table into the
// pool entry, into the proof targets, and into the poster's
// picture list. Run with: node test/bounty-poster-set-tests.js
'use strict';
const assert = require('node:assert');

const sync = require('../src/community/bounty-sync');
const bounty = require('../src/community/bounty');

const SET_NAMES = ['Baby Chinchompa', 'Herbi', 'Quetzin', 'Mr McGroot'];

function sheetRow({ id, name, content, tier, thumbnail, lane }) {
  const r = new Array(14).fill('');
  r[0] = String(id);
  r[1] = name;
  r[2] = content;
  r[3] = tier;
  r[4] = thumbnail || '';
  r[10] = lane;
  r[11] = '1';
  return r;
}

function main() {
  // The sync table names the set, in the owner's order, with a
  // picture for every member and no Chompy chick anywhere in it.
  const set = sync.contractSetFor('Any Hunter Pet');
  assert.ok(Array.isArray(set), 'the Any Hunter Pet set is defined');
  assert.deepStrictEqual(set.map((s) => s.name), SET_NAMES, 'the set is the four Hunter pets, in order');
  for (const member of set) {
    assert.ok(/^https:\/\/oldschool\.runescape\.wiki\/images\//.test(member.image), `${member.name} carries a wiki picture`);
  }
  assert.ok(!/chompy/i.test(JSON.stringify(set)), 'the Chompy chick is not in the set');
  assert.strictEqual(sync.contractSetFor('Dragon Hunter Wand'), null, 'a single-target contract has no set');

  // A sheet sync attaches the set to the pool entry (so the sheet
  // can never wipe it), and a plain contract builds without one.
  const built = sync.buildContracts([
    ['id', 'name'],
    sheetRow({ id: 94, name: 'Any Hunter Pet', content: 'Hunter', tier: 'Hard', thumbnail: 'https://oldschool.runescape.wiki/images/Herbi.png?d8722', lane: 'Skilling' }),
    sheetRow({ id: 1, name: 'Dragon Hunter Wand', content: 'The Hueycoatl', tier: 'Easy', thumbnail: 'https://example.invalid/wand.png', lane: 'PvM' }),
  ]);
  assert.ok(!built.error, `sheet build is clean (${built.error || 'ok'})`);
  const hunter = built.contracts.find((c) => c.id === 94);
  assert.deepStrictEqual((hunter.set || []).map((s) => s.name), SET_NAMES, 'the built pool entry carries the set');
  const wand = built.contracts.find((c) => c.id === 1);
  assert.ok(!('set' in wand), 'a plain contract builds with no set field');

  // The proof set matches the poster set: the picker's target
  // list for the entry carries all four names, and no chick.
  const targets = sync.poolProofTargets(hunter);
  for (const name of SET_NAMES) {
    assert.ok(targets.includes(name), `the proof targets include ${name}`);
  }
  assert.ok(!targets.some((t) => /chompy/i.test(t)), 'the proof targets name no Chompy chick');

  // The bundled pool (the fallback copy the bot reads before any
  // sync) carries the same set on contract 94.
  const bundled = require('../src/community/bounty-pool.json');
  const b94 = bundled.contracts.find((c) => c.id === 94);
  assert.deepStrictEqual((b94.set || []).map((s) => s.name), SET_NAMES, 'the bundled pool carries the set on contract 94');

  // The poster's picture list: a record carrying the set sends
  // all four pictures; a record posted before sets existed picks
  // the set up from its pool entry; a set-less record sends none
  // (the poster falls back to its single image).
  const fromRecord = bounty._internals.posterSetImages({ poolId: 94, set, image: 'https://example.invalid/one.png' });
  assert.deepStrictEqual(fromRecord, set.map((s) => s.image), 'a record with the set sends all four pictures');
  const fromPool = bounty._internals.posterSetImages({ poolId: 94, set: null, image: 'https://example.invalid/one.png' });
  assert.deepStrictEqual(fromPool, set.map((s) => s.image), 'an older record picks the set up from the pool');
  const noSet = bounty._internals.posterSetImages({ poolId: 1, set: null, image: 'https://example.invalid/one.png' });
  assert.strictEqual(noSet, null, 'a set-less contract sends no set pictures');

  // The board post's set line: the owner's sentence, word for
  // word, standing last in the post's words for a set contract
  // and nowhere on a plain contract's post.
  const SET_LINE = 'Four pets can be earned by training Hunter: Baby Chin, Herbi, Quetzin, and Mr McGroot. Bring back any one of the four.';
  assert.strictEqual(sync.contractSetLineFor('Any Hunter Pet'), SET_LINE, 'the set line is the owner\u2019s sentence, word for word');
  assert.strictEqual(hunter.setLine, SET_LINE, 'the built pool entry carries the set line');
  assert.strictEqual(b94.setLine, SET_LINE, 'the bundled pool carries the set line');
  assert.strictEqual(sync.contractSetLineFor('Dragon Hunter Wand'), null, 'a plain contract has no set line');

  const now = Date.now();
  const setBounty = {
    target: 'Any Hunter Pet', location: 'Hunter', threat: 'Hard', lane: 'Skilling',
    pet: true, blurb: null, poolId: 94, set: null, setLine: null,
    createdAt: now, expiresAt: now + 21 * 86400000, days: 21,
  };
  const setLines = bounty._internals.boardLines(setBounty, null).split('\n');
  assert.strictEqual(setLines[setLines.length - 1], SET_LINE, 'the set line stands last in the board post words');
  assert.ok(setLines[2].startsWith('The drop has to be earned after the contract posts.'), 'the default blurb line still stands above it');
  const plainBounty = { ...setBounty, target: 'Dragon Hunter Wand', poolId: 1, pet: false, lane: 'PvM' };
  const plainLines = bounty._internals.boardLines(plainBounty, null).split('\n');
  assert.strictEqual(plainLines.length, 5, 'a plain contract post keeps its five lines, no set line');

  console.log('bounty-poster-set-tests: all checks passed');
}

main();
