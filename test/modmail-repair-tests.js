// Modmail repair pass (Dec 19, 2026): the tests the session 3
// verification found missing (~/work/modmail-session-3-report.md),
// plus tests for the two code fixes in the same pass (the header's
// "Log unavailable" surviving the quarantine rename, and the
// mirror-failed note on the staff start card).
//
// Every test here asserts BEHAVIOUR (what reached the member, the
// thread, Bot Health, the state file) - no source-text pins. The
// "!" test drives the real src/index.js MessageCreate listeners,
// loaded against a fake gateway client (no login, no network).
//
// withFile below runs its body directly (it is NOT a wrapper that
// returns a function) - the session 2 file's version returned an
// async function, and 16 call sites awaited it without calling it,
// so their bodies never ran. Stubs only; state writes land in the
// sandbox data/ under tools/run-suites.sh. Run with:
// node test/modmail-repair-tests.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
process.env.MODMAIL_OWNER_USER_ID = '100000000000000001'; // synthetic fixture owner (real id lives in env, Dec 23, 2026)

// ─── Stubs, installed before anything requires the modules ───────
// Bot Health: every alert is recorded (no throttle, no channel).
const alerts = [];
const healthPath = require.resolve('../src/bot-health');
const realHealth = require('../src/bot-health');
require.cache[healthPath].exports = {
  ...realHealth,
  alertHealth: async (client, key, text) => { alerts.push({ key, text: String(text) }); return true; },
};
// Thread-notification cleanup touches a real parent channel; no-op.
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, deleteThreadNotification: async () => {} };
// atomicWrite with an injectable one-shot failure for the modmail
// state file (the class 4 saveState-throw half).
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
let failNextStateWrite = false;
require.cache[storePath].exports = {
  ...realStore,
  atomicWrite: (file, data) => {
    if (failNextStateWrite && path.basename(file) === 'modmail.json') {
      failNextStateWrite = false;
      throw new Error('ENOSPC: no space left on device (injected)');
    }
    return realStore.atomicWrite(file, data);
  },
};
// The card commands the router dispatches to: recorded, not run.
const kcCalls = [];
const showoffPath = require.resolve('../src/cards/showoff');
const realShowoff = require('../src/cards/showoff');
require.cache[showoffPath].exports = { ...realShowoff, handleKcCommand: async (message, args) => { kcCalls.push({ content: message.content, args }); } };
// A fake gateway client for src/index.js: records listeners, never logs in.
const djsPath = require.resolve('discord.js');
const djs = require('discord.js');
let gateway = null;
class FakeGatewayClient extends EventEmitter {
  constructor() { super(); this.user = null; gateway = this; }
  login() { return Promise.resolve('fake'); }
}
require.cache[djsPath].exports = { ...djs, Client: FakeGatewayClient };
const { ChannelType, Collection, Events } = djs;

const modmail = require('../src/conversations/modmail');
const config = require('../src/config');
const { TEXT } = modmail;

const DATA = path.join(__dirname, '..', 'data');
const STATE_FILE = path.join(DATA, 'modmail.json');
const LOG_FILE = path.join(DATA, 'modmail-log.json');
const PARENT_ID = config.modmail.parentChannelId;
const CONTACT_ID = config.tickets.panelChannelId;
const CONV_FILE = path.join(DATA, 'conversations.json');
const CONV_LOG_FILE = path.join(DATA, 'conversations-log.json');
const LOG_CHANNEL_ID = config.modmail.logChannelId;
const NOTES_CHANNEL_ID = config.channels && config.channels.modLog;
const GUILD_ID = config.guildId;
const STAFF_ROLE = config.roles.staff[0];

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  alerts.length = 0;
  failNextStateWrite = false;
  try { await f(); passed++; console.log(`ok - ${n}`); }
  catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); }
});

