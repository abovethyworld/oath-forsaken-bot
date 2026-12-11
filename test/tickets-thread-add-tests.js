// Tests for the Contact-Staff ticket staff auto-add (src/tickets.js
// ensureStaffInTicketThread, Dec 11, 2026): a ticket thread is
// private, so the Lord of Chaos tag in the welcome post only notifies
// thread members. At creation every holder of the five staff roles
// (config.roles.staff) is added as a member, so the tag lands and all
// staff can see the ticket. Run with: node test/tickets-thread-add-tests.js
// Stubs only: in-memory store, fake thread/guild/interaction. No
// Discord, no data/ writes.
const assert = require('node:assert');

// In-memory ticket records in place of the real store's ticket rows.
const ticketRecords = new Map();
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  getTicket: (g, u) => ticketRecords.get(`${g}:${u}`) || null,
  setTicket: (g, u, id) => { ticketRecords.set(`${g}:${u}`, id); },
  removeTicket: (g, u) => { ticketRecords.delete(`${g}:${u}`); },
  setHealthClient: () => {},
};

// deleteThreadNotification would fetch real channel messages; stub it
// to a recorder. Everything else in utils stays real.
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = {
  ...realUtils,
  deleteThreadNotification: async () => { events.push('delnotify'); },
};

const tickets = require('../src/tickets');
const config = require('../src/config');
const STAFF = config.roles.staff; // [Lord of Chaos, Warmonger, Ritualist, Inquisitor, Chaos Machinist]
const PANEL_ID = config.tickets.panelChannelId;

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
const panelChannel = {
  id: PANEL_ID,
  threads: { create: async () => { events.push('create'); return thread; } },
};

