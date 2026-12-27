// Tests for the modmail emoji shortcode swap (src/conversations/modmail.js).
// Run with: node test/modmail-emoji-tests.js
// Pure logic only. No Discord connection needed.

const assert = require('node:assert');
const {
  resolveEmojiShortcodes,
  resolveGuildEmojis,
} = require('../src/conversations/modmail');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const EMOJIS = [
  { name: 'catblep', id: '1574230258067054682', animated: false },
  { name: 'croctyping', id: '1574229680834482317', animated: true },
  { name: 'toa', id: '1573435340344271010', animated: false },
];

check('a guild shortcode becomes the emoji markup', () => {
  assert.strictEqual(
    resolveEmojiShortcodes('nice one :catblep: done', EMOJIS),
    'nice one <:catblep:1574230258067054682> done',
  );
});

check('an animated guild shortcode becomes animated markup', () => {
  assert.strictEqual(
    resolveEmojiShortcodes(':croctyping:', EMOJIS),
    '<a:croctyping:1574229680834482317>',
  );
});

check('an unknown name stays exactly as typed', () => {
  assert.strictEqual(
    resolveEmojiShortcodes('hmm :masorihmm: ok', EMOJIS),
    'hmm :masorihmm: ok',
  );
});

check('markup already written out passes through untouched', () => {
  assert.strictEqual(
    resolveEmojiShortcodes('already <:catblep:1574230258067054682> set', EMOJIS),
    'already <:catblep:1574230258067054682> set',
  );
  assert.strictEqual(
    resolveEmojiShortcodes('already <a:croctyping:1574229680834482317> set', EMOJIS),
    'already <a:croctyping:1574229680834482317> set',
  );
});

check('several shortcodes in one line all swap', () => {
  assert.strictEqual(
    resolveEmojiShortcodes(':toa: then :catblep: then :nope:', EMOJIS),
    '<:toa:1573435340344271010> then <:catblep:1574230258067054682> then :nope:',
  );
});

check('plain words, times and unicode emoji are untouched', () => {
  assert.strictEqual(resolveEmojiShortcodes('meet at 12:30 😀', EMOJIS), 'meet at 12:30 😀');
  assert.strictEqual(resolveEmojiShortcodes('no colons here', EMOJIS), 'no colons here');
  assert.strictEqual(resolveEmojiShortcodes('', EMOJIS), '');
});

check('no emoji set means no swap', () => {
  assert.strictEqual(resolveEmojiShortcodes(':catblep:', []), ':catblep:');
  assert.strictEqual(resolveEmojiShortcodes(':catblep:', null), ':catblep:');
  assert.strictEqual(resolveEmojiShortcodes(null, EMOJIS), null);
});

check('resolveGuildEmojis reads the guild cache and tolerates a missing guild', () => {
  // A stand-in for the discord.js emoji cache: size plus values().
  const guild = { emojis: { cache: { size: EMOJIS.length, values: () => EMOJIS[Symbol.iterator]() } } };
  assert.strictEqual(
    resolveGuildEmojis('gg :catblep:', guild),
    'gg <:catblep:1574230258067054682>',
  );
  assert.strictEqual(resolveGuildEmojis('gg :catblep:', null), 'gg :catblep:');
  assert.strictEqual(resolveGuildEmojis('gg :catblep:', { emojis: { cache: { size: 0 } } }), 'gg :catblep:');
});

console.log(`\n${passed} modmail emoji checks passed.`);