// Save a data file, run the body against the given content, restore.
// Runs the body itself - nothing to forget to call.
async function withFile(file, content, fn) {
  const had = fs.existsSync(file);
  const old = had ? fs.readFileSync(file, 'utf8') : null;
  try {
    if (content === null) { if (had) fs.unlinkSync(file); }
    else fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    await fn();
  } finally {
    if (had) fs.writeFileSync(file, old);
    else if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}
const freshState = () => ({ panelMessageId: null, conversations: {} });
const readState = () => JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
function logLinesFor(userId) {
  if (!fs.existsSync(LOG_FILE)) return [];
  return JSON.parse(fs.readFileSync(LOG_FILE, 'utf8'))[userId] || [];
}
function removeQuarantinedLogs() {
  for (const f of fs.readdirSync(DATA)) {
    if (f.startsWith('modmail-log.json.corrupt-')) fs.unlinkSync(path.join(DATA, f));
  }
}

function makeUser(id, username) {
  const u = {
    id, username, bot: false, displayAvatarURL: () => null, sent: [],
    send: async (p) => { u.sent.push(p); return { id: 'dm' }; },
  };
  return u;
}

// Each create makes a NEW thread object, so a retry or a second open
// is visible as a second thread rather than a reused one.
function makeWorld({ targets = [], threadKnobs = {} } = {}) {
  const directory = new Map(targets.map((u) => [u.id, u]));
  const threads = new Map();
  const knobs = { createThrows: false, ...threadKnobs };
  const makeThread = (id) => {
    const t = {
      id, archived: false, sent: [], parentId: PARENT_ID,
      send: async (p) => {
        if (knobs.sendThrows && knobs.sendThrows(p)) throw new Error('send failed (injected)');
        t.sent.push(p); return { id: `${id}-m${t.sent.length}` };
      },
      members: { fetch: async () => new Map(), add: async () => {} },
      setArchived: async (v) => { if (knobs.archiveThrows) throw new Error('Missing Permissions'); t.archived = v; },
      isThread: () => true,
    };
    threads.set(id, t);
    return t;
  };
  const makeParent = (id) => {
    const p = {
      id, created: [], sent: [],
      threads: {
        create: async (opts) => {
          p.created.push(opts);
          if (knobs.createThrows) throw new Error('Missing Permissions');
          return makeThread(`thread${threads.size + 1}`);
        },
      },
      send: async (payload) => { p.sent.push(payload); return { id: 'panel' }; },
      messages: { fetch: async () => { throw Object.assign(new Error('Unknown Message'), { code: 10008 }); } },
    };
    return p;
  };
  const parent = makeParent(PARENT_ID);
  const notes = makeParent(NOTES_CHANNEL_ID);
  // Merge session 2 opened new conversations under Contact Staff;
  // since Dec 26, 2026 they open under the Modmail channel.
  const contact = makeParent(CONTACT_ID);
  const logSends = [];
  const logChannel = { id: LOG_CHANNEL_ID, send: async (p) => { logSends.push(p); return { id: 'logmsg' }; } };
  const guild = {
    id: GUILD_ID, name: 'Oath Forsaken', iconURL: () => null,
    roles: { cache: { get: () => ({ members: new Map() }) } },
    members: {
      cache: new Collection(),
      fetch: async (id) => {
        const user = directory.get(String(id));
        if (!user) throw new Error('Unknown Member');
        return { id: user.id, user, joinedTimestamp: 1700000000000, roles: { cache: new Map() } };
      },
    },
  };
  const client = {
    channels: {
      fetch: async (id) => {
        if (id === PARENT_ID) return parent;
        if (id === CONTACT_ID) return contact;
        if (id === NOTES_CHANNEL_ID) return notes;
        if (id === LOG_CHANNEL_ID) return logChannel;
        if (threads.has(id)) return threads.get(id);
        throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
      },
    },
    guilds: { cache: { get: (id) => (id === GUILD_ID ? guild : undefined) } },
    users: { fetch: async (id) => { const u = directory.get(String(id)); if (!u) throw new Error('Unknown User'); return u; } },
  };
  return { client, guild, parent, contact, notes, threads, knobs, logSends };
}

function dmMessage(user, client, extra = {}) {
  return {
    author: user, channel: { type: ChannelType.DM, isThread: () => false },
    attachments: new Map(), content: '', client, guild: null, member: null, ...extra,
  };
}

function staffMember() {
  return {
    id: '100000000000000001',
    user: { id: '100000000000000001', username: 'staffer' },
    roles: { cache: new Collection([[STAFF_ROLE, { id: STAFF_ROLE }]]) },
    permissions: { has: () => false },
  };
}

function startModal(world, userId, firstMessage) {
  const calls = { reply: [], deferReply: [], editReply: [] };
  return {
    calls,
    customId: `modmail:start:${userId}`,
    user: { id: '100000000000000001', username: 'staffer', displayAvatarURL: () => null },
    member: staffMember(),
    guild: world.guild,
    client: world.client,
    fields: { getTextInputValue: () => firstMessage },
    reply: async (p) => { calls.reply.push(p); },
    deferReply: async (p) => { calls.deferReply.push(p); },
    editReply: async (p) => { calls.editReply.push(p); },
  };
}

// Surface 12: payloads are Components V2 containers; partsOf lists
// every text part in order (a relay's parts are [author, body, foot]).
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
const embedsIn = (sent) => sent.filter((p) => p.components);
const isHeader = (p) => partsOf(p).includes(`## ${TEXT.headerTitle}`);
const isPing = (p) => typeof p.content === 'string' && p.content.includes('New modmail from');
const relayDescs = (thread) => embedsIn(thread.sent).filter((p) => !isHeader(p) && partsOf(p).length > 1 && partsOf(p)[0].startsWith('**')).map((p) => partsOf(p)[1]);
const alertKeys = () => alerts.map((a) => a.key);
// Merge session 2 (Dec 20, 2026): alert keys carry the member id
// (<kind>:<userId>), so a second member's failure inside the hour
// still alerts. keyHas matches the kind with or without the id.
const keyHas = (k) => alertKeys().some((x) => x === k || x.startsWith(`${k}:`));
const keyIs = (x, k) => x.key === k || x.key.startsWith(`${k}:`);

// ─── (a) class 4, saveState half ─────────────────────────────────
test('(a) a saveState throw during open: member is told, staff alerted, orphan archived, the next DM reaches staff', async () => {
  const member = makeUser('300000000000000201', 'repair-a');
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [member] });
      failNextStateWrite = true;
      await modmail.handleModmailMessage(dmMessage(member, world.client, { content: 'first try' }));
      assert.strictEqual(failNextStateWrite, false, 'the injected saveState failure actually fired');
      assert.ok(member.sent.some((p) => p.content === TEXT.openFailedDmBody), 'the member got the failure notice');
      assert.ok(keyHas('modmail-open-failed'), 'Bot Health was alerted');
      const orphan = world.threads.get('thread1');
      assert.ok(orphan, 'the thread was created before the save failed');
      assert.strictEqual(orphan.archived, true, 'the unrecorded orphan thread was archived');
      assert.deepStrictEqual(relayDescs(orphan), [], 'nothing was relayed into the orphan');
      assert.strictEqual(readState().conversations[member.id], undefined, 'no record points at the orphan');
      // The member tries again and gets through.
      await modmail.handleModmailMessage(dmMessage(member, world.client, { content: 'second try' }));
      const rec = readState().conversations[member.id];
      assert.ok(rec && rec.threadId === 'thread2', 'the retry opened and recorded a fresh thread');
      assert.deepStrictEqual(relayDescs(world.threads.get('thread2')), ['second try'], 'the retry reached staff');
    });
  });
});

