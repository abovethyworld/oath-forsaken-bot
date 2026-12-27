// Tests for the /profile rank progress line (src/cards/showoff.js, Dec 19,
// 2026, betterment scan item 5): the pure rankProgress helper over
// fixture banked times (just joined, mid-ladder, exactly on a
// threshold, top rank, far past the top), the reach date moving
// day-for-day with the time still needed, the one-fill bar, the
// no-tenure-record case (no line at all), and the rest of the
// rendered card payload staying byte-identical.
// Run with: node test/profile-rank-progress-tests.js
// Stubs only: no Discord, no network, no data/ reads or writes.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { AttachmentBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

const showoff = require('../src/cards/showoff');
const config = require('../src/config');
const { MONTH_MS, DAY_MS } = require('../src/utils');

const { rankProgress, rankProgressBar, rankProgressText, rankProgressForRsn, withRankProgress, RANK_BAR_FILL, RANK_BAR_EMPTY, RANK_BAR_BLOCKS } = showoff;

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const LADDER = config.seniorityRanks; // the real, single ladder definition
const short = (r) => (r ? String(r.name).split(' ')[0] : null);

// ---- rankProgress: fixture banked times ------------------------------
test('ladder is read from config.seniorityRanks and is the clan ladder', () => {
  const names = [...LADDER].sort((a, b) => a.minMonths - b.minMonths).map(short);
  assert.deepStrictEqual(names, ['Initiate', 'Acolyte', 'Devout', 'Zealot', 'Heretic', 'Godslayer']);
});

test('just joined: Initiate, next Acolyte, needs a full month', () => {
  const p = rankProgress(0, LADDER, NOW);
  assert.strictEqual(short(p.current), 'Initiate');
  assert.strictEqual(short(p.next), 'Acolyte');
  assert.strictEqual(p.neededMs, 1 * MONTH_MS);
  assert.strictEqual(p.reachDate.getTime(), NOW + MONTH_MS);
  assert.strictEqual(p.fraction, 0);
});

test('mid-ladder: 4 months -> Devout, next Zealot in 2 months', () => {
  const p = rankProgress(4 * MONTH_MS, LADDER, NOW);
  assert.strictEqual(short(p.current), 'Devout');
  assert.strictEqual(short(p.next), 'Zealot');
  assert.strictEqual(p.neededMs, 2 * MONTH_MS);
  assert.strictEqual(p.reachDate.getTime(), NOW + 2 * MONTH_MS);
  assert.ok(Math.abs(p.fraction - 1 / 3) < 1e-9);
});

test('exactly on a threshold: the new rank is current, the next is the target', () => {
  const p = rankProgress(6 * MONTH_MS, LADDER, NOW);
  assert.strictEqual(short(p.current), 'Zealot');
  assert.strictEqual(short(p.next), 'Heretic');
  assert.strictEqual(p.neededMs, 3 * MONTH_MS);
  assert.strictEqual(p.fraction, 0);
  const justUnder = rankProgress(6 * MONTH_MS - 1, LADDER, NOW);
  assert.strictEqual(short(justUnder.current), 'Devout');
  assert.strictEqual(justUnder.neededMs, 1);
});

test('top rank: Godslayer, next is null, nothing needed, full fraction', () => {
  const p = rankProgress(12 * MONTH_MS, LADDER, NOW);
  assert.strictEqual(short(p.current), 'Godslayer');
  assert.strictEqual(p.next, null);
  assert.strictEqual(p.neededMs, 0);
  assert.strictEqual(p.reachDate, null);
  assert.strictEqual(p.fraction, 1);
});

test('far past the top threshold: still Godslayer, next null', () => {
  const p = rankProgress(40 * MONTH_MS, LADDER, NOW);
  assert.strictEqual(short(p.current), 'Godslayer');
  assert.strictEqual(p.next, null);
  assert.strictEqual(p.bankedMs, 40 * MONTH_MS);
});

test('rank pick agrees with the seniority sync (rankForMonths) across the ladder', () => {
  const { rankForMonths } = require('../src/ranks/seniority');
  for (let d = 0; d <= 420; d += 3) {
    const ms = d * DAY_MS;
    assert.strictEqual(rankProgress(ms, LADDER, NOW).current, rankForMonths(ms / MONTH_MS), `day ${d}`);
  }
});

test('bad banked input reads as zero; empty ladder gives null', () => {
  assert.strictEqual(short(rankProgress(-5, LADDER, NOW).current), 'Initiate');
  assert.strictEqual(short(rankProgress(NaN, LADDER, NOW).current), 'Initiate');
  assert.strictEqual(rankProgress(1000, [], NOW), null);
  assert.strictEqual(rankProgress(1000, null, NOW), null);
});

