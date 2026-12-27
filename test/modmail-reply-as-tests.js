// Tests for the modmail show-my-name choice (owner ruling, Dec 26,
// 2026): a "Replying as" button on the conversation thread header,
// the setting stored on the conversation record, and the named
// author on the member-side reply card when the setting names the
// replier. The guards under test: a new conversation always starts
// on Staff; the button label always shows the current setting; one
// thread's setting never reaches another; the staff-side mirror and
// transcript keep the true author either way. Later the same day
// the named card's shape settled further: the named author is the
// replier's own name, bare (no shared name after it), with the
// replier's own profile picture in the card's corner slot; the
// anonymous card keeps the shared name and no picture.
// Run with: node test/modmail-reply-as-tests.js
// Stubs only: every store is held in memory, Discord is faked, the
// harness is the conversations-tests.js fake world. Fake names only.
// transcript write). Run with: node test/conversations-tests.js
// Stubs only: every store this touches is held in memory (no data/
// reads or writes), Bot Health is recorded, Discord is faked. Fake
// names only.
'use strict';
const assert = require('node:assert');
// Surface 8 (new card style): a reply payload carries one container;
// its type-10 parts are the texts, its type-1 parts the rows.
function contJson(p) { return p.components[0].toJSON(); }
function contText(p) { return contJson(p).components.filter((c) => c.type === 10).map((c) => c.content).join('\n'); }
function contMenu(p) { return contJson(p).components.filter((c) => c.type === 1)[0].components[0]; }
// Surface 12: the lane's payloads are Components V2 containers.
// partsOf returns every text part in order (section texts included,
// in place); a relay's parts are [author heading, body, foot line].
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
function rowsOf(p) { return contJson(p).components.filter((c) => c.type === 1); }

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.MODMAIL_OWNER_USER_ID = '100000000000000001'; // synthetic fixture owner (real id lives in env, Dec 23, 2026)
process.env.MODMAIL_THREAD_ADD_EXCLUDED_USER_IDS = '100000000000000003,100000000000000004';

// ─── Stubs, installed before anything requires the modules ───────
// Bot Health is recorded with the OPTIONS each call passes (fix pass,
// Dec 20, 2026, session 3 ruling 10): every alert site in the engine
// and the promotion is checked for asking for an owner ping
// (opts.pingOwner, the one opt-in on main's alert default: alerts
// ping nobody). allAlerts keeps every call of the run for the
// per-site check at the end.
const alerts = [];
const allAlerts = [];
const healthPath = require.resolve('../src/bot-health');
const realHealth = require('../src/bot-health');
require.cache[healthPath].exports = {
  ...realHealth,
  alertHealth: async (client, key, text, opts) => {
    const rec = { key, text: String(text), opts: opts === undefined ? undefined : { ...opts } };
    alerts.push(rec);
    allAlerts.push(rec);
    return true;
  },
};
const asksOwnerPing = (a) => !!(a.opts && (a.opts.pingOwner || a.opts.ping || a.opts.pingUserId));
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, deleteThreadNotification: async () => {} };

