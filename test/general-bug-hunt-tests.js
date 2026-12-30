// General bug hunt tests (Dec 21, 2026): one test per bug found in
// the pass over the modules the Dec 21 bug pass and the
// modernization batch did not cover. Each test failed against the
// code as found and passes with its fix.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Collection } = require('discord.js');
const http = require('node:http');
const config = require('../src/config');
const refresh = require('../src/refresh');
const health = require('../src/bot-health');
const reminderPanel = require('../src/reminders/reminder-panel');
const eventCalendar = require('../src/community/event-calendar');
const notes = require('../src/staff/notes');
const totalRoles = require('../src/total-roles');
const wom = require('../src/cards/wom');
const recap = require('../src/competitions/wrapped-recap');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

// ---- Bug 1: refresh daily limit beaten by a same-user race --------
// runRefresh checked the tapper's allowance from state read BEFORE
// the pull, and the in-flight guard was per NAME only. Two pulls
// for different names by the same person, started together at 19
// used of 20, both passed the check and both charged: 21 of 20.
test('refresh: two same-user pulls at once cannot pass the daily limit', async () => {
  const file = path.join(os.tmpdir(), `refresh-race-${process.pid}.json`);
  const now = Date.now();
  const userId = '424242';
  fs.writeFileSync(file, JSON.stringify({
    users: { [userId]: { day: refresh.dayKey(now), used: refresh.DAILY_LIMIT - 1 } },
    locks: {},
  }));
  let release;
  const gate = new Promise((r) => { release = r; });
  const updateFn = async () => { await gate; return true; };
  try {
    const first = refresh.runRefresh({ userId, rsn: 'Alpha Name', updateFn, now, file });
    const second = refresh.runRefresh({ userId, rsn: 'Beta Name', updateFn, now, file });
    release();
    const [a, b] = await Promise.all([first, second]);
    const outcomes = [a.outcome, b.outcome].sort();
    assert.deepStrictEqual(outcomes, ['busy', 'ok'],
      `one pull lands, the other is told to wait (got ${outcomes.join(', ')})`);
    const state = refresh.loadState(file);
    assert.strictEqual(state.users[userId].used, refresh.DAILY_LIMIT,
      `the day count stops at the limit (got ${state.users[userId].used})`);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

// A different person pulling a different name at the same time is
// NOT blocked by the per-user guard: both land and both charge.
test('refresh: two different users pulling at once both land', async () => {
  const file = path.join(os.tmpdir(), `refresh-two-users-${process.pid}.json`);
  const now = Date.now();
  const updateFn = async () => true;
  try {
    const [a, b] = await Promise.all([
      refresh.runRefresh({ userId: '1001', rsn: 'Alpha Name', updateFn, now, file }),
      refresh.runRefresh({ userId: '1002', rsn: 'Beta Name', updateFn, now, file }),
    ]);
    assert.strictEqual(a.outcome, 'ok');
    assert.strictEqual(b.outcome, 'ok');
    const state = refresh.loadState(file);
    assert.strictEqual(state.users['1001'].used, 1);
    assert.strictEqual(state.users['1002'].used, 1);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

// ---- Bug 2: a failed health alert still burned its throttle hour --
// alertHealth stamped the per-key throttle BEFORE the send, so a
// send that threw (or a channel that could not be resolved) lost
// the alert AND suppressed every retry for the next hour - the one
// alert class whose whole job is reporting failures.
const SAVED_ID = '1573061370746773555';
const HEALTH_FILE = path.join(__dirname, '..', 'data', 'bot-health.json');

function clientWithChannel(channel) {
  const guild = {
    channels: {
      cache: new Collection(channel ? [[SAVED_ID, channel]] : []),
      fetch: async () => null,
    },
  };
  return { guilds: { cache: new Collection([[config.guildId, guild]]) } };
}

test('health: a failed send does not burn the throttle hour', async () => {
  let calls = 0;
  const flaky = {
    id: SAVED_ID,
    send: async () => { calls++; if (calls === 1) throw new Error('transient Discord failure'); return { id: '1' }; },
  };
  const client = clientWithChannel(flaky);
  const first = await health.alertHealth(client, 'test:hunt-flaky', 'Something broke.');
  assert.strictEqual(first, false, 'the failed send reports false');
  const second = await health.alertHealth(client, 'test:hunt-flaky', 'Something broke.');
  assert.strictEqual(second, true, 'the retry inside the hour is attempted, not throttled away');
  assert.strictEqual(calls, 2, 'the channel saw both attempts');
  const third = await health.alertHealth(client, 'test:hunt-flaky', 'Something broke.');
  assert.strictEqual(third, false, 'a LANDED alert still throttles the rest of the hour');
  assert.strictEqual(calls, 2);
});

test('health: an unresolvable channel does not burn the throttle hour', async () => {
  const empty = { guilds: { cache: new Collection() } };
  const first = await health.alertHealth(empty, 'test:hunt-nochannel', 'Something broke.');
  assert.strictEqual(first, false);
  const good = clientWithChannel({ id: SAVED_ID, send: async () => ({ id: '1' }) });
  const second = await health.alertHealth(good, 'test:hunt-nochannel', 'Something broke.');
  assert.strictEqual(second, true, 'once the channel resolves, the same key posts');
});

// ---- Second pass, item 1: stage pings listed every crossed stage --
// A person first tracked already at the top stage got one ping item
// per crossed stage (the old ladder's day 1, day 3, day 7 as separate
// items in the grouped message). The Gone Quiet path in the same file
// pings once, for the highest mark crossed only. The joiner ladder is
// one stage since Dec 30, 2026 (the day 5 reach-out), so a joiner row
// past it pings once, for that stage.
test('reminder: a first-tracked person past several stages gets one ping item, for the highest stage', () => {
  const rows = { notApplied: [{ userId: 'u1', stage: 7 }], guests: [{ userId: 'g1', stage: 14 }] };
  const out = reminderPanel.newStagePings(rows, {});
  assert.deepStrictEqual(out.map((p) => `${p.key}:${p.stage}`), ['na:u1:5', 'guest:g1:14']);
});

test('reminder: highest-only still honours contact marks and the sent memory', () => {
  const contacted = reminderPanel.recordContact({}, 'na', 'u1', 3, Date.now());
  const later = reminderPanel.newStagePings({ notApplied: [{ userId: 'u1', stage: 7 }], guests: [] }, {}, contacted);
  assert.deepStrictEqual(later.map((p) => p.stage), [5], 'the one stage above the handled mark still pings, once');
  const covered = reminderPanel.newStagePings({ notApplied: [{ userId: 'u1', stage: 7 }], guests: [] }, { 'na:u1': [1, 3, 5, 7] });
  assert.deepStrictEqual(covered, [], 'every stage up to the pinged one is remembered as sent');
});

// ---- Second pass, item 2: slow loads ran before the ack -----------
// handleRecapButton loaded the model (WOM reads + gallery reads)
// before any defer, and runCharacterCommand read the character
// service before deferReply - both could pass Discord's 3-second
// ack window on a slow load. The codebase habit is ack first.
test('recap: the press is acked before the model loads', async () => {
  const calls = [];
  const original = wom.getCompetition;
  wom.getCompetition = async () => { calls.push('load'); return null; };
  try {
    const interaction = {
      customId: 'recap:next:1',
      user: { id: 'u1' },
      client: {},
      deferred: false,
      replied: false,
      deferUpdate: async () => { calls.push('deferUpdate'); interaction.deferred = true; },
      reply: async () => { calls.push('reply'); },
      followUp: async () => { calls.push('followUp'); },
      message: { edit: async () => { calls.push('edit'); } },
    };
    recap._clearCache();
    await recap.handleRecapButton(interaction);
    assert.strictEqual(calls[0], 'deferUpdate', `the ack lands first (got ${calls.join(', ')})`);
    assert.ok(calls.includes('followUp'), 'the private answer rides a follow-up after the ack');
    assert.ok(!calls.includes('reply'), 'reply is never used after the ack');
  } finally {
    wom.getCompetition = original;
    recap._clearCache();
  }
});

test('character: the reply is deferred before the character service is read', async () => {
  const order = [];
  const server = http.createServer((req, res) => {
    order.push('api');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({}));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.CHARACTER_API_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    delete require.cache[require.resolve('../src/character/character')];
    const character = require('../src/character/character');
    const cmd = character.commands.find((c) => c.data && c.data.name === 'character');
    const interaction = {
      user: { id: '9002' },
      options: { getUser: () => ({ id: '9001' }) },
      deferReply: async () => { order.push('defer'); },
      reply: async () => { order.push('reply'); },
      editReply: async () => { order.push('editReply'); },
    };
    await cmd.run(interaction);
    assert.strictEqual(order[0], 'defer', `the defer lands before the service read (got ${order.join(', ')})`);
    assert.ok(order.includes('editReply'), 'the card lands through the deferred reply');
  } finally {
    server.close();
    delete process.env.CHARACTER_API_URL;
    delete require.cache[require.resolve('../src/character/character')];
  }
});

// ---- Second pass, item 3: one oversized calendar section dropped
// every section after it too (the budget loop broke instead of
// skipping), so one monster event title emptied the whole calendar.
test('calendar: an oversized section is skipped and the rest still post', () => {
  const at = (day) => ({ dateTime: `2026-12-${day}T15:00:00Z` });
  const events = [
    { summary: 'Normal One', start: at('22'), end: at('22') },
    { summary: `Monster ${'x'.repeat(5000)}`, start: at('23'), end: at('23') },
    { summary: 'Normal Two', start: at('24'), end: at('24') },
  ];
  const { embed } = eventCalendar.buildEmbed(events, null, null);
  const desc = embed.toJSON().description;
  assert.ok(desc.includes('Normal One'), 'the section before the monster still posts');
  assert.ok(desc.includes('Normal Two'), 'the section after the monster still posts');
  assert.ok(desc.length <= 4096, 'the description stays inside the Discord cap');
});

// ---- Second pass, item 4: the total-roles "changed" count rose
// even when the role change itself failed (each change was counted
// after a catch that swallowed the failure).
test('total roles: a failed removal does not raise the changed count', async () => {
  const membershipFile = path.join(__dirname, '..', 'data', 'membership.json');
  const had = fs.existsSync(membershipFile);
  const prev = had ? fs.readFileSync(membershipFile, 'utf8') : null;
  fs.writeFileSync(membershipFile, JSON.stringify({ [config.guildId]: {} }));
  try {
    const underId = config.totalRoles.under1250;
    const makeMember = (id, removeImpl) => ({
      id,
      user: { bot: false, id },
      roles: {
        cache: new Collection([[underId, { id: underId }]]),
        remove: removeImpl,
        add: async () => {},
      },
    });
    const members = new Collection([
      ['8001', makeMember('8001', async () => { throw new Error('Missing Permissions'); })],
      ['8002', makeMember('8002', async () => {})],
    ]);
    const guild = { id: config.guildId, members: { fetch: async () => members } };
    const client = { guilds: { cache: new Collection([[config.guildId, guild]]) } };
    const changed = await totalRoles.syncTotalRoles(client);
    assert.strictEqual(changed, 1, `only the removal that landed is counted (got ${changed})`);
  } finally {
    if (prev === null) fs.rmSync(membershipFile, { force: true });
    else fs.writeFileSync(membershipFile, prev);
  }
});

// ---- Second pass, item 5: the notes footer counted a note skipped
// for length as "older" even when it was the NEWEST note - the embed
// fills newest-first, so a skipped long note can sit above shorter
// notes that did show.
test('notes: a too-long newest note is not counted as an older hidden note', () => {
  const list = [
    { id: 3, authorTag: 'staff', at: 3000, text: 'x'.repeat(4200) },
    { id: 2, authorTag: 'staff', at: 2000, text: 'short newer' },
    { id: 1, authorTag: 'staff', at: 1000, text: 'short older' },
  ];
  const desc = notes.notesEmbed('someone', list).toJSON().description;
  assert.ok(desc.includes('short newer') && desc.includes('short older'), 'both short notes show');
  assert.ok(!desc.includes('not shown'), 'no footer: the one hidden note is newer, not older');
});

test('notes: notes past the oldest shown one are still counted as older', () => {
  const block = 'y'.repeat(1500);
  const list = [5, 4, 3, 2, 1].map((id) => ({ id, authorTag: 'staff', at: id * 1000, text: block }));
  const desc = notes.notesEmbed('someone', list).toJSON().description;
  assert.ok(desc.includes('and 3 older notes not shown'), `the tail past the budget counts as older (got: ${desc.slice(-90)})`);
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
  console.log(`general-bug-hunt-tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
