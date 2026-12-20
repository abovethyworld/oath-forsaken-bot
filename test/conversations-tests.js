// Tests for the one conversation engine (src/conversations.js, merge
// session 2, Dec 20, 2026): two doors (the Contact Staff panel and a
// DM to the bot) and the staff start door into ONE thread shape, one
// store, one close path; the signed wording byte for byte; the
// cutover (old modmail and old ticket conversations finish on the
// old path); the Become a Member role-failure fix; and every step 11
// behaviour from the brief.
//
// Every test asserts BEHAVIOUR (what reached the member, the thread,
// Mod-Log, Bot Health, the stores) except where the brief names a
// discipline that only the source can show (the synchronous
// transcript write). Run with: node test/conversations-tests.js
// Stubs only: every store this touches is held in memory (no data/
// reads or writes), Bot Health is recorded, Discord is faked. Fake
// names only.
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// ─── Stubs, installed before anything requires the modules ───────
const alerts = [];
const healthPath = require.resolve('../src/bot-health');
const realHealth = require('../src/bot-health');
require.cache[healthPath].exports = {
  ...realHealth,
  alertHealth: async (client, key, text) => { alerts.push({ key, text: String(text) }); return true; },
};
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
const ticketRows = new Map(); // `${g}:${u}` -> threadId
let membershipThrows = false;
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  atomicWrite: (file, data) => (inMem(file) ? mem.set(path.basename(file), clone(data)) : realStore.atomicWrite(file, data)),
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
  clearSeniorityAssigned: () => {},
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
const conversations = require('../src/conversations');
const modmail = require('../src/modmail');
const tickets = require('../src/tickets');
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
        if (knobs.headerThrows && p.components && p.embeds && p.embeds[0] && p.embeds[0].data.title === modmail.TEXT.headerTitle) {
          throw new Error('Missing Permissions (injected)');
        }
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
const STAFFER = { id: '100000000000000001', username: 'staffer-fake', displayAvatarURL: () => null };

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
// The opening ping is the one post whose allowedMentions lists roles
// (Dec 20, 2026 ruling: staff roles only, never the member).
const isPing = (p) => !!(p && p.allowedMentions && Array.isArray(p.allowedMentions.roles));
const isHeader = (p) => !!(p.embeds && p.embeds[0] && p.embeds[0].data.title === modmail.TEXT.headerTitle);
const relayDescs = (t) => t.sent.filter((p) => p.embeds && p.embeds[0] && !isHeader(p) && !isPing(p)).map((p) => p.embeds[0].data.description);
const flush = () => new Promise((r) => setImmediate(r));

let passed = 0; let failed = 0; const queue = [];
const test = (name, fn) => queue.push(async () => {
  alerts.length = 0; mem.clear(); membership.clear(); ticketRows.clear(); events.length = 0; ccEntries.length = 0;
  membershipThrows = false;
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`FAIL - ${name}: ${e.stack || e.message}`); }
});

// ════════════════════════════════════════════════════════════════
// 1. Signed wording, byte for byte
// ════════════════════════════════════════════════════════════════
const SIGNED_LITERAL = {
  openedDm: 'You are now talking to Oath Forsaken staff. Send your messages here. Staff will see them and reply here.',
  failureNotice: 'Your message didn\'t reach staff. Try again in a few minutes, or use the Contact Staff panel in the server.',
  panelTitle: '⛧ Contact Staff ⛧',
  panelBody: '**⚠️ Report**\n⛧ Someone breaking the rules, or something wrong in the server? Tell staff what happened.\n\n**💬 Inquiry**\n⛧ Ask staff anything about the clan or the server.\n\n**🏆 Claim Reward**\n⛧ Won an event? Claim your prize from staff.\n\n**⬆️ Become a Member**\n⛧ Currently a guest? Pick your account type to become a member.\n\nEach button opens a private thread that only you and staff can see.',
  buttons: ['Report', 'Inquiry', 'Claim Reward', 'Become a Member'],
  cards: {
    report: ['⚠️ Report', 'Tell staff what happened. Say who was involved and when it happened. Add any proof you have.\n\nStaff will reply in this thread.'],
    inquiry: ['💬 Inquiry', 'Ask your question below.\n\nStaff will reply in this thread.'],
    claim: ['🏆 Claim Reward', 'Tell staff what you won and which event it was from.\n\nStaff will reply in this thread.'],
  },
  staffOpened: 'Staff have opened a conversation with you. Anything you send here goes to them.',
};

test('signed wording: every string in the engine matches the signed file byte for byte', async () => {
  assert.strictEqual(SIGNED.openedDm, SIGNED_LITERAL.openedDm);
  assert.strictEqual(SIGNED.failureNotice, SIGNED_LITERAL.failureNotice);
  assert.strictEqual(SIGNED.panelTitle, SIGNED_LITERAL.panelTitle);
  assert.strictEqual(SIGNED.panelBody, SIGNED_LITERAL.panelBody);
  assert.deepStrictEqual(Object.values(SIGNED.buttons), SIGNED_LITERAL.buttons);
  for (const [k, [title, desc]] of Object.entries(SIGNED_LITERAL.cards)) {
    assert.strictEqual(SIGNED.cards[k].title, title, `${k} title`);
    assert.strictEqual(SIGNED.cards[k].description, desc, `${k} description`);
    assert.ok(desc.endsWith('Staff will reply in this thread.'), `${k} ends with the amended line`);
  }
  assert.strictEqual(SIGNED.staffOpened, SIGNED_LITERAL.staffOpened);
  // And against the signed file itself, where this machine has it.
  const candidates = [process.env.SIGNED_WORDING_FILE,
    path.join(os.homedir(), 'work', 'conversations-signed-wording.md'),
    path.join(os.homedir(), 'workspace', 'perf-improvement', 'conversations-signed-wording.md')].filter(Boolean);
  const file = candidates.find((f) => fs.existsSync(f));
  if (file) {
    const md = fs.readFileSync(file, 'utf8');
    const all = [SIGNED.openedDm, SIGNED.failureNotice, SIGNED.panelTitle, SIGNED.panelBody, SIGNED.staffOpened,
      `Button labels (unchanged): ${Object.values(SIGNED.buttons).join(' / ')}`,
      ...Object.values(SIGNED.cards).flatMap((c) => [c.title, c.description])];
    for (const s of all) assert.ok(md.includes(s), `signed file carries: ${JSON.stringify(s.slice(0, 60))}`);
    console.log(`    (checked against ${file})`);
  } else {
    console.log('    (signed wording file not on this machine; literal copies checked)');
  }
});