// Every JSON file the engine, modmail and notes read or write lives
// in memory, keyed by basename. Membership, tickets and application
// answers are in-memory maps too.
const mem = new Map();
const MEM_FILES = new Set(['conversations.json', 'conversations-log.json', 'modmail.json', 'modmail-log.json', 'staff-notes.json']);
const inMem = (f) => MEM_FILES.has(path.basename(String(f)));
const clone = (v) => JSON.parse(JSON.stringify(v));
const membership = new Map(); // `${g}:${u}` -> record
const seniorityClears = []; // `${g}:${u}` per clearSeniorityAssigned call
const ticketRows = new Map(); // `${g}:${u}` -> threadId
let membershipThrows = false;
// data/membership.json as a file: the promotion's exact restore reads
// the file itself and writes it through store.atomicWrite, so both
// land on the in-memory map here (never the real data/).
const membershipFileData = () => {
  const out = {};
  for (const [k, v] of membership) { const [g, u] = k.split(':'); (out[g] = out[g] || {})[u] = clone(v); }
  return out;
};
const realReadFileSync = fs.readFileSync;
fs.readFileSync = function readFileSyncStub(file, ...rest) {
  if (typeof file === 'string' && path.basename(file) === 'membership.json') return JSON.stringify(membershipFileData());
  return realReadFileSync.call(this, file, ...rest);
};
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  atomicWrite: (file, data) => {
    if (path.basename(String(file)) === 'membership.json') {
      membership.clear();
      for (const [g, users] of Object.entries(data || {})) for (const [u, v] of Object.entries(users || {})) membership.set(`${g}:${u}`, clone(v));
      return;
    }
    return inMem(file) ? mem.set(path.basename(file), clone(data)) : realStore.atomicWrite(file, data);
  },
  loadJsonSafe: (file, fallback, validate) => {
    if (!inMem(file)) return realStore.loadJsonSafe(file, fallback, validate);
    const k = path.basename(file);
    if (!mem.has(k)) return fallback();
    const v = clone(mem.get(k));
    if (validate && !validate(v)) return fallback();
    return v;
  },
  getMembership: (g) => {
    if (membershipThrows) throw new Error('membership file unreadable (injected)');
    const out = {};
    for (const [k, v] of membership) { const [gg, u] = k.split(':'); if (gg === g) out[u] = v; }
    return out;
  },
  setMembershipStanding: (g, u, standing, via) => { membership.set(`${g}:${u}`, { standing, at: Date.now(), via }); },
  clearMembershipStanding: (g, u) => { membership.delete(`${g}:${u}`); },
  clearSeniorityAssigned: (g, u) => { seniorityClears.push(`${g}:${u}`); },
  getApplicationAnswers: () => null,
  getTicket: (g, u) => ticketRows.get(`${g}:${u}`) || null,
  getTicketOwner: (g, id) => { for (const [k, v] of ticketRows) if (v === id) return k.split(':')[1]; return null; },
  setTicket: (g, u, id) => { ticketRows.set(`${g}:${u}`, id); },
  removeTicket: (g, u) => { ticketRows.delete(`${g}:${u}`); },
};
// The CC checklist entry and comp roster refresh the promotion
// queues: recorded, not run.
const ccEntries = [];
const ccPath = require.resolve('../src/cc-checklist');
const realCc = require('../src/cc-checklist');
require.cache[ccPath].exports = { ...realCc, addEntry: async (...a) => { ccEntries.push(a); } };

const { ChannelType, Collection, PermissionFlagsBits } = require('discord.js');
const config = require('../src/config');
const conversations = require('../src/conversations/conversations');
const modmail = require('../src/conversations/modmail');
const tickets = require('../src/conversations/tickets');
const { SIGNED } = conversations;

const GUILD_ID = config.guildId;
const CONTACT_ID = config.tickets.panelChannelId;
const MODMAIL_PARENT = config.modmail.parentChannelId;
const LOG_ID = config.modmail.logChannelId;
const STAFF_ROLES = config.roles.staff.map(String);
const DOORMAN = config.tickets.applyPingRoleId;

// ─── Fake Discord ─────────────────────────────────────────────────
const events = [];
function makeUser(id, username) {
  const u = {
    id, username, tag: `${username}#0001`, bot: false, sent: [], dmThrows: false,
    displayAvatarURL: () => null,
    send: async (p) => { if (u.dmThrows) throw Object.assign(new Error('Cannot send messages to this user'), { code: 50007 }); u.sent.push(p); return { id: 'dm' }; },
  };
  return u;
}

