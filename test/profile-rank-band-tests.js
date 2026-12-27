// Tests for the /profile rank band (src/cards/showoff.js, Dec 26,
// 2026): the rung-relative band facts in the owner's picked shape
// ("8 of 30 days to Acolyte"), a mid-ladder member's numbers, the
// top rank's no-next shape, no record -> no band, the picture swap
// through the card service with its plain-card fallbacks, and the
// wiring: the band is drawn into the picture in profilePayload and
// the Overview payload no longer carries the Updated line or the
// rank progress text over the picture.
// Run with: node test/profile-rank-band-tests.js
// Stubs only: no Discord, no network, no data/ reads or writes.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { AttachmentBuilder } = require('discord.js');

const showoff = require('../src/cards/showoff');
const config = require('../src/config');
const { MONTH_MS, DAY_MS } = require('../src/utils');

const { rankProgress, rankBandFacts, rankBandForRsn, bandedSitePayload } = showoff;

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const LADDER = config.seniorityRanks; // the real, single ladder definition
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0); // Dec 19, 2026 (the text-line tests' now)

// ---- band facts: the sample shape ------------------------------------
test('first rung matches the approved sample: 8 of 30 days to Acolyte, Jan 18, 2027', () => {
  const now = Date.UTC(2026, 11, 26, 19, 0, 0); // Dec 26, 2026, 7 PM UTC
  const facts = rankBandFacts(rankProgress(8.15 * DAY_MS, LADDER, now));
  assert.strictEqual(facts.label, 'Rank progress');
  assert.strictEqual(facts.count, '8 of 30 days to Acolyte');
  assert.strictEqual(facts.nextLine, 'Next rank: Acolyte · Jan 18, 2027');
  assert.ok(Math.abs(facts.fraction - 8.15 / 30.44) < 1e-9);
});

test('just joined: 0 of 30 days, empty bar share', () => {
  const facts = rankBandFacts(rankProgress(0, LADDER, NOW));
  assert.strictEqual(facts.count, '0 of 30 days to Acolyte');
  assert.strictEqual(facts.fraction, 0);
});

test('mid-ladder: Devout counts inside its own rung (30 of 91 days to Zealot)', () => {
  const facts = rankBandFacts(rankProgress(4 * MONTH_MS, LADDER, NOW));
  assert.strictEqual(facts.count, '30 of 91 days to Zealot');
  assert.strictEqual(facts.nextLine, 'Next rank: Zealot · Feb 18, 2027');
  assert.ok(Math.abs(facts.fraction - 1 / 3) < 1e-9);
});

test('acolyte rung: two-month rung, 30 of 61 days to Devout', () => {
  const facts = rankBandFacts(rankProgress(2 * MONTH_MS, LADDER, NOW));
  assert.strictEqual(facts.count, '30 of 61 days to Devout');
});

test('count never reads as a finished rung before the rank lands', () => {
  const facts = rankBandFacts(rankProgress(1 * MONTH_MS - 1, LADDER, NOW));
  assert.strictEqual(facts.count, '29 of 30 days to Acolyte');
});

test('top rank: days at Godslayer, full bar, no next line', () => {
  const facts = rankBandFacts(rankProgress(14 * MONTH_MS, LADDER, NOW));
  assert.strictEqual(facts.count, '60 days at Godslayer');
  assert.strictEqual(facts.fraction, 1);
  assert.strictEqual(facts.nextLine, null);
});

test('no progress result -> no band facts', () => {
  assert.strictEqual(rankBandFacts(null), null);
  assert.strictEqual(rankBandFacts(rankProgress(1000, [], NOW)), null);
});

// ---- per-RSN lookup ----------------------------------------------------
const LINKS = {
  '111': { rsns: ['Old Guard', 'Old Alt'] },
  '222': { rsn: 'No Ledger' },
};
const LEDGER = {
  '111': { bankedMs: 3 * MONTH_MS, stretchStart: new Date(NOW - 1 * MONTH_MS).toISOString(), stretches: [] },
};
const deps = { links: LINKS, getRecord: (id) => LEDGER[id] || null, ladder: LADDER };