test('signed wording: the built payloads carry the signed strings (panel, cards, opening DM, failure notice, staff-opened line)', async () => {
  const p = conversations.panelPayload();
  const e = p.embeds[0].toJSON();
  assert.strictEqual(e.title, SIGNED_LITERAL.panelTitle);
  assert.strictEqual(e.description, SIGNED_LITERAL.panelBody);
  assert.deepStrictEqual(p.components[0].components.map((b) => b.toJSON().label), SIGNED_LITERAL.buttons);
  assert.deepStrictEqual(p.components[0].components.map((b) => b.toJSON().custom_id),
    ['ticket:create:report', 'ticket:create:inquiry', 'ticket:create:claim', 'ticket:create:member'], 'live button ids unchanged');
  for (const k of ['report', 'inquiry', 'claim']) {
    const c = conversations.buildKindCard(k).toJSON();
    assert.strictEqual(c.title, SIGNED_LITERAL.cards[k][0]);
    assert.strictEqual(c.description, SIGNED_LITERAL.cards[k][1]);
  }
  assert.strictEqual(conversations.buildOpenedDm(null).toJSON().description, SIGNED_LITERAL.openedDm);
  assert.strictEqual(modmail.TEXT.openedDmBody, SIGNED_LITERAL.openedDm, 'the old path sends the same signed text');
  assert.strictEqual(modmail.TEXT.openFailedDmBody, SIGNED_LITERAL.failureNotice, 'the old path sends the same signed text');
  // No DRAFT comments left on the signed texts.
  for (const f of ['modmail.js', 'conversations.js', 'tickets.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    for (const line of src.split('\n')) {
      if (/openedDmBody|openFailedDmBody/.test(line)) assert.ok(!/DRAFT/.test(line), `${f}: ${line.trim()}`);
    }
    assert.ok(!/DRAFT \(Dec 10, 2026\): the ONE system-written/.test(src) && !/DRAFT \(Dec 16, 2026, security hunt B-5\)/.test(src), `${f}: signed-text DRAFT comments removed`);
  }
});

// ════════════════════════════════════════════════════════════════
// 2. Doors, one conversation per member
// ════════════════════════════════════════════════════════════════
test('panel door: private staff-only thread under Contact Staff, staff roles only in the ping, Doorman never, card carries the kind; member gets the signed opening DM', async () => {
  const m = makeUser('300000000000000001', 'fake-ana');
  const w = makeWorld({ users: [m] });
  const i = panelTap(w, m, 'report');
  await tickets.handleTicketButton(i);
  assert.strictEqual(w.parentCreated.length, 1, 'one thread, under Contact Staff');
  const opts = w.parentCreated[0];
  assert.strictEqual(opts.type, ChannelType.PrivateThread);
  assert.strictEqual(opts.invitable, false);
  assert.strictEqual(opts.autoArchiveDuration, 10080, 'auto-archives after 7 days');
  const t = w.threads.get('thread1');
  assert.strictEqual(t.parentId, CONTACT_ID);
  assert.ok(!t.memberSet.has(m.id), 'the member is NOT added to the thread (Dec 20, 2026 ruling)');
  const ping = t.sent[0];
  assert.ok(isPing(ping), 'the first post is the ping');
  assert.strictEqual(ping.content, STAFF_ROLES.map((r) => `<@&${r}>`).join(' '));
  assert.ok(!ping.content.includes(m.id), 'the member is never named in the ping');
  assert.deepStrictEqual(ping.allowedMentions, { users: [], roles: STAFF_ROLES }, 'exactly the staff roles');
  assert.ok(!ping.content.includes(DOORMAN) || STAFF_ROLES.includes(DOORMAN), 'Doorman is never pinged');
  assert.strictEqual(ping.embeds[0].toJSON().title, '⚠️ Report');
  assert.ok(isHeader(t.sent[1]), 'then the header');
  const ids = t.sent[1].components[0].components.map((b) => b.toJSON().custom_id);
  assert.deepStrictEqual(ids, [`conv:close:${t.id}`, `conv:notes:${t.id}`], 'Close and Notes, keyed to the thread');
  assert.strictEqual(m.sent.length, 1, 'the panel door sends the member one DM');
  assert.strictEqual(m.sent[0].embeds[0].toJSON().description, SIGNED_LITERAL.openedDm, 'the signed opening DM, word for word');
  assert.deepStrictEqual(m.sent[0].allowedMentions, { parse: [] });
  assert.deepStrictEqual(i.calls.editReply, [{ content: `Ticket created: <#${t.id}>` }]);
  const rec = convStore()[t.id];
  assert.deepStrictEqual({ userId: rec.userId, door: rec.door, kind: rec.kind }, { userId: m.id, door: 'panel', kind: 'report' });
  assert.strictEqual(ticketRows.size, 0, 'the old ticket store is never written');
});

test('cross-door: panel then DM -> ONE conversation, the DM relays into the panel thread; DM then panel -> pointed at the existing thread', async () => {
  const a = makeUser('300000000000000002', 'fake-bea');
  const b = makeUser('300000000000000003', 'fake-cal');
  const w = makeWorld({ users: [a, b] });
  await tickets.handleTicketButton(panelTap(w, a, 'inquiry'));
  await conversations.handleMessage(dm(w, a, 'also, one more thing'));
  assert.strictEqual(w.parentCreated.length, 1, 'no second thread');
  assert.deepStrictEqual(relayDescs(w.threads.get('thread1')), ['also, one more thing']);
  assert.strictEqual(Object.keys(convStore()).length, 1);
  // DM first, panel second.
  await conversations.handleMessage(dm(w, b, 'hello staff'));
  assert.strictEqual(w.parentCreated.length, 2);
  const tb = w.threads.get('thread2');
  assert.strictEqual(b.sent[0].embeds[0].toJSON().description, SIGNED_LITERAL.openedDm, 'the DM door gets the one opening DM');
  const i = panelTap(w, b, 'claim');
  await tickets.handleTicketButton(i);
  assert.strictEqual(w.parentCreated.length, 2, 'the panel opened nothing new');
  assert.deepStrictEqual(i.calls.editReply, [{ content: `You already have an open ticket: <#${tb.id}>` }]);
  assert.strictEqual(Object.keys(convStore()).length, 2, 'one record per member');
});

test('DM door: a DM starting with "!" is a card command, never a conversation; the owner\'s DMs are ignored', async () => {
  const m = makeUser('300000000000000004', 'fake-dee');
  const w = makeWorld({ users: [m] });
  for (const c of ['!kc zulrah', '/!kc vorkath', '   !total']) await conversations.handleMessage(dm(w, m, c));
  assert.strictEqual(w.parentCreated.length, 0);
  assert.strictEqual(m.sent.length, 0);
  const owner = makeUser(String(config.modmail.ownerUserId), 'fake-owner');
  await conversations.handleMessage(dm(w, owner, 'hi'));
  assert.strictEqual(w.parentCreated.length, 0);
});

test('replies ping nobody: member relays and staff mirrors carry parse: []', async () => {
  const m = makeUser('300000000000000005', 'fake-eli');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'first'));
  await conversations.handleMessage(dm(w, m, 'second <@&123> @everyone'));
  const t = w.threads.get('thread1');
  const pings = t.sent.filter(isPing);
  assert.strictEqual(pings.length, 1, 'the opening ping only');
  for (const p of t.sent.filter((x) => !isPing(x))) assert.deepStrictEqual(p.allowedMentions, { parse: [] });
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'staff answer'));
  for (const p of t.sent.filter((x) => !isPing(x))) assert.deepStrictEqual(p.allowedMentions, { parse: [] });
  assert.deepStrictEqual(m.sent[m.sent.length - 1].allowedMentions, { parse: [] });
});