function makeWorld({ users = [] } = {}) {
  const directory = new Map(users.map((u) => [u.id, u]));
  const threads = new Map();
  const knobs = { createThrows: false, headerThrows: false, archiveThrows: false, lockThrows: false, fetchErr: new Map(), slowFirstSend: null };
  let n = 0;
  const makeThread = (id, parentId) => {
    const t = {
      id, parentId, archived: false, locked: false, sent: [], memberSet: new Set(), deleted: [],
      isThread: () => true,
      toString: () => `<#${id}>`,
      send: async (p) => {
        if (knobs.headerThrows && p.components && JSON.stringify(p.components.map((c) => c.toJSON())).includes(modmail.TEXT.headerTitle)) {
          throw new Error('Missing Permissions (injected)');
        }
        if (knobs.pingThrows && p.allowedMentions && Array.isArray(p.allowedMentions.roles)) throw new Error('Missing Permissions (injected)');
        if (knobs.slowFirstSend && knobs.slowFirstSend(p)) await new Promise((r) => setTimeout(r, 40));
        const msg = { id: `${id}-m${t.sent.length + 1}`, payload: p, delete: async () => { t.deleted.push(msg.id); } };
        t.sent.push(p);
        events.push(`send:${id}`);
        return msg;
      },
      members: {
        fetch: async () => new Map([...t.memberSet].map((m) => [m, { id: m }])),
        add: async (uid) => { t.memberSet.add(String(uid)); },
      },
      setArchived: async (v) => { if (v && knobs.archiveThrows) throw new Error('Missing Permissions (injected)'); events.push(`archive:${id}:${v}`); t.archived = v; },
      setLocked: async (v) => { if (v && knobs.lockThrows) throw new Error('Missing Permissions (injected)'); events.push(`lock:${id}:${v}`); t.locked = v; },
    };
    threads.set(id, t);
    return t;
  };
  const makeParent = (id) => {
    const p = {
      id, created: [],
      threads: {
        create: async (opts) => {
          if (knobs.createThrows) throw new Error('Missing Permissions (injected)');
          const t = makeThread(`thread${++n}`, id);
          p.created.push(opts);
          if (id === CONTACT_ID) parentCreated.push(opts);
          return t;
        },
      },
      send: async () => ({ id: 'panel' }),
      messages: { fetch: async () => { throw Object.assign(new Error('Unknown Message'), { code: 10008 }); } },
    };
    return p;
  };
  const parentCreated = [];
  const contact = makeParent(CONTACT_ID);
  const modmailParent = makeParent(MODMAIL_PARENT);
  const logSends = [];
  const logChannel = { id: LOG_ID, send: async (p) => { if (knobs.logThrows) throw new Error('log down'); logSends.push(p); return { id: 'log' }; } };
  const guild = {
    id: GUILD_ID, name: 'Oath Forsaken', iconURL: () => null,
    roles: { cache: new Collection() },
    channels: {
      cache: new Collection([[CONTACT_ID, contact]]),
      fetch: async (id) => { if (threads.has(id)) return threads.get(id); throw Object.assign(new Error('Unknown Channel'), { code: 10003 }); },
    },
    members: {
      cache: new Collection(),
      fetch: async (id) => {
        if (id === undefined) return new Collection();
        const user = directory.get(String(id));
        if (!user) throw new Error('Unknown Member');
        return { id: user.id, user, roles: { cache: new Collection() } };
      },
    },
  };
  const client = {
    channels: {
      fetch: async (id) => {
        if (knobs.fetchErr.has(id)) throw knobs.fetchErr.get(id);
        if (id === CONTACT_ID) return contact;
        if (id === MODMAIL_PARENT) return modmailParent;
        if (id === LOG_ID) return logChannel;
        if (threads.has(id)) return threads.get(id);
        throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
      },
    },
    guilds: { cache: new Collection([[GUILD_ID, guild]]) },
    users: { fetch: async (id) => { const u = directory.get(String(id)); if (!u) throw new Error('Unknown User'); return u; } },
  };
  return { client, guild, contact, modmailParent, threads, makeThread, knobs, logSends, parentCreated, directory };
}

function staffMember(id = '100000000000000001') {
  return { id, roles: { cache: new Collection([[STAFF_ROLES[0], { id: STAFF_ROLES[0] }]]) }, permissions: { has: () => false } };
}
function plainMember(id) {
  return { id, roles: { cache: new Collection() }, permissions: { has: () => false } };
}
const STAFFER = { id: '100000000000000001', username: 'staffer-fake', displayAvatarURL: () => 'https://cdn.example/staffer-fake.png' };