// roleMembers: Map roleId -> Map(memberId -> {}) for the role member
// caches, or null for a role whose member cache is unusable (fallback
// path). allMembers: Map memberId -> fake member for guild.members.fetch.
function makeGuild({ roleMembers = new Map(), allMembers = new Map() } = {}) {
  return {
    id: 'g',
    channels: { cache: { get: (id) => (id === PANEL_ID ? panelChannel : undefined) } },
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
  return {
    guildId: 'g',
    guild,
    user: { id: userId, username, tag: `${username}#0001` },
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
  events = []; sentPayloads = []; replies = [];
  threadMemberIds = new Set();
  addFailsFor = new Set();
  memberFetchFails = false;
  memberFetchCalls = 0;
  ticketRecords.clear();
};
const adds = () => events.filter((e) => e.startsWith('add:')).map((e) => e.slice(4));
const staffAdds = () => adds().filter((id) => id !== 'creator1');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

test('creation: holders of all five staff roles are added; welcome posts after the adds with the LoC tag intact', async () => {
  reset();
  const roleMembers = new Map([
    [STAFF[0], new Map([['gavin1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map([['ritual1', {}]])],
    [STAFF[3], new Map([['louie1', {}], ['kyle1', {}]])],
    [STAFF[4], new Map([['nick1', {}]])],
  ]);
  const guild = makeGuild({ roleMembers });
  await tickets.handleTicketButton(makeInteraction(guild));
  assert.deepStrictEqual(adds(), ['creator1', 'gavin1', 'ritual1', 'louie1', 'kyle1', 'nick1']);
  assert.strictEqual(memberFetchCalls, 0, 'role caches were complete: no full member fetch');
  const welcomeIdx = events.indexOf('send:welcome');
  assert.ok(welcomeIdx > events.lastIndexOf('add:nick1'), 'welcome posts after every add');
  assert.strictEqual(sentPayloads.length, 1);
  assert.ok(sentPayloads[0].content.includes(`<@&${STAFF[0]}>`), 'welcome still tags Lord of Chaos');
  assert.deepStrictEqual(sentPayloads[0].allowedMentions, { users: ['creator1'], roles: [STAFF[0]] });
  assert.strictEqual(ticketRecords.get('g:creator1'), 'thread1', 'ticket recorded');
  assert.ok(replies.some((r) => r.type === 'editReply' && r.content.startsWith('Ticket created:')), 'creator told the ticket opened');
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
  assert.deepStrictEqual(adds(), ['creator1', 'louie1']);
  assert.ok(!threadMemberIds.has('rando1'));
});

test('dedup: a holder of two staff roles is added once; a staff creator is added once total', async () => {
  reset();
  const roleMembers = new Map([
    [STAFF[0], new Map([['gavin1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map()],
    [STAFF[3], new Map([['dual1', {}]])],
    [STAFF[4], new Map([['dual1', {}]])],
  ]);
  const guild = makeGuild({ roleMembers });
  // Creator is gavin1, the Lord of Chaos holder: the creator add covers him.
  await tickets.handleTicketButton(makeInteraction(guild, 'gavin1', 'gavin'));
  assert.deepStrictEqual(adds(), ['gavin1', 'dual1'], 'each person added exactly once');
});

test('a failed staff add never breaks ticket creation', async () => {
  reset();
  addFailsFor = new Set(['louie1']);
  const roleMembers = new Map([
    [STAFF[0], new Map([['gavin1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map()],
    [STAFF[3], new Map([['louie1', {}], ['kyle1', {}]])],
    [STAFF[4], new Map()],
  ]);
  const guild = makeGuild({ roleMembers });
  const orig = console.error; console.error = () => {};
  try {
    await tickets.handleTicketButton(makeInteraction(guild));
  } finally { console.error = orig; }
  assert.ok(!threadMemberIds.has('louie1'), 'failed add did not fake membership');
  assert.ok(threadMemberIds.has('gavin1') && threadMemberIds.has('kyle1'), 'other staff still added');
  assert.strictEqual(sentPayloads.length, 1, 'welcome still posted');
  assert.strictEqual(ticketRecords.get('g:creator1'), 'thread1', 'ticket still recorded');
  assert.ok(replies.some((r) => r.type === 'editReply' && r.content.startsWith('Ticket created:')), 'creator still told the ticket opened');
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
  roleMembers.set(STAFF[0], new Map([['gavin1', {}]]));
  const guild = makeGuild({ roleMembers });
  const orig = console.error; console.error = () => {};
  try {
    await tickets.handleTicketButton(makeInteraction(guild));
  } finally { console.error = orig; }
  assert.deepStrictEqual(adds(), ['creator1'], 'creator add only');
  assert.strictEqual(sentPayloads.length, 1, 'welcome still posted');
  assert.strictEqual(ticketRecords.get('g:creator1'), 'thread1');
});

test('ensure is a no-op and never throws on missing pieces', async () => {
  reset();
  const guild = makeGuild({});
  await tickets.ensureStaffInTicketThread(null, thread, 'creator1');
  await tickets.ensureStaffInTicketThread(guild, null, 'creator1');
  await tickets.ensureStaffInTicketThread(guild, { send: async () => {} }, 'creator1');
  assert.deepStrictEqual(adds(), []);
});

test('exclusion: both of Nick\'s accounts are skipped even as Chaos Machinist holders; a non-Nick Chaos Machinist holder is still added', async () => {
  reset();
  const NICK_A = '1222683261457797121'; // itsnickss
  const NICK_B = '102620354731585536'; // nikolai
  assert.ok(tickets.THREAD_ADD_EXCLUDED_USER_IDS.has(NICK_A), 'exclusion set carries itsnickss (shared config list)');
  assert.ok(tickets.THREAD_ADD_EXCLUDED_USER_IDS.has(NICK_B), 'exclusion set carries nikolai (shared config list)');
  const roleMembers = new Map([
    [STAFF[0], new Map([['gavin1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map()],
    [STAFF[3], new Map([['louie1', {}]])],
    // Chaos Machinist: both of Nick's accounts plus another holder.
    [STAFF[4], new Map([[NICK_A, {}], [NICK_B, {}], ['cmOther1', {}]])],
  ]);
  const guild = makeGuild({ roleMembers });
  await tickets.handleTicketButton(makeInteraction(guild));
  assert.deepStrictEqual(adds(), ['creator1', 'gavin1', 'louie1', 'cmOther1'], 'non-Nick holders added, Nick skipped');
  assert.ok(!threadMemberIds.has(NICK_A) && !threadMemberIds.has(NICK_B), 'neither Nick account is a thread member');
  assert.strictEqual(sentPayloads.length, 1, 'welcome still posted');
  assert.strictEqual(ticketRecords.get('g:creator1'), 'thread1', 'ticket still recorded');
});

(async () => {
  for (const t of queue) await t();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
