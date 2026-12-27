// Tests for the Dec 12, 2026 audit must-fix batch, part 2:
//   2. Modmail: two quick DMs from one person open ONE thread
//      (serialized opens), and a staff reply in a thread no open
//      conversation points at surfaces an error in the thread
//      instead of being silently dropped.
//   3. The panel class fix: a transient Discord fetch error is NOT
//      "panel gone" - stored ids survive and nothing duplicates -
//      across the modmail panel, wom-sync, reminder-panel,
//      rsn-lookup, and event-calendar. Only 10003/10008 may clear
//      and repost.
// Run with: node test/mustfix-dec12-panels-tests.js
// Stubs only: fake guilds/channels. State files written here land
// in the runner sandbox's data/.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Collection } = require('discord.js');

const config = require('../src/config');
const GID = config.guildId;

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); }
  catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); }
});
const errWith = (code, msg) => { const e = new Error(msg || `error ${code}`); e.code = code; return e; };
// =====================================================================
// 2. Modmail
// =====================================================================
const mm = require('../src/conversations/modmail');
const MM_PARENT = config.modmail.parentChannelId;
const MM_STATE = path.join(__dirname, '..', 'data', 'modmail.json');
const writeMmState = (s) => fs.writeFileSync(MM_STATE, JSON.stringify(s));
const readMmState = () => JSON.parse(fs.readFileSync(MM_STATE, 'utf8'));

test('modmail: two quick DMs from one person open exactly one thread', async () => {
  writeMmState({ panelMessageId: null, conversations: {} });
  let createCount = 0;
  const thread = {
    id: 'mm-thread-1', archived: false, parentId: MM_PARENT,
    send: async () => ({ id: 'hdr-1' }),
    members: { add: async () => {}, fetch: async () => new Collection() },
  };
  const parent = {
    id: MM_PARENT,
    threads: {
      create: async () => {
        createCount++;
        await new Promise((r) => setTimeout(r, 60)); // the race window
        return thread;
      },
    },
    messages: { fetch: async () => new Collection() },
  };
  const client = {
    guilds: { cache: new Collection() },
    channels: { fetch: async (id) => (id === MM_PARENT ? parent : thread) },
  };
  const user = { id: 'mm-user-1', username: 'someone', displayAvatarURL: () => 'https://cdn/x.png', send: async () => ({}) };
  const [a, b] = await Promise.all([
    mm.openConversation(client, user, 'user'),
    mm.openConversation(client, user, 'user'),
  ]);
  assert.strictEqual(createCount, 1, 'one thread created for two simultaneous opens');
  assert.strictEqual(a.thread.id, 'mm-thread-1');
  assert.strictEqual(b.thread.id, 'mm-thread-1', 'the second open reuses the same thread');
  assert.deepStrictEqual(Object.keys(readMmState().conversations), ['mm-user-1'], 'one conversation recorded');
});

test('modmail: a staff reply in an unrecorded thread surfaces an error instead of dropping silently', async () => {
  writeMmState({ panelMessageId: null, conversations: {} });
  const sends = [];
  const orphanThread = {
    id: 'mm-thread-orphan', parentId: MM_PARENT, isThread: () => true,
    send: async (p) => { sends.push(p); return {}; },
  };
  let userFetches = 0;
  const client = {
    guilds: { cache: new Collection() },
    channels: { fetch: async () => orphanThread },
    users: { fetch: async () => { userFetches++; throw new Error('no relay expected'); } },
  };
  const staffMember = {
    roles: { cache: new Collection([[config.roles.staff[0], { id: config.roles.staff[0] }]]) },
    permissions: { has: () => false },
  };
  await mm.handleModmailMessage({
    author: { id: 'staff-9', bot: false, username: 'staffer' },
    content: 'hello, are you there?',
    attachments: new Collection(),
    channel: orphanThread,
    member: staffMember,
    guild: { id: GID, name: 'Oath Forsaken', iconURL: () => 'https://cdn/g.png' },
    client,
  });
  assert.strictEqual(userFetches, 0, 'nothing relayed to any user');
  assert.strictEqual(sends.length, 1, 'one notice posted in the thread');
  assert.ok(
    String(sends[0].content).includes('not the recorded modmail thread'),
    'the notice says the message was not sent',
  );
});