function dm(world, user, content, extra = {}) {
  return { author: user, client: world.client, channel: { type: ChannelType.DM, isThread: () => false }, attachments: new Map(), content, guild: null, member: null, ...extra };
}
function threadMsg(world, thread, author, member, content) {
  const msg = {
    author, member, client: world.client, guild: world.guild, content, attachments: new Map(),
    channel: thread, deleted: false,
    delete: async () => { msg.deleted = true; },
  };
  return msg;
}
function panelTap(world, user, kind) {
  const calls = { reply: [], editReply: [], deferReply: 0 };
  return {
    calls, customId: `ticket:create:${kind}`, guildId: GUILD_ID, guild: world.guild, client: world.client, user,
    member: plainMember(user.id),
    reply: async (p) => { calls.reply.push(p); },
    deferReply: async () => { calls.deferReply++; },
    editReply: async (p) => { calls.editReply.push(typeof p === 'string' ? { content: p } : p); },
  };
}
function buttonTap(world, customId, channel, { staff = true, user = STAFFER } = {}) {
  const calls = { reply: [], followUp: [], deferUpdate: 0, markers: [] };
  return {
    calls, customId, channel, user, client: world.client, guild: world.guild,
    member: staff ? staffMember(user.id) : plainMember(user.id),
    deferUpdate: async () => { calls.deferUpdate++; events.push('deferUpdate'); },
    reply: async (p) => { calls.reply.push(p); },
    followUp: async (p) => {
      calls.followUp.push(p);
      events.push(`followUp:${p.ephemeral ? 'ephemeral' : 'public'}`);
      const m = { id: `fu${calls.followUp.length}`, deleted: false, delete: async () => { m.deleted = true; } };
      calls.markers.push(m);
      return m;
    },
  };
}

const convStore = () => (mem.get('conversations.json') || { conversations: {} }).conversations;
const convLog = (uid) => ((mem.get('conversations-log.json') || {})[uid]) || [];
const keyIs = (k) => alerts.find((a) => a.key === k);
// The opening ping is the one post whose allowedMentions lists
// roles (Dec 20, 2026 ruling: staff roles only, never the member;
// Dec 26, 2026: a test-account open lists nobody at all instead,
// which is how the helper tells the two apart).
const isPing = (p) => !!(p && p.allowedMentions && Array.isArray(p.allowedMentions.roles));
const isHeader = (p) => partsOf(p).includes(`## ${modmail.TEXT.headerTitle}`);
const relayDescs = (t) => t.sent.filter((p) => p.components && !isHeader(p) && !isPing(p) && partsOf(p).length > 1 && partsOf(p)[0].startsWith('**')).map((p) => partsOf(p)[1]);
const flush = () => new Promise((r) => setImmediate(r));

let passed = 0; let failed = 0; const queue = [];
const test = (name, fn) => queue.push(async () => {
  alerts.length = 0; mem.clear(); membership.clear(); ticketRows.clear(); events.length = 0; ccEntries.length = 0;
  seniorityClears.length = 0;
  membershipThrows = false;
  try {
    await fn();
    // Every alert this test raised: none asks for an owner ping.
    for (const a of alerts) assert.ok(!asksOwnerPing(a), `alert ${a.key} asks for an owner ping: ${JSON.stringify(a.opts)}`);
    passed++; console.log(`ok - ${name}`);
  } catch (e) { failed++; console.log(`FAIL - ${name}: ${e.stack || e.message}`); }
});

// ─── Reply-as tap factory: buttonTap plus the header update ─────
// The toggle answers with interaction.update (the rebuilt header)
// and an ephemeral followUp naming the new state.
const STAFFER2 = { id: '100000000000000002', username: 'second-fake', displayAvatarURL: () => 'https://cdn.example/second-fake.png' };
function replyAsTap(world, thread, { user = STAFFER, displayName = 'Fake Staffer', staff = true } = {}) {
  const calls = { reply: [], followUp: [], update: [], deferUpdate: 0 };
  return {
    calls, customId: `conv:replyas:${thread.id}`, channel: thread, user, client: world.client, guild: world.guild,
    member: staff ? { ...staffMember(user.id), displayName } : plainMember(user.id),
    deferUpdate: async () => { calls.deferUpdate++; },
    update: async (p) => { calls.update.push(p); },
    reply: async (p) => { calls.reply.push(p); },
    followUp: async (p) => { calls.followUp.push(p); return { id: 'fu', delete: async () => {} }; },
  };
}
const replyAsButton = (p) => rowsOf(p)[0].components.find((b) => b.custom_id.startsWith('conv:replyas:'));
const dmHeads = (u) => u.sent.filter((p) => p.components).map((p) => partsOf(p)[0]);
// The corner picture of the member's latest DM card: the section's
// thumbnail URL, or null when the card carries no picture.
const dmThumb = (u) => {
  const p = u.sent.filter((x) => x.components).at(-1);
  if (!p) return null;
  const sec = contJson(p).components.find((c) => c.type === 9);
  return sec && sec.accessory && sec.accessory.media ? sec.accessory.media.url : null;
};

