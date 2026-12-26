// Tests for the Mod-Log transcript send (Dec 26, 2026 fix): since
// the card-style conversion, the close post is a Components V2
// container, and Discord drops a top-level file the card never
// references - the post said "Full transcript attached." and
// carried no file. sendTranscript must therefore reference the
// upload inside the card as a File component (attachment://, the
// picture cards' pattern) as well as sending it, and the plain
// fallback retry must still carry the file on its own.
// Run with: node test/modmail-transcript-tests.js
// Stubs only: a fake channel capturing sends, no Discord, no
// writes to the real data/.
'use strict';
const assert = require('node:assert');
const { AttachmentBuilder } = require('discord.js');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

// Panel store stub (installed before the lane is required), the
// same shape conversations-v2-tests.js uses.
const panelStorePath = require.resolve('../src/panel-store');
const realPanelStore = require('../src/panel-store');
require.cache[panelStorePath].exports = {
  ...realPanelStore,
  recordFor: () => null,
  setRecord: () => true,
  seedRecord: () => false,
  findPanelMessage: async () => null,
};

const modmail = require('../src/conversations/modmail');

const FILE_NAME = 'modmail-someone-2026-12-26.md';
function args() {
  return {
    username: 'someone',
    userId: '123456789012345678',
    buildPayload: () => modmail.buildClosingLogPayload({
      username: 'someone',
      userId: '123456789012345678',
      openedAt: Date.UTC(2026, 11, 26, 12, 0, 0),
      closedAt: Date.UTC(2026, 11, 26, 13, 0, 0),
      closedBy: 'staffer',
    }),
    buildFile: () => new AttachmentBuilder(Buffer.from('transcript words', 'utf8'), { name: FILE_NAME }),
  };
}

function fileComponents(payload) {
  const out = [];
  const walk = (c) => {
    if (c && c.type === 13) out.push(c);
    for (const k of (c && c.components) || []) walk(k);
  };
  const json = payload.components.map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c));
  json.forEach(walk);
  return out;
}

test('the card send references the transcript file inside the card and uploads it', async () => {
  const sent = [];
  const channel = { send: async (p) => { sent.push(p); return {}; } };
  await modmail.sendTranscript(channel, args());
  assert.strictEqual(sent.length, 1, 'one send');
  const payload = sent[0];
  assert.ok(Array.isArray(payload.files) && payload.files.length === 1, 'the file rides as an upload');
  assert.strictEqual(payload.files[0].name, FILE_NAME, 'the upload is the transcript file');
  const refs = fileComponents(payload);
  assert.strictEqual(refs.length, 1, 'one File component inside the card');
  assert.strictEqual(refs[0].file.url, `attachment://${FILE_NAME}`, 'the File component points at the upload');
});

test('a failed card send retries as a plain line that still carries the file', async () => {
  const sent = [];
  const channel = {
    send: async (p) => {
      sent.push(p);
      if (sent.length === 1) throw new Error('card refused');
      return {};
    },
  };
  await modmail.sendTranscript(channel, args());
  assert.strictEqual(sent.length, 2, 'the retry ran');
  const retry = sent[1];
  assert.ok(!retry.components, 'the retry is a plain message, no card');
  assert.ok(String(retry.content).includes('Full transcript attached.'), 'the retry names the transcript');
  assert.ok(Array.isArray(retry.files) && retry.files.length === 1, 'the retry carries the file');
  assert.strictEqual(retry.files[0].name, FILE_NAME, 'the retry file is the transcript');
});

test('the closing card still says the transcript is attached, now truthfully', async () => {
  const payload = modmail.buildClosingLogPayload({
    username: 'someone', userId: '123456789012345678', closedAt: Date.now(), closedBy: 'staffer',
  });
  const texts = [];
  const walk = (c) => {
    if (c && c.type === 10) texts.push(c.content);
    for (const k of (c && c.components) || []) walk(k);
  };
  payload.components.map((c) => c.toJSON()).forEach(walk);
  assert.ok(texts.some((t) => t.includes('Full transcript attached.')), 'the wording stands');
});

(async () => {
  for (const f of queue) await f();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