test('modmail: a staff reply in the recorded thread still relays (control)', async () => {
  writeMmState({
    panelMessageId: null,
    conversations: { 'mm-user-1': { threadId: 'mm-thread-live', openedAt: Date.now(), openedBy: 'user' } },
  });
  const threadSends = [];
  const liveThread = {
    id: 'mm-thread-live', parentId: MM_PARENT, isThread: () => true,
    send: async (p) => { threadSends.push(p); return {}; },
  };
  let dmSends = 0;
  const user = { id: 'mm-user-1', username: 'someone', send: async () => { dmSends++; return {}; } };
  const client = {
    guilds: { cache: new Collection() },
    channels: { fetch: async () => liveThread },
    users: { fetch: async () => user },
  };
  const staffMember = {
    roles: { cache: new Collection([[config.roles.staff[0], { id: config.roles.staff[0] }]]) },
    permissions: { has: () => false },
  };
  await mm.handleModmailMessage({
    author: { id: 'staff-9', bot: false, username: 'staffer', displayAvatarURL: () => 'https://cdn/s.png' },
    content: 'a real reply',
    attachments: new Collection(),
    channel: liveThread,
    member: staffMember,
    guild: { id: GID, name: 'Oath Forsaken', iconURL: () => 'https://cdn/g.png' },
    client,
    delete: async () => {},
  });
  assert.strictEqual(dmSends, 1, 'the reply reached the member');
  assert.ok(
    !threadSends.some((p) => String(p.content || '').includes('not the recorded modmail thread')),
    'no orphan notice on the live thread',
  );
});

test('modmail panel: a transient fetch error keeps the stored panel id and posts nothing', async () => {
  writeMmState({ panelMessageId: 'pm-1', conversations: {} });
  let parentSends = 0;
  const parent = {
    id: MM_PARENT,
    messages: { fetch: async () => { throw errWith(500, 'Internal Server Error'); } },
    send: async () => { parentSends++; return { id: 'pm-2' }; },
  };
  const client = { channels: { fetch: async () => parent }, guilds: { cache: new Collection() } };
  const ok = await mm.ensureModmailPanel(client);
  assert.strictEqual(ok, false, 'ensure reports the skip');
  assert.strictEqual(parentSends, 0, 'no duplicate panel posted');
  assert.strictEqual(readMmState().panelMessageId, 'pm-1', 'stored panel id untouched');
});

test('modmail panel: a proven-gone panel (10008) is reposted', async () => {
  writeMmState({ panelMessageId: 'pm-1', conversations: {} });
  let parentSends = 0;
  const parent = {
    id: MM_PARENT,
    messages: { fetch: async () => { throw errWith(10008, 'Unknown Message'); } },
    send: async () => { parentSends++; return { id: 'pm-2' }; },
  };
  const client = { channels: { fetch: async () => parent }, guilds: { cache: new Collection() } };
  const ok = await mm.ensureModmailPanel(client);
  assert.strictEqual(ok, true);
  // Two sends since the header build (Dec 26, 2026): the header
  // post is proven gone by the same 10008 and re-posts first,
  // then the fresh panel under it. Both sends return 'pm-2' in
  // this fake, so the stored panel id still lands on 'pm-2'.
  assert.strictEqual(parentSends, 2, 'header reposted, then the fresh panel under it');
  assert.strictEqual(readMmState().panelMessageId, 'pm-2', 'stored id updated to the new panel');
});

// =====================================================================
// 3. Panels class fix: wom-sync, reminder-panel, rsn-lookup, calendar
// =====================================================================
const womSync = require('../src/wom-sync/wom-sync-alerts');
const reminderPanel = require('../src/reminders/reminder-panel');
const rsnLookup = require('../src/staff/rsn-lookup');

test('wom-sync panel thread: a transient fetch error keeps every stored id', async () => {
  const state = { threadId: 'ws-t1', messageId: 'ws-m1', sig: 'sig', pings: { k1: 'p1' } };
  const client = { channels: { fetch: async () => { throw errWith(500, 'Internal Server Error'); } } };
  const out = await womSync.findPanelThread(client, state);
  assert.strictEqual(out, null, 'the pass is skipped');
  assert.strictEqual(state.threadId, 'ws-t1', 'thread id kept');
  assert.strictEqual(state.messageId, 'ws-m1', 'message id kept');
  assert.deepStrictEqual(state.pings, { k1: 'p1' }, 'ping ids kept');
});

test('wom-sync panel thread: a proven-gone thread (10003) still resets for a fresh panel', async () => {
  const state = { threadId: 'ws-t1', messageId: 'ws-m1', sig: 'sig', pings: { k1: 'p1' } };
  const client = {
    user: { id: 'bot-1' },
    guilds: { cache: new Collection() },
    channels: { fetch: async () => { throw errWith(10003, 'Unknown Channel'); } },
  };
  await womSync.findPanelThread(client, state);
  assert.strictEqual(state.threadId, null, 'stored thread id cleared on a proven-gone fetch');
  assert.strictEqual(state.messageId, null, 'stored message id cleared');
});

