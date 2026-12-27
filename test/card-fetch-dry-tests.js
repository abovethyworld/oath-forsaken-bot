// Tests for the card-fetch fold and the dryness figure fix
// (Dec 27, 2026):
//  - The card-service fetch stands in ONE home, showoff.fetchCard,
//    and activity / the quiet roster call through it. The folded
//    door carries the keep-alive connection option the showoff
//    copy always had, so every caller rides it.
//  - A missing drop's "would have this by now" figure is the
//    unit's dryness share, carried out of luck.js on the entry
//    itself. It is never rebuilt from the score: a part-owned
//    set scores past 50, where the old inversion ran negative
//    and the printed figure died at 0%.
// Run with: node test/card-fetch-dry-tests.js
// Stubs only: global.fetch is replaced before any card call;
// no real network, no writes to the real data/.
process.env.CARD_API_URL = process.env.CARD_API_URL || 'http://127.0.0.1:1/cards';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

const SRC = (p) => fs.readFileSync(path.join(__dirname, '..', 'src', p), 'utf8');

// ---- The fold: one fetch home ---------------------------------------

test('fold: fetchCardOnce stands only in showoff.js', () => {
  assert.strictEqual((SRC('cards/showoff.js').match(/async function fetchCardOnce/g) || []).length, 1);
  assert.ok(!SRC('cards/activity.js').includes('fetchCardOnce'), 'activity still carries a copy');
  assert.ok(!SRC('staff/quiet-roster.js').includes('fetchCardOnce'), 'quiet roster still carries a copy');
});

test('fold: activity and the quiet roster call the shared door', () => {
  assert.ok(SRC('cards/activity.js').includes("require('./showoff')"), 'activity does not require showoff');
  assert.ok(SRC('cards/activity.js').includes("fetchCard('/activity', body)"), 'activity does not call the door');
  assert.ok(SRC('staff/quiet-roster.js').includes("require('../cards/showoff')"), 'quiet roster does not require showoff');
  assert.ok(SRC('staff/quiet-roster.js').includes("fetchCard('/quiet-roster', body)"), 'quiet roster does not call the door');
  assert.ok(!SRC('cards/activity.js').includes('api/cards'), 'activity still names the card API itself');
  assert.ok(!SRC('staff/quiet-roster.js').includes('api/cards'), 'quiet roster still names the card API itself');
});

const showoff = require('../src/cards/showoff');

function stubFetch(handler) {
  const calls = [];
  global.fetch = async (url, init) => { calls.push({ url, init }); return handler(calls.length, url, init); };
  return calls;
}
const okResponse = (text) => ({
  ok: true, status: 200,
  headers: { get: () => null },
  arrayBuffer: async () => new TextEncoder().encode(text).buffer,
});

test('fold: the shared door rides the keep-alive dispatcher', async () => {
  const calls = stubFetch(() => okResponse('PNG'));
  const buf = await showoff.fetchCard('/kc', { a: 1 });
  assert.ok(Buffer.isBuffer(buf) && buf.toString() === 'PNG');
  assert.strictEqual(calls.length, 1);
  assert.ok(calls[0].init.dispatcher, 'the fetch ran without the dispatcher option');
  assert.strictEqual(typeof calls[0].init.dispatcher, 'object');
});

test('fold: the shared door retries a 429 once and lands', async () => {
  const calls = stubFetch((n) => (n === 1
    ? { ok: false, status: 429, headers: { get: (h) => (h === 'retry-after' ? '0.05' : null) }, arrayBuffer: async () => new ArrayBuffer(0) }
    : okResponse('LATE')));
  const buf = await showoff.fetchCard('/kc', { a: 1 });
  assert.ok(Buffer.isBuffer(buf) && buf.toString() === 'LATE');
  assert.strictEqual(calls.length, 2);
});

// ---- The dryness figure ----------------------------------------------
//
// Independent binomial tail: P(X > q) for X ~ Bin(n, p), by direct
// PMF summation. The expected figures below come from this, never
// from the module under test.
function pmf(n, p, k) {
  let c = 1;
  for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1);
  return c * Math.pow(p, k) * Math.pow(1 - p, n - k);
}
const wouldHave = (n, p, q) => {
  let s = 0;
  for (let k = q + 1; k <= n; k++) s += pmf(n, p, k);
  return s;
};
const luckShare = (n, p, q) => { // P(X < q)
  let s = 0;
  for (let k = 0; k < q; k++) s += pmf(n, p, k);
  return s;
};

const luck = require('../src/cards/luck');
const ENTRY = { sources: [{ c: 'test_boss', rate: 0.01 }], kind: 'normal' };
const figure = (dryness) => Math.round(dryness * 100);