test('opening ping with no staff roles configured: still opens, pings nobody (never the member), Bot Health told', async () => {
  const m = makeUser('300000000000000006', 'fake-fay');
  const w = makeWorld({ users: [m] });
  const saved = config.roles.staff;
  config.roles.staff = [];
  try {
    await tickets.handleTicketButton(panelTap(w, m, 'inquiry'));
  } finally { config.roles.staff = saved; }
  const t = w.threads.get('thread1');
  assert.ok(t, 'the conversation opened');
  assert.strictEqual(t.sent[0].content, '', 'no role to name, and the member is never named');
  assert.strictEqual(t.sent[0].embeds[0].toJSON().title, '💬 Inquiry', 'the card still posts');
  assert.deepStrictEqual(t.sent[0].allowedMentions, { users: [], roles: [] });
  assert.ok(!t.memberSet.has(m.id), 'the member is not added');
  assert.ok(keyIs('conversations-ping-config-missing'), 'Bot Health alerted');
});

// ════════════════════════════════════════════════════════════════
// 3. Staff side: relay, anonymity, notes lines
// ════════════════════════════════════════════════════════════════
test('staff reply: delete-and-repost as the staff embed (real name in the thread), DM as "Oath Forsaken Staff"; // lines never relay', async () => {
  const m = makeUser('300000000000000007', 'fake-gus');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'help'));
  const t = w.threads.get('thread1');
  const before = m.sent.length;
  const msg = threadMsg(w, t, STAFFER, staffMember(), 'we can help');
  await conversations.handleMessage(msg);
  assert.ok(msg.deleted, 'the typed line was deleted');
  const mirror = t.sent[t.sent.length - 1].embeds[0].toJSON();
  assert.strictEqual(mirror.author.name, 'staffer-fake', 'real name in the thread');
  assert.strictEqual(mirror.description, 'we can help');
  const out = m.sent[m.sent.length - 1].embeds[0].toJSON();
  assert.strictEqual(out.author.name, 'Oath Forsaken Staff', 'anonymous in the DM');
  assert.ok(!JSON.stringify(m.sent[m.sent.length - 1]).includes('staffer-fake'));
  assert.strictEqual(m.sent.length, before + 1);
  const note = threadMsg(w, t, STAFFER, staffMember(), '// internal: check alts');
  await conversations.handleMessage(note);
  assert.strictEqual(m.sent.length, before + 1, '// line not relayed');
  assert.ok(!note.deleted);
  assert.deepStrictEqual(convLog(m.id).filter((e) => e.from === 'staff').map((e) => e.text), ['we can help']);
});

test('the member is never in the thread; a line from them there anyway is kept in the transcript, never relayed back', async () => {
  const m = makeUser('300000000000000008', 'fake-hal');
  const w = makeWorld({ users: [m] });
  await tickets.handleTicketButton(panelTap(w, m, 'inquiry'));
  const t = w.threads.get('thread1');
  assert.ok(!t.memberSet.has(m.id), 'not added');
  assert.strictEqual(m.sent.length, 1, 'the opening DM only');
  await conversations.handleMessage(threadMsg(w, t, m, plainMember(m.id), 'my question is this'));
  assert.strictEqual(m.sent.length, 1, 'nothing relayed back');
  assert.deepStrictEqual(convLog(m.id).filter((e) => e.from === 'user').map((e) => e.text), ['my question is this']);
});

// The modmail property (the owner, Dec 20, 2026: "That's not a mod mail
// then that's a ticket."): the thread is staff only on every door,
// and the member sees only what staff choose to send, by DM.
test('modmail property, every door: the member is never added, never pinged; their side is DMs; no // line or staff name ever reaches them', async () => {
  const pm = makeUser('300000000000000041', 'fake-pia');
  const dmu = makeUser('300000000000000042', 'fake-dov');
  const st = makeUser('300000000000000043', 'fake-sta');
  const w = makeWorld({ users: [pm, dmu, st] });
  // Panel door.
  await tickets.handleTicketButton(panelTap(w, pm, 'claim'));
  // DM door.
  await conversations.handleMessage(dm(w, dmu, 'hi staff'));
  // Staff start door.
  await conversations.handleStartModal({
    customId: `modmail:start:${st.id}`, user: STAFFER, member: staffMember(), guild: w.guild, client: w.client,
    fields: { getTextInputValue: () => '' },
    reply: async () => {}, deferReply: async () => {}, editReply: async () => {},
  });
  const pairs = [[pm, 'thread1'], [dmu, 'thread2'], [st, 'thread3']];
  for (const [u, tid] of pairs) {
    const t = w.threads.get(tid);
    assert.ok(t, `${tid} opened`);
    assert.ok(!t.memberSet.has(u.id), `${u.username} is never added to the thread`);
    const pings = t.sent.filter(isPing);
    assert.strictEqual(pings.length, 1, 'one opening ping');
    assert.ok(!pings[0].content.includes(u.id), 'the ping never names the member');
    assert.deepStrictEqual(pings[0].allowedMentions, { users: [], roles: STAFF_ROLES }, 'staff roles only');
    // Staff talk in the thread: a reply, then a // note.
    await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'an answer for you'));
    await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), '// secret staff note'));
    assert.ok(!t.memberSet.has(u.id), 'still not added after staff talk');
  }
  // The DM door member writes back by DM: it lands in the thread.
  await conversations.handleMessage(dm(w, dmu, 'thanks'));
  assert.ok(relayDescs(w.threads.get('thread2')).includes('thanks'), 'member DMs relay into the thread');
  // Panel door member writes back by DM too: same thread, no second one.
  await conversations.handleMessage(dm(w, pm, 'it was the raffle'));
  assert.ok(relayDescs(w.threads.get('thread1')).includes('it was the raffle'));
  assert.strictEqual(w.parentCreated.length, 3, 'one conversation per member');
  for (const [u] of pairs) {
    const blob = JSON.stringify(u.sent);
    assert.ok(!blob.includes('secret staff note') && !blob.includes('//'), `${u.username}: no // line reaches the member`);
    assert.ok(!blob.includes('staffer-fake'), `${u.username}: no staff real name reaches the member`);
    const replies = u.sent.filter((p) => JSON.stringify(p).includes('an answer for you'));
    assert.strictEqual(replies.length, 1, `${u.username}: the staff reply arrives once`);
    assert.strictEqual(replies[0].embeds[0].toJSON().author.name, 'Oath Forsaken Staff', 'only as the anonymous staff embed');
    for (const p of u.sent) {
      const e = p.embeds && p.embeds[0] && p.embeds[0].toJSON();
      assert.ok(e, 'everything the member gets is an embed');
      assert.ok(e.description === SIGNED_LITERAL.openedDm || e.author.name === 'Oath Forsaken Staff',
        'the member only ever gets the signed opening DM or the anonymous staff embed');
    }
  }
  assert.strictEqual(pm.sent[0].embeds[0].toJSON().description, SIGNED_LITERAL.openedDm, 'panel door: signed opening DM first');
  assert.strictEqual(dmu.sent[0].embeds[0].toJSON().description, SIGNED_LITERAL.openedDm, 'DM door: signed opening DM first');
  assert.strictEqual(st.sent[0].content, SIGNED.staffOpened, 'staff door: nothing until the first staff message, which carries the signed line');
});