// ════════════════════════════════════════════════════════════════
// 1. Pure helpers: the label and the member-side author
// ════════════════════════════════════════════════════════════════
test('pure: the label reads Staff until a record names someone; the author names only that replier', () => {
  assert.strictEqual(conversations.replyAsLabel(null), 'Replying as: Staff');
  assert.strictEqual(conversations.replyAsLabel({}), 'Replying as: Staff');
  assert.strictEqual(conversations.replyAsLabel({ replyAs: null }), 'Replying as: Staff');
  const rec = { replyAs: { staffId: '100000000000000001', name: 'Fake Staffer' } };
  assert.strictEqual(conversations.replyAsLabel(rec), 'Replying as: Fake Staffer');
  assert.strictEqual(conversations.dmAuthorFor(rec, '100000000000000001'), 'Fake Staffer', 'the bare name, no shared name after it');
  assert.strictEqual(conversations.dmAuthorFor(rec, '100000000000000002'), null, 'another staff member is never named by the setting');
  assert.strictEqual(conversations.dmAuthorFor({}, '100000000000000001'), null);
  assert.strictEqual(conversations.dmAuthorFor(null, '100000000000000001'), null);
  const row = conversations.headerRow('threadX', rec);
  const btns = row.toJSON().components;
  assert.deepStrictEqual(btns.map((b) => b.custom_id), ['conv:close:threadX', 'conv:notes:threadX', 'conv:replyas:threadX']);
  assert.strictEqual(btns[2].label, 'Replying as: Fake Staffer');
  assert.strictEqual(conversations.headerRow('threadX', {}).toJSON().components[2].label, 'Replying as: Staff');
});

// ════════════════════════════════════════════════════════════════
// 2. The whole flow in the fake world
// ════════════════════════════════════════════════════════════════
test('flow: anonymous first, named after the tap, only for the tapper, off on the second tap', async () => {
  const m = makeUser('300000000000000101', 'fake-rue');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'please help'));
  const t = w.threads.get('thread1');
  assert.ok(t && convStore()[t.id], 'conversation open');
  assert.strictEqual(convStore()[t.id].replyAs, undefined, 'a new record carries no setting');
  const header = t.sent.find((p) => isHeader(p));
  assert.strictEqual(replyAsButton(header).label, 'Replying as: Staff', 'the header button starts on Staff');

  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'first answer'));
  assert.strictEqual(dmHeads(m).at(-1), '**Oath Forsaken Staff**', 'anonymous before any tap');
  assert.strictEqual(dmThumb(m), null, 'the anonymous card carries no picture');

  const tap = replyAsTap(w, t);
  await conversations.handleConversationButton(tap);
  assert.deepStrictEqual(convStore()[t.id].replyAs, { staffId: STAFFER.id, name: 'Fake Staffer' }, 'the setting lives on the conversation record');
  assert.strictEqual(tap.calls.update.length, 1, 'the header is updated in the tap');
  assert.strictEqual(replyAsButton(tap.calls.update[0]).label, 'Replying as: Fake Staffer', 'the button shows the new setting at once');
  assert.deepStrictEqual(tap.calls.followUp, [{ content: 'Your replies in this conversation now land as Fake Staffer.', ephemeral: true }]);

  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'second answer'));
  assert.strictEqual(dmHeads(m).at(-1), '**Fake Staffer**', 'the tapper lands named, the bare name alone');
  assert.strictEqual(dmThumb(m), 'https://cdn.example/staffer-fake.png', 'the named card carries the replier own picture');
  const mirror = t.sent.filter((p) => p.components && partsOf(p)[0] === '**staffer-fake**').at(-1);
  assert.ok(mirror, 'the thread mirror still carries the true author, named setting or not');

  await conversations.handleMessage(threadMsg(w, t, STAFFER2, staffMember(STAFFER2.id), 'from the second staffer'));
  assert.strictEqual(dmHeads(m).at(-1), '**Oath Forsaken Staff**', 'a reply from anyone else stays anonymous');
  assert.strictEqual(dmThumb(m), null, 'and carries no picture');

  const tap2 = replyAsTap(w, t);
  await conversations.handleConversationButton(tap2);
  assert.strictEqual(convStore()[t.id].replyAs, null, 'the tapper taps again and the setting is off');
  assert.strictEqual(replyAsButton(tap2.calls.update[0]).label, 'Replying as: Staff');
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'third answer'));
  assert.strictEqual(dmHeads(m).at(-1), '**Oath Forsaken Staff**', 'anonymous again once off');
  assert.strictEqual(dmThumb(m), null, 'and the picture is gone with the name');
});

