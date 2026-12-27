// Tests for the Contact Staff staff auto-add. Since merge session 2
// (Dec 20, 2026) a panel tap opens a conversation on the one engine
// (src/conversations/conversations.js), which holds the ONE thread-add copy
// (ensureStaffInThread; tickets.ensureStaffInTicketThread is a thin
// name for it). The thread is private, so the opening ping only
// notifies thread members: at creation every holder of the four
// staff roles (config.roles.staff) is added as a member first, then
// the opening ping names every staff role but the no-ping list
// (Ritualist, Dec 26, 2026), never the member. An open whose
// member is the test account names nobody instead (Dec 26, 2026
// ruling: staff are pinged for legit mod mails).
// Run with: node test/tickets-thread-add-tests.js
// Stubs only: in-memory ticket rows and conversation store, fake
// thread/guild/interaction, Bot Health recorded. No Discord, no
// data/ writes.
const assert = require('node:assert');
process.env.MODMAIL_THREAD_ADD_EXCLUDED_USER_IDS = '100000000000000003,100000000000000004'; // synthetic fixture exclusions (real ids live in env, Dec 23, 2026)

// In-memory ticket records in place of the real store's ticket rows.
const ticketRecords = new Map();
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
// The engine's store and transcript log live in memory here.
const memFiles = new Map();
const isConvFile = (f) => /conversations(-log)?\.json$/.test(String(f));
require.cache[storePath].exports = {
  ...realStore,
  getTicket: (g, u) => ticketRecords.get(`${g}:${u}`) || null,
  setTicket: (g, u, id) => { ticketRecords.set(`${g}:${u}`, id); },
  removeTicket: (g, u) => { ticketRecords.delete(`${g}:${u}`); },
  setHealthClient: () => {},
  getMembership: () => ({}),
  atomicWrite: (file, data) => (isConvFile(file) ? memFiles.set(file, JSON.parse(JSON.stringify(data))) : realStore.atomicWrite(file, data)),
  loadJsonSafe: (file, fallback, validate) => (isConvFile(file)
    ? (memFiles.has(file) ? JSON.parse(JSON.stringify(memFiles.get(file))) : fallback())
    : realStore.loadJsonSafe(file, fallback, validate)),
};
const alerts = [];
const healthPath = require.resolve('../src/bot-health');
const realHealth = require('../src/bot-health');
require.cache[healthPath].exports = { ...realHealth, alertHealth: async (c, key, text) => { alerts.push({ key, text }); return true; } };

// deleteThreadNotification would fetch real channel messages; stub it
// to a recorder. Everything else in utils stays real.
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = {
  ...realUtils,
  deleteThreadNotification: async () => { events.push('delnotify'); },
};

const tickets = require('../src/conversations/tickets');
const conversations = require('../src/conversations/conversations');
const config = require('../src/config');
// The engine's record for a thread (in-memory store above).
const convRecord = (threadId) => {
  const st = memFiles.get(conversations.STORE_FILE);
  return st && st.conversations ? st.conversations[threadId] || null : null;
};
const STAFF = config.roles.staff; // [Lord of Chaos, Warmonger, Ritualist, Inquisitor]
// The roles the opening ping may name: the staff list minus the
// no-ping list (Dec 26, 2026: Ritualist stays on the staff list
// but no ping names it).
const NO_PING = (config.roles.staffNoPing || []).map(String);
const PING_ROLES = STAFF.map(String).filter((r) => !NO_PING.includes(r));
const PANEL_ID = config.tickets.panelChannelId;
const PARENT_ID = config.modmail.parentChannelId;

// Ordered event log so tests can prove adds land BEFORE the welcome send.
let events = [];
let sentPayloads = [];
let replies = [];
let threadMemberIds = new Set();
let addFailsFor = new Set();
let memberFetchFails = false;
let memberFetchCalls = 0;