test('panel door with closed DMs: the conversation opens, staff are told in the thread the opening DM did not arrive', async () => {
  const m = makeUser('300000000000000044', 'fake-cly');
  m.dmThrows = true;
  const w = makeWorld({ users: [m] });
  const i = panelTap(w, m, 'report');
  await tickets.handleTicketButton(i);
  const t = w.threads.get('thread1');
  assert.ok(t && convStore()[t.id], 'opened and recorded');
  assert.ok(!t.memberSet.has(m.id));
  assert.ok(t.sent.some((p) => p.content === modmail.TEXT.dmNotDelivered), 'the existing not-delivered notice, thread-side');
  assert.deepStrictEqual(i.calls.editReply, [{ content: `Ticket created: <#${t.id}>` }]);
});

test('source: the engine never adds the member to a thread', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations.js'), 'utf8');
  const adds = src.split('\n').filter((l) => /members\.add\(/.test(l));
  assert.strictEqual(adds.length, 1, 'one add, inside ensureStaffInThread');
  assert.ok(/members\.add\(id\)/.test(adds[0]), 'the add is the staff loop variable, never user.id');
  assert.ok(!/members\.add\((user|rec|message\.author|interaction\.user)/.test(src));
});

// ════════════════════════════════════════════════════════════════
// 4. Close: one path, keyed to the thread
// ════════════════════════════════════════════════════════════════
test('close: deferUpdate + public closing embed; locked and archived BEFORE the record goes; transcript to Mod-Log (DM door)', async () => {
  const m = makeUser('300000000000000009', 'fake-ivy');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'please help'));
  const t = w.threads.get('thread1');
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'done'));
  events.length = 0;
  const i = buttonTap(w, `conv:close:${t.id}`, t);
  await conversations.handleConversationButton(i);
  assert.strictEqual(i.calls.deferUpdate, 1);
  assert.strictEqual(i.calls.followUp.length, 1);
  assert.ok(!i.calls.followUp[0].ephemeral, 'the close confirmation is public');
  assert.strictEqual(i.calls.followUp[0].embeds[0].toJSON().description, 'Closed the modmail with fake-ivy.');
  assert.ok(t.locked && t.archived);
  assert.deepStrictEqual(events.slice(0, 4), ['deferUpdate', 'followUp:public', `lock:${t.id}:true`, `archive:${t.id}:true`]);
  assert.strictEqual(convStore()[t.id], undefined, 'record removed after the archive');
  assert.strictEqual(w.logSends.length, 1, 'transcript to Mod-Log');
  const file = w.logSends[0].files[0];
  const body = file.attachment.toString('utf8');
  assert.match(body, /please help/);
  assert.match(body, /\*\*\[.*\] Staff:\*\* done/);
  assert.deepStrictEqual(w.logSends[0].allowedMentions, { parse: [] });
});

test('close: the panel door posts its transcript to Mod-Log too', async () => {
  const m = makeUser('300000000000000010', 'fake-jo');
  const w = makeWorld({ users: [m] });
  await tickets.handleTicketButton(panelTap(w, m, 'claim'));
  const t = w.threads.get('thread1');
  await conversations.handleMessage(threadMsg(w, t, m, plainMember(m.id), 'I won the bingo'));
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  assert.strictEqual(w.logSends.length, 1);
  assert.match(w.logSends[0].files[0].attachment.toString('utf8'), /I won the bingo/);
});

test('close: a failed archive keeps the record, takes the marker down, tells the closer, alerts Bot Health with the member named', async () => {
  const m = makeUser('300000000000000011', 'fake-kai');
  const w = makeWorld({ users: [m] });
  await tickets.handleTicketButton(panelTap(w, m, 'inquiry'));
  const t = w.threads.get('thread1');
  w.knobs.archiveThrows = true;
  const i = buttonTap(w, `conv:close:${t.id}`, t);
  await conversations.handleConversationButton(i);
  assert.ok(convStore()[t.id], 'the record survives');
  assert.ok(i.calls.markers[0].deleted, 'the public closing marker was taken back down');
  assert.strictEqual(t.locked, false, 'unlocked again');
  const told = i.calls.followUp[1];
  assert.ok(told.ephemeral && told.content === conversations.TEXT.closeFailed, 'the closer is told');
  const a = keyIs(`conversations-close-failed:${m.id}`);
  assert.ok(a && a.text.includes(`<@${m.id}>`), 'alert names the member');
  assert.strictEqual(w.logSends.length, 0, 'no transcript for a close that did not happen');
  // And the Close button still works afterwards.
  w.knobs.archiveThrows = false;
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  assert.strictEqual(convStore()[t.id], undefined);
});

