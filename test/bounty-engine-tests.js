// Tests for bounty claims on the conversations engine (Dec 26,
// 2026, the owner's "Figure it out" on the bounty-as-modmail
// design). The five settled lines, pinned as behaviour:
//   1. All of a member's claims ride their ONE conversation, each
//      claim with its own standing and buttons on the claim card.
//   2. The proof check runs on its own when a picture lands in
//      the conversation (driven here through the engine's real DM
//      relay, which carries the picture hook).
//   3. A claim opened before the switch (keyed by its proof
//      thread's id, no via field) still finishes on the old road:
//      the verdict is the presser's public reply in the proof
//      thread, the grant note posts in the thread, and a closing
//      grant locks and archives it.
//   4. The claim ping names the owner plus the Inquisitor role
//      only - never the engine's staff-role opening ping.
//   5. A claim joins the member's open conversation when one
//      stands; it never waits for a close.
// Plus the carried-over machinery: the grant (title move, winners
// log, cap, supersede, board stamp and win post), reject, and the
// member words (opening DM, verdict DM, grant and reject DMs).
//
// Stubs only: every store is held in memory, Discord is faked, the
// proof checker returns a canned verdict. The conversations
// engine itself is the REAL module, so the claim open, the header,
// the relay and the picture hook are the shipped code paths.
// Run with: node test/bounty-engine-tests.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

process.env.FAILSAFE_PING_USER_ID = '100000000000000007'; // synthetic owner
delete process.env.AUDIT_CANARY_USER_ID;
// The poster render is not under test: a dead local port makes it
// fall back to the board post's words at once on a direct run. In
// the suite sandbox the harness's own card stub wins if it set one.
process.env.CARD_API_URL = process.env.CARD_API_URL || 'http://127.0.0.1:9/dead';

// ─── In-memory stores ────────────────────────────────────────────
const mem = new Map(); // basename -> data
const clone = (v) => JSON.parse(JSON.stringify(v));
const base = (f) => path.basename(String(f));
const MEM_FILES = new Set([
  'bounties.json', 'bounty-winners.json', 'conversations.json',
  'conversations-log.json', 'modmail.json', 'modmail-log.json',
]);

const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  atomicWrite: (file, data) => {
    if (MEM_FILES.has(base(file))) { mem.set(base(file), clone(data)); return; }
    return realStore.atomicWrite(file, data);
  },
  loadJsonSafe: (file, fallback, validate) => {
    if (!MEM_FILES.has(base(file))) return realStore.loadJsonSafe(file, fallback, validate);
    if (!mem.has(base(file))) return fallback();
    const v = clone(mem.get(base(file)));
    if (validate && !validate(v)) return fallback();
    return v;
  },
  loadJsonPlain: (file, fallback) => {
    if (!MEM_FILES.has(base(file))) return realStore.loadJsonPlain(file, fallback);
    return mem.has(base(file)) ? clone(mem.get(base(file))) : fallback();
  },
  storeExists: (file) => MEM_FILES.has(base(file)) ? mem.has(base(file)) : realStore.storeExists(file),
  getMembership: () => ({}),
};

// Bounty state reads go through the db door in sqlite mode.
const dbPath = require.resolve('../src/db');
require('../src/db');
require.cache[dbPath].exports = {
  backendMode: () => 'sqlite',
  readStore: (name) => {
    const key = `${name}.json`;
    return mem.has(key) ? { found: true, value: clone(mem.get(key)) } : { found: false, value: null };
  },
  storeUpdatedAt: () => 1,
  verifyRead: () => {},
};

// Bot Health is recorded, never sent.
const alerts = [];
const healthPath = require.resolve('../src/bot-health');
const realHealth = require('../src/bot-health');
require.cache[healthPath].exports = {
  ...realHealth,
  alertHealth: async (client, key, text) => { alerts.push({ key, text: String(text) }); return true; },
};

// The thread-start system post sweep is not under test.
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, deleteThreadNotification: async () => {} };

// The proof checker: a canned verdict the test can flip.
let verdict = { status: 'proven', lines: ['Feed line: the drop is on the feed after the post date.'] };
const verifyPath = require.resolve('../src/community/bounty-verify');
require('../src/community/bounty-verify');
require.cache[verifyPath].exports = {
  verifyProof: async () => clone(verdict),
  resolveRsn: () => 'TestRSN',
  dropsTrustedFor: () => false,
};

