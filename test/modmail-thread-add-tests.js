// Tests for the modmail staff notification fix (src/conversations/modmail.js
// ensureStaffInModmailThread + the Doorman opening ping, Dec 11,
// 2026): at thread creation every holder of the five staff roles
// (config.roles.staff) is added as a thread member, and the opening
// ping on a user cold-DM pings the Doorman role
// (config.tickets.applyPingRoleId) alongside the owner, so staff are
// actually notified. Run with: node test/modmail-thread-add-tests.js
// Stubs only: fake client/guild/thread/user. State writes land in
// the sandbox data/ when run under tools/run-suites.sh. No Discord.
const assert = require('node:assert');
process.env.MODMAIL_OWNER_USER_ID = '100000000000000001'; // synthetic fixture owner (real id lives in env, Dec 23, 2026)
process.env.MODMAIL_THREAD_ADD_EXCLUDED_USER_IDS = '100000000000000003,100000000000000004';

// deleteThreadNotification would fetch real channel messages; stub
// it to a recorder. Everything else in utils stays real.
let events = [];
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = {
  ...realUtils,
  deleteThreadNotification: async () => { events.push('delnotify'); },
};

const modmail = require('../src/conversations/modmail');
const config = require('../src/config');
const STAFF = config.roles.staff; // [Lord of Chaos, Warmonger, Ritualist, Inquisitor, Chaos Machinist]
const DOORMAN = config.tickets.applyPingRoleId;
const OWNER = config.modmail.ownerUserId;
const PARENT_ID = config.modmail.parentChannelId;
const GUILD_ID = config.guildId;

// Ordered event log so tests can prove adds land BEFORE the ping.
let sentPayloads = [];
let threadMemberIds = new Set();
let addFailsFor = new Set();
let threadMemberFetchFails = false;
let fallbackFetchCalls = 0;

const thread = {
  id: 'thread1',
  archived: false,
  send: async (payload) => {
    events.push(payload && payload.content ? 'send:ping' : 'send:header');
    sentPayloads.push(payload);
    return { id: 'm1' };
  },
  members: {
    fetch: async () => {
      if (threadMemberFetchFails) throw new Error('Unknown Channel');
      return new Map([...threadMemberIds].map((id) => [id, { id }]));
    },
    add: async (id) => {
      events.push(`add:${id}`);
      if (addFailsFor.has(String(id))) throw new Error('Missing Permissions');
      threadMemberIds.add(String(id));
    },
  },
  setArchived: async () => {},
};
const parent = {
  id: PARENT_ID,
  threads: { create: async () => { events.push('create'); return thread; } },
};

function fakeMember(id, roleIds) {
  return { id, roles: { cache: { has: (r) => roleIds.includes(r) } } };
}
// The member object the header lookup gets: joinedTimestamp plus a
// roles cache with values() (buildHeaderEmbed reads role mentions).
function headerMember(id) {
  return {
    id,
    joinedTimestamp: 1700000000000,
    roles: { cache: new Map([['somerole', { id: 'somerole' }]]) },
  };
}

// roleMembers: Map roleId -> Map(memberId -> {}) for the role member
// caches, or null for a role whose member cache is unusable
// (fallback path). allMembers: Map for the no-arg members.fetch.
function makeClient({ roleMembers = new Map(), allMembers = new Map() } = {}) {
  const guild = {
    id: GUILD_ID,
    name: 'Oath Forsaken',
    iconURL: () => null,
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
      fetch: async (userId) => {
        if (userId) return headerMember(userId);
        fallbackFetchCalls++;
        return allMembers;
      },
    },
  };
  return {
    guild,
    client: {
      channels: {
        fetch: async (id) => (id === PARENT_ID ? parent : id === 'thread1' ? thread : null),
      },
      guilds: { cache: { get: (id) => (id === GUILD_ID ? guild : undefined) } },
      users: { fetch: async (id) => makeUser(id) },
    },
  };
}