test('close: an old Close button closes only its own thread\'s conversation; nothing open answers ephemerally', async () => {
  const m = makeUser('300000000000000012', 'fake-lee');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'first time'));
  const t1 = w.threads.get('thread1');
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t1.id}`, t1));
  await conversations.handleMessage(dm(w, m, 'second time'));
  const t2 = w.threads.get('thread2');
  assert.ok(t2 && convStore()[t2.id], 'a new conversation is open');
  const old = buttonTap(w, `conv:close:${t1.id}`, t1);
  await conversations.handleConversationButton(old);
  assert.ok(convStore()[t2.id], 'the newer conversation is untouched');
  assert.strictEqual(t2.archived, false);
  assert.strictEqual(old.calls.followUp.length, 1);
  assert.ok(old.calls.followUp[0].ephemeral, 'nothing-open answer is ephemeral');
  assert.strictEqual(old.calls.followUp[0].content, 'There is no open conversation with that member to close.');
});

test('close and notes are staff only', async () => {
  const m = makeUser('300000000000000013', 'fake-max');
  const w = makeWorld({ users: [m] });
  await tickets.handleTicketButton(panelTap(w, m, 'inquiry'));
  const t = w.threads.get('thread1');
  for (const id of [`conv:close:${t.id}`, `conv:notes:${t.id}`]) {
    const i = buttonTap(w, id, t, { staff: false, user: m });
    await conversations.handleConversationButton(i);
    assert.deepStrictEqual(i.calls.reply, [{ content: 'That button is for staff only.', ephemeral: true }]);
  }
  assert.ok(convStore()[t.id]);
});

// ════════════════════════════════════════════════════════════════
// 5. Notes in the thread
// ════════════════════════════════════════════════════════════════
test('notes: staff see the member\'s notes ephemerally from the one notes store; none -> a plain line; nothing reaches the member', async () => {
  const m = makeUser('300000000000000014', 'fake-ned');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'hi'));
  const t = w.threads.get('thread1');
  let i = buttonTap(w, `conv:notes:${t.id}`, t);
  await conversations.handleConversationButton(i);
  assert.strictEqual(i.calls.reply[0].ephemeral, true);
  assert.strictEqual(i.calls.reply[0].embeds[0].toJSON().description, 'No notes.');
  mem.set('staff-notes.json', { nextId: 2, byUser: { [m.id]: [{ id: 1, authorId: STAFFER.id, authorTag: 'staffer-fake', text: 'SECRET-NOTE-TEXT warned for spam', at: Date.now(), postId: null, attachmentName: null }] } });
  i = buttonTap(w, `conv:notes:${t.id}`, t);
  await conversations.handleConversationButton(i);
  assert.strictEqual(i.calls.reply[0].ephemeral, true);
  assert.match(i.calls.reply[0].embeds[0].toJSON().description, /SECRET-NOTE-TEXT/);
  const memberSees = JSON.stringify(m.sent) + JSON.stringify(t.sent);
  assert.ok(!memberSees.includes('SECRET-NOTE-TEXT'), 'notes never in a DM or a thread post');
  assert.deepStrictEqual(mem.get('staff-notes.json').byUser[m.id].length, 1, 'read-only');
});

// ════════════════════════════════════════════════════════════════
// 6. Become a Member: a failed role swap is never a welcome
// ════════════════════════════════════════════════════════════════
function promoWorld(member, failOn) {
  const held = new Collection([[config.recruit.types.guest.roleId, { id: config.recruit.types.guest.roleId }]]);
  const generalSends = [];
  const guild = {
    id: GUILD_ID,
    roles: { cache: { get: (id) => ({ id }) } },
    channels: { cache: { get: () => ({ send: async (p) => { generalSends.push(p); } }) } },
  };
  const gm = {
    id: member.id,
    roles: {
      cache: held,
      add: async (id) => { if (failOn(id, 'add')) throw new Error('Missing Permissions (injected)'); held.set(id, { id }); },
      remove: async (id) => { if (failOn(id, 'remove')) throw new Error('Missing Permissions (injected)'); held.delete(id); },
    },
  };
  const replies = [];
  const i = {
    customId: 'member:pick:ironman', guild, guildId: GUILD_ID, member: gm, user: member, client: {},
    reply: async (p) => replies.push(p), update: async (p) => replies.push(p),
    deferReply: async () => {}, deferUpdate: async () => {}, editReply: async (p) => replies.push(p),
  };
  return { i, held, generalSends, replies };
}

test('Become a Member: a failed Member add removes nothing, says no "Welcome aboard", claims no promotion, alerts with the member named', async () => {
  const u = makeUser('300000000000000015', 'fake-ora');
  membership.set(`${GUILD_ID}:${u.id}`, { standing: 'guest', at: 1, via: 'approval' });
  const pw = promoWorld(u, (id, op) => op === 'add' && id === config.roles.member);
  await tickets.handleMemberButton(pw.i);
  const text = JSON.stringify(pw.replies);
  assert.ok(!text.includes('Welcome aboard'), 'no welcome');
  assert.strictEqual(pw.replies[pw.replies.length - 1].content, 'Something went wrong. Try again.');
  assert.ok(pw.held.has(config.recruit.types.guest.roleId), 'Guest was NOT stripped');
  assert.strictEqual(membership.get(`${GUILD_ID}:${u.id}`).standing, 'guest', 'standing put back, no promotion claimed');
  assert.strictEqual(pw.generalSends.length, 0, 'no #general welcome');
  assert.strictEqual(ccEntries.length, 0, 'no checklist entry');
  const a = keyIs(`promotion-roles-failed:${u.id}`);
  assert.ok(a && a.text.includes(`<@${u.id}>`) && a.text.includes('add Member'));
});

test('Become a Member: a failed later swap (label add) is still no welcome; no prior standing -> record cleared', async () => {
  const u = makeUser('300000000000000016', 'fake-pip');
  const pw = promoWorld(u, (id, op) => op === 'add' && id === config.recruit.types.iron.roleId);
  await tickets.handleMemberButton(pw.i);
  assert.ok(!JSON.stringify(pw.replies).includes('Welcome aboard'));
  assert.strictEqual(membership.has(`${GUILD_ID}:${u.id}`), false, 'no standing record claims a promotion');
  assert.ok(keyIs(`promotion-roles-failed:${u.id}`));
});

test('Become a Member: the happy path still welcomes and records member standing', async () => {
  const u = makeUser('300000000000000017', 'fake-quin');
  const pw = promoWorld(u, () => false);
  await tickets.handleMemberButton(pw.i);
  assert.match(pw.replies[pw.replies.length - 1].content, /^Welcome aboard!/);
  assert.strictEqual(membership.get(`${GUILD_ID}:${u.id}`).standing, 'member');
  assert.strictEqual(alerts.length, 0);
});

// ════════════════════════════════════════════════════════════════
// 7. Cutover: old conversations finish on the old path
// ════════════════════════════════════════════════════════════════
test('cutover: an old-store modmail conversation still relays both ways and closes on the old path; the engine opens nothing', async () => {
  const m = makeUser('300000000000000018', 'fake-rae');
  const w = makeWorld({ users: [m] });
  const old = w.makeThread('old1', MODMAIL_PARENT);
  mem.set('modmail.json', { panelMessageId: null, conversations: { [m.id]: { threadId: 'old1', openedAt: Date.now() - 1000, openedBy: 'user' } } });
  await conversations.handleMessage(dm(w, m, 'still here'));
  assert.deepStrictEqual(relayDescs(old), ['still here'], 'the DM landed in the old thread');
  assert.strictEqual(w.parentCreated.length, 0, 'no engine thread');
  assert.deepStrictEqual(convStore(), {});
  // A panel tap points at the old conversation.
  const i = panelTap(w, m, 'report');
  await tickets.handleTicketButton(i);
  assert.deepStrictEqual(i.calls.editReply, [{ content: 'You already have an open ticket: <#old1>' }]);
  // Staff reply in the old thread relays on the old path.
  const before = m.sent.length;
  await conversations.handleMessage(threadMsg(w, old, STAFFER, staffMember(), 'old path reply'));
  assert.strictEqual(m.sent.length, before + 1);
  assert.strictEqual(m.sent[m.sent.length - 1].embeds[0].toJSON().description, 'old path reply');
  // Close on the old button.
  const replies = [];
  await modmail.handleModmailButton({
    customId: `modmail:close:${m.id}`, channel: old, client: w.client, user: STAFFER, member: staffMember(),
    reply: async (p) => replies.push(p),
  });
  assert.deepStrictEqual(mem.get('modmail.json').conversations, {}, 'old record closed on the old path');
  assert.strictEqual(old.archived, true);
  assert.strictEqual(w.logSends.length, 1, 'old path transcript to Mod-Log');
});

test('cutover: an old record whose thread is proven gone never reopens on the old system (no Modmail thread, no Doorman); the engine opens instead', async () => {
  const m = makeUser('300000000000000038', 'fake-lou');
  const w = makeWorld({ users: [m] });
  mem.set('modmail.json', { panelMessageId: null, conversations: { [m.id]: { threadId: 'gone1', openedAt: Date.now() - 1000, openedBy: 'user' } } });
  w.knobs.fetchErr.set('gone1', Object.assign(new Error('Unknown Channel'), { code: 10003 }));
  await conversations.handleMessage(dm(w, m, 'anyone there?'));
  assert.strictEqual(w.modmailParent.created.length, 0, 'nothing opened under the old Modmail channel');
  assert.strictEqual(w.parentCreated.length, 1, 'the engine opened under Contact Staff');
  const t = w.threads.get('thread1');
  assert.deepStrictEqual(relayDescs(t), ['anyone there?']);
  assert.ok(!JSON.stringify(t.sent).includes(`<@&${DOORMAN}>`) || STAFF_ROLES.includes(DOORMAN), 'no Doorman ping');
  assert.deepStrictEqual(mem.get('modmail.json').conversations, {}, 'the dead old record dropped, as the old system always did');
});

test('cutover: an old modmail Close button in a stale thread closes nothing of the member\'s live conversation', async () => {
  const m = makeUser('300000000000000019', 'fake-sol');
  const w = makeWorld({ users: [m] });
  const stale = w.makeThread('old0', MODMAIL_PARENT);
  w.makeThread('old1', MODMAIL_PARENT);
  mem.set('modmail.json', { panelMessageId: null, conversations: { [m.id]: { threadId: 'old1', openedAt: Date.now() } } });
  const replies = [];
  await modmail.handleModmailButton({
    customId: `modmail:close:${m.id}`, channel: stale, client: w.client, user: STAFFER, member: staffMember(),
    reply: async (p) => replies.push(p),
  });
  assert.ok(mem.get('modmail.json').conversations[m.id], 'the live old-store conversation survives');
  assert.strictEqual(replies[0].ephemeral, true);
  assert.strictEqual(w.logSends.length, 0);
});

test('cutover: an old open ticket blocks a new panel open and still closes on ticket:close; no old record is rewritten by the engine', async () => {
  const m = makeUser('300000000000000020', 'fake-tam');
  const w = makeWorld({ users: [m] });
  const tk = w.makeThread('tk1', CONTACT_ID);
  w.guild.channels.cache.set('tk1', tk);
  ticketRows.set(`${GUILD_ID}:${m.id}`, 'tk1');
  const i = panelTap(w, m, 'inquiry');
  await tickets.handleTicketButton(i);
  assert.deepStrictEqual(i.calls.editReply, [{ content: 'You already have an open ticket: <#tk1>' }]);
  assert.strictEqual(ticketRows.get(`${GUILD_ID}:${m.id}`), 'tk1', 'old record untouched');
  // Staff close it on the old path.
  const r = [];
  await tickets.handleTicketButton({
    customId: 'ticket:close', channel: tk, guildId: GUILD_ID, guild: w.guild, member: staffMember(),
    reply: async (p) => r.push(p), followUp: async (p) => r.push(p),
  });
  assert.strictEqual(ticketRows.size, 0, 'closed on the old path');
  assert.ok(tk.archived && tk.locked);
});

// ════════════════════════════════════════════════════════════════
// 8. Step 11 behaviours
// ════════════════════════════════════════════════════════════════
test('long messages relay: a 5,000-character DM is clamped to the embed limit and delivered', async () => {
  const m = makeUser('300000000000000021', 'fake-uma');
  const w = makeWorld({ users: [m] });
  const long = 'x'.repeat(3990);
  const attachments = new Map([['a1', { url: `https://cdn.example/${'y'.repeat(900)}.txt`, contentType: 'text/plain' }]]);
  await conversations.handleMessage(dm(w, m, long, { attachments }));
  const t = w.threads.get('thread1');
  const desc = relayDescs(t)[0];
  assert.ok(desc.length <= 4096, `clamped (${desc.length})`);
  assert.ok(desc.endsWith('…'));
  assert.ok(!m.sent.some((p) => p.content === SIGNED.failureNotice), 'no failure notice');
  // Staff side, same clamp.
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'z'.repeat(4000) + '\n' + 'w'.repeat(500)));
  const out = m.sent[m.sent.length - 1].embeds[0].toJSON().description;
  assert.ok(out.length <= 4096);
});

