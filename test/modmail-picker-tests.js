// Tests for the modmail start-flow rework (src/conversations/modmail.js, Dec 11,
// 2026): staff never type a name or an ID. The panel Start button
// answers with an ephemeral CARD (house-style embed) carrying
// Discord's user select menu (modmail:pick); the panel picker is
// the only door. Confirmations answer as cards, errors as
// ephemeral pop-ups, and the flow posts nothing publicly.
// What stands live past the pick is the conversation engine's
// start door: the pick answers with a confirm card and the
// confirm opens the thread with nothing sent
// (conversations.handleStartSelect / handleStartConfirm), covered
// in test/conversations-tests.js. (The /modmail slash handler and
// the name/RSN resolver were archived Dec 19, 2026 in
// src/modmail-archive.js; their cases were retired with them.
// This module's own picker answer and first-message form handler
// were boxed on Dec 27, 2026 in the same archive, and their
// cases were boxed with them in
// test/modmail-dormant-archive-tests.js on the archive branch.)
// Run with: node test/modmail-picker-tests.js
// Stubs only: fake client/guild/thread/users. State writes land in
// the sandbox data/ when run under tools/run-suites.sh. No Discord.
const assert = require('node:assert');
const { Collection } = require('discord.js');

// deleteThreadNotification would fetch real channel messages; stub
// it to a no-op. Everything else in utils stays real (isStaff gates
// every handler below).
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = {
  ...realUtils,
  deleteThreadNotification: async () => {},
};

const modmail = require('../src/conversations/modmail');
const config = require('../src/config');
const {
  TEXT,
  pickerPayload,
  buildStartedCard,
  handleModmailButton,
  commands,
} = modmail;

const STAFF_ROLE = config.roles.staff[0];

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ─── Fakes ──────────────────────────────────────────────────────────
const STAFF_USER = { id: '100000000000000001', username: 'staffer', displayAvatarURL: () => null };

function staffMember(staff = true) {
  return {
    id: STAFF_USER.id,
    user: STAFF_USER,
    roles: { cache: new Collection(staff ? [[STAFF_ROLE, { id: STAFF_ROLE }]] : []) },
    permissions: { has: () => false },
  };
}


function recorder() {
  const calls = { reply: [], deferReply: [], editReply: [], showModal: [] };
  return {
    calls,
    reply: async (payload) => { calls.reply.push(payload); },
    deferReply: async (payload) => { calls.deferReply.push(payload); },
    editReply: async (payload) => { calls.editReply.push(payload); },
    showModal: async (modal) => { calls.showModal.push(modal); },
  };
}

// Surface 12: payloads are Components V2 containers; partsOf lists
// every text part in order, rowsOf the action rows inside the frame.
function partsOf(p) {
  if (!p || !p.components) return [];
  const out = [];
  const walk = (c) => {
    const j = c && typeof c.toJSON === 'function' ? c.toJSON() : c;
    if (!j) return;
    if (j.type === 10) out.push(j.content);
    for (const k of j.components || []) walk(k);
  };
  p.components.forEach(walk);
  return out;
}
function rowsOf(p) { return p.components[0].toJSON().components.filter((c) => c.type === 1); }

// ─── Pure payloads ──────────────────────────────────────────────────
async function main() {
  await check('pickerPayload is an ephemeral card with the user select attached', () => {
    const p = pickerPayload();
    assert.strictEqual(p.ephemeral, true);
    assert.strictEqual(p.flags, 32768, 'the new-style flag');
    assert.strictEqual(p.embeds, undefined, 'no embeds');
    assert.strictEqual(p.components[0].toJSON().accent_color, modmail.STAFF_COLOR);
    assert.strictEqual(partsOf(p)[0], `## ${TEXT.panelTitle}`);
    assert.ok(partsOf(p)[1].includes('Pick a member'));
    assert.strictEqual(p.components.length, 1);
    const menu = rowsOf(p)[0].components[0];
    assert.strictEqual(menu.custom_id, 'modmail:pick');
    assert.strictEqual(menu.type, 5); // ComponentType.UserSelect
    assert.strictEqual(menu.min_values, 1);
    assert.strictEqual(menu.max_values, 1);
    assert.deepStrictEqual(p.allowedMentions, { parse: [] });
  });

  await check('buildStartedCard: open with link, started without, failed', () => {
    const open = buildStartedCard({ username: 'someone', threadId: 'thread1' });
    assert.ok(open.data.description.includes('**someone**'));
    assert.ok(open.data.description.includes('<#thread1>'));
    const started = buildStartedCard({ username: 'someone', threadId: null });
    assert.ok(started.data.description.includes('Reply in the thread under Modmail'));
    const failed = buildStartedCard({ username: 'someone', threadId: null, failed: true });
    assert.ok(failed.data.description.includes('Could not open the modmail thread'));
  });

  await check('no /modmail slash command registers (Dec 14, 2026 restructure)', () => {
    assert.deepStrictEqual(commands, [], 'the panel picker is the only door');
    assert.strictEqual(modmail.modmailCommand, undefined, 'the slash handler was archived Dec 19, 2026 (src/modmail-archive.js)');
    assert.strictEqual(modmail.resolveStartTarget, undefined, 'the text resolver was archived with it');
  });

  // ─── Start button ─────────────────────────────────────────────────
  await check('Start button (staff): ephemeral picker card, no modal, nothing public', async () => {
    const rec = recorder();
    await handleModmailButton({
      customId: 'modmail:start',
      user: STAFF_USER,
      member: staffMember(true),
      ...rec,
    });
    assert.strictEqual(rec.calls.reply.length, 1);
    assert.strictEqual(rec.calls.showModal.length, 0);
    const payload = rec.calls.reply[0];
    assert.strictEqual(payload.ephemeral, true);
    assert.strictEqual(rowsOf(payload)[0].components[0].custom_id, 'modmail:pick');
  });

  await check('Start button (non-staff): staff-only pop-up, no picker', async () => {
    const rec = recorder();
    await handleModmailButton({
      customId: 'modmail:start',
      user: { id: '100000000000000009', username: 'regular' },
      member: staffMember(false),
      ...rec,
    });
    assert.strictEqual(rec.calls.reply.length, 1);
    assert.strictEqual(rec.calls.reply[0].content, TEXT.staffOnly);
    assert.strictEqual(rec.calls.reply[0].ephemeral, true);
    assert.strictEqual(rec.calls.reply[0].components, undefined);
  });


  console.log(`\n${passed} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