// ─── (b) class 5, member-side poll ───────────────────────────────
test('(b) a member-side poll DM relays into the thread as a poll line', async () => {
  const member = makeUser('300000000000000202', 'repair-b');
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [member] });
      await modmail.handleModmailMessage(dmMessage(member, world.client, { poll: { question: { text: 'Raid at 8?' } } }));
      assert.deepStrictEqual(relayDescs(world.threads.get('thread1')), ['[Poll: Raid at 8?]'], 'the poll reached the thread');
      assert.ok(!member.sent.some((p) => p.content === TEXT.openFailedDmBody), 'no failure notice for a relayed poll');
      assert.ok(logLinesFor(member.id).some((l) => l.from === 'user' && l.text === '[Poll: Raid at 8?]'), 'the transcript holds the poll line');
    });
  });
});

// ─── (c) class 6, "!" DMs through the real index.js listeners ────
// index.js refuses to load without these; the fake client never uses them.
process.env.DISCORD_TOKEN = process.env.DISCORD_TOKEN || 'test-token-not-used';
process.env.CLIENT_ID = process.env.CLIENT_ID || 'test-client-not-used';
require('../src/index');
async function deliver(message) {
  // Every MessageCreate listener index.js registered, in order -
  // the same set the gateway would fire for this DM.
  for (const listener of gateway.listeners(Events.MessageCreate)) await listener(message);
}