test('ordering: two quick DMs land in the thread in the order sent, even when the first post is slow', async () => {
  const m = makeUser('300000000000000022', 'fake-val');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'opener'));
  w.knobs.slowFirstSend = (p) => p.embeds && p.embeds[0] && p.embeds[0].data.description === 'one';
  await Promise.all([
    conversations.handleMessage(dm(w, m, 'one')),
    conversations.handleMessage(dm(w, m, 'two')),
  ]);
  assert.deepStrictEqual(relayDescs(w.threads.get('thread1')), ['opener', 'one', 'two']);
  // Staff side: quick staff lines reach the member in order.
  w.knobs.slowFirstSend = null;
  const t = w.threads.get('thread1');
  const slowUser = w.directory.get(m.id);
  const realSend = slowUser.send;
  slowUser.send = async (p) => { if (p.embeds[0].toJSON().description === 'A') await new Promise((r) => setTimeout(r, 40)); return realSend(p); };
  await Promise.all([
    conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'A')),
    conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'B')),
  ]);
  slowUser.send = realSend;
  const last2 = m.sent.slice(-2).map((p) => p.embeds[0].toJSON().description);
  assert.deepStrictEqual(last2, ['A', 'B']);
});

test('per-member alert keys: two members failing inside the hour each alert (the key carries the member id)', async () => {
  const a = makeUser('300000000000000023', 'fake-wyn');
  const b = makeUser('300000000000000024', 'fake-xia');
  const w = makeWorld({ users: [a, b] });
  w.knobs.createThrows = true;
  await conversations.handleMessage(dm(w, a, 'help'));
  await conversations.handleMessage(dm(w, b, 'help'));
  const keys = alerts.map((x) => x.key);
  assert.ok(keys.includes(`conversations-open-failed:${a.id}`));
  assert.ok(keys.includes(`conversations-open-failed:${b.id}`));
  assert.strictEqual(a.sent[0].content, SIGNED.failureNotice, 'member told, signed wording');
  assert.strictEqual(b.sent[0].content, SIGNED.failureNotice);
  // Relay failures key per member too.
  w.knobs.createThrows = false;
  await conversations.handleMessage(dm(w, a, 'open now'));
  const t = w.threads.get('thread1');
  const realSend = t.send;
  t.send = async () => { throw new Error('send failed (injected)'); };
  await conversations.handleMessage(dm(w, a, 'lost'));
  t.send = realSend;
  assert.ok(keyIs(`conversations-relay-failed:${a.id}`));
  // And the old path's keys carry the id as well.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'modmail.js'), 'utf8');
  assert.ok(!/alertKey: 'modmail-(open|relay)-failed'/.test(src) && !/alertHealth\([^,]+, 'modmail-open-failed'/.test(src), 'no shared per-kind key left on the old path');
});

test('transcript log: load -> push -> write with no await between (the synchronous discipline)', async () => {
  for (const [f, fn] of [['conversations.js', 'function logLine('], ['modmail.js', 'function logLine(']]) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    const start = src.indexOf(fn);
    const body = src.slice(start, src.indexOf('\n}\n', start));
    assert.ok(start > 0 && body.includes('loadLog()') && body.includes('atomicWrite('), `${f}: logLine found`);
    assert.ok(!/\bawait\b|\basync\b/.test(body), `${f}: logLine never awaits`);
  }
  // Behaviour: lines from interleaved conversations are all kept.
  const a = makeUser('300000000000000025', 'fake-yan');
  const b = makeUser('300000000000000026', 'fake-zed');
  const w = makeWorld({ users: [a, b] });
  await Promise.all([1, 2, 3].flatMap((k) => [
    conversations.handleMessage(dm(w, a, `a${k}`)),
    conversations.handleMessage(dm(w, b, `b${k}`)),
  ]));
  assert.deepStrictEqual(convLog(a.id).filter((e) => e.from === 'user').map((e) => e.text), ['a1', 'a2', 'a3']);
  assert.deepStrictEqual(convLog(b.id).filter((e) => e.from === 'user').map((e) => e.text), ['b1', 'b2', 'b3']);
});