function makeUser(id) {
  return {
    id,
    username: `user-${id}`,
    createdTimestamp: 1600000000000,
    displayAvatarURL: () => 'https://example.com/a.png',
    send: async () => { events.push('send:dm'); return { id: 'dm1' }; },
  };
}

let userSeq = 0;
const reset = () => {
  events = []; sentPayloads = [];
  threadMemberIds = new Set();
  addFailsFor = new Set();
  threadMemberFetchFails = false;
  fallbackFetchCalls = 0;
  userSeq++;
  return makeUser(`mmuser${userSeq}`);
};
const adds = () => events.filter((e) => e.startsWith('add:')).map((e) => e.slice(4));
const pingPayload = () => sentPayloads.find((p) => p && p.content);

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

test('openedPing text: owner + Doorman role when a role is configured, owner only without', () => {
  assert.strictEqual(
    modmail.TEXT.openedPing('111', '222', 'someone'),
    '<@111> <@&222> New modmail from someone.',
  );
  assert.strictEqual(
    modmail.TEXT.openedPing('111', null, 'someone'),
    '<@111> New modmail from someone.',
  );
  assert.strictEqual(modmail.doormanRoleId(), DOORMAN);
});

test('user cold-DM open: holders of all five staff roles are added before the opening ping; ping carries owner + Doorman', async () => {
  const user = reset();
  const roleMembers = new Map([
    [STAFF[0], new Map([['owner1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map([['ritual1', {}]])],
    [STAFF[3], new Map([['louie1', {}], ['kyle1', {}]])],
    [STAFF[4], new Map([['nick1', {}]])],
  ]);
  const { client } = makeClient({ roleMembers });
  const { thread: t, fresh } = await modmail.openConversation(client, user, 'user');
  assert.strictEqual(t, thread);
  assert.strictEqual(fresh, true);
  assert.deepStrictEqual(adds(), ['owner1', 'ritual1', 'louie1', 'kyle1', 'nick1']);
  assert.strictEqual(fallbackFetchCalls, 0, 'role caches were complete: no full member fetch');
  const pingIdx = events.indexOf('send:ping');
  assert.ok(pingIdx > events.lastIndexOf('add:nick1'), 'opening ping posts after every add');
  const ping = pingPayload();
  assert.ok(ping.content.includes(`<@${OWNER}>`), 'ping keeps the owner user mention');
  assert.ok(ping.content.includes(`<@&${DOORMAN}>`), 'ping adds the Doorman role mention');
  assert.deepStrictEqual(ping.allowedMentions, { users: [OWNER], roles: [DOORMAN] });
});

test('staff open: staff holders are added too, but no opening ping and no opening DM are sent', async () => {
  const user = reset();
  const roleMembers = new Map(STAFF.map((r) => [r, new Map()]));
  roleMembers.set(STAFF[3], new Map([['louie1', {}]]));
  const { client } = makeClient({ roleMembers });
  const { fresh } = await modmail.openConversation(client, user, 'staff');
  assert.strictEqual(fresh, true);
  assert.deepStrictEqual(adds(), ['louie1']);
  assert.ok(!events.includes('send:ping'), 'staff-opened conversations send no ping');
  assert.ok(!events.includes('send:dm'), 'staff-opened conversations send no opening DM');
});

test('dedup: a holder of two staff roles is added once; a holder already in the thread is not re-added', async () => {
  const user = reset();
  threadMemberIds = new Set(['owner1']);
  const roleMembers = new Map([
    [STAFF[0], new Map([['owner1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map()],
    [STAFF[3], new Map([['dual1', {}]])],
    [STAFF[4], new Map([['dual1', {}]])],
  ]);
  const { client } = makeClient({ roleMembers });
  await modmail.openConversation(client, user, 'user');
  assert.deepStrictEqual(adds(), ['dual1'], 'dual-role holder added once, existing member skipped');
});

test('non-staff guild members are never added (fallback fetch path)', async () => {
  const user = reset();
  const roleMembers = new Map(STAFF.map((r) => [r, null])); // roles exist, no member cache
  const allMembers = new Map([
    ['staffA', fakeMember('staffA', [STAFF[3]])],
    ['staffB', fakeMember('staffB', [STAFF[0], STAFF[2]])],
    ['plain1', fakeMember('plain1', [])],
  ]);
  const { client } = makeClient({ roleMembers, allMembers });
  await modmail.openConversation(client, user, 'user');
  assert.ok(fallbackFetchCalls >= 1, 'member fetch used');
  assert.deepStrictEqual(adds().sort(), ['staffA', 'staffB'], 'staffB added once despite two roles');
  assert.ok(!threadMemberIds.has('plain1'));
});

test('a failed staff add never breaks the open', async () => {
  const user = reset();
  addFailsFor = new Set(['louie1']);
  const roleMembers = new Map([
    [STAFF[0], new Map([['owner1', {}]])],
    [STAFF[1], new Map()],
    [STAFF[2], new Map()],
    [STAFF[3], new Map([['louie1', {}], ['kyle1', {}]])],
    [STAFF[4], new Map()],
  ]);
  const { client } = makeClient({ roleMembers });
  const orig = console.error; console.error = () => {};
  let result;
  try {
    result = await modmail.openConversation(client, user, 'user');
  } finally { console.error = orig; }
  assert.strictEqual(result.fresh, true, 'conversation still opened');
  assert.ok(!threadMemberIds.has('louie1'), 'failed add did not fake membership');
  assert.ok(threadMemberIds.has('owner1') && threadMemberIds.has('kyle1'), 'other staff still added');
  assert.ok(pingPayload(), 'opening ping still posted');
});

test('thread member fetch failure: no adds attempted, the open still completes with its ping', async () => {
  const user = reset();
  threadMemberFetchFails = true;
  const roleMembers = new Map(STAFF.map((r) => [r, new Map()]));
  roleMembers.set(STAFF[0], new Map([['owner1', {}]]));
  const { client } = makeClient({ roleMembers });
  const orig = console.error; console.error = () => {};
  let result;
  try {
    result = await modmail.openConversation(client, user, 'user');
  } finally { console.error = orig; }
  assert.strictEqual(result.fresh, true);
  assert.deepStrictEqual(adds(), [], 'no adds attempted when membership cannot be read');
  assert.ok(pingPayload(), 'opening ping still posted');
});

test('excluded accounts (owner ruling, Dec 11, 2026) are never added, even holding a staff role', async () => {
  const user = reset();
  const [exclA, exclB] = [...modmail.THREAD_ADD_EXCLUDED_USER_IDS];
  assert.ok(exclA && exclB, 'exclusion set holds both accounts');
  const roleMembers = new Map(STAFF.map((r) => [r, new Map()]));
  // Both excluded accounts hold Chaos Machinist alongside a keeper.
  roleMembers.set(STAFF[4], new Map([[exclA, {}], [exclB, {}], ['cm-keeper', {}]]));
  roleMembers.set(STAFF[3], new Map([['louie1', {}]]));
  const { client } = makeClient({ roleMembers });
  await modmail.openConversation(client, user, 'user');
  assert.deepStrictEqual(adds(), ['louie1', 'cm-keeper']);
  assert.ok(!threadMemberIds.has(exclA) && !threadMemberIds.has(exclB));
});

test('ensure is a no-op and never throws on missing pieces', async () => {
  reset();
  await modmail.ensureStaffInModmailThread(null, thread);
  await modmail.ensureStaffInModmailThread({ roles: { cache: { get: () => undefined } }, members: {} }, null);
  await modmail.ensureStaffInModmailThread({ roles: { cache: { get: () => undefined } }, members: {} }, { send: async () => {} });
  assert.deepStrictEqual(adds(), []);
});

(async () => {
  for (const t of queue) await t();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
