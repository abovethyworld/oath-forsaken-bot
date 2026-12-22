// Regression tests for the Dec 16, 2026 staff-log reroute:
// plugin-connect's shared staffLog (plugin sync verified/held lines,
// unlink notices, and the rename notices rename-watch sends through
// it) posted via config.channels.modLog - which points at
// Mod-And-Notes (1558605266294018078), the NOTES channel. The notices
// now resolve through config.pluginConnect.logChannelId to the real
// Mod-Log (1558881164452696105), the same own-key precedent as
// standingWatch.logChannelId and modmail.logChannelId. Note posts
// keep reading config.channels.modLog on purpose and must not move.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const config = require('../src/config');
const pc = require('../src/website/plugin-connect');

const MOD_LOG_ID = '1558881164452696105'; // the real Mod-Log channel
const NOTES_ID = '1558605266294018078'; // Mod-And-Notes

test('staffLogChannelId resolves to the real Mod-Log', () => {
  assert.strictEqual(pc.staffLogChannelId(), MOD_LOG_ID);
});

test('config keeps the two channels distinct and unchanged', () => {
  assert.strictEqual(config.channels.modLog, NOTES_ID, 'channels.modLog stays the notes channel');
  assert.strictEqual(config.pluginConnect.logChannelId, MOD_LOG_ID);
  assert.notStrictEqual(pc.staffLogChannelId(), config.channels.modLog);
});

test('staffLog posts to Mod-Log and never touches the notes channel', async () => {
  const fetched = [];
  const sent = [];
  const client = {
    channels: {
      fetch: async (id) => {
        fetched.push(id);
        return { send: async (text) => { sent.push({ id, text }); } };
      },
    },
  };
  const ok = await pc.staffLog(client, 'Plugin sync held: test line');
  assert.strictEqual(ok, true);
  assert.deepStrictEqual(fetched, [MOD_LOG_ID]);
  assert.deepStrictEqual(sent, [{ id: MOD_LOG_ID, text: 'Plugin sync held: test line' }]);
  assert.ok(!fetched.includes(NOTES_ID) && !sent.some((s) => s.id === NOTES_ID));
});

test('staffLog still reports failure when the channel cannot be fetched', async () => {
  const client = { channels: { fetch: async () => null } };
  assert.strictEqual(await pc.staffLog(client, 'x'), false);
  const throwing = { channels: { fetch: async () => { throw new Error('boom'); } } };
  assert.strictEqual(await pc.staffLog(throwing, 'x'), false);
});

test('rename notices ride the same staffLog path', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'wom-sync', 'rename-watch.js'), 'utf8');
  assert.ok(src.includes("require('../website/plugin-connect')") && src.includes('staffLog'),
    'rename-watch imports staffLog from plugin-connect');
  assert.ok(!src.includes('channels.modLog'), 'rename-watch never reads the notes channel key');
});

test('note posts still resolve through config.channels.modLog', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'staff', 'notes.js'), 'utf8');
  assert.ok(src.includes('config.channels.modLog'), 'notes.js keeps the notes-channel key');
});

// ---- Second half of the reroute (Dec 16, 2026): the two direct
// readers b6f9a06 deliberately left - website-controls' Set standing
// audit lines and suggestions' anonymous-author record. Both now
// resolve through their own section-scoped logChannelId keys to the
// real Mod-Log, on the same precedent. Note posts still stay.
const wc = require('../src/staff/website-controls');
const sugg = require('../src/community/suggestions');

test('website-controls audit lines resolve to the real Mod-Log', () => {
  assert.strictEqual(wc.modLogChannelId(), MOD_LOG_ID);
  assert.strictEqual(config.websiteControls.logChannelId, MOD_LOG_ID);
  assert.notStrictEqual(wc.modLogChannelId(), config.channels.modLog);
});

test('postModLog sends the audit line to Mod-Log, never the notes channel', async () => {
  const sent = [];
  const mkChan = (id) => ({ send: async (payload) => { sent.push({ id, payload }); } });
  const cache = new Map([[MOD_LOG_ID, mkChan(MOD_LOG_ID)], [NOTES_ID, mkChan(NOTES_ID)]]);
  const interaction = { guild: { channels: { cache: { get: (id) => cache.get(id) } } } };
  await wc.postModLog(interaction, 'Website controls: test audit line');
  assert.deepStrictEqual(sent, [{ id: MOD_LOG_ID, payload: { content: 'Website controls: test audit line' } }]);
});

test('website-controls no longer reads the notes channel for its audit log', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'staff', 'website-controls.js'), 'utf8');
  assert.ok(!src.includes('cache.get(config.channels.modLog)'), 'postModLog must not fetch via channels.modLog');
  assert.ok(src.includes('config.websiteControls.logChannelId') || src.includes('websiteControls && config.websiteControls'),
    'the accessor reads the websiteControls key');
});

test('suggestions author record resolves to the real Mod-Log', () => {
  assert.strictEqual(sugg.anonLogChannelId(), MOD_LOG_ID);
  assert.strictEqual(config.suggestions.logChannelId, MOD_LOG_ID);
  assert.notStrictEqual(sugg.anonLogChannelId(), config.channels.modLog);
});

test('suggestions no longer reads the notes channel for the author record', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'suggestions.js'), 'utf8');
  assert.ok(src.includes('const logId = anonLogChannelId();'), 'the anon block resolves through the accessor');
  assert.ok(!src.includes('const logId = config.channels'), 'the old channels.modLog read is gone');
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nstaff-log-channel: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