test('(c) "!" DMs through the real router: a command opens and relays nothing; an unknown "!" reaches staff once', async () => {
  assert.ok(gateway && gateway.listeners(Events.MessageCreate).length >= 2, 'index.js registered its MessageCreate listeners');
  const member = makeUser('300000000000000203', 'repair-c');
  // Merge session 2: the router hands a member with no old modmail
  // record to the conversation engine, so the unknown "!" opens an
  // engine thread under the Modmail channel (store + log sandboxed too).
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => { await withFile(CONV_FILE, null, async () => { await withFile(CONV_LOG_FILE, null, async () => {
      const world = makeWorld({ targets: [member] });
      kcCalls.length = 0;
      for (const content of ['!kc zulrah', '/!kc vorkath', '  !zulrah']) {
        await deliver(dmMessage(member, world.client, { content }));
      }
      assert.strictEqual(kcCalls.length, 3, 'the router answered all three as card commands');
      assert.strictEqual(world.parent.created.length + world.contact.created.length, 0, 'no command DM opened a thread');
      assert.strictEqual(member.sent.length, 0, 'nothing was sent to the member by modmail');
      assert.deepStrictEqual(readState().conversations, {}, 'no conversation recorded');
      assert.deepStrictEqual(logLinesFor(member.id), [], 'nothing in the transcript');
      assert.deepStrictEqual(alerts, [], 'no alerts');
      // Control: a "!" that is not a command reaches staff - exactly once.
      await deliver(dmMessage(member, world.client, { content: '!help i need a staff member' }));
      assert.strictEqual(kcCalls.length, 3, 'no card command for an unknown !');
      assert.strictEqual(world.parent.created.length, 1, 'the unknown ! opened one thread (engine, under Modmail)');
      assert.strictEqual(world.contact.created.length, 0, 'nothing opened under Contact Staff');
      assert.deepStrictEqual(relayDescs(world.threads.get('thread1')), ['!help i need a staff member'], 'relayed into the thread exactly once');
      // A guild "!" unknown outside modmail stays ignored.
      const guildMsg = { ...dmMessage(member, world.client, { content: '!nonsense' }), channel: { type: ChannelType.GuildText, id: 'general', isThread: () => false }, guild: world.guild };
      await deliver(guildMsg);
      assert.strictEqual(world.contact.created.length + world.parent.created.length, 1, 'a guild ! opened nothing');
    }); }); });
  });
});