test('dryness: under the line reads its true figure', () => {
  const sc = luck.scoreEntry(ENTRY, { test_boss: 10 }, 0);
  const want = wouldHave(10, 0.01, 0); // ≈ 0.0956
  assert.ok(Math.abs(sc.dryness - want) < 1e-9, `dryness ${sc.dryness} != ${want}`);
  assert.strictEqual(figure(sc.dryness), 10);
  assert.strictEqual(sc.score, Math.round(((0 - sc.dryness + 1) / 2) * 100));
});

test('dryness: at the line reads 50', () => {
  const sc = luck.scoreEntry(ENTRY, { test_boss: 69 }, 0);
  const want = wouldHave(69, 0.01, 0); // ≈ 0.4998
  assert.ok(Math.abs(sc.dryness - want) < 1e-9, `dryness ${sc.dryness} != ${want}`);
  assert.strictEqual(figure(sc.dryness), 50);
});

test('dryness: over the line reads its true figure', () => {
  const e2 = { sources: [{ c: 'test_boss', rate: 0.02 }], kind: 'normal' };
  const sc = luck.scoreEntry(e2, { test_boss: 200 }, 0);
  const want = wouldHave(200, 0.02, 0); // ≈ 0.9824
  assert.ok(Math.abs(sc.dryness - want) < 1e-6, `dryness ${sc.dryness} != ${want}`);
  assert.strictEqual(figure(sc.dryness), 98);
});

test('dryness: the extreme reads 100, never a clamped leftover', () => {
  const sc = luck.scoreEntry(ENTRY, { test_boss: 100000 }, 0);
  assert.ok(sc.dryness > 0.9999, `dryness ${sc.dryness}`);
  assert.strictEqual(figure(sc.dryness), 100);
  assert.strictEqual(sc.score, 0);
});

test('dryness: a dry report entry carries the share itself', () => {
  // Ranger boots: medium clues, rate folded over 4 rolls a clue.
  const rep = luck.dryReport({ clue_scrolls_medium: 100 }, [{ id: 2577, qty: 0 }]);
  assert.ok(rep && rep.missing.length === 1);
  const m = rep.missing[0];
  assert.strictEqual(m.name, 'Ranger boots');
  const want = wouldHave(400, 0.00088261253309797, 0); // ≈ 0.2976
  assert.ok(Math.abs(m.dryness - want) < 1e-6, `dryness ${m.dryness} != ${want}`);
  assert.strictEqual(figure(m.dryness), 30);
});

test('dryness: the page verdict line prints the true figure', () => {
  // No bludgeon pieces at 400 Sire kills: the set is the page's
  // driest missing drop and the plugin phrasing names its share.
  const page = [{ id: 13274, qty: 0 }, { id: 13275, qty: 0 }, { id: 13276, qty: 0 }];
  const v = luck.luckForPage({ abyssal_sire: 400 }, page);
  const want = Math.round(wouldHave(400, 0.0016145833333333333 * 3, 0) * 100); // ≈ 86
  assert.ok(v && v.dry, 'no dry line');
  assert.strictEqual(v.dry, `Abyssal bludgeon (${want}% would have this by now)`);
});

test('dryness: a part-owned set past score 50 keeps its true figure', () => {
  // Two of three bludgeon pieces at 400 Sire kills. The set is
  // missing (not complete) and its score lands past 50, the case
  // the old score inversion killed: 100 - 2 * score ran negative
  // and the card printed 0%.
  const page = [{ id: 13274, qty: 1 }, { id: 13275, qty: 1 }, { id: 13276, qty: 0 }];
  const rep = luck.dryReport({ abyssal_sire: 400 }, page);
  assert.ok(rep && rep.missing.length === 1);
  const m = rep.missing[0];
  assert.strictEqual(m.name, 'Abyssal bludgeon');
  const p = 0.0016145833333333333 * 3;
  const wantDry = wouldHave(400, p, 2); // ≈ 0.3058
  const wantLuck = luckShare(400, p, 2); // ≈ 0.4229
  const wantScore = Math.round(((wantLuck - wantDry + 1) / 2) * 100);
  assert.ok(Math.abs(m.dryness - wantDry) < 1e-6, `dryness ${m.dryness} != ${wantDry}`);
  assert.strictEqual(m.score, wantScore);
  assert.ok(m.score > 50, `score ${m.score} is not the over-50 case`);
  assert.strictEqual(figure(m.dryness), 31);
  assert.ok(figure(m.dryness) > 0, 'the figure died at zero');
});

(async () => {
  for (const f of queue) await f();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