test('helper does not mutate the ladder', () => {
  const before = JSON.stringify(LADDER);
  rankProgress(5 * MONTH_MS, LADDER, NOW);
  assert.strictEqual(JSON.stringify(LADDER), before);
});

// ---- reach date moves day-for-day ------------------------------------
test('reach date moves day-for-day with the time still needed', () => {
  const base = rankProgress(4 * MONTH_MS, LADDER, NOW);
  for (let d = 1; d <= 30; d++) {
    const p = rankProgress(4 * MONTH_MS + d * DAY_MS, LADDER, NOW);
    assert.strictEqual(base.reachDate.getTime() - p.reachDate.getTime(), d * DAY_MS, `day ${d}`);
    assert.strictEqual(base.neededMs - p.neededMs, d * DAY_MS);
  }
  // Same banked time, today one day later: the date moves one day later.
  const later = rankProgress(4 * MONTH_MS, LADDER, NOW + DAY_MS);
  assert.strictEqual(later.reachDate.getTime() - base.reachDate.getTime(), DAY_MS);
});

// ---- bar --------------------------------------------------------------
const onlyBarChars = (bar) => [...bar].every((c) => c === RANK_BAR_FILL || c === RANK_BAR_EMPTY);
const filledOf = (bar) => [...bar].filter((c) => c === RANK_BAR_FILL).length;

test('bar: filled share matches the fraction between thresholds', () => {
  assert.strictEqual(rankProgressBar(0), RANK_BAR_EMPTY.repeat(10));
  assert.strictEqual(filledOf(rankProgressBar(0.5)), 5);
  assert.strictEqual(filledOf(rankProgressBar(0.99)), 9); // never full until reached
  const p = rankProgress(4 * MONTH_MS, LADDER, NOW); // a third of Devout -> Zealot
  assert.strictEqual(filledOf(rankProgressBar(p.fraction)), 3);
  for (let f = 0; f <= 1; f += 0.05) {
    const bar = rankProgressBar(f);
    assert.strictEqual([...bar].length, RANK_BAR_BLOCKS);
    assert.ok(onlyBarChars(bar));
  }
});