// ─── (d) Bot-Health alerts, one per path ─────────────────────────
test('(d1) a member message that cannot be posted into the open thread alerts Bot Health', async () => {
  const member = makeUser('300000000000000204', 'repair-d1');
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [member], threadKnobs: { sendThrows: (p) => !!p.components && !isHeader(p) } });
      await modmail.handleModmailMessage(dmMessage(member, world.client, { content: 'will not post' }));
      assert.ok(world.threads.get('thread1'), 'the open itself succeeded');
      const a = alerts.find((x) => keyIs(x, 'modmail-relay-failed'));
      assert.ok(a, 'the relay-failed alert posted');
      assert.ok(a.text.includes(member.id), 'the alert names the member');
      assert.ok(!keyHas('modmail-open-failed'), 'it is not reported as an open failure');
    });
  });
});

test('(d2) a failed opening ping alerts Bot Health', async () => {
  const member = makeUser('300000000000000205', 'repair-d2');
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [member], threadKnobs: { sendThrows: isPing } });
      await modmail.handleModmailMessage(dmMessage(member, world.client, { content: 'ping alert check' }));
      const a = alerts.find((x) => keyIs(x, 'modmail-ping-failed'));
      assert.ok(a, 'the ping-failed alert posted');
      assert.ok(a.text.includes(member.id), 'the alert names the member');
      assert.deepStrictEqual(relayDescs(world.threads.get('thread1')), ['ping alert check'], 'the message still relayed');
    });
  });
});

test('(d3) a staff-started open that fails alerts Bot Health and says the first message went out', async () => {
  const target = makeUser('300000000000000206', 'repair-d3');
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [target], threadKnobs: { createThrows: true } });
      await modmail.handleModmailModal(startModal(world, target.id, 'hello from staff'));
      const a = alerts.find((x) => keyIs(x, 'modmail-open-failed'));
      assert.ok(a, 'the staff-path open-failed alert posted');
      assert.ok(a.text.includes(target.id), 'the alert names the member');
      assert.ok(a.text.includes('WAS delivered'), 'the alert says the first message reached the member');
    });
  });
});

test('(d4) a close whose archive fails alerts Bot Health', async () => {
  const member = makeUser('300000000000000207', 'repair-d4');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: { [member.id]: { threadId: 'thread1', openedAt: Date.now(), openedBy: 'user' } } }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [member], threadKnobs: { archiveThrows: true } });
      const thread = await world.parent.threads.create({}); // thread1, the recorded one
      const calls = { reply: [], deferReply: [], editReply: [], followUp: [] };
      const interaction = {
        customId: `modmail:close:${member.id}`,
        user: { id: '100000000000000001', username: 'staffer' },
        member: staffMember(), client: world.client, channel: thread,
        reply: async (p) => { calls.reply.push(p); },
        deferReply: async (p) => { calls.deferReply.push(p); },
        editReply: async (p) => { calls.editReply.push(p); },
        followUp: async (p) => { calls.followUp.push(p); },
      };
      await modmail.handleModmailButton(interaction);
      assert.strictEqual(readState().conversations[member.id], undefined, 'the conversation closed');
      const a = alerts.find((x) => keyIs(x, 'modmail-close-archive-failed'));
      assert.ok(a, 'the archive-failed alert posted');
      assert.ok(a.text.includes(member.id), 'the alert names the member');
    });
  });
});

// ─── (e) class 10, no duplicate on a staff retry ─────────────────
test('(e) a staff retry after a failed first open makes one conversation and never re-sends the message', async () => {
  const target = makeUser('300000000000000208', 'repair-e');
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [target], threadKnobs: { createThrows: true } });
      const first = startModal(world, target.id, 'the one message');
      await modmail.handleModmailModal(first);
      assert.strictEqual(target.sent.length, 1, 'the first message reached the member once');
      assert.ok(partsOf(first.calls.editReply[0]).join('\n').includes('Your message was sent'), 'the card says it was sent');
      // The staffer picks them again (the card's instruction), with no
      // first message this time; the thread now opens.
      world.knobs.createThrows = false;
      const retry = startModal(world, target.id, '');
      await modmail.handleModmailModal(retry);
      // And presses Start once more for good measure.
      await modmail.handleModmailModal(startModal(world, target.id, ''));
      assert.strictEqual(target.sent.length, 1, 'the member still has exactly one message');
      const okCreates = world.threads.size;
      assert.strictEqual(okCreates, 1, 'exactly one thread exists');
      const convs = Object.entries(readState().conversations).filter(([id]) => id === target.id);
      assert.strictEqual(convs.length, 1, 'one conversation record');
      assert.strictEqual(convs[0][1].threadId, 'thread1', 'the record points at the one thread');
      assert.ok(partsOf(retry.calls.editReply[0]).join('\n').includes('Modmail started'), 'the retry card confirms the start');
      assert.strictEqual(logLinesFor(target.id).filter((l) => l.from === 'staff').length, 1, 'the transcript holds the message once');
    });
  });
});

