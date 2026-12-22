// Tests for the /help menu (src/guide/guide.js, Dec 21, 2026 rework):
// the groups members think in, /comp listed, the Link RSN button
// on the menu itself, and the guard that walks the registered
// commands so a new member command cannot be missed here again.
// Run with: node test/help-tests.js
// Stubs only: no Discord, no network.
const assert = require('node:assert');

const guide = require('../src/guide/guide');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const desc = () => guide.menuEmbed().toJSON().description;

test('groups: Look up a player, Bosses and drops, The clan', () => {
  const d = desc();
  for (const h of ['**Look up a player**', '**Bosses and drops**', '**The clan**']) {
    assert.ok(d.includes(h), `heading ${h}`);
  }
  assert.ok(!d.includes('**Cards**') && !d.includes('**Clan**'), 'old groups gone');
});

test('/comp is listed with its line', () => {
  assert.ok(desc().includes('/comp` - Shows the running clan comp and where you place in it.'));
});

test('every registered member command is on the menu', () => {
  const { commands } = require('../src/commands');
  const listed = new Set();
  for (const [, lines] of guide.MEMBER_GROUPS) for (const [name] of lines) listed.add(name);
  listed.add('help'); // the menu itself
  const staffOnly = new Set(['note']); // staff-only, kept off on purpose
  const missing = commands
    .map((c) => c.data.name)
    .filter((n) => !listed.has(n) && !staffOnly.has(n));
  assert.deepStrictEqual(missing, [], `commands missing from /help: ${missing.join(', ')}`);
  const extra = [...listed].filter((n) => !commands.some((c) => c.data.name === n));
  assert.deepStrictEqual(extra, [], `menu names with no command: ${extra.join(', ')}`);
});

test('menu buttons: Link RSN and Setup Guide first, Bot Guide link after', () => {
  const rows = guide.menuButtons().map((r) => r.toJSON());
  const first = rows[0].components;
  assert.strictEqual(first[0].custom_id, 'team:rsn');
  assert.strictEqual(first[0].label, 'Link RSN');
  assert.strictEqual(first[1].custom_id, 'help:setup');
  assert.strictEqual(rows[1].components[0].url, 'https://oathforsaken.cc/guide/');
});

test('no em dashes in the menu text', () => {
  assert.ok(!/[—–]/.test(desc()));
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