const config = require('../src/config');
const bounty = require('../src/community/bounty');
const conversations = require('../src/conversations/conversations');

// ─── Fake Discord ────────────────────────────────────────────────
const GUILD_ID = config.guildId;
const PARENT_ID = config.modmail.parentChannelId;
const BOARD_ID = config.bounty.channelId;
const OWNER_ID = process.env.FAILSAFE_PING_USER_ID;
const INQUISITOR_ID = config.bounty.claimPingRoleId;
const MEMBER_ID = '200000000000000001';
const MEMBER2_ID = '200000000000000002';
const STAFF_ID = '200000000000000003';

let seq = 0;
const nid = () => `9${String(++seq).padStart(17, '0')}`;

function roleCacheOf(ids) {
  const arr = ids.map((id) => ({ id }));
  return {
    some: (fn) => arr.some(fn),
    has: (id) => ids.includes(id),
    values: () => arr.values(),
  };
}

const users = new Map();
function makeUser(id, username) {
  const u = {
    id, username, tag: `${username}#0001`,
    dms: [],
    displayAvatarURL: () => 'https://cdn.example/avatar.png',
    send: async (payload) => { u.dms.push(payload); return { id: nid() }; },
  };
  users.set(id, u);
  return u;
}

const guildMembers = new Map();
function makeMember(id, username, roleIds) {
  const held = new Set(roleIds);
  const m = {
    id, user: users.get(id) || makeUser(id, username),
    displayName: username,
    roles: {
      cache: {
        some: (fn) => [...held].some((id) => fn({ id })),
        has: (id) => held.has(id),
      },
      add: async (role) => { held.add(role.id || role); },
      remove: async (role) => { held.delete(role.id || role); },
    },
    permissions: { has: () => false },
    _held: held,
  };
  guildMembers.set(id, m);
  return m;
}

// Lane title roles with holder maps the grant can move.
const titleRoles = new Map();
function makeTitleRole(id, name) {
  const role = { id, name, members: new Map() };
  titleRoles.set(id, role);
  return role;
}
const pvmRole = makeTitleRole(config.bounty.laneRoles.PvM.id, 'Reaper of Chaos');
const skillingRole = makeTitleRole(config.bounty.laneRoles.Skilling.id, 'Artisan of Chaos');
// Grant adds the role to the winner's member object but reads the
// holders off role.members: keep the two in step by hand.
function syncRoleHolders() {
  for (const role of titleRoles.values()) {
    role.members = new Map([...guildMembers.values()].filter((m) => m._held.has(role.id)).map((m) => [m.id, m]));
  }
}

const staffRoleIds = config.roles.staff.slice();
const guild = {
  id: GUILD_ID, name: 'Oath Forsaken',
  roles: {
    cache: {
      get: (id) => {
        if (titleRoles.has(id)) return titleRoles.get(id);
        if (staffRoleIds.includes(id)) {
          // Staff role: its holders are the fake staff member.
          return { id, name: `staff-${id}`, members: new Map([[STAFF_ID, guildMembers.get(STAFF_ID)]]) };
        }
        return { id, name: `role-${id}`, members: new Map() };
      },
    },
  },
  members: { fetch: async (id) => guildMembers.get(id) || null },
  channels: {
    fetch: async (id) => {
      if (threads.has(id)) return threads.get(id);
      if (id === BOARD_ID) return boardChannel;
      if (id === PARENT_ID) return parentChannel;
      return null;
    },
  },
};

const threads = new Map();
function makeThread(parentId) {
  const t = {
    id: nid(), parentId, archived: false, locked: false,
    sent: [], byId: new Map(),
    isThread: () => true,
    send: async (payload) => {
      const msg = {
        id: nid(), payload,
        edit: async (p) => { msg.payload = p; return msg; },
      };
      t.sent.push(msg);
      t.byId.set(msg.id, msg);
      return msg;
    },
    messages: { fetch: async (id) => t.byId.get(id) || null },
    members: {
      add: async () => {},
      fetch: async () => new Map(),
    },
    setLocked: async (v) => { t.locked = v; },
    setArchived: async (v) => { t.archived = v; },
  };
  threads.set(t.id, t);
  return t;
}