test('wom-sync panel update: a transient message fetch posts no duplicate', async () => {
  let sends = 0;
  // The header set (Dec 26, 2026): a settled panel has its header
  // standing above it, so the scenario seeds the standing header
  // (pinned, older than the panel) and the transient failure is
  // the panel fetch's alone — the header door adopts the header
  // untouched and posts nothing.
  const headerMsg = { id: 'ws-h1', pinned: true, createdTimestamp: 400 };
  const channel = {
    id: 'ws-t1',
    parentId: config.womSync.panelChannelId,
    archived: false,
    isThread: () => true,
    send: async () => { sends++; return { id: 'ws-m2' }; },
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') return new Collection(); // migrations scan
        if (arg === 'ws-h1') return headerMsg;
        throw errWith(500, 'Internal Server Error');
      },
    },
  };
  const client = {
    user: { id: 'bot-1' },
    guilds: { cache: new Collection() },
    channels: { fetch: async () => channel },
  };
  const state = {
    threadId: 'ws-t1', messageId: 'ws-m1', headerPostId: 'ws-h1', sig: 'old', pings: {}, sent: {}, cases: [], page: 0,
    cleanedOld: true, ccDropped: true,
  };
  const out = await womSync.updatePanel(client, state, []);
  assert.strictEqual(out, null, 'update skipped');
  assert.strictEqual(sends, 0, 'no duplicate panel posted');
  assert.strictEqual(state.messageId, 'ws-m1', 'stored message id kept');
});

test('reminder panel thread: a transient fetch error keeps every stored id', async () => {
  const state = { threadId: 'rp-t1', messageId: 'rp-m1', sig: 'sig' };
  const client = { channels: { fetch: async () => { throw errWith(500, 'Internal Server Error'); } } };
  const out = await reminderPanel.findPanelThread(client, state);
  assert.strictEqual(out, null, 'the pass is skipped');
  assert.strictEqual(state.threadId, 'rp-t1');
  assert.strictEqual(state.messageId, 'rp-m1');
});

test('reminder panel update: a transient message fetch posts no duplicate', async () => {
  let sends = 0;
  // The header set (Dec 26, 2026): the standing header is seeded
  // the same way as the wom-sync scenario above — adopted
  // untouched, so the only fetch that fails is the panel's.
  const headerMsg = { id: 'rp-h1', pinned: true, createdTimestamp: 400 };
  const thread = {
    id: 'rp-t1',
    send: async () => { sends++; return { id: 'rp-m2' }; },
    messages: {
      fetch: async (arg) => {
        if (arg === 'rp-h1') return headerMsg;
        throw errWith(500, 'Internal Server Error');
      },
    },
  };
  const state = { threadId: 'rp-t1', messageId: 'rp-m1', headerPostId: 'rp-h1', sig: 'old' };
  await reminderPanel.updatePanel(thread, state, { notApplied: [], guests: [] }, {});
  assert.strictEqual(sends, 0, 'no duplicate panel posted');
  assert.strictEqual(state.messageId, 'rp-m1', 'stored message id kept');
});

test('gone quiet thread: created beside Reminders under its own name, recorded, and the card posts there', async () => {
  const created = [];
  let gqSends = 0;
  // The header set (Dec 26, 2026): a fresh thread has no header
  // yet, so the card's first pass posts the header first and the
  // card under it — two sends, in that order (the fake hands out
  // 'gq-h1' first, then 'gq-m1').
  const gqSendIds = ['gq-h1', 'gq-m1'];
  const gqThread = {
    id: 'gq-t1', name: 'Gone Quiet', archived: false,
    parentId: config.reminders.panelChannelId,
    send: async () => { gqSends++; return { id: gqSendIds[gqSends - 1] }; },
    messages: { fetch: async () => { throw errWith(10008, 'Unknown Message'); } },
  };
  const parent = {
    id: config.reminders.panelChannelId,
    threads: {
      fetchActive: async () => ({ threads: new Collection() }),
      fetchArchived: async () => ({ threads: new Collection() }),
      create: async (opts) => { created.push(opts); return gqThread; },
    },
    messages: { fetch: async () => new Collection() },
  };
  const client = {
    channels: { fetch: async (id) => (id === config.reminders.panelChannelId ? parent : null) },
    guilds: { cache: new Collection() },
  };
  const state = { threadIdGq: null, messageIdGq: null, sigGq: null };
  const out = await reminderPanel.findGoneQuietThread(client, state);
  assert.strictEqual(out, gqThread, 'the new thread is the card home');
  assert.strictEqual(created.length, 1, 'one thread created');
  assert.strictEqual(created[0].name, 'Gone Quiet', 'named in the panel-thread pattern');
  assert.strictEqual(state.threadIdGq, 'gq-t1', 'thread id recorded in the panel state');
  await reminderPanel.updateGoneQuietPanel(gqThread, state, { notApplied: [], guests: [], goneQuiet: [] }, {});
  assert.strictEqual(gqSends, 2, 'the header posted first, then the quiet card under it');
  assert.strictEqual(state.headerPostIdGq, 'gq-h1', 'header message id recorded');
  assert.strictEqual(state.messageIdGq, 'gq-m1', 'card message id recorded');
});