// ─── (f) class 18, parent key unset fails safe ───────────────────
test('(f) with the modmail parent key unset, an open creates nothing under Mod-And-Notes and alerts', async () => {
  const member = makeUser('300000000000000209', 'repair-f');
  const saved = config.modmail.parentChannelId;
  try {
    delete config.modmail.parentChannelId;
    await withFile(STATE_FILE, freshState(), async () => {
      await withFile(LOG_FILE, {}, async () => {
        const world = makeWorld({ targets: [member] });
        await modmail.handleModmailMessage(dmMessage(member, world.client, { content: 'is anyone there' }));
        assert.strictEqual(world.notes.created.length, 0, 'no thread under the notes channel');
        assert.strictEqual(world.parent.created.length, 0, 'no thread anywhere');
        assert.ok(member.sent.some((p) => p.content === TEXT.openFailedDmBody), 'the member got the failure notice');
        assert.ok(keyHas('modmail-open-failed'), 'the open failure alerted Bot Health');
        alerts.length = 0;
        const posted = await modmail.ensureModmailPanel(world.client);
        assert.strictEqual(posted, false, 'the panel does not post');
        assert.strictEqual(world.notes.sent.length, 0, 'nothing posted in the notes channel');
        assert.ok(keyHas('modmail-parent-missing'), 'the missing key is named in Bot Health');
      });
    });
  } finally {
    config.modmail.parentChannelId = saved;
  }
});

// ─── Code fix: "Log unavailable" survives the quarantine rename ──
test('(header) after a log quarantine, the second and later headers still say Log unavailable', async () => {
  const a = makeUser('300000000000000210', 'repair-h1');
  const b = makeUser('300000000000000211', 'repair-h2');
  const c = makeUser('300000000000000212', 'repair-h3');
  try {
    await withFile(STATE_FILE, freshState(), async () => {
      await withFile(LOG_FILE, '{corrupt json', async () => {
        const world = makeWorld({ targets: [a, b, c] });
        const pastFor = (threadId) => partsOf(world.threads.get(threadId).sent.find(isHeader)).find((x) => x.startsWith('**Past modmails**')).split('\n')[1];
        await modmail.handleModmailMessage(dmMessage(a, world.client, { content: 'one' }));
        assert.ok(fs.readdirSync(DATA).some((f) => f.startsWith('modmail-log.json.corrupt-')), 'the corrupt log was quarantined (renamed aside)');
        assert.ok(fs.existsSync(LOG_FILE), 'a fresh log exists after the quarantine');
        await modmail.handleModmailMessage(dmMessage(b, world.client, { content: 'two' }));
        await modmail.handleModmailMessage(dmMessage(c, world.client, { content: 'three' }));
        assert.strictEqual(pastFor('thread1'), 'Log unavailable', 'first header');
        assert.strictEqual(pastFor('thread2'), 'Log unavailable', 'second header, after the rename');
        assert.strictEqual(pastFor('thread3'), 'Log unavailable', 'third header');
        assert.strictEqual(modmail.logAvailable(), false, 'the fresh post-quarantine log reads as unavailable');
        assert.deepStrictEqual(relayDescs(world.threads.get('thread3')), ['three'], 'relays still work on the fresh log');
        assert.ok(logLinesFor(c.id).some((l) => l.from === 'user' && l.text === 'three'), 'the fresh log still records lines');
      });
    });
  } finally {
    removeQuarantinedLogs();
  }
});