const createOpts = [];
const parentChannel = {
  id: PARENT_ID,
  threads: { create: async (opts) => { createOpts.push(opts); return makeThread(PARENT_ID); } },
};

const boardPosts = new Map();
const boardSent = [];
const boardChannel = {
  id: BOARD_ID,
  isTextBased: () => true,
  messages: { fetch: async (id) => boardPosts.get(id) || null },
  send: async (payload) => { boardSent.push(payload); return { id: nid() }; },
};

const client = {
  channels: {
    fetch: async (id) => {
      if (id === PARENT_ID) return parentChannel;
      if (id === BOARD_ID) return boardChannel;
      if (threads.has(id)) return threads.get(id);
      return null;
    },
  },
  users: { fetch: async (id) => users.get(id) || makeUser(id, `user-${id.slice(-4)}`) },
  guilds: { cache: new Map([[GUILD_ID, guild]]) },
};

function makeInteraction({ user, member, customId, channel = null }) {
  const it = {
    user, member, guild, client, guildId: GUILD_ID, customId, channel,
    deferred: false, replied: false,
    replies: [], edits: [], updates: [],
    reply: async (p) => { it.replied = true; it.replies.push(p); return { id: nid() }; },
    editReply: async (p) => { it.edits.push(p); return { id: nid() }; },
    deferReply: async (opts) => { it.deferred = true; it.deferOpts = opts; },
    deferUpdate: async () => { it.deferred = true; },
    update: async (p) => { it.updates.push(p); return { id: nid() }; },
    followUp: async (p) => { it.replies.push(p); return { id: nid() }; },
  };
  return it;
}

function payloadText(p) {
  if (!p) return '';
  const parts = [];
  if (p.content) parts.push(p.content);
  const walk = (c) => {
    if (!c) return;
    const j = typeof c.toJSON === 'function' ? c.toJSON() : c;
    if (j.type === 10 && j.content) parts.push(j.content);
    for (const k of j.components || []) walk(k);
  };
  for (const c of p.components || []) walk(c);
  return parts.join('\n');
}
function payloadButtons(p) {
  const ids = [];
  const walk = (c) => {
    if (!c) return;
    const j = typeof c.toJSON === 'function' ? c.toJSON() : c;
    if (j.custom_id) ids.push(j.custom_id);
    for (const k of j.components || []) walk(k);
  };
  for (const c of (p && p.components) || []) walk(c);
  return ids;
}

const now = Date.now();
function seedBounty(id, target, lane, proofTarget) {
  const state = mem.get('bounties.json') || { bounties: {}, claims: {} };
  state.bounties[id] = {
    channelId: BOARD_ID, target, location: 'Test place', threat: 'Easy',
    lane, winners: 1,
    proof: proofTarget ? { type: 'drop', target: proofTarget } : null,
    active: true, winnerId: null, winnerIds: [],
    createdAt: now - 60000, expiresAt: now + 7 * 24 * 3600 * 1000, days: 7,
    wiki: 'https://oldschool.runescape.wiki/w/Test', createdBy: STAFF_ID,
  };
  mem.set('bounties.json', state);
  boardPosts.set(id, {
    id, guild, components: [],
    edits: [],
    edit: async function (p) { this.edits.push(p); this.components = p.components || []; return this; },
  });
  return state.bounties[id];
}
const bountyState = () => mem.get('bounties.json');
const claimKeysFor = (threadId) => Object.entries(bountyState().claims)
  .filter(([, c]) => c.threadId === threadId).map(([k]) => k);