test('gone quiet thread: a transient fetch error keeps every stored id', async () => {
  const state = { threadIdGq: 'gq-t1', messageIdGq: 'gq-m1', sigGq: 'sig' };
  const client = { channels: { fetch: async () => { throw errWith(500, 'Internal Server Error'); } } };
  const out = await reminderPanel.findGoneQuietThread(client, state);
  assert.strictEqual(out, null, 'the pass is skipped');
  assert.strictEqual(state.threadIdGq, 'gq-t1');
  assert.strictEqual(state.messageIdGq, 'gq-m1');
});

test('rsn-lookup panel: a transient fetch keeps the standing message, a proven-gone one heals', async () => {
  let sends = 0;
  // The standing header the header set keeps (Dec 26, 2026) is
  // seeded standing in both threads, so the header door adopts it
  // and the scenario's own counts are the panel's alone.
  const standingHeader = { id: 'rl-h1', pinned: true };
  const transientThread = {
    id: 'rl-t1',
    send: async () => { sends++; return { id: 'rl-m2' }; },
    messages: { fetch: async (id) => { if (id === 'rl-h1') return standingHeader; throw errWith(500, 'Internal Server Error'); } },
  };
  const state = { threadId: 'rl-t1', messageId: 'rl-m1', headerPostId: 'rl-h1' };
  await rsnLookup.refreshPanel(transientThread, state);
  assert.strictEqual(sends, 0, 'no duplicate standing message');
  assert.strictEqual(state.messageId, 'rl-m1', 'stored message id kept');

  const goneThread = {
    id: 'rl-t1',
    send: async () => { sends++; return { id: 'rl-m2', pin: async () => {} }; },
    messages: { fetch: async (id) => { if (id === 'rl-h1') return standingHeader; throw errWith(10008, 'Unknown Message'); } },
  };
  await rsnLookup.refreshPanel(goneThread, state);
  assert.strictEqual(sends, 1, 'proven-gone standing message is reposted');
  assert.strictEqual(state.messageId, 'rl-m2', 'stored id updated');
});

test('rsn-lookup thread: a transient fetch skips the ensure without touching stored ids', async () => {
  const client = { channels: { fetch: async () => { throw errWith(500, 'Internal Server Error'); } } };
  const out = await rsnLookup.ensureLookupThread(client);
  assert.strictEqual(out, null, 'ensure skipped this pass');
});

// ---- event-calendar ---------------------------------------------------
process.env.GCAL_CALENDAR_ID = 'test-calendar';
process.env.GCAL_API_KEY = 'test-key';
const realFetch = global.fetch;
global.fetch = async () => ({ ok: true, json: async () => ({ items: [] }) });
const eventCalendar = require('../src/community/event-calendar');
const CAL_FILE = path.join(__dirname, '..', 'data', 'event-calendar.json');
const CAL_CHAN = config.eventCalendar.channelId;

test('event-calendar: a transient stored-message fetch leaves the agenda untouched', async () => {
  fs.writeFileSync(CAL_FILE, JSON.stringify({ [CAL_CHAN]: 'cal-m1' }));
  let sends = 0;
  const channel = {
    id: CAL_CHAN,
    send: async () => { sends++; return { id: 'cal-m2' }; },
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') return new Collection();
        throw errWith(500, 'Internal Server Error');
      },
    },
  };
  const client = {
    user: { id: 'bot-1' },
    guilds: { cache: new Collection([[GID, { id: GID }]]) },
    channels: { fetch: async () => channel },
  };
  await eventCalendar.syncCalendar(client, CAL_CHAN);
  assert.strictEqual(sends, 0, 'no duplicate calendar posted');
  assert.strictEqual(
    JSON.parse(fs.readFileSync(CAL_FILE, 'utf8'))[CAL_CHAN], 'cal-m1',
    'stored message id untouched',
  );
  global.fetch = realFetch;
});

// =====================================================================
(async () => {
  for (const fn of queue) await fn();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