test('(header) a healthy log shows history normally, and no log at all reads None', async () => {
  const m = makeUser('300000000000000213', 'repair-h4');
  const n = makeUser('300000000000000214', 'repair-h5');
  const log = { [m.id]: [
    { at: 1700000000000, from: 'system', text: 'Conversation opened (by user).' },
    { at: 1700000001000, from: 'system', text: 'Conversation closed by staff.' },
    { at: 1700000002000, from: 'system', text: 'Conversation opened (by user).' },
    { at: 1700000003000, from: 'system', text: 'Conversation closed by staff.' },
  ] };
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, log, async () => {
      assert.strictEqual(modmail.logAvailable(), true, 'a healthy log reads as available');
      const world = makeWorld({ targets: [m] });
      await modmail.handleModmailMessage(dmMessage(m, world.client, { content: 'healthy' }));
      const header = world.threads.get('thread1').sent.find(isHeader);
      assert.strictEqual(partsOf(header).find((x) => x.startsWith('**Past modmails**')).split('\n')[1], '2');
      assert.strictEqual(modmail.logAvailable(), true, 'still available after a normal write');
    });
    await withFile(LOG_FILE, null, async () => {
      const world = makeWorld({ targets: [n] });
      await modmail.handleModmailMessage(dmMessage(n, world.client, { content: 'no log yet' }));
      const header = world.threads.get('thread1').sent.find(isHeader);
      assert.strictEqual(partsOf(header).find((x) => x.startsWith('**Past modmails**')).split('\n')[1], 'None');
    });
  });
});

// ─── Code fix: the started card notes a failed mirror ────────────
let cardUserSeq = 220;
async function startWith(threadKnobs, firstMessage, username) {
  cardUserSeq += 1;
  const target = makeUser(`300000000000000${cardUserSeq}`, username);
  let card = null;
  let world = null;
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      world = makeWorld({ targets: [target], threadKnobs });
      const modal = startModal(world, target.id, firstMessage);
      await modmail.handleModmailModal(modal);
      card = partsOf(modal.calls.editReply[0])[1];
    });
  });
  return { card, world, target };
}

test('(card) mirror fails, plain line posts: the card says the message is there as a plain line', async () => {
  const { card, world } = await startWith({ sendThrows: (p) => !!p.components && !isHeader(p) }, 'opening words', 'repair-c1');
  assert.ok(card.startsWith('Modmail started with **repair-c1**: <#thread1>'), 'the start line is unchanged');
  assert.ok(card.includes('its card could not be posted in the thread. It is there as a plain line instead.'), 'the mirror-failed note is on the card');
  assert.ok(world.threads.get('thread1').sent.some((p) => typeof p.content === 'string' && p.content.includes('opening words')), 'the plain line is in the thread');
});

test('(card) mirror and plain line both fail: the card says it is not in the thread', async () => {
  const { card } = await startWith({ sendThrows: (p) => !isHeader(p) && (!!p.components || String(p.content || '').includes('opening words')) }, 'opening words', 'repair-c2');
  assert.ok(card.includes('it could not be posted in the thread. It is not in the thread.'), 'the missing note is on the card');
});

test('(card) mirror works: the card is exactly the plain start line', async () => {
  const { card, world } = await startWith({}, 'opening words', 'repair-c3');
  assert.strictEqual(card, 'Modmail started with **repair-c3**: <#thread1>', 'no note when the mirror worked');
  assert.deepStrictEqual(relayDescs(world.threads.get('thread1')), ['opening words'], 'the mirror embed is in the thread');
  const none = await startWith({}, '', 'repair-c4');
  assert.strictEqual(none.card, 'Modmail started with **repair-c4**: <#thread1>', 'no note with no first message');
});

(async () => {
  for (const t of queue) await t();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