test('a member who leaves: nothing closes; a staff reply that cannot reach them shows as not delivered in the thread', async () => {
  const m = makeUser('300000000000000027', 'fake-abe');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'bye soon'));
  const t = w.threads.get('thread1');
  // The leave itself: index.js's member-leave handlers never touch
  // conversations.
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  const leave = idx.slice(idx.indexOf('Events.GuildMemberRemove'), idx.indexOf('Events.GuildMemberRemove') + 4000);
  assert.ok(!/conversations|modmail/.test(leave.split('client.on(')[0] + (leave.split('client.on(')[1] || '')), 'no close on leave');
  m.dmThrows = true; // shares no server with the bot any more
  const msg = threadMsg(w, t, STAFFER, staffMember(), 'are you there?');
  await conversations.handleMessage(msg);
  assert.strictEqual(t.sent[t.sent.length - 1].content, modmail.TEXT.dmNotDelivered);
  assert.ok(!msg.deleted, 'not mirrored as if sent');
  assert.ok(convStore()[t.id], 'still open');
  assert.ok(convLog(m.id).some((e) => e.from === 'system' && /not delivered/.test(e.text)));
});

test('standing lookup failure: header says "Lookup failed" and Bot Health is told, naming the member', async () => {
  const m = makeUser('300000000000000028', 'fake-bo');
  const w = makeWorld({ users: [m] });
  membershipThrows = true;
  await conversations.handleMessage(dm(w, m, 'hi'));
  const t = w.threads.get('thread1');
  const header = t.sent.find(isHeader).embeds[0].toJSON();
  assert.strictEqual(header.fields.find((f) => f.name === 'Standing').value, 'Lookup failed');
  const a = keyIs(`conversations-standing-failed:${m.id}`);
  assert.ok(a && a.text.includes(`<@${m.id}>`));
});

test('header failure: the conversation stays open and the alert says it CANNOT be closed from the thread', async () => {
  const m = makeUser('300000000000000029', 'fake-cy');
  const w = makeWorld({ users: [m] });
  w.knobs.headerThrows = true;
  await conversations.handleMessage(dm(w, m, 'hi'));
  const t = w.threads.get('thread1');
  assert.ok(convStore()[t.id], 'still recorded');
  assert.deepStrictEqual(relayDescs(t), ['hi'], 'the message still went in');
  const a = keyIs(`conversations-header-failed:${m.id}`);
  assert.ok(a && /CANNOT be closed/.test(a.text) && a.text.includes(`<@${m.id}>`));
  // The old path's header alert says the same now.
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'modmail.js'), 'utf8'), /CANNOT be closed from the thread/);
});

test('header shape: standing, past count across both logs with the most recent close', async () => {
  const m = makeUser('300000000000000030', 'fake-dot');
  const w = makeWorld({ users: [m] });
  const closedAt = Date.UTC(2026, 10, 5, 12);
  mem.set('modmail-log.json', { [m.id]: [{ at: closedAt - 1000, from: 'system', text: 'Conversation opened (by user).' }, { at: closedAt, from: 'system', text: 'Conversation closed by staff.' }] });
  membership.set(`${GUILD_ID}:${m.id}`, { standing: 'member', at: Date.UTC(2025, 0, 1), via: 'approval' });
  await conversations.handleMessage(dm(w, m, 'back again'));
  const header = w.threads.get('thread1').sent.find(isHeader).embeds[0].toJSON();
  assert.match(header.fields.find((f) => f.name === 'Standing').value, /^member since/);
  assert.strictEqual(header.fields.find((f) => f.name === 'Past modmails').value, `1, last closed <t:${Math.floor(closedAt / 1000)}:D>`);
  const h = conversations.historyFor(m.id);
  assert.deepStrictEqual(h, { count: 1, lastClosedAt: closedAt });
});

test('nothing relayable: a sticker-only DM with no text gets the failure notice and a per-member alert', async () => {
  const m = makeUser('300000000000000031', 'fake-eve');
  const w = makeWorld({ users: [m] });
  const stickers = new Collection([['s1', {}]]); // a sticker with no name: no text to carry
  await conversations.handleMessage(dm(w, m, '', { stickers }));
  assert.strictEqual(w.parentCreated.length, 0);
  assert.strictEqual(m.sent[0].content, SIGNED.failureNotice);
  assert.ok(keyIs(`conversations-relay-failed:${m.id}`));
  // A truly empty DM (nothing at all) is not answered.
  const n = makeUser('300000000000000032', 'fake-fin');
  w.directory.set(n.id, n);
  await conversations.handleMessage(dm(w, n, ''));
  assert.strictEqual(n.sent.length, 0);
});

test('staff-opened: the member gets nothing until the first staff message, which carries the signed staff-opened line once', async () => {
  const m = makeUser('300000000000000033', 'fake-gil');
  const w = makeWorld({ users: [m] });
  const edits = [];
  const modal = {
    customId: `modmail:start:${m.id}`, user: STAFFER, member: staffMember(), guild: w.guild, client: w.client,
    fields: { getTextInputValue: () => '' },
    reply: async (p) => edits.push(p), deferReply: async () => {}, editReply: async (p) => edits.push(p),
  };
  await conversations.handleStartModal(modal);
  const t = w.threads.get('thread1');
  assert.ok(t && t.parentId === CONTACT_ID, 'thread under Contact Staff');
  assert.ok(isPing(t.sent[0]) && t.sent[0].content === STAFF_ROLES.map((r) => `<@&${r}>`).join(' '), 'same ping rule: staff roles only');
  assert.ok(!t.sent[0].content.includes(m.id) && !t.memberSet.has(m.id), 'the member is neither named nor added');
  assert.ok(isHeader(t.sent[1]));
  assert.strictEqual(m.sent.length, 0, 'nothing sent to the member yet');
  assert.strictEqual(convStore()[t.id].door, 'staff');
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'hello from staff'));
  assert.strictEqual(m.sent.length, 1);
  assert.strictEqual(m.sent[0].content, SIGNED.staffOpened, 'the signed line rides with the first staff message');
  assert.strictEqual(m.sent[0].embeds[0].toJSON().description, 'hello from staff');
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'second'));
  assert.strictEqual(m.sent[1].content, undefined, 'once only');
  assert.strictEqual(convStore()[t.id].staffLinePending, false);
});

