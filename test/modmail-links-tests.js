// Tests for the Modmail links change (Dec 26, 2026, owner order
// "Build the Modmail links that way"):
//  - the Modmail panel, given the queue row, carries the waiting
//    count under its body and an Open modmails link button beside
//    Start modmail, landing where the Staff Hub's Modmail button
//    landed before the change; the standing words are untouched
//    and the no-row payload is the shape it has always been;
//  - the panel's queue row is the Needs Attention math's own
//    Modmail row over fixture stores (legacy + engine together),
//    never a second count.
// The hub side (its Modmail link now lands on the Modmail channel)
// is pinned in staff-hub-tests.js.
// Run with: node test/modmail-links-tests.js
// Stubs only: fixture store objects, no Discord, no data/ reads.
const assert = require('node:assert');

const modmail = require('../src/conversations/modmail');
const config = require('../src/config');

const GUILD = config.guildId;
const EPOCH = 1420070400000n;
const idAt = (ms) => String((BigInt(ms) - EPOCH) << 22n);
const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);
const DAY = 24 * 3600 * 1000;

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function partsOf(payload) {
  const json = payload.components[0].toJSON();
  return json.components.filter((c) => c.type === 10).map((c) => c.content);
}
function rowsOf(payload) {
  const json = payload.components[0].toJSON();
  return json.components.filter((c) => c.type === 1);
}

// ---- 1. no row: the payload is the shape it has always been ------------------
{
  const p = modmail.panelPayload();
  const parts = partsOf(p);
  assert.strictEqual(parts[0], `## ${modmail.TEXT.panelTitle}`);
  assert.strictEqual(parts[1], modmail.TEXT.panelBody);
  assert.strictEqual(parts[2], `**${modmail.TEXT.panelHowTitle}**\n${modmail.TEXT.panelHow}`);
  assert.strictEqual(parts[parts.length - 1], `-# ${modmail.TEXT.panelFooter}`);
  assert.ok(!parts.some((t) => t.includes('waiting')), 'no waiting line without a queue row');
  const btns = rowsOf(p)[0].components;
  assert.strictEqual(btns.length, 1, 'one button without a queue row');
  assert.strictEqual(btns[0].custom_id, 'modmail:start');
  assert.strictEqual(btns[0].label, modmail.TEXT.startButton);
  ok('panel: no queue row, the standing payload is byte-for-byte the old shape');
}

// ---- 2. one waiting: count line + Open modmails beside Start -----------------
{
  const url = `https://discord.com/channels/${GUILD}/${idAt(NOW - DAY)}`;
  const p = modmail.panelPayload({ available: true, count: 1, url });
  const parts = partsOf(p);
  assert.strictEqual(parts[0], `## ${modmail.TEXT.panelTitle}`);
  assert.strictEqual(parts[1], modmail.TEXT.panelBody);
  assert.strictEqual(parts[2], '1 conversation waiting.', 'the count stands under the body');
  assert.strictEqual(parts[3], `**${modmail.TEXT.panelHowTitle}**\n${modmail.TEXT.panelHow}`, 'the standing words are untouched');
  assert.strictEqual(parts[parts.length - 1], `-# ${modmail.TEXT.panelFooter}`);
  const btns = rowsOf(p)[0].components;
  assert.strictEqual(btns.length, 2, 'Start modmail and Open modmails share the row');
  assert.strictEqual(btns[0].custom_id, 'modmail:start', 'Start modmail keeps the first seat');
  assert.strictEqual(btns[0].label, modmail.TEXT.startButton);
  assert.strictEqual(btns[1].label, 'Open modmails');
  assert.strictEqual(btns[1].style, 5, 'Open modmails is a link button');
  assert.strictEqual(btns[1].url, url, 'Open modmails lands on the oldest waiting conversation');
  ok('panel: one waiting - count line, Open modmails link beside Start, words untouched');
}

// ---- 3. none waiting and several waiting -------------------------------------
{
  const none = modmail.panelPayload({ available: true, count: 0, url: 'https://x/none' });
  assert.strictEqual(partsOf(none)[2], 'No conversations waiting.');
  const many = modmail.panelPayload({ available: true, count: 4, url: 'https://x/many' });
  assert.strictEqual(partsOf(many)[2], '4 conversations waiting.');
  assert.strictEqual(rowsOf(many)[0].components[1].url, 'https://x/many');
  ok('panel: the count line reads plainly at zero and at several');
}

// ---- 4. unreadable queue: honest line, button still lands somewhere ---------
{
  const p = modmail.panelPayload({ available: false, count: null, url: null });
  assert.strictEqual(partsOf(p)[2], 'The waiting count is unavailable right now.',
    'an unreadable queue never reads as an empty one');
  const btns = rowsOf(p)[0].components;
  assert.strictEqual(btns.length, 2);
  assert.strictEqual(btns[1].url, `https://discord.com/channels/${GUILD}`,
    'with no computed target the link falls back to the server, never empty');
  ok('panel: unavailable queue - honest line, link button never empty');
}

// ---- 5. the queue row is the Needs Attention math's own ----------------------
{
  const T_OLD = idAt(NOW - 3 * DAY);
  const T_NEW = idAt(NOW - DAY);
  const U1 = idAt(NOW - 900 * DAY);
  const U2 = idAt(NOW - 800 * DAY);
  const stores = {
    modmail: { panelMessageId: null, conversations: { [U1]: { threadId: T_OLD, openedAt: NOW - 3 * DAY } } },
    conversations: { conversations: { [T_NEW]: { threadId: T_NEW, userId: U2, openedAt: NOW - DAY } } },
  };
  const row = modmail.queueRowFromStores(stores, GUILD);
  assert.deepStrictEqual(row, {
    available: true,
    count: 2,
    url: `https://discord.com/channels/${GUILD}/${T_OLD}`,
  }, 'both stores counted together; the jump is the oldest waiting thread');

  const empty = modmail.queueRowFromStores(
    { modmail: { conversations: {} }, conversations: { conversations: {} } }, GUILD);
  assert.strictEqual(empty.available, true);
  assert.strictEqual(empty.count, 0);
  assert.strictEqual(empty.url, `https://discord.com/channels/${GUILD}/${config.tickets.panelChannelId}`,
    'none waiting: the link falls back to the Contact Staff channel, as the hub button did');

  const broken = modmail.queueRowFromStores(
    { modmail: null, conversations: { conversations: {} } }, GUILD);
  assert.strictEqual(broken.available, false, 'an unreadable legacy store reads unavailable, not zero');
  ok('queue row: the Needs Attention Modmail row over both stores, oldest thread, honest fallback');
}

console.log(`\nmodmail-links-tests: ${passed} groups passed`);
