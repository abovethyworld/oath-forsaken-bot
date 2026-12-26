// Tests for the approval auto-nickname rule (owner ruling,
// Dec 26, 2026): the nickname an approval sets is "Name [RSN]",
// but when the member's chosen name is just their RSN, the
// nickname is the RSN alone, no brackets. Case differences count
// as the same name (a name typed "rookplays" against the RSN
// "RookPlays" is the same name). Fixture names are invented.
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const recruit = require('../src/applications/recruit');
const nick = recruit.approvalNickname;

test('a name that differs from the RSN gets the brackets', () => {
  assert.strictEqual(nick('Rook', 'IronRook99'), 'Rook [IronRook99]');
  assert.strictEqual(nick('Dee', 'RookRookies'), 'Dee [RookRookies]');
  assert.strictEqual(nick('Ty', 'AFKtoRook'), 'Ty [AFKtoRook]');
});

test('a name that is just the RSN gets no brackets', () => {
  assert.strictEqual(nick('RookPlays', 'RookPlays'), 'RookPlays');
  assert.strictEqual(nick('xMrRookx', 'xMrRookx'), 'xMrRookx');
});

test('case differences still count as the same name', () => {
  assert.strictEqual(nick('rookplays', 'RookPlays'), 'RookPlays');
  assert.strictEqual(nick('ROOKPLAYS', 'RookPlays'), 'RookPlays');
});

test('the RSN spelling of record is the one that stands', () => {
  assert.strictEqual(nick('rookplays', 'RookPlays'), 'RookPlays');
});

test('only the first RSN of a multi-name answer is used', () => {
  assert.strictEqual(nick('Sam', 'First Rsn, Second Rsn'), 'Sam [First Rsn]');
  assert.strictEqual(nick('First Rsn', 'First Rsn/Second Rsn'), 'First Rsn');
});

test('surrounding spaces are trimmed before comparing', () => {
  assert.strictEqual(nick('  rookplays  ', ' RookPlays '), 'RookPlays');
});

test('a long name is cut so the bracket survives whole', () => {
  const out = nick('A'.repeat(40), 'SomeRsn');
  assert.strictEqual(out.length, 32);
  assert.ok(out.endsWith(' [SomeRsn]'), `bracket kept whole: ${out}`);
});

test('missing or blank answers give no nickname', () => {
  assert.strictEqual(nick('', 'SomeRsn'), null);
  assert.strictEqual(nick('Name', ''), null);
  assert.strictEqual(nick(null, null), null);
  assert.strictEqual(nick(undefined, 'SomeRsn'), null);
});

(async () => {
  for (const f of queue) await f();
  console.log(`\napproval-nickname: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