const thread = {
  id: 'thread1',
  archived: false,
  setArchived: async (v) => { thread.archived = v; },
  send: async (payload) => { events.push('send:welcome'); sentPayloads.push(payload); return { id: 'w1' }; },
  members: {
    fetch: async () => {
      if (memberFetchFails) throw new Error('Unknown Channel');
      return new Map([...threadMemberIds].map((id) => [id, { id }]));
    },
    add: async (id) => {
      events.push(`add:${id}`);
      if (addFailsFor.has(String(id))) throw new Error('Missing Permissions');
      threadMemberIds.add(String(id));
    },
  },
  toString: () => '<#thread1>',
};
let createOpts = [];
const panelChannel = {
  id: PANEL_ID,
  threads: { create: async (o) => { events.push('create'); createOpts.push(o); return thread; } },
};
// Since Dec 26, 2026 the engine opens its threads under the Modmail
// channel; the fake Modmail parent shares the panel channel's thread
// recorder so a create lands in the same event log either way.
const modmailChannel = { id: PARENT_ID, threads: panelChannel.threads };
// The opening ping is the thread's first post; the header follows.
// Since the card-style run the ping line stands as the first text
// inside the kind card (the new style forbids a content field
// beside its flag), so a ping is a payload whose first text — or
// plain content — starts with a mention.
function firstText(p) {
  if (!p || !p.components) return '';
  const j = JSON.parse(JSON.stringify(p.components.map((c) => (c.toJSON ? c.toJSON() : c))));
  let out = '';
  const walk = (o) => {
    if (out || !o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (o.type === 10) { out = o.content; return; }
    for (const v of Object.values(o)) walk(v);
  };
  walk(j);
  return out;
}
const pingText = (p) => (typeof p.content === 'string' ? p.content : firstText(p));
const pings = () => sentPayloads.filter((p) => pingText(p).startsWith('<@'));

// roleMembers: Map roleId -> Map(memberId -> {}) for the role member
// caches, or null for a role whose member cache is unusable (fallback
// path). allMembers: Map memberId -> fake member for guild.members.fetch.
function makeGuild({ roleMembers = new Map(), allMembers = new Map() } = {}) {
  return {
    id: 'g',
    channels: { cache: { get: (id) => (id === PANEL_ID ? panelChannel : id === PARENT_ID ? modmailChannel : undefined) } },
    roles: {
      cache: {
        get: (roleId) => {
          if (!roleMembers.has(roleId)) return undefined;
          const members = roleMembers.get(roleId);
          return members ? { members } : {};
        },
      },
    },
    members: {
      cache: new Map(),
      fetch: async () => { memberFetchCalls++; return allMembers; },
    },
  };
}

function makeInteraction(guild, userId = 'creator1', username = 'creator') {
  const user = { id: userId, username, tag: `${username}#0001`, displayAvatarURL: () => null, send: async () => {} };
  return {
    guildId: 'g',
    guild,
    user,
    client: {
      channels: { fetch: async (id) => { if (id === PANEL_ID) return panelChannel; if (id === PARENT_ID) return modmailChannel; if (id === 'thread1') return thread; throw Object.assign(new Error('Unknown Channel'), { code: 10003 }); } },
      users: { fetch: async () => user },
      guilds: { cache: { get: () => guild } },
    },
    customId: 'ticket:create:inquiry',
    reply: async (p) => { replies.push({ type: 'reply', ...p }); },
    deferReply: async () => { events.push('defer'); },
    editReply: async (p) => { replies.push({ type: 'editReply', ...(typeof p === 'string' ? { content: p } : p) }); },
  };
}

function fakeMember(id, roleIds) {
  return { id, roles: { cache: { has: (r) => roleIds.includes(r) } } };
}

const reset = () => {
  // Each test builds a fresh fake guild under the same id, so the
  // shared member cache (the engine's fallback reads through it
  // since Dec 25, 2026) starts empty too.
  require('../src/guild-cache').invalidateCache();
  events = []; sentPayloads = []; replies = [];
  threadMemberIds = new Set();
  addFailsFor = new Set();
  memberFetchFails = false;
  memberFetchCalls = 0;
  ticketRecords.clear();
  memFiles.clear();
  alerts.length = 0;
  createOpts = [];
  thread.archived = false;
};
const adds = () => events.filter((e) => e.startsWith('add:')).map((e) => e.slice(4));
const staffAdds = () => adds().filter((id) => id !== 'creator1');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

test('creation: holders of all four staff roles are added, the member never (Dec 20, 2026 ruling); the opening ping posts after the adds and names every staff role but the no-ping list, never the member', async () => {
  reset();
  const roleMembers = new Map([
    [STAFF[0], new Map([['owner1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map([['ritual1', {}]])],
    [STAFF[3], new Map([['louie1', {}], ['kyle1', {}]])],
  ]);
  const guild = makeGuild({ roleMembers });
  await tickets.handleTicketButton(makeInteraction(guild));
  assert.deepStrictEqual(adds(), ['owner1', 'ritual1', 'louie1', 'kyle1']);
  assert.ok(threadMemberIds.has('ritual1'), 'a no-ping role holder (Ritualist) is still added to the thread: only the ping changed');
  assert.ok(!threadMemberIds.has('creator1'), 'the member is never added to the thread');
  assert.strictEqual(memberFetchCalls, 0, 'role caches were complete: no full member fetch');
  const welcomeIdx = events.indexOf('send:welcome');
  assert.ok(welcomeIdx > events.lastIndexOf('add:kyle1'), 'the opening ping posts after every add');
  assert.strictEqual(sentPayloads.indexOf(pings()[0]), 0, 'the ping is the thread\'s first post');
  assert.strictEqual(pings().length, 1, 'one ping');
  for (const r of PING_ROLES) assert.ok(pingText(pings()[0]).includes(`<@&${r}>`), `the ping names staff role ${r}`);
  for (const r of NO_PING) assert.ok(!pingText(pings()[0]).includes(`<@&${r}>`), `the ping never names a no-ping role (${r})`);
  assert.deepStrictEqual(pings()[0].allowedMentions, { users: [], roles: PING_ROLES });
  assert.ok(!pingText(pings()[0]).includes('creator1'), 'the member is never named in the ping');
  assert.ok(!pingText(pings()[0]).includes(`<@&${config.tickets.applyPingRoleId}>`), 'Doorman is never pinged on a conversation');
  assert.strictEqual(convRecord('thread1').userId, 'creator1', 'conversation recorded, keyed by the thread');
  assert.strictEqual(ticketRecords.size, 0, 'nothing written to the old ticket store');
  assert.ok(replies.some((r) => r.type === 'editReply' && r.content === 'Ticket created. Staff will reply in your DMs with the bot.'), 'creator told the ticket opened');
});

test('non-staff guild members are never added', async () => {
  reset();
  const roleMembers = new Map(STAFF.map((r) => [r, new Map()]));
  roleMembers.set(STAFF[3], new Map([['louie1', {}]]));
  const allMembers = new Map([
    ['louie1', fakeMember('louie1', [STAFF[3]])],
    ['rando1', fakeMember('rando1', [])],
  ]);
  const guild = makeGuild({ roleMembers, allMembers });
  await tickets.handleTicketButton(makeInteraction(guild));
  assert.deepStrictEqual(adds(), ['louie1']);
  assert.ok(!threadMemberIds.has('rando1'));
});

test('dedup: a holder of two staff roles is added once; a staff holder who is the member of their own conversation is added like any staff (Dec 27, 2026)', async () => {
  reset();
  const roleMembers = new Map([
    [STAFF[0], new Map([['owner1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map([['dual1', {}]])],
    [STAFF[3], new Map([['dual1', {}]])],
  ]);
  const guild = makeGuild({ roleMembers });
  // Creator is owner1, a staff role holder: as the member of this
  // conversation he is added like any staff (Dec 27, 2026). Before
  // this, the member skip caught staff holders too, and a staff
  // member's conversation with themselves was useless.
  await tickets.handleTicketButton(makeInteraction(guild, 'owner1', 'owneruser'));
  assert.deepStrictEqual(adds(), ['owner1', 'dual1'], 'each person added exactly once, the staff member included in their own thread');
});

test('a failed staff add never breaks ticket creation', async () => {
  reset();
  addFailsFor = new Set(['louie1']);
  const roleMembers = new Map([
    [STAFF[0], new Map([['owner1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map()],
    [STAFF[3], new Map([['louie1', {}], ['kyle1', {}]])],
  ]);
  const guild = makeGuild({ roleMembers });
  const orig = console.error; console.error = () => {};
  try {
    await tickets.handleTicketButton(makeInteraction(guild));
  } finally { console.error = orig; }
  assert.ok(!threadMemberIds.has('louie1'), 'failed add did not fake membership');
  assert.ok(threadMemberIds.has('owner1') && threadMemberIds.has('kyle1'), 'other staff still added');
  assert.strictEqual(pings().length, 1, 'opening ping still posted');
  assert.strictEqual(convRecord('thread1').userId, 'creator1', 'conversation still recorded');
  assert.ok(replies.some((r) => r.type === 'editReply' && r.content === 'Ticket created. Staff will reply in your DMs with the bot.'), 'creator still told the ticket opened');
});

test('fallback: no usable role member caches -> holders found via member fetch filtered by staff roles', async () => {
  reset();
  const roleMembers = new Map(STAFF.map((r) => [r, null])); // roles exist, no member cache
  const allMembers = new Map([
    ['staffA', fakeMember('staffA', [STAFF[3]])],
    ['staffB', fakeMember('staffB', [STAFF[0], STAFF[2]])],
    ['plain1', fakeMember('plain1', [])],
  ]);
  const guild = makeGuild({ roleMembers, allMembers });
  await tickets.handleTicketButton(makeInteraction(guild));
  assert.ok(memberFetchCalls >= 1, 'member fetch used');
  assert.deepStrictEqual(staffAdds().sort(), ['staffA', 'staffB'], 'staffB added once despite two roles');
  assert.ok(!threadMemberIds.has('plain1'));
});

test('thread member fetch failure: no staff adds attempted, ticket still opens', async () => {
  reset();
  memberFetchFails = true;
  const roleMembers = new Map(STAFF.map((r) => [r, new Map()]));
  roleMembers.set(STAFF[0], new Map([['owner1', {}]]));
  const guild = makeGuild({ roleMembers });
  const orig = console.error; console.error = () => {};
  try {
    await tickets.handleTicketButton(makeInteraction(guild));
  } finally { console.error = orig; }
  assert.deepStrictEqual(adds(), [], 'no adds at all (the member is never added)');
  assert.strictEqual(pings().length, 1, 'opening ping still posted');
  assert.strictEqual(convRecord('thread1').userId, 'creator1');
});

test('ensure is a no-op and never throws on missing pieces', async () => {
  reset();
  const guild = makeGuild({});
  await tickets.ensureStaffInTicketThread(null, thread, 'creator1');
  await tickets.ensureStaffInTicketThread(guild, null, 'creator1');
  await tickets.ensureStaffInTicketThread(guild, { send: async () => {} }, 'creator1');
  assert.deepStrictEqual(adds(), []);
});

test('exclusion: both excluded accounts are skipped even as Ritualist holders; a non-excluded Ritualist holder is still added', async () => {
  reset();
  const EXCL_A = '100000000000000003';
  const EXCL_B = '100000000000000004';
  assert.ok(tickets.THREAD_ADD_EXCLUDED_USER_IDS.has(EXCL_A), 'exclusion set carries excluded account A (shared env list)');
  assert.ok(tickets.THREAD_ADD_EXCLUDED_USER_IDS.has(EXCL_B), 'exclusion set carries excluded account B (shared env list)');
  const roleMembers = new Map([
    [STAFF[0], new Map([['owner1', {}]])],
    [STAFF[1], new Map()],
    // Ritualist: both excluded accounts plus another holder.
    [STAFF[2], new Map([[EXCL_A, {}], [EXCL_B, {}], ['ritOther1', {}]])],
    [STAFF[3], new Map([['louie1', {}]])],
  ]);
  const guild = makeGuild({ roleMembers });
  await tickets.handleTicketButton(makeInteraction(guild));
  assert.deepStrictEqual(adds(), ['owner1', 'ritOther1', 'louie1'], 'non-excluded holders added, excluded accounts skipped, the member never');
  assert.ok(!threadMemberIds.has(EXCL_A) && !threadMemberIds.has(EXCL_B), 'neither excluded account is a thread member');
  assert.strictEqual(pings().length, 1, 'opening ping still posted');
  assert.strictEqual(convRecord('thread1').userId, 'creator1', 'conversation still recorded');
});

test('one copy: tickets and modmail both use the engine\'s thread-add and its exclusion list', async () => {
  reset();
  const modmail = require('../src/conversations/modmail');
  assert.strictEqual(tickets.THREAD_ADD_EXCLUDED_USER_IDS, conversations.THREAD_ADD_EXCLUDED_USER_IDS, 'tickets: the same Set object');
  assert.strictEqual(modmail.THREAD_ADD_EXCLUDED_USER_IDS, conversations.THREAD_ADD_EXCLUDED_USER_IDS, 'modmail: the same Set object');
  const roleMembers = new Map([[STAFF[0], new Map([['owner1', {}]])]]);
  const guild = makeGuild({ roleMembers });
  await tickets.ensureStaffInTicketThread(guild, thread, 'creator1');
  await modmail.ensureStaffInModmailThread(guild, thread);
  assert.deepStrictEqual(adds(), ['owner1'], 'both names add through the one copy (second call sees owner1 already in)');
});

test('the panel thread: private, not invitable, auto-archives after 7 days, under Modmail', async () => {
  reset();
  await tickets.handleTicketButton(makeInteraction(makeGuild({})));
  assert.strictEqual(createOpts.length, 1);
  const o = createOpts[0];
  assert.strictEqual(o.type, require('discord.js').ChannelType.PrivateThread);
  assert.strictEqual(o.invitable, false);
  assert.strictEqual(o.autoArchiveDuration, 10080);
  assert.match(o.name, /^Inquiry - creator-tor1$/);
});

(async () => {
  for (const t of queue) await t();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