test('takeover: a second staff member tapping takes the setting over; the first staffer is anonymous again', async () => {
  const m = makeUser('300000000000000102', 'fake-sam');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'help please'));
  const t = w.threads.get('thread1');
  await conversations.handleConversationButton(replyAsTap(w, t));
  const take = replyAsTap(w, t, { user: STAFFER2, displayName: 'Second Fake' });
  await conversations.handleConversationButton(take);
  assert.deepStrictEqual(convStore()[t.id].replyAs, { staffId: STAFFER2.id, name: 'Second Fake' });
  assert.strictEqual(replyAsButton(take.calls.update[0]).label, 'Replying as: Second Fake');
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'from the first staffer'));
  assert.strictEqual(dmHeads(m).at(-1), '**Oath Forsaken Staff**');
  assert.strictEqual(dmThumb(m), null);
  await conversations.handleMessage(threadMsg(w, t, STAFFER2, staffMember(STAFFER2.id), 'from the second staffer'));
  assert.strictEqual(dmHeads(m).at(-1), '**Second Fake**');
  assert.strictEqual(dmThumb(m), 'https://cdn.example/second-fake.png', 'the takeover name carries the second staffer picture');
});

test('reset: a brand-new conversation starts on Staff; a reopened one keeps its setting (the same conversation); another open conversation is untouched', async () => {
  const a = makeUser('300000000000000103', 'fake-tia');
  const b = makeUser('300000000000000104', 'fake-uma');
  const w = makeWorld({ users: [a, b] });
  await conversations.handleMessage(dm(w, a, 'first conversation'));
  const t1 = w.threads.get('thread1');
  await conversations.handleConversationButton(replyAsTap(w, t1));
  assert.ok(convStore()[t1.id].replyAs, 'named in the first conversation');

  await conversations.handleMessage(dm(w, b, 'a different member'));
  const t2 = w.threads.get('thread2');
  assert.strictEqual(convStore()[t2.id].replyAs, undefined, 'another conversation carries no setting');
  assert.strictEqual(replyAsButton(t2.sent.find((p) => isHeader(p))).label, 'Replying as: Staff');

  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t1.id}`, t1));
  assert.ok(conversations.isClosedRecord(convStore()[t1.id]), 'the first conversation is closed (soft close)');
  await conversations.handleMessage(dm(w, a, 'me again'));
  // The reply revives the SAME conversation (Dec 26, 2026), so the
  // setting stands with it: the no-carry-over rule guards a name
  // crossing into a DIFFERENT conversation, and a brand-new record
  // (above, and the other member's) still starts on Staff.
  assert.strictEqual(w.threads.get('thread3'), undefined, 'no new thread: the same conversation revived');
  assert.ok(!conversations.isClosedRecord(convStore()[t1.id]), 'open again');
  assert.ok(convStore()[t1.id].replyAs, 'the setting stands in the same conversation');
  await conversations.handleMessage(threadMsg(w, t1, STAFFER, staffMember(), 'fresh answer'));
  assert.strictEqual(dmHeads(a).at(-1), '**Fake Staffer**', 'the tapper still lands named after the reopen');
});

test('gates: a non-staff tap is refused and changes nothing; a tap on a closed conversation answers plainly', async () => {
  const m = makeUser('300000000000000105', 'fake-val');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'hello'));
  const t = w.threads.get('thread1');
  const bad = replyAsTap(w, t, { staff: false, user: m });
  await conversations.handleConversationButton(bad);
  assert.deepStrictEqual(bad.calls.reply, [{ content: 'That button is for staff only.', ephemeral: true }]);
  assert.strictEqual(convStore()[t.id].replyAs, undefined);
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  const late = replyAsTap(w, t);
  await conversations.handleConversationButton(late);
  assert.deepStrictEqual(late.calls.reply, [{ content: conversations.TEXT.replyAsClosed, ephemeral: true }]);
  assert.strictEqual(late.calls.update.length, 0);
});

(async () => {
  for (const t of queue) await t();
  await flush();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
