// Tests for the Event Calendar description door (Dec 30, 2026):
// Google Calendar hands event descriptions back as HTML, and the
// agenda post is plain text. Every description passes through
// plainDescription in src/community/event-calendar.js before it
// reaches the post. These tests feed descriptions carrying <p>,
// <br>, other tags, and entities through the door (directly, and
// end to end through buildEmbed and buildPayload) and fail if any
// tag survives or the line breaks land wrong. The fault they guard:
// the Friend Slop Friday entry reached the live post reading
// "<p>A night off OSRS. Dumb co-op games in VC!<br><br>Vote on the
// Poll to decide what we play!</p>".
// Run with: node test/event-calendar-description-tests.js
// Stubs only: no Discord, no network.
const assert = require('node:assert');

process.env.GCAL_CALENDAR_ID = process.env.GCAL_CALENDAR_ID || 'test-calendar';
process.env.GCAL_API_KEY = process.env.GCAL_API_KEY || 'test-key';

const cal = require('../src/community/event-calendar');
const { plainDescription, buildEmbed, buildPayload } = cal;

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); } });

const FAULT_HTML = '<p>A night off OSRS. Dumb co-op games in VC!<br><br>Vote on the Poll to decide what we play!</p>';
const FAULT_CLEAN = 'A night off OSRS. Dumb co-op games in VC!\n\nVote on the Poll to decide what we play!';

test('the fault entry comes out exactly clean', () => {
  assert.strictEqual(plainDescription(FAULT_HTML), FAULT_CLEAN);
});

test('paragraph tags become a blank line between paragraphs', () => {
  assert.strictEqual(plainDescription('<p>First.</p><p>Second.</p>'), 'First.\n\nSecond.');
  assert.strictEqual(plainDescription('<p class="x">Only.</p>'), 'Only.');
});

test('a single break tag is one line break, a doubled one is a blank line', () => {
  assert.strictEqual(plainDescription('one<br>two'), 'one\ntwo');
  assert.strictEqual(plainDescription('one<br/>two'), 'one\ntwo');
  assert.strictEqual(plainDescription('one<br><br>two'), 'one\n\ntwo');
  assert.strictEqual(plainDescription('one<br />two'), 'one\ntwo');
});

test('every other tag is stripped and its text kept', () => {
  assert.strictEqual(
    plainDescription('<b>Bold</b> and <a href="https://example.com">a link</a> and <span style="color:red">styled</span>'),
    'Bold and a link and styled'
  );
});

test('entities decode to their characters', () => {
  assert.strictEqual(plainDescription('Fish &amp; Chips'), 'Fish & Chips');
  assert.strictEqual(plainDescription('&quot;Quoted&quot;'), '"Quoted"');
  assert.strictEqual(plainDescription('it&#39;s fine'), "it's fine");
  assert.strictEqual(plainDescription('a&nbsp;b'), 'a b');
  assert.strictEqual(plainDescription('5 &#62; 3'), '5 > 3');
  // An encoded ampersand decodes once, not into a second entity.
  assert.strictEqual(plainDescription('Tom &amp;amp; Jerry'), 'Tom &amp; Jerry');
});

test('runs of 3+ newlines collapse to one blank line and the result is trimmed', () => {
  assert.strictEqual(plainDescription('<p>a</p><br><br><br><p>b</p>'), 'a\n\nb');
  assert.strictEqual(plainDescription('  <p> padded </p>  '), 'padded');
  assert.strictEqual(plainDescription(''), '');
  assert.strictEqual(plainDescription(null), '');
  assert.strictEqual(plainDescription(undefined), '');
});

test('no tag survives a mixed description', () => {
  const out = plainDescription('<p>Meet at <b>8pm</b>.<br>Bring <i>snacks</i> &amp; drinks.</p><p>See <a href="https://example.com">the poll</a>.</p>');
  assert.ok(!/<\/?[a-z][^>]*>/i.test(out), `a tag survived: ${out}`);
  assert.strictEqual(out, 'Meet at 8pm.\nBring snacks & drinks.\n\nSee the poll.');
});

function eventWith(description) {
  return {
    summary: 'Friend Slop Friday',
    description,
    start: { dateTime: '2027-01-02T01:00:00Z' },
    end: { dateTime: '2027-01-02T02:00:00Z' },
  };
}

test('buildEmbed carries the cleaned description and no raw HTML', () => {
  const { embed } = buildEmbed([eventWith(FAULT_HTML)]);
  const desc = embed.toJSON().description;
  assert.ok(desc.includes(FAULT_CLEAN), `cleaned text missing from the embed:\n${desc}`);
  assert.ok(!desc.includes('<p>') && !desc.includes('<br'), `raw HTML reached the embed:\n${desc}`);
});

test('buildPayload (the standing card post) carries the cleaned description too', () => {
  const payload = buildPayload([eventWith(FAULT_HTML)]);
  const json = JSON.stringify(payload.components.map((c) => c.toJSON()));
  assert.ok(json.includes('A night off OSRS. Dumb co-op games in VC!'), 'cleaned text missing from the card post');
  assert.ok(json.includes('Vote on the Poll to decide what we play!'), 'second line missing from the card post');
  assert.ok(!json.includes('<p>') && !json.includes('<br'), 'raw HTML reached the card post');
});

test('a plain description passes through unchanged', () => {
  const { embed } = buildEmbed([eventWith('Raid of the Week. The clan votes on the raid.')]);
  assert.ok(embed.toJSON().description.includes('Raid of the Week. The clan votes on the raid.'));
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nevent-calendar-description: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
