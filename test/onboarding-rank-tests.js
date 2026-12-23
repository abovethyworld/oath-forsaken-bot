// Regression tests for the onboarding checklist filings (session 2,
// classes 2/6): recruit.js, tickets.js and role-watch.js each filed
// the CC entry with the literals 'None' -> 'Initiate', even though
// each had just looked up the ladder's real bottom rung, and a
// returning member who already held a rank was filed as "New".
// Run with: node test/onboarding-rank-tests.js

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config');
const { bottomRankEntry, rankShortName, heldRankShortOf } = require('../src/utils');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`FAIL - ${name}: ${e.message}`); }
}

const memberWith = (roleIds) => {
  const roles = new Set(roleIds);
  return { id: 'u1', roles: { cache: { has: (r) => roles.has(r) } } };
};
const rung = (name) => (config.seniorityRanks || []).find((r) => r.name.startsWith(name));

test('bottomRankEntry resolves the zero-month rung', () => {
  const e = bottomRankEntry();
  assert.ok(e && e.minMonths === 0 && e.roleId);
  assert.strictEqual(rankShortName(e.name), 'Initiate');
});

test('a renamed bottom rank flows through, no literal survives', () => {
  const saved = config.seniorityRanks;
  try {
    config.seniorityRanks = saved.map((r) => (r.minMonths === 0 ? { ...r, name: 'Squire (Under 1 month)' } : r));
    assert.strictEqual(rankShortName(bottomRankEntry().name), 'Squire');
  } finally { config.seniorityRanks = saved; }
});

test('heldRankShortOf reads the held rung, highest wins, none is null', () => {
  assert.strictEqual(heldRankShortOf(memberWith([rung('Zealot').roleId])), 'Zealot');
  assert.strictEqual(heldRankShortOf(memberWith([rung('Initiate').roleId, rung('Devout').roleId])), 'Devout');
  assert.strictEqual(heldRankShortOf(memberWith([])), null);
  assert.strictEqual(heldRankShortOf(null), null);
  assert.strictEqual(heldRankShortOf({}), null);
});

test('no onboarding path files the literal None -> Initiate pair', () => {
  for (const f of ['conversations/tickets.js', 'staff/role-watch.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    assert.ok(!/addCcEntry\([^)]*'None',\s*'Initiate'\)/.test(src), `${f} still files the hardcoded pair`);
    assert.ok(src.includes('bottomRankEntry()'), `${f} does not resolve the bottom rung through the shared helper`);
  }
  // Stage 6: the approval path's filing moved out of recruit into
  // seniority.seedOnApproval (announced via application.decided);
  // recruit files nothing itself, and the seed resolves the bottom
  // rung through the shared helper like the other paths.
  const recruitSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'applications', 'recruit.js'), 'utf8');
  assert.ok(!/addCcEntry\([^)]*'None',\s*'Initiate'\)/.test(recruitSrc), 'recruit still files the hardcoded pair');
  assert.ok(!recruitSrc.includes('addCcEntry('), 'recruit still files checklist entries inline');
  assert.ok(recruitSrc.includes("events.emit('application.decided'"), 'recruit does not announce the decision');
  const senioritySrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'ranks', 'seniority.js'), 'utf8');
  assert.ok(senioritySrc.includes('bottomRankEntry()'), 'the tenure seed does not resolve the bottom rung through the shared helper');
  assert.ok(senioritySrc.includes("addCcEntry(guild, target.id, heldRank || 'None', rankShortName(entry.name), undefined, { ping: false })"), 'the tenure seed does not file the resolved entry');
});

console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
