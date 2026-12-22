// Regression tests for the Event Calendar window (owner ruling,
// Dec 17, 2026): the panel shows up to 30 days out, not two weeks.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const { buildEmbed } = require('../src/community/event-calendar');
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'event-calendar.js'), 'utf8');

test('the fetch window is 30 days', () => {
  assert.ok(src.includes('30 * 24 * 3600 * 1000'), 'fetch window uses 30 days');
  assert.ok(!src.includes('14 * 24 * 3600 * 1000'), 'the old 14-day window is gone');
});

test('the panel header says Next 30 days', () => {
  const ev = { summary: '⚔️ Boss of the Week ⚔️', start: { dateTime: '2027-01-08T15:00:00Z' }, end: { dateTime: '2027-01-15T15:00:00Z' } };
  const { embed } = buildEmbed([ev], null, null);
  assert.ok(embed.data.description.startsWith('*Next 30 days.'), `header: ${embed.data.description.slice(0, 60)}`);
  assert.ok(!embed.data.description.includes('two weeks'), 'no two-week wording left');
});

test('the empty state says next 30 days', () => {
  const { embed } = buildEmbed([], null, null);
  const field = (embed.data.fields || [])[0];
  assert.ok(field && field.value.includes('next 30 days'), `empty state: ${field && field.value}`);
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nevent-calendar-window: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