test('bar: one fill character only, no emoji or second colour', () => {
  const p = rankProgress(7 * MONTH_MS, LADDER, NOW);
  const bar = rankProgressText(p).split('\n')[1];
  assert.ok(onlyBarChars(bar), bar);
  assert.ok(!/\p{Extended_Pictographic}/u.test(bar));
  assert.ok(!/[`*_~|<>:]/.test(bar), 'no markdown or emoji markup in the bar');
});

test('bar: full at the top rank', () => {
  const text = rankProgressText(rankProgress(20 * MONTH_MS, LADDER, NOW));
  assert.strictEqual(text.split('\n')[1], RANK_BAR_FILL.repeat(10));
});

// ---- line text --------------------------------------------------------
test('line: mid-ladder words with real names, numbers and the date', () => {
  const text = rankProgressText(rankProgress(4 * MONTH_MS, LADDER, NOW));
  const line = text.split('\n')[0];
  const date = new Date(NOW + 2 * MONTH_MS).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  assert.strictEqual(line, `Rank progress: Devout, 4 months banked. Next rank Zealot in 2 months, on ${date}.`);
  assert.strictEqual(date, 'Feb 18, 2027');
});

test('line: just joined uses days and the short Initiate name', () => {
  const line = rankProgressText(rankProgress(5 * DAY_MS, LADDER, NOW)).split('\n')[0];
  assert.match(line, /^Rank progress: Initiate, 5 days banked\. Next rank Acolyte in 26 days, on [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/);
  const zero = rankProgressText(rankProgress(0, LADDER, NOW)).split('\n')[0];
  assert.match(zero, /^Rank progress: Initiate, less than a day banked\. Next rank Acolyte in 1 month, on Jan 18, 2027\.$/);
});

test('line: months plus days when the gap is not whole months', () => {
  const line = rankProgressText(rankProgress(4 * MONTH_MS - 10 * DAY_MS, LADDER, NOW)).split('\n')[0];
  assert.match(line, /Next rank Zealot in 2 months and 10 days, on /);
});

test('line: top rank says so and shows time banked', () => {
  const line = rankProgressText(rankProgress(14 * MONTH_MS + DAY_MS, LADDER, NOW)).split('\n')[0];
  assert.strictEqual(line, 'Rank progress: Godslayer, 1 year 2 months banked. You hold the top rank.');
});

test('line: no em dashes anywhere in the new text', () => {
  for (const m of [0, 0.5, 1, 2.5, 6, 9.9, 12, 30]) {
    const t = rankProgressText(rankProgress(m * MONTH_MS, LADDER, NOW));
    assert.ok(!/[—–]/.test(t), t);
  }
});

// ---- per-RSN lookup: owner + tenure record ---------------------------
const LINKS = {
  '111': { rsns: ['Old Guard', 'Old Alt'] },
  '222': { rsn: 'No Ledger' },
};
const LEDGER = {
  '111': { bankedMs: 3 * MONTH_MS, stretchStart: new Date(NOW - 1 * MONTH_MS).toISOString(), stretches: [] },
};
const deps = { links: LINKS, getRecord: (id) => LEDGER[id] || null, ladder: LADDER };

test('per-RSN: banked plus the open stretch, any linked RSN of the owner', () => {
  const t = rankProgressForRsn('old guard', NOW, deps);
  assert.match(t, /^Rank progress: Devout, 4 months banked\. Next rank Zealot in 2 months, on Feb 18, 2027\.\n/);
  assert.strictEqual(rankProgressForRsn('Old Alt', NOW, deps), t);
});

test('per-RSN: frozen ledger (left the clan) keeps the banked time as given', () => {
  const frozen = { links: LINKS, getRecord: () => ({ bankedMs: 4 * MONTH_MS, stretchStart: null, stretches: [{}] }), ladder: LADDER };
  const a = rankProgressForRsn('Old Guard', NOW, frozen);
  const b = rankProgressForRsn('Old Guard', NOW + 30 * DAY_MS, frozen);
  assert.match(a, /Devout, 4 months banked/);
  assert.match(b, /Devout, 4 months banked/); // no accrual while away
});

test('per-RSN: no tenure record -> null (no line at all)', () => {
  assert.strictEqual(rankProgressForRsn('No Ledger', NOW, deps), null);
});

test('per-RSN: unlinked RSN -> null', () => {
  assert.strictEqual(rankProgressForRsn('Somebody Else', NOW, deps), null);
});

test('per-RSN: a throwing read never breaks the card (null)', () => {
  assert.strictEqual(rankProgressForRsn('Old Guard', NOW, { links: LINKS, getRecord: () => { throw new Error('boom'); } }), null);
});

// ---- card payload: rest unchanged ------------------------------------
function fixturePayload(content) {
  const out = {
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('hub:t:overview').setLabel('Overview').setStyle(ButtonStyle.Danger))],
    files: [new AttachmentBuilder(Buffer.from('PNGDATA'), { name: 'profile.png' })],
  };
  if (content) out.content = content;
  return out;
}
const serial = (o) => JSON.stringify({ ...o, files: o.files.map((f) => ({ name: f.name, data: f.attachment.toString('base64') })) });

test('no tenure record: the card payload is returned untouched (no progress line)', () => {
  const before = fixturePayload('Updated 5 minutes ago');
  const snap = serial(before);
  const after = withRankProgress(before, rankProgressForRsn('No Ledger', NOW, deps));
  assert.strictEqual(after, before);
  assert.strictEqual(serial(after), snap);
  assert.ok(!/Rank progress/.test(after.content));
});

test('with a record: every field but content is byte-identical, content keeps the old line first', () => {
  const before = fixturePayload('Updated 5 minutes ago');
  const snap = JSON.parse(serial(before));
  const text = rankProgressForRsn('Old Guard', NOW, deps);
  const after = withRankProgress(before, text);
  const got = JSON.parse(serial(after));
  assert.deepStrictEqual(Object.keys(got).sort(), Object.keys(snap).sort());
  assert.deepStrictEqual(got.components, snap.components);
  assert.deepStrictEqual(got.files, snap.files);
  assert.strictEqual(after.content, `Updated 5 minutes ago\n${text}`);
  assert.strictEqual(after.content.split('\n').length, 3); // one line + one bar added
  assert.strictEqual(serial(before), serial(fixturePayload('Updated 5 minutes ago')), 'input not mutated');
});

test('with a record and no updated line: content is the progress text alone', () => {
  const before = fixturePayload(null);
  const text = rankProgressForRsn('Old Guard', NOW, deps);
  const after = withRankProgress(before, text);
  assert.strictEqual(after.content, text);
  assert.strictEqual(after.files, before.files);
  assert.strictEqual(after.components, before.components);
});

test('wiring: since Dec 26, 2026 the Overview card carries the progress in the picture (the rank band), not as text over it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'cards', 'showoff.js'), 'utf8');
  const body = src.slice(src.indexOf('async function hubRender('), src.indexOf('async function hubPayload('));
  assert.ok(!body.includes('withRankProgress('), 'hubRender no longer appends the progress text');
  assert.ok(body.includes('else if (!overview)'), 'the Updated line is kept off the Overview tab');
  // The text helpers themselves stay put (other surfaces read them);
  // the band facts and the picture swap have their own test file.
  assert.ok(src.includes('function rankProgressForRsn('));
  assert.ok(src.includes('function rankBandForRsn('));
});

(async () => {
  for (const t of queue) await t();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