test('per-RSN: a linked member with a record gets the band facts', () => {
  const facts = rankBandForRsn('old guard', NOW, deps);
  assert.strictEqual(facts.count, '30 of 91 days to Zealot');
  assert.strictEqual(facts.nextLine, 'Next rank: Zealot · Feb 18, 2027');
  assert.deepStrictEqual(rankBandForRsn('Old Alt', NOW, deps), facts);
});

test('per-RSN: no tenure record -> no band', () => {
  assert.strictEqual(rankBandForRsn('No Ledger', NOW, deps), null);
});

test('per-RSN: unlinked RSN -> no band', () => {
  assert.strictEqual(rankBandForRsn('Somebody Else', NOW, deps), null);
});

test('per-RSN: a throwing read never breaks the card (null)', () => {
  assert.strictEqual(rankBandForRsn('Old Guard', NOW, { links: LINKS, getRecord: () => { throw new Error('boom'); } }), null);
});

// ---- the picture swap ----------------------------------------------------
const PNG_A = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.from('SITECARD')]);
const PNG_B = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.from('BANDED')]);
const FACTS = { label: 'Rank progress', count: '8 of 30 days to Acolyte', fraction: 0.27, nextLine: 'Next rank: Acolyte · Jan 18, 2027' };
function sitePayload() {
  return {
    content: '<https://oathforsaken.cc/members/old-guard.html>',
    files: [new AttachmentBuilder(PNG_A, { name: 'profile.png' })],
    components: [{ type: 17 }],
  };
}

test('band swap: the picture is replaced, every other field untouched', async () => {
  const before = sitePayload();
  let seen = null;
  const after = await bandedSitePayload('Old Guard', before, {
    bandForRsn: () => FACTS,
    fetchCard: async (route, body) => { seen = { route, body }; return PNG_B; },
  });
  assert.notStrictEqual(after, before);
  assert.strictEqual(after.content, before.content);
  assert.strictEqual(after.components, before.components);
  assert.strictEqual(after.files.length, 1);
  assert.strictEqual(after.files[0].name, 'profile.png');
  assert.ok(after.files[0].attachment.equals(PNG_B));
  assert.ok(before.files[0].attachment.equals(PNG_A), 'input payload not mutated');
  assert.strictEqual(seen.route, '/profile-band');
  assert.strictEqual(seen.body.image, PNG_A.toString('base64'));
  assert.strictEqual(seen.body.count, FACTS.count);
  assert.strictEqual(seen.body.fraction, FACTS.fraction);
  assert.strictEqual(seen.body.nextLine, FACTS.nextLine);
});

test('band swap: no band facts -> the payload is returned untouched', async () => {
  const before = sitePayload();
  const after = await bandedSitePayload('No Ledger', before, {
    bandForRsn: () => null,
    fetchCard: async () => { throw new Error('must not be called'); },
  });
  assert.strictEqual(after, before);
});

test('band swap: service down or bad bytes -> the plain picture posts', async () => {
  const before = sitePayload();
  const down = await bandedSitePayload('Old Guard', before, { bandForRsn: () => FACTS, fetchCard: async () => null });
  assert.strictEqual(down, before);
  const junk = await bandedSitePayload('Old Guard', before, { bandForRsn: () => FACTS, fetchCard: async () => Buffer.from('<html>nope</html>') });
  assert.strictEqual(junk, before);
  const boom = await bandedSitePayload('Old Guard', before, { bandForRsn: () => FACTS, fetchCard: async () => { throw new Error('down'); } });
  assert.strictEqual(boom, before);
});

// ---- wiring ---------------------------------------------------------------
test('wiring: profilePayload bands the site card; hubRender carries no loose text on Overview', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'cards', 'showoff.js'), 'utf8');
  const profileBody = src.slice(src.indexOf('async function profilePayload('), src.indexOf('// The /api/cards/profile body'));
  assert.ok(profileBody.includes('if (site) return bandedSitePayload(rsn, site);'));
  const hubBody = src.slice(src.indexOf('async function hubRender('), src.indexOf('async function hubPayload('));
  assert.ok(!hubBody.includes('withRankProgress('), 'no rank progress text over the picture');
  assert.ok(hubBody.includes('else if (!overview)'), 'the Updated line is kept off Overview only');
  assert.strictEqual((src.match(/bandedSitePayload\(rsn, site\)/g) || []).length, 1, 'banded in one place only');
});

(async () => {
  for (const t of queue) await t();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