test('staff-opened with a first message: the line rides with it; a second start for the same member points at the open one', async () => {
  const m = makeUser('300000000000000034', 'fake-hob');
  const w = makeWorld({ users: [m] });
  const edits = [];
  const modal = (msg) => ({
    customId: `modmail:start:${m.id}`, user: STAFFER, member: staffMember(), guild: w.guild, client: w.client,
    fields: { getTextInputValue: () => msg },
    reply: async (p) => edits.push(p), deferReply: async () => {}, editReply: async (p) => edits.push(p),
  });
  await conversations.handleStartModal(modal('we need to talk'));
  assert.strictEqual(m.sent[0].content, SIGNED.staffOpened);
  assert.strictEqual(m.sent[0].embeds[0].toJSON().description, 'we need to talk');
  const t = w.threads.get('thread1');
  assert.strictEqual(relayDescs(t)[0], 'we need to talk', 'mirrored in the thread');
  await conversations.handleStartModal(modal('again'));
  assert.strictEqual(w.parentCreated.length, 1);
  assert.strictEqual(edits[edits.length - 1].content, `**fake-hob** already has an open conversation: <#${t.id}>`);
  assert.strictEqual(m.sent.length, 1, 'the second first-message was not sent');
});

// ════════════════════════════════════════════════════════════════
// 9. Stale records: archived is not stale; only unknown-channel clears
// ════════════════════════════════════════════════════════════════
test('an auto-archived thread with an open record is unarchived and reused (DM and panel)', async () => {
  const m = makeUser('300000000000000035', 'fake-ida');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'one'));
  const t = w.threads.get('thread1');
  t.archived = true;
  await conversations.handleMessage(dm(w, m, 'two'));
  assert.strictEqual(t.archived, false, 'woken');
  assert.strictEqual(w.parentCreated.length, 1, 'no duplicate');
  assert.deepStrictEqual(relayDescs(t), ['one', 'two']);
  t.archived = true;
  const i = panelTap(w, m, 'report');
  await tickets.handleTicketButton(i);
  assert.strictEqual(t.archived, false);
  assert.deepStrictEqual(i.calls.editReply, [{ content: `You already have an open ticket: <#${t.id}>` }]);
});

test('a transient fetch error never reads as "thread gone": record kept, member told, nothing duplicated', async () => {
  const m = makeUser('300000000000000036', 'fake-jem');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'one'));
  w.knobs.fetchErr.set('thread1', Object.assign(new Error('Missing Access'), { code: 50001 }));
  await conversations.handleMessage(dm(w, m, 'two'));
  assert.ok(convStore().thread1, 'record kept');
  assert.strictEqual(w.parentCreated.length, 1, 'no second thread');
  assert.strictEqual(m.sent[m.sent.length - 1].content, SIGNED.failureNotice);
  assert.ok(keyIs(`conversations-open-failed:${m.id}`));
});

test('a proven unknown channel clears the record, tells Bot Health with the member named, and the next message opens fresh', async () => {
  const m = makeUser('300000000000000037', 'fake-kit');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'one'));
  w.knobs.fetchErr.set('thread1', Object.assign(new Error('Unknown Channel'), { code: 10003 }));
  await conversations.handleMessage(dm(w, m, 'two'));
  assert.strictEqual(convStore().thread1, undefined);
  assert.ok(convStore().thread2, 'a fresh conversation');
  const a = keyIs(`conversations-record-cleared:${m.id}`);
  assert.ok(a && a.text.includes(`<@${m.id}>`));
});

test('a corrupt conversation store is quarantined by the safe loader and Bot Health is told', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conv-q-'));
  // Drive the real loader against a scratch copy: the engine's file
  // name in a temp dir, through store.loadJsonSafe's quarantine.
  const file = path.join(dir, 'conversations.json');
  fs.writeFileSync(file, '{ not json');
  const out = realStore.loadJsonSafe(file, () => null, () => true);
  assert.strictEqual(out, null);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('conversations.json.corrupt-')), 'moved aside, not overwritten');
  fs.rmSync(dir, { recursive: true, force: true });
  // The engine's own path: the file existed but did not load.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations.js'), 'utf8');
  const body = src.slice(src.indexOf('function loadStore('), src.indexOf('function saveStore('));
  assert.ok(/loadJsonSafe\(STORE_FILE/.test(body) && /conversations-store-quarantined/.test(body), 'safe loader + Bot Health alert');
  assert.ok(!/\bloadJson\(/.test(src), 'never the throwing loader');
});

// ════════════════════════════════════════════════════════════════
// 10. Wiring and config
// ════════════════════════════════════════════════════════════════
test('wiring: buttons route conv:*, the router owns MessageCreate DMs, the start door and Member 360 use the engine', async () => {
  const btn = fs.readFileSync(path.join(__dirname, '..', 'src', 'buttons.js'), 'utf8');
  assert.ok(btn.includes("if (kind === 'conv') return handleConversationButton(interaction);"));
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  assert.ok(idx.includes('await handleConversationMessage(message);'));
  assert.ok(idx.includes("await handleConversationMessage(message, { viaRouter: true });"));
  assert.ok(!/handleModmailMessage\(/.test(idx), 'index.js never calls the old handler directly');
  assert.ok(idx.includes('await handleStartSelect(interaction);') && idx.includes('await handleStartModal(interaction);'));
  const m360 = fs.readFileSync(path.join(__dirname, '..', 'src', 'member-360.js'), 'utf8');
  assert.ok(m360.includes("require('./conversations').historyFor(userId)"));
  assert.ok(m360.includes("const { handleStartSelect } = require('./conversations');"));
});

test('config: the dead ticket panel keys and categoryId are gone; the keys other systems read stay', async () => {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  for (const k of ['title', 'description', 'buttonLabel', 'introMessage', 'banner', 'categoryId']) {
    assert.ok(!(k in raw.tickets), `tickets.${k} removed`);
  }
  for (const k of ['panelChannelId', 'applyPingRoleId', 'acceptPingRoleId', 'logChannelId']) {
    assert.ok(raw.tickets[k], `tickets.${k} kept`);
  }
  const cfgSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'config.js'), 'utf8');
  assert.ok(!/categoryId: t\.categoryId/.test(cfgSrc), 'categoryId no longer validated');
});

test('retired ticket engine: archived with an ARCHIVE header, required by nothing', async () => {
  const arc = fs.readFileSync(path.join(__dirname, '..', 'src', 'tickets-archive.js'), 'utf8');
  assert.ok(arc.startsWith('// ARCHIVE - NOT WIRED, NOT LOADED'));
  assert.ok(arc.includes('async function createTicketInner('));
  const live = fs.readFileSync(path.join(__dirname, '..', 'src', 'tickets.js'), 'utf8');
  assert.ok(!live.includes('function createTicketInner(') && !live.includes('store.setTicket('), 'no ticket creation or ticket store write left live');
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'src'))) {
    if (!f.endsWith('.js') || f === 'tickets-archive.js') continue;
    assert.ok(!fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8').includes("require('./tickets-archive')"), `${f} does not require the archive`);
  }
});

(async () => {
  for (const t of queue) await t();
  await flush();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
