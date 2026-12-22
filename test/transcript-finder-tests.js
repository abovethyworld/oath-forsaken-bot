// Tests for the transcript finder (src/conversations/transcript-finder.js, BOT-6,
// Dec 21, 2026): staff-only search over the combined conversation
// store from the Staff Controls panel. The pure core is driven with
// fixture log lines in both shapes the store holds: the engine log
// (every line stamped with a thread id) and the old modmail log (no
// thread ids; conversations split on their opened lines).
// Run with: node test/transcript-finder-tests.js
// Stubs only: no Discord, no network.
const assert = require('node:assert');

const finder = require('../src/conversations/transcript-finder');
const staffControls = require('../src/staff/staff-controls');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const T0 = Date.UTC(2026, 11, 18, 15, 0, 0);
const line = (at, from, text, threadId) => ({ at, from, text, threadId: threadId || null });

// A closed panel Report conversation and an open DM conversation,
// both for user U1, in engine-log shape.
const engineEntries = [
  line(T0, 'system', 'Conversation opened (by user, report).', 'th-1'),
  line(T0 + 1000, 'user', 'someone said a slur in cc', 'th-1'),
  line(T0 + 2000, 'staff', 'looking into it', 'th-1'),
  line(T0 + 3000, 'system', 'Conversation closed by staff.', 'th-1'),
  line(T0 + 86400000, 'system', 'Conversation opened (by user).', 'th-2'),
  line(T0 + 86401000, 'user', 'question about my rank', 'th-2'),
];
const openRecords = [
  { threadId: 'th-2', userId: 'U1', door: 'dm', kind: null, openedAt: T0 + 86400000, openedBy: 'user' },
  { threadId: 'th-9', userId: 'U2', door: 'dm', kind: null, openedAt: T0, openedBy: 'user' },
];

test('segments: engine lines group by their conversation, old lines split on opened lines', () => {
  const segs = finder.segmentsFor(engineEntries);
  assert.strictEqual(segs.length, 2);
  assert.strictEqual(segs[0].threadId, 'th-1');
  assert.strictEqual(segs[0].entries.length, 4);
  const old = [
    line(T0, 'system', 'Conversation opened (by user).'),
    line(T0 + 1, 'user', 'hi'),
    line(T0 + 2, 'system', 'Conversation closed by staff.'),
    line(T0 + 3, 'system', 'Conversation opened (by staff).'),
    line(T0 + 4, 'user', 'again'),
  ];
  const oldSegs = finder.segmentsFor(old);
  assert.strictEqual(oldSegs.length, 2);
  assert.strictEqual(oldSegs[0].threadId, null);
});

test('list: date, door and open state per conversation, newest first', () => {
  const convs = finder.listConversations({ engineEntries, openRecords }, 'U1');
  assert.strictEqual(convs.length, 2);
  assert.strictEqual(convs[0].door, 'DM');
  assert.strictEqual(convs[0].open, true);
  assert.strictEqual(convs[1].door, 'Report');
  assert.strictEqual(convs[1].open, false);
  assert.ok(finder.listLine(convs[1]).endsWith('· Report · Closed'), finder.listLine(convs[1]));
  assert.ok(finder.listLine(convs[0]).endsWith('· DM · Open'), finder.listLine(convs[0]));
});

test('list: an open record only marks its own member\'s conversation open', () => {
  // The same lines read for a different member: U1's th-2 record is
  // not U2's, so the conversation reads closed for U2.
  const convs = finder.listConversations({ engineEntries, openRecords }, 'U2');
  const dm = convs.find((c) => c.threadId === 'th-2');
  assert.ok(dm, 'conversation listed from the lines given');
  assert.strictEqual(dm.open, false);
});

test('door labels: panel kinds and staff-opened read from the opened line', () => {
  const claim = [line(T0, 'system', 'Conversation opened (by user, claim).', 'th-3'), line(T0 + 1, 'system', 'Conversation closed by staff.', 'th-3')];
  const staff = [line(T0, 'system', 'Conversation opened (by staff).', 'th-4'), line(T0 + 1, 'system', 'Conversation closed by staff.', 'th-4')];
  assert.strictEqual(finder.listConversations({ engineEntries: claim }, 'U1')[0].door, 'Claim');
  assert.strictEqual(finder.listConversations({ engineEntries: staff }, 'U1')[0].door, 'Opened by staff');
});

test('transcript: closed conversation carries the Mod-Log shape; open one says still open', () => {
  const convs = finder.listConversations({ engineEntries, openRecords }, 'U1');
  const closed = finder.transcriptFor(convs[1], { username: 'someone', userId: 'U1' });
  assert.ok(closed.startsWith('# Modmail transcript - someone'));
  assert.ok(closed.includes('someone said a slur in cc'));
  assert.ok(closed.includes('Closed by: Staff'));
  const open = finder.transcriptFor(convs[0], { username: 'someone', userId: 'U1' });
  assert.ok(open.includes('Still open'));
  assert.ok(!open.includes('Closed by'), 'no closed-by line on an open conversation');
});

test('wiring: Staff Controls carries the Find a transcript button and its panel line', () => {
  const rows = staffControls.buildButtons().map((r) => r.toJSON());
  const ids = rows.flatMap((r) => r.components.map((c) => c.custom_id));
  assert.ok(ids.includes('sctl:transcripts'), ids.join(','));
  assert.ok(staffControls.TEXT.lines.some((l) => l.startsWith('Find a transcript - ')), 'panel description line present');
  assert.strictEqual(staffControls.TEXT.buttons.transcripts, 'Find a transcript');
});

test('picker is staff-gated', async () => {
  const replies = [];
  const fake = {
    member: { roles: { cache: { some: () => false } }, permissions: { has: () => false } },
    reply: async (p) => { replies.push(p); },
  };
  await finder.openFinderPicker(fake);
  assert.strictEqual(replies.length, 1);
  assert.strictEqual(replies[0].content, finder.TEXT.staffOnly);
  assert.strictEqual(replies[0].ephemeral, true);
});

(async () => { for (const f of queue) await f(); console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