async function until(fn, label) {
  for (let i = 0; i < 200; i += 1) {
    if (fn()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`timed out waiting for: ${label}`);
}

async function main() {
  makeUser(MEMBER_ID, 'claimer');
  makeUser(MEMBER2_ID, 'oldclaimer');
  makeUser(STAFF_ID, 'staffer');
  makeUser(OWNER_ID, 'owner');
  const member = makeMember(MEMBER_ID, 'claimer', [config.roles.member]);
  const member2 = makeMember(MEMBER2_ID, 'oldclaimer', [config.roles.member]);
  const staffMember = makeMember(STAFF_ID, 'staffer', [staffRoleIds[0]]);
  syncRoleHolders();

  const B1 = '300000000000000001';
  const B2 = '300000000000000002';
  const B3 = '300000000000000003';
  mem.set('bounties.json', { bounties: {}, claims: {} });
  seedBounty(B1, 'Phoenix', 'PvM', 'Phoenix pet');
  seedBounty(B2, 'Infernal Cape', 'PvM', 'Infernal cape');
  seedBounty(B3, 'Old Road Target', 'Skilling', 'Old drop');

  // ── Line 4 + the open: a claim opens a conversation whose first
  // post is the claim ping (owner + Inquisitor only), and the
  // member's only DM is the claim DM.
  const claimTap = makeInteraction({ user: users.get(MEMBER_ID), member, customId: `bounty:claim:${B1}` });
  await bounty.handleBountyButton(claimTap);
  assert.strictEqual(threads.size, 1, 'one conversation thread opened');
  const thread = [...threads.values()][0];
  assert.strictEqual(thread.parentId, PARENT_ID, 'the thread stands under the Modmail channel');
  const firstPost = thread.sent[0].payload;
  assert.ok(firstPost.content.includes(`<@${OWNER_ID}> New bounty claim.`), 'the first post is the claim ping naming the owner');
  assert.ok(firstPost.content.includes(`<@&${INQUISITOR_ID}>`), 'the claim ping names the Inquisitor role');
  assert.deepStrictEqual(firstPost.allowedMentions.roles, [INQUISITOR_ID], 'the claim ping names no other role');
  for (const roleId of staffRoleIds) {
    if (roleId === INQUISITOR_ID) continue; // the claim ping names it by design
    assert.ok(!firstPost.content.includes(`<@&${roleId}>`), 'the engine staff-role ping never fires on a claim');
  }
  const headerPost = thread.sent.map((m) => m.payload).find((p) => payloadButtons(p).some((b) => b.startsWith('conv:close:')));
  assert.ok(headerPost, 'the engine header with its Close button stands in the thread');
  assert.ok(createOpts[0].name.startsWith('Bounty Claim - '), 'the thread is named for the bounty kind');
  const convStore = mem.get('conversations.json');
  const rec = convStore.conversations[thread.id];
  assert.ok(rec && rec.kind === 'bounty' && rec.door === 'bounty', 'the conversation record carries the bounty kind');
  const memberDms = users.get(MEMBER_ID).dms;
  assert.strictEqual(memberDms.length, 1, 'the member got exactly one DM at the open (no generic opening DM)');
  assert.ok(payloadText(memberDms[0]).includes('You are claiming **Phoenix**'), 'the claim DM names the contract');
  assert.ok(payloadText(memberDms[0]).includes('Proof: Drop: Phoenix pet'), 'the claim DM names the proof it needs');
  assert.ok(claimTap.edits.at(-1).content.includes('Check your DMs'), 'the board answer sends the member to their DMs');

  // The claim record and the claim card.
  let keys = claimKeysFor(thread.id);
  assert.strictEqual(keys.length, 1, 'one claim record rides the conversation');
  const key1 = keys[0];
  const claim1 = bountyState().claims[key1];
  assert.strictEqual(claim1.via, 'engine', 'the claim is an engine claim');
  assert.strictEqual(claim1.threadId, thread.id, 'the claim points at the conversation thread');
  assert.ok(!key1.includes(':'), 'the claim key is button-safe');
  const cardMsg = thread.sent.map((m) => m).find((m) => payloadText(m.payload).includes('Bounty Claims'));
  assert.ok(cardMsg, 'the claim card stands in the thread');
  assert.ok(payloadText(cardMsg.payload).includes('**Phoenix**'), 'the card lists the claim');
  assert.deepStrictEqual(
    payloadButtons(cardMsg.payload).sort(),
    [`bounty:done:${key1}`, `bounty:grant:${key1}`, `bounty:reject:${key1}`].sort(),
    'the card carries the claim\'s own Check Proof, Grant and Reject buttons'
  );
  assert.strictEqual(bountyState().claimCards[thread.id], cardMsg.id, 'the card id rides the bounty state');

  // ── Line 5 + line 1: a second claim joins the same conversation
  // and rides it with its own card entry and buttons.
  const claimTap2 = makeInteraction({ user: users.get(MEMBER_ID), member, customId: `bounty:claim:${B2}` });
  await bounty.handleBountyButton(claimTap2);
  assert.strictEqual(threads.size, 1, 'the second claim joins the same conversation (line 5)');
  keys = claimKeysFor(thread.id);
  assert.strictEqual(keys.length, 2, 'two claims ride the one conversation (line 1)');
  const key2 = keys.find((k) => k !== key1);
  assert.ok(thread.sent.filter((m) => m.payload.content && m.payload.content.includes('New bounty claim.')).length >= 2,
    'the joined claim posts its claim ping in the thread');
  assert.strictEqual(cardMsg.payload && payloadText(cardMsg.payload).includes('**Infernal Cape**'), true,
    'the standing card was edited to list both claims');
  assert.ok(payloadButtons(cardMsg.payload).includes(`bounty:grant:${key2}`), 'the second claim has its own Grant button');
  assert.strictEqual(users.get(MEMBER_ID).dms.length, 2, 'the second claim sent its own claim DM');

  // ── Line 2: a picture landing in the conversation runs the
  // check on its own. Driven through the engine's real DM relay.
  verdict = { status: 'proven', lines: ['Feed line: the drop is on the feed after the post date.'] };
  const dmMessage = {
    author: users.get(MEMBER_ID),
    content: '',
    attachments: new Map([['a1', { url: 'https://cdn.example/proof.png' }]]),
    channel: { type: 1 }, // ChannelType.DM
    client,
    system: false,
  };
  const threadPostsBefore = thread.sent.length;
  const dmsBefore = users.get(MEMBER_ID).dms.length;
  await conversations.handleDm(dmMessage, {});
  await until(() => thread.sent.some((m) => payloadText(m.payload).includes('Proof check for **Phoenix**')), 'the automatic check verdict');
  const verdictPost = thread.sent.find((m) => payloadText(m.payload).includes('Proof check for **Phoenix**'));
  assert.ok(payloadText(verdictPost.payload).includes('the bot believes this is good'), 'the verdict stands in the thread as evidence');
  assert.ok(thread.sent.length > threadPostsBefore, 'the picture and the verdict landed in the thread');
  assert.ok(users.get(MEMBER_ID).dms.length > dmsBefore, 'the verdict reached the member as a DM');
  const verdictDm = users.get(MEMBER_ID).dms.at(-1);
  assert.ok(payloadText(verdictDm).includes('Proof check'), 'the member DM carries the verdict');
  assert.strictEqual(bountyState().claims[key1].lastCheck.status, 'proven', 'the check is stamped on the claim');
  assert.ok(payloadText(cardMsg.payload).includes('Last check: the bot believes the proof is good'), 'the card shows the last check');

  // ── Grant (carried over): title move, winners log, cap close,
  // board stamp + win post, member grant word, thread left open.
  const grantTap = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grant:${key1}`, channel: thread });
  await bounty.handleBountyButton(grantTap);
  const confirmRow = grantTap.replies.at(-1);
  assert.ok(payloadButtons(confirmRow).includes(`bounty:grantconfirm:${key1}`), 'grant asks first, confirm carries the claim key');
  const confirmTap = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grantconfirm:${key1}`, channel: thread });
  await bounty.handleBountyButton(confirmTap);
  assert.strictEqual(bountyState().claims[key1].status, 'granted', 'the claim is granted');
  assert.ok(member._held.has(pvmRole.id), 'the title moved to the winner');
  const winners = mem.get('bounty-winners.json');
  assert.strictEqual(winners.length, 1, 'the winners log gained the win');
  assert.strictEqual(winners[0].target, 'Phoenix', 'the winners log names the contract');
  assert.strictEqual(bountyState().bounties[B1].active, false, 'the contract closed at its cap');
  assert.ok(boardPosts.get(B1).edits.length >= 1, 'the board post was stamped');
  const stampJson = JSON.stringify(boardPosts.get(B1).edits.at(-1).components || []);
  assert.ok(!stampJson.includes('bounty:claim:'), 'the stamp carries no claim button (closed form)');
  assert.ok(boardSent.some((p) => String(typeof p === 'string' ? p : (p && p.content) || '').includes('Contract complete')), 'the win line posted in the board channel');
  const grantDm = users.get(MEMBER_ID).dms.at(-1);
  assert.ok(payloadText(grantDm).includes('You have been granted the title Reaper of Chaos'), 'the grant word reached the member by DM');
  assert.strictEqual(thread.locked, false, 'the conversation is NOT locked by a grant');
  assert.strictEqual(thread.archived, false, 'the conversation is NOT archived by a grant');
  assert.ok(mem.get('conversations.json').conversations[thread.id], 'the conversation record still stands');
  assert.ok(!payloadText(cardMsg.payload).includes('**Phoenix**'), 'the granted claim leaves the card\'s open list');
  assert.ok(payloadText(cardMsg.payload).includes('**Infernal Cape**'), 'the other claim still stands on the card');

  // ── Reject: status flips, the word reaches the member by DM,
  // the card empties.
  const rejectTap = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:reject:${key2}`, channel: thread });
  await bounty.handleBountyButton(rejectTap);
  assert.strictEqual(bountyState().claims[key2].status, 'rejected', 'the second claim is rejected');
  assert.ok(payloadText(users.get(MEMBER_ID).dms.at(-1)).includes('Proof rejected'), 'the reject word reached the member by DM');
  assert.ok(payloadText(cardMsg.payload).includes('No open claims on this conversation'), 'the card shows no open claims');

  // ── Line 3: an old-road claim finishes on the old road.
  const oldThread = makeThread(PARENT_ID);
  oldThread.id = '400000000000000001';
  threads.set(oldThread.id, oldThread);
  const st = bountyState();
  st.claims[oldThread.id] = { bountyId: B3, claimerId: MEMBER2_ID, status: 'pending', createdAt: now - 50000 };
  mem.set('bounties.json', st);
  const doneTap = makeInteraction({ user: users.get(MEMBER2_ID), member: member2, customId: `bounty:done:${oldThread.id}`, channel: oldThread });
  await bounty.handleBountyButton(doneTap);
  assert.ok(doneTap.edits.at(-1).content.includes('Proof check'), 'the old road verdict is the presser\'s public reply in the proof thread');
  assert.ok(oldThread.sent.some((m) => m.payload.content && m.payload.content.includes('Proof check posted for')), 'the old road check ping posts in the proof thread');
  const dms2Before = users.get(MEMBER2_ID).dms.length;
  const oldGrantTap = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grant:${oldThread.id}`, channel: oldThread });
  await bounty.handleBountyButton(oldGrantTap);
  const oldConfirm = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grantconfirm:${oldThread.id}`, channel: oldThread });
  await bounty.handleBountyButton(oldConfirm);
  assert.strictEqual(bountyState().claims[oldThread.id].status, 'granted', 'the old claim granted through its standing buttons');
  const sentText = (m) => (typeof m.payload === 'string' ? m.payload : String(m.payload.content || ''));
  assert.ok(oldThread.sent.some((m) => sentText(m).includes('has been granted the title')), 'the old road grant note posts in the proof thread');
  assert.strictEqual(users.get(MEMBER2_ID).dms.length, dms2Before, 'the old road sends the member no grant DM (they stand in the thread)');
  assert.strictEqual(oldThread.locked, true, 'the old road closing grant locks its proof thread');
  assert.strictEqual(oldThread.archived, true, 'the old road closing grant archives its proof thread');

  // ── The test account (Dec 26, 2026): a canary claim runs the
  // whole road and pings NOBODY at any step - no claim ping at the
  // open, no check ping, no win-post ping - while every real
  // member step above pinged as ruled. This is the fault that
  // pinged the owner and the Inquisitor for real during a live
  // proof, pinned shut.
  const CANARY_ID = '200000000000000099';
  const B4 = '300000000000000004';
  seedBounty(B4, 'Canary Target', 'PvM', 'Canary drop');
  makeUser(CANARY_ID, 'canary');
  const canaryMember = makeMember(CANARY_ID, 'canary', [config.roles.member]);
  process.env.AUDIT_CANARY_USER_ID = CANARY_ID;
  try {
    const threadsBefore = threads.size;
    const canaryTap = makeInteraction({ user: users.get(CANARY_ID), member: canaryMember, customId: `bounty:claim:${B4}` });
    await bounty.handleBountyButton(canaryTap);
    assert.strictEqual(threads.size, threadsBefore + 1, 'the canary claim still opens its conversation');
    const canaryThread = [...threads.values()].at(-1);
    const canaryKeys = claimKeysFor(canaryThread.id);
    assert.strictEqual(canaryKeys.length, 1, 'the canary claim record stands');
    const canaryKey = canaryKeys[0];
    const mentionsOf = (p) => JSON.stringify((p && p.allowedMentions) || {});
    for (const m of canaryThread.sent) {
      assert.ok(!payloadText(m.payload).includes('New bounty claim.'), 'no claim ping post stands in the canary thread');
      assert.ok(!payloadText(m.payload).includes(`<@${OWNER_ID}>`), 'the owner is never mentioned in the canary thread');
      assert.ok(!payloadText(m.payload).includes(`<@&${INQUISITOR_ID}>`), 'the Inquisitor role is never mentioned in the canary thread');
      assert.ok(!mentionsOf(m.payload).includes(OWNER_ID), 'no allowedMentions names the owner in the canary thread');
      assert.ok(!mentionsOf(m.payload).includes(INQUISITOR_ID), 'no allowedMentions names the Inquisitor role in the canary thread');
    }
    assert.ok(users.get(CANARY_ID).dms.some((d) => payloadText(d).includes('You are claiming **Canary Target**')), 'the claim DM still reaches the canary');

    const canaryDone = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:done:${canaryKey}`, channel: canaryThread });
    await bounty.handleBountyButton(canaryDone);
    assert.ok(canaryThread.sent.some((m) => payloadText(m.payload).includes('Proof check for **Canary Target**')), 'the canary check verdict still posts in the thread');
    assert.ok(!canaryThread.sent.some((m) => payloadText(m.payload).includes('Proof check posted for')), 'no check ping posts for the canary claim');

    const canaryGrant = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grant:${canaryKey}`, channel: canaryThread });
    await bounty.handleBountyButton(canaryGrant);
    const canaryConfirm = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grantconfirm:${canaryKey}`, channel: canaryThread });
    await bounty.handleBountyButton(canaryConfirm);
    assert.strictEqual(bountyState().claims[canaryKey].status, 'granted', 'the canary claim grants');
    const canaryWin = boardSent.find((p) => p && typeof p === 'object' && String(p.content || '').includes('Canary Target'));
    assert.ok(canaryWin, 'the win line still posts for the canary win');
    assert.ok(!(canaryWin.allowedMentions.users || []).includes(CANARY_ID), 'the win post does not ping the canary');

    // The old road under the canary: check ping and grant note
    // both stand down.
    const B5 = '300000000000000005';
    seedBounty(B5, 'Canary Old Road', 'Skilling', 'Old canary drop');
    const canaryOldThread = makeThread(PARENT_ID);
    canaryOldThread.id = '400000000000000002';
    threads.set(canaryOldThread.id, canaryOldThread);
    const st2 = bountyState();
    st2.claims[canaryOldThread.id] = { bountyId: B5, claimerId: CANARY_ID, status: 'pending', createdAt: now - 40000 };
    mem.set('bounties.json', st2);
    const canaryOldDone = makeInteraction({ user: users.get(CANARY_ID), member: canaryMember, customId: `bounty:done:${canaryOldThread.id}`, channel: canaryOldThread });
    await bounty.handleBountyButton(canaryOldDone);
    assert.ok(!canaryOldThread.sent.some((m) => m.payload.content && m.payload.content.includes('Proof check posted for')), 'the old road check ping stands down for the canary');
    const canaryOldGrant = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grant:${canaryOldThread.id}`, channel: canaryOldThread });
    await bounty.handleBountyButton(canaryOldGrant);
    const canaryOldConfirm = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grantconfirm:${canaryOldThread.id}`, channel: canaryOldThread });
    await bounty.handleBountyButton(canaryOldConfirm);
    assert.strictEqual(bountyState().claims[canaryOldThread.id].status, 'granted', 'the canary old-road claim grants');
    const canaryNote = canaryOldThread.sent.find((m) => sentText(m).includes('has been granted the title'));
    assert.ok(canaryNote, 'the old road grant note still posts for the canary');
    assert.deepStrictEqual(canaryNote.payload.allowedMentions, { parse: [] }, 'the old road grant note pings nobody for the canary');
  } finally {
    delete process.env.AUDIT_CANARY_USER_ID;
  }

  // ── No grant step fails in silence (Dec 27, 2026): a stamp
  // that throws, and a board post that cannot be fetched, both
  // land on record (a Bot Health entry) and the grant's closing
  // word to staff names the step instead of reading as a clean
  // grant. The grant itself still stands.
  assert.strictEqual(alerts.filter((a) => a.key.startsWith('bounty-grant-')).length, 0, 'no grant-step alerts fired on the happy paths above');
  const B6 = '300000000000000006';
  seedBounty(B6, 'Stamp Fault Target', 'Skilling', 'Stamp drop');
  const faultClaimTap = makeInteraction({ user: users.get(MEMBER_ID), member, customId: `bounty:claim:${B6}` });
  await bounty.handleBountyButton(faultClaimTap);
  const faultKey = Object.entries(bountyState().claims).find(([, c]) => c.bountyId === B6)[0];
  boardPosts.get(B6).edit = async () => { throw new Error('simulated stamp failure'); };
  const faultAsk = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grant:${faultKey}`, channel: thread });
  await bounty.handleBountyButton(faultAsk);
  const faultConfirm = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grantconfirm:${faultKey}`, channel: thread });
  await bounty.handleBountyButton(faultConfirm);
  assert.strictEqual(bountyState().claims[faultKey].status, 'granted', 'the grant itself stands when the stamp fails');
  assert.ok(member._held.has(skillingRole.id), 'the title still moved when the stamp failed');
  const stampAlert = alerts.find((a) => a.key === `bounty-grant-stamp:${B6}`);
  assert.ok(stampAlert, 'the failed stamp raised a Bot Health entry');
  assert.ok(stampAlert.text.includes('Stamp Fault Target'), 'the stamp alert names the contract');
  assert.ok(stampAlert.text.includes('simulated stamp failure'), 'the stamp alert carries the error');
  const faultReply = faultConfirm.edits.at(-1).content;
  assert.ok(faultReply.includes('Granted to claimer'), 'the closing word still names the grant');
  assert.ok(faultReply.includes('the board stamp did not land'), 'the closing word names the failed stamp instead of reading clean');
  assert.ok(faultReply.includes('Bot Health'), 'the closing word points at the record');
  assert.ok(boardSent.some((p) => String((p && p.content) || '').includes('Stamp Fault Target')), 'the win line still posted when the stamp failed');
  assert.ok(mem.get('bounty-winners.json').some((w) => w.target === 'Stamp Fault Target'), 'the winners log still gained the win');

  const B7 = '300000000000000007';
  seedBounty(B7, 'Missing Post Target', 'PvM', 'Missing drop');
  const missingClaimTap = makeInteraction({ user: users.get(MEMBER_ID), member, customId: `bounty:claim:${B7}` });
  await bounty.handleBountyButton(missingClaimTap);
  const missingKey = Object.entries(bountyState().claims).find(([, c]) => c.bountyId === B7)[0];
  boardPosts.delete(B7);
  const missingAsk = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grant:${missingKey}`, channel: thread });
  await bounty.handleBountyButton(missingAsk);
  const missingConfirm = makeInteraction({ user: users.get(STAFF_ID), member: staffMember, customId: `bounty:grantconfirm:${missingKey}`, channel: thread });
  await bounty.handleBountyButton(missingConfirm);
  assert.strictEqual(bountyState().claims[missingKey].status, 'granted', 'the grant itself stands when the board post is missing');
  const missingAlert = alerts.find((a) => a.key === `bounty-grant-stamp:${B7}`);
  assert.ok(missingAlert, 'the unfetchable board post raised a Bot Health entry');
  assert.ok(missingAlert.text.includes('could not be fetched'), 'the missing-post alert says what happened');
  assert.ok(missingConfirm.edits.at(-1).content.includes('the board stamp did not land'), 'the closing word names the missing stamp');

  // ── The member gate and the duplicate gate still stand.
  const guestMember = makeMember('200000000000000009', 'guest', []);
  makeUser('200000000000000009', 'guest');
  const guestTap = makeInteraction({ user: users.get('200000000000000009'), member: guestMember, customId: `bounty:claim:${B2}` });
  await bounty.handleBountyButton(guestTap);
  assert.ok(guestTap.replies.at(-1).content.includes('Clan members only'), 'the member-only gate still stands');

  assert.strictEqual(alerts.filter((a) => a.key.startsWith('conversations-')).length, 0, 'no Bot Health alerts fired on the happy path');

  console.log('bounty-engine-tests: all passed');
}

main().catch((err) => { console.error(err); process.exit(1); });
