// Tests for the Dec 20, 2026 alert-routing change in bot-health:
// failure alerts ping NOBODY. Error posts land in Bot-Health and Muse
// picks them up from there; the owner hears about an error only when it
// needs him or in the fix report. opts.pingOwner is the one exception,
// for an error that needs the owner personally. The throttle (same key at
// most once an hour) is unchanged.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Collection } = require('discord.js');
process.env.REMINDERS_PING_USER_ID = '100000000000000001'; // synthetic fixture owner (real id lives in env, Dec 23, 2026)
const config = require('../src/config');
const health = require('../src/bot-health');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const SAVED_ID = '1573061370746773555';
const HEALTH_FILE = path.join(__dirname, '..', 'data', 'bot-health.json');
const OWNER = config.reminders && config.reminders.pingUserId;

const sent = [];
const fakeChannel = { id: SAVED_ID, send: async (payload) => { sent.push(payload); return { id: '1' }; } };
const guild = {
  channels: {
    cache: new Collection([[SAVED_ID, fakeChannel]]),
    fetch: async () => null,
  },
};
const client = { guilds: { cache: new Collection([[config.guildId, guild]]) } };

test('owner ping id is configured', () => {
  assert.ok(OWNER, 'config.reminders.pingUserId is set');
});

test('a failure alert pings nobody by default', async () => {
  const ok = await health.alertHealth(client, 'test:ping-default', 'Something broke.');
  assert.strictEqual(ok, true);
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].content.startsWith('Something broke.'), `content carries no ping: ${sent[0].content}`);
  assert.ok(!sent[0].content.includes(`<@${OWNER}>`), 'no owner mention in the content');
  assert.deepStrictEqual(sent[0].allowedMentions, { users: [] });
});

test('pingOwner pings the owner and allows only his mention', async () => {
  const ok = await health.alertHealth(client, 'test:ping-owner', 'Needs the owner.', { pingOwner: true });
  assert.strictEqual(ok, true);
  assert.strictEqual(sent.length, 2);
  assert.ok(sent[1].content.startsWith(`<@${OWNER}> Needs the owner.`), `content leads with the owner ping: ${sent[1].content}`);
  assert.deepStrictEqual(sent[1].allowedMentions, { users: [OWNER] });
});

test('noPing posts without a mention (the boot note)', async () => {
  const ok = await health.alertHealth(client, 'test:ping-noping', 'The bot is up.', { suffix: '', noPing: true });
  assert.strictEqual(ok, true);
  assert.strictEqual(sent.length, 3);
  assert.strictEqual(sent[2].content, 'The bot is up.');
  assert.deepStrictEqual(sent[2].allowedMentions, { users: [] });
});

test('the same key inside the hour is throttled', async () => {
  const ok = await health.alertHealth(client, 'test:ping-default', 'Something broke again.');
  assert.strictEqual(ok, false);
  assert.strictEqual(sent.length, 3);
});

(async () => {
  const had = fs.existsSync(HEALTH_FILE);
  const prev = had ? fs.readFileSync(HEALTH_FILE, 'utf8') : null;
  fs.writeFileSync(HEALTH_FILE, JSON.stringify({ channelId: SAVED_ID }));
  try {
    for (const f of queue) await f();
  } finally {
    if (prev === null) fs.rmSync(HEALTH_FILE, { force: true });
    else fs.writeFileSync(HEALTH_FILE, prev);
  }
  console.log(`bot-health-ping-tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
