// Tests for the one conversation engine (src/conversations/conversations.js, merge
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
// The roles the opening ping may name: the staff list minus the
// no-ping list (Dec 26, 2026: Ritualist stays on the staff list
// but no ping names it).
const NO_PING_ROLES = (config.roles.staffNoPing || []).map(String);
const PING_ROLES = STAFF_ROLES.filter((r) => !NO_PING_ROLES.includes(r));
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
          if (id === MODMAIL_PARENT) parentCreated.push(opts);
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
      cache: new Collection([[CONTACT_ID, contact], [MODMAIL_PARENT, modmailParent]]),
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

// ════════════════════════════════════════════════════════════════
// 1. Signed wording, byte for byte
// ════════════════════════════════════════════════════════════════
const SIGNED_LITERAL = {
  openedDm: 'You are now talking to Oath Forsaken staff. Send your messages here. Staff will see them and reply here.',
  // The closing notice: proposed in the main chat, approved there
  // Dec 26, 2026, with the last line set by the same night's
  // follow-up ruling ("Use the reopen line").
  closedDm: 'Your conversation with Oath Forsaken Staff has been closed. If you need anything else, just reply here and your conversation will reopen.',
  failureNotice: 'Your message didn\'t reach staff. Try again in a few minutes, or use the Contact Staff panel in the server.',
  panelTitle: '⛧ Contact Staff ⛧',
  panelBody: '**⚠️ Report**\n⛧ Someone breaking the rules, or something wrong in the server? Tell staff what happened.\n\n**💬 Inquiry**\n⛧ Ask staff anything about the clan or the server.\n\n**🏆 Claim Reward**\n⛧ Won an event? Claim your prize from staff.\n\n**⬆️ Become a Member**\n⛧ Currently a guest? Pick your account type to become a member.\n\nTap a button, then check your DMs. Staff will reply to you there.',
  buttons: ['Report', 'Inquiry', 'Claim Reward', 'Become a Member'],
  cards: {
    report: ['⚠️ Report', 'Tell staff what happened. Say who was involved and when it happened. Add any proof you have.\n\nReplies you send here go to the member\'s DMs.'],
    inquiry: ['💬 Inquiry', 'Ask your question below.\n\nReplies you send here go to the member\'s DMs.'],
    claim: ['🏆 Claim Reward', 'Tell staff what you won and which event it was from.\n\nReplies you send here go to the member\'s DMs.'],
  },
  staffOpened: 'Staff have opened a conversation with you. Anything you send here goes to them.',
  // Dec 20, 2026 amendment: the two panel replies, no thread link.
  panelCreated: 'Ticket created. Staff will reply in your DMs with the bot.',
  panelAlreadyOpen: 'You already have an open ticket. Staff will reply in your DMs with the bot.',
};
const CREATED = { content: SIGNED_LITERAL.panelCreated };
const ALREADY_OPEN = { content: SIGNED_LITERAL.panelAlreadyOpen };

test('signed wording: every string in the engine matches the signed file byte for byte', async () => {
  assert.strictEqual(SIGNED.openedDm, SIGNED_LITERAL.openedDm);
  assert.strictEqual(SIGNED.closedDm, SIGNED_LITERAL.closedDm);
  assert.strictEqual(SIGNED.failureNotice, SIGNED_LITERAL.failureNotice);
  assert.strictEqual(SIGNED.panelTitle, SIGNED_LITERAL.panelTitle);
  assert.strictEqual(SIGNED.panelBody, SIGNED_LITERAL.panelBody);
  assert.deepStrictEqual(Object.values(SIGNED.buttons), SIGNED_LITERAL.buttons);
  for (const [k, [title, desc]] of Object.entries(SIGNED_LITERAL.cards)) {
    assert.strictEqual(SIGNED.cards[k].title, title, `${k} title`);
    assert.strictEqual(SIGNED.cards[k].description, desc, `${k} description`);
    assert.ok(desc.endsWith('Replies you send here go to the member\'s DMs.'), `${k} ends with the Dec 20 closing line`);
  }
  assert.strictEqual(SIGNED.staffOpened, SIGNED_LITERAL.staffOpened);
  assert.strictEqual(SIGNED.panelCreated, SIGNED_LITERAL.panelCreated);
  assert.strictEqual(SIGNED.panelAlreadyOpen, SIGNED_LITERAL.panelAlreadyOpen);
  // The superseded lines are gone from everything the engine sends.
  const engineText = JSON.stringify(SIGNED) + JSON.stringify(conversations.REUSED);
  for (const gone of ['Each button opens a private thread', 'Staff will reply in this thread.', 'Ticket created:', 'You already have an open ticket:']) {
    assert.ok(!engineText.includes(gone), `superseded line still present: ${gone}`);
  }
  // And against the signed file itself, where this machine has it.
  const candidates = [process.env.SIGNED_WORDING_FILE,
    path.join(os.homedir(), 'work', 'conversations-signed-wording.md'),
    path.join(os.homedir(), 'workspace', 'perf-improvement', 'conversations-signed-wording.md')].filter(Boolean);
  const file = candidates.find((f) => fs.existsSync(f));
  if (file) {
    const md = fs.readFileSync(file, 'utf8');
    const all = [SIGNED.openedDm, SIGNED.failureNotice, SIGNED.panelTitle, SIGNED.panelBody, SIGNED.staffOpened,
      SIGNED.panelCreated, SIGNED.panelAlreadyOpen,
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
  const parts = partsOf(p);
  assert.strictEqual(parts[0], `## ${SIGNED_LITERAL.panelTitle}`);
  assert.strictEqual(parts[1], SIGNED_LITERAL.panelBody);
  assert.deepStrictEqual(rowsOf(p)[0].components.map((b) => b.label), SIGNED_LITERAL.buttons);
  assert.deepStrictEqual(rowsOf(p)[0].components.map((b) => b.custom_id),
    ['ticket:create:report', 'ticket:create:inquiry', 'ticket:create:claim', 'ticket:create:member'], 'live button ids unchanged');
  for (const k of ['report', 'inquiry', 'claim']) {
    const c = conversations.buildKindCard(k).toJSON();
    assert.strictEqual(c.title, SIGNED_LITERAL.cards[k][0]);
    assert.strictEqual(c.description, SIGNED_LITERAL.cards[k][1]);
  }
  assert.strictEqual(conversations.buildOpenedDm(null).toJSON().description, SIGNED_LITERAL.openedDm);
  assert.strictEqual(conversations.buildClosedDm(null).toJSON().description, SIGNED_LITERAL.closedDm);
  assert.strictEqual(modmail.TEXT.openedDmBody, SIGNED_LITERAL.openedDm, 'the old path sends the same signed text');
  assert.strictEqual(modmail.TEXT.openFailedDmBody, SIGNED_LITERAL.failureNotice, 'the old path sends the same signed text');
  // No DRAFT comments left on the signed texts.
  for (const f of ['modmail.js', 'conversations.js', 'tickets.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations', f), 'utf8');
    for (const line of src.split('\n')) {
      if (/openedDmBody|openFailedDmBody/.test(line)) assert.ok(!/DRAFT/.test(line), `${f}: ${line.trim()}`);
    }
    assert.ok(!/DRAFT \(Dec 10, 2026\): the ONE system-written/.test(src) && !/DRAFT \(Dec 16, 2026, security hunt B-5\)/.test(src), `${f}: signed-text DRAFT comments removed`);
  }
});

// ════════════════════════════════════════════════════════════════
// 2. Doors, one conversation per member
// ════════════════════════════════════════════════════════════════
test('panel door: private staff-only thread under Modmail, staff roles only in the ping, Doorman never, card carries the kind; member gets the signed opening DM', async () => {
  const m = makeUser('300000000000000001', 'fake-ana');
  const w = makeWorld({ users: [m] });
  const i = panelTap(w, m, 'report');
  await tickets.handleTicketButton(i);
  assert.strictEqual(w.parentCreated.length, 1, 'one thread, under Modmail');
  const opts = w.parentCreated[0];
  assert.strictEqual(opts.type, ChannelType.PrivateThread);
  assert.strictEqual(opts.invitable, false);
  assert.strictEqual(opts.autoArchiveDuration, 10080, 'auto-archives after 7 days');
  const t = w.threads.get('thread1');
  assert.strictEqual(t.parentId, MODMAIL_PARENT);
  assert.ok(!t.memberSet.has(m.id), 'the member is NOT added to the thread (Dec 20, 2026 ruling)');
  const ping = t.sent[0];
  assert.ok(isPing(ping), 'the first post is the ping');
  assert.strictEqual(partsOf(ping)[0], PING_ROLES.map((r) => `<@&${r}>`).join(' '), 'the ping line stands as the frame\'s first text');
  assert.strictEqual(ping.content, undefined, 'no content field rides beside the new-style flag');
  assert.ok(!partsOf(ping).join(' ').includes(m.id), 'the member is never named in the ping');
  assert.deepStrictEqual(ping.allowedMentions, { users: [], roles: PING_ROLES }, 'exactly the staff roles the ping may name');
  for (const r of NO_PING_ROLES) {
    assert.ok(STAFF_ROLES.includes(r), 'the no-ping role stays on the staff list (staff check and rank hold still count it)');
    assert.ok(!partsOf(ping).join(' ').includes(`<@&${r}>`), 'the ping never names a no-ping role (Ritualist, Dec 26, 2026)');
  }
  assert.ok(!partsOf(ping).join(' ').includes(DOORMAN) || STAFF_ROLES.includes(DOORMAN), 'Doorman is never pinged');
  assert.strictEqual(partsOf(ping)[1], '## ⚠️ Report');
  assert.ok(isHeader(t.sent[1]), 'then the header');
  const ids = rowsOf(t.sent[1])[0].components.map((b) => b.custom_id);
  assert.deepStrictEqual(ids, [`conv:close:${t.id}`, `conv:notes:${t.id}`, `conv:replyas:${t.id}`], 'Close, Notes and Replying as, keyed to the thread');
  assert.strictEqual(rowsOf(t.sent[1])[0].components[2].label, 'Replying As: Staff', 'a new conversation starts anonymous (Dec 26, 2026 ruling)');
  assert.strictEqual(m.sent.length, 1, 'the panel door sends the member one DM');
  assert.ok(partsOf(m.sent[0]).includes(SIGNED_LITERAL.openedDm), 'the signed opening DM, word for word');
  assert.deepStrictEqual(m.sent[0].allowedMentions, { parse: [] });
  assert.deepStrictEqual(i.calls.editReply, [CREATED]);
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
  assert.ok(partsOf(b.sent[0]).includes(SIGNED_LITERAL.openedDm), 'the DM door gets the one opening DM');
  const i = panelTap(w, b, 'claim');
  await tickets.handleTicketButton(i);
  assert.strictEqual(w.parentCreated.length, 2, 'the panel opened nothing new');
  assert.deepStrictEqual(i.calls.editReply, [ALREADY_OPEN]);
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

test('forwarded DM: the original lands in the thread as a true forward; a refused forward falls back to the flattened words; a staff forward reaches the member DM', async () => {
  const m = makeUser('300000000000000008', 'fake-hal');
  const w = makeWorld({ users: [m] });
  const forwardedTo = [];
  const source = { content: 'the original words', attachments: new Map(), forward: async (ch) => { forwardedTo.push(ch.id); } };
  const snaps = new Collection([['orig1', source]]);
  await conversations.handleMessage(dm(w, m, '', { reference: { type: 1 }, messageSnapshots: snaps }));
  const t = w.threads.get('thread1');
  assert.ok(t, 'the conversation opened');
  assert.deepStrictEqual(forwardedTo, ['thread1'], 'the original was forwarded into the thread as a forward');
  assert.ok(!t.sent.some((p) => partsOf(p).join('\n').includes('the original words')), 'no flattened card copy of the forward was posted');

  // A refused forward falls back to the flattened card relay, so
  // the words still reach staff.
  const badSource = { content: 'second original', attachments: new Map(), forward: async () => { throw new Error('Missing Access'); } };
  const snaps2 = new Collection([['orig2', badSource]]);
  await conversations.handleMessage(dm(w, m, '', { reference: { type: 1 }, messageSnapshots: snaps2 }));
  assert.ok(t.sent.some((p) => partsOf(p).join('\n').includes('second original')), 'the refused forward fell back to the flattened relay');

  // Staff side: a forward typed in the thread reaches the member's
  // DMs as a forward.
  const dmForwardedTo = [];
  m.createDM = async () => ({ id: 'dmchan1' });
  const staffSource = { content: 'staff original', attachments: new Map(), forward: async (ch) => { dmForwardedTo.push(ch.id); } };
  const snaps3 = new Collection([['orig3', staffSource]]);
  const sm = { ...threadMsg(w, t, STAFFER, staffMember(), ''), reference: { type: 1 }, messageSnapshots: snaps3 };
  await conversations.handleMessage(sm);
  assert.deepStrictEqual(dmForwardedTo, ['dmchan1'], 'the staff forward landed in the member DM channel');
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
  assert.strictEqual(t.sent[0].content, undefined, 'no content field: no role to name, and the member is never named');
  assert.strictEqual(partsOf(t.sent[0])[0], '## 💬 Inquiry', 'the card still posts');
  assert.deepStrictEqual(t.sent[0].allowedMentions, { users: [], roles: [] });
  assert.ok(!t.memberSet.has(m.id), 'the member is not added');
  assert.ok(keyIs('conversations-ping-config-missing'), 'Bot Health alerted');
});

test('opening ping for the test account: pings nobody, no roles and no owner; staff still added to the thread; no config alert (Dec 26, 2026)', async () => {
  const TEST_ID = '300000000000000099';
  const m = makeUser(TEST_ID, 'fake-canary');
  const w = makeWorld({ users: [m] });
  const saved = process.env.AUDIT_CANARY_USER_ID;
  process.env.AUDIT_CANARY_USER_ID = TEST_ID;
  try {
    await tickets.handleTicketButton(panelTap(w, m, 'inquiry'));
  } finally {
    if (saved === undefined) delete process.env.AUDIT_CANARY_USER_ID; else process.env.AUDIT_CANARY_USER_ID = saved;
  }
  const t = w.threads.get('thread1');
  assert.ok(t, 'the conversation opened');
  const first = t.sent[0];
  assert.ok(!isPing(first), 'the first post is not a ping post: its allowedMentions lists no roles array');
  assert.deepStrictEqual(first.allowedMentions, { parse: [] }, 'nobody is mentioned: no roles, no owner, no member');
  assert.ok(!partsOf(first).join(' ').includes('<@'), 'no mention of any kind stands in the opening post');
  assert.strictEqual(partsOf(first)[0], '## 💬 Inquiry', 'the kind card still posts, carrying no ping line');
  assert.ok(!keyIs('conversations-ping-config-missing'), 'no config alert: naming nobody is the design for a test open');
  assert.ok(!t.memberSet.has(m.id), 'the member is not added');
  // Staff holders are still added to the thread on this same open
  // path: pinned in tickets-thread-add-tests.js, whose world carries
  // the role holders this harness does not.
  assert.ok(convStore()[t.id], 'the conversation is recorded');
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
  const mirror = partsOf(t.sent[t.sent.length - 1]);
  assert.strictEqual(mirror[0], '**staffer-fake**', 'real name in the thread');
  assert.strictEqual(mirror[1], 'we can help');
  const out = partsOf(m.sent[m.sent.length - 1]);
  assert.strictEqual(out[0], '**Oath Forsaken Staff**', 'anonymous in the DM');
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

// The modmail property (Dec 20, 2026: "That's not a mod mail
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
    assert.ok(!partsOf(pings[0]).join(' ').includes(u.id), 'the ping never names the member');
    assert.deepStrictEqual(pings[0].allowedMentions, { users: [], roles: PING_ROLES }, 'staff roles only, minus the no-ping list');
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
    assert.ok(partsOf(replies[0]).includes('**Oath Forsaken Staff**'), 'only as the anonymous staff card');
    for (const p of u.sent) {
      const parts = partsOf(p);
      assert.ok(parts.length > 1, 'everything the member gets is a card');
      assert.ok(parts.includes(SIGNED_LITERAL.openedDm) || parts.includes('**Oath Forsaken Staff**'),
        'the member only ever gets the signed opening DM or the anonymous staff card');
    }
  }
  assert.ok(partsOf(pm.sent[0]).includes(SIGNED_LITERAL.openedDm), 'panel door: signed opening DM first');
  assert.ok(partsOf(dmu.sent[0]).includes(SIGNED_LITERAL.openedDm), 'DM door: signed opening DM first');
  assert.strictEqual(partsOf(st.sent[0])[0], SIGNED.staffOpened, 'staff door: nothing until the first staff message, which carries the signed line');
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
  assert.deepStrictEqual(i.calls.editReply, [CREATED]);
});

test('source: the engine never adds the member to a thread', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations', 'conversations.js'), 'utf8');
  const adds = src.split('\n').filter((l) => /members\.add\(/.test(l));
  assert.strictEqual(adds.length, 1, 'one add, inside ensureStaffInThread');
  assert.ok(/members\.add\(id\)/.test(adds[0]), 'the add is the staff loop variable, never user.id');
  assert.ok(!/members\.add\((user|rec|message\.author|interaction\.user)/.test(src));
});

// ════════════════════════════════════════════════════════════════
// 4. Close: one path, keyed to the thread
// ════════════════════════════════════════════════════════════════
test('close: deferUpdate + public closing embed; locked and archived BEFORE the record is stamped closed; the member gets the closing notice; transcript to Mod-Log (DM door)', async () => {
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
  assert.ok(partsOf(i.calls.followUp[0]).includes('Closed the modmail with fake-ivy.'));
  assert.ok(t.locked && t.archived);
  assert.deepStrictEqual(events.slice(0, 4), ['deferUpdate', 'followUp:public', `lock:${t.id}:true`, `archive:${t.id}:true`]);
  const closedRec = convStore()[t.id];
  assert.ok(conversations.isClosedRecord(closedRec), 'the record stays, stamped closed (the soft close)');
  assert.strictEqual(closedRec.closedBy, 'staffer-fake', 'the closer is on the record');
  assert.ok(partsOf(m.sent[m.sent.length - 1]).includes(SIGNED_LITERAL.closedDm), 'the member gets the closing notice, last');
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
  assert.ok(!conversations.isClosedRecord(convStore()[t.id]), 'and stays open');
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
  assert.ok(conversations.isClosedRecord(convStore()[t.id]), 'closed on the retry');
});

test('reopen: a reply after the close revives the same thread with its history; a Close press on the closed conversation answers plainly and changes nothing', async () => {
  const m = makeUser('300000000000000012', 'fake-lee');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'first time'));
  const t1 = w.threads.get('thread1');
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t1.id}`, t1));
  assert.ok(conversations.isClosedRecord(convStore()[t1.id]), 'closed, not gone');
  assert.ok(t1.locked && t1.archived);
  const notices = () => m.sent.filter((p) => partsOf(p).includes(SIGNED_LITERAL.closedDm)).length;
  assert.strictEqual(notices(), 1, 'one closing notice');
  // A second press on the standing Close button: nothing open,
  // and nothing changes (no second transcript, no second notice).
  const again = buttonTap(w, `conv:close:${t1.id}`, t1);
  await conversations.handleConversationButton(again);
  assert.strictEqual(again.calls.followUp.length, 1);
  assert.ok(again.calls.followUp[0].ephemeral, 'nothing-open answer is ephemeral');
  assert.strictEqual(again.calls.followUp[0].content, 'There is no open conversation with that member to close.');
  assert.strictEqual(w.logSends.length, 1, 'no second transcript');
  assert.strictEqual(notices(), 1, 'no second notice');
  // The member replies: the SAME conversation stands back up.
  await conversations.handleMessage(dm(w, m, 'second time'));
  assert.strictEqual(w.parentCreated.length, 1, 'no new thread was created');
  assert.strictEqual(w.threads.get('thread2'), undefined, 'there is no second thread');
  assert.ok(!t1.archived && !t1.locked, 'the same thread is unarchived and unlocked');
  assert.ok(!conversations.isClosedRecord(convStore()[t1.id]), 'the record is open again');
  assert.ok(relayDescs(t1).includes('first time') && relayDescs(t1).includes('second time'), 'the history stands and the reply lands in the same thread');
  assert.ok(t1.sent.some((p) => p.content === conversations.TEXT.reopenedLine), 'staff are told in the thread why it woke');
  assert.strictEqual(m.sent.filter((p) => partsOf(p).includes(SIGNED_LITERAL.openedDm)).length, 1, 'no second opening DM');
});

test('reopen: a second close after a reopen posts a second transcript and a second notice; the log reads true', async () => {
  const m = makeUser('300000000000000015', 'fake-oma');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'first sitting'));
  const t = w.threads.get('thread1');
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'first answer'));
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  await conversations.handleMessage(dm(w, m, 'second sitting'));
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'second answer'));
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  assert.strictEqual(w.logSends.length, 2, 'one transcript per close');
  const second = w.logSends[1].files[0].attachment.toString('utf8');
  assert.match(second, /first sitting/, 'the second transcript carries the whole thread history');
  assert.match(second, /second sitting/);
  assert.strictEqual(m.sent.filter((p) => partsOf(p).includes(SIGNED_LITERAL.closedDm)).length, 2, 'one notice per close');
  const sys = convLog(m.id).filter((e) => e.from === 'system').map((e) => e.text);
  assert.strictEqual(sys.filter((x) => x.startsWith('Conversation closed')).length, 2, 'two closes in the log');
  assert.deepStrictEqual(sys.filter((x) => x.startsWith('Conversation reopened')), ['Conversation reopened by the member\'s reply.'], 'one reopen in the log');
  assert.ok(conversations.isClosedRecord(convStore()[t.id]), 'closed again at the end');
});

test('reopen: a closed record never shows as waiting on the panel stats; the revive puts it back', async () => {
  const m = makeUser('300000000000000016', 'fake-pia');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'help'));
  const t = w.threads.get('thread1');
  const stats = () => modmail.panelStatsFromRecords({
    legacyState: { conversations: {} },
    engineState: conversations.loadStore(),
    legacyLog: {},
    engineLog: conversations.loadLog(),
    now: Date.now(),
    nameFor: () => 'fake-pia',
    guildId: GUILD_ID,
  });
  assert.strictEqual(stats().waiting, 1, 'waiting while open');
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  assert.strictEqual(stats().waiting, 0, 'a closed conversation is not waiting');
  assert.deepStrictEqual(stats().list, [], 'and not in the waiting list');
  await conversations.handleMessage(dm(w, m, 'still need help'));
  assert.strictEqual(stats().waiting, 1, 'waiting again after the revive');
});

test('reopen: the closed thread is gone, so the reply opens a new conversation and Bot Health is told', async () => {
  const m = makeUser('300000000000000017', 'fake-qua');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'first time'));
  const t1 = w.threads.get('thread1');
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t1.id}`, t1));
  w.knobs.fetchErr.set(t1.id, Object.assign(new Error('Unknown Channel'), { code: 10003 }));
  await conversations.handleMessage(dm(w, m, 'second time'));
  const t2 = w.threads.get('thread2');
  assert.ok(t2 && convStore()[t2.id], 'a new conversation is open');
  assert.strictEqual(convStore()[t1.id], undefined, 'the dead closed record is cleared');
  assert.ok(relayDescs(t2).includes('second time'), 'the reply lands in the new thread');
  const a = keyIs(`conversations-closed-record-cleared:${m.id}`);
  assert.ok(a && a.text.includes('already posted to Mod-Log'), 'the alert says the transcript already stands');
});

test('close: an undeliverable closing notice still closes; the failure stands in the transcript log', async () => {
  const m = makeUser('300000000000000018', 'fake-rae');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'hello'));
  const t = w.threads.get('thread1');
  m.dmThrows = true;
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  assert.ok(conversations.isClosedRecord(convStore()[t.id]), 'the close stands');
  assert.strictEqual(w.logSends.length, 1, 'the transcript still posts');
  assert.ok(convLog(m.id).some((e) => e.from === 'system' && e.text === 'The closing DM was not delivered to the member (the DM send failed).'), 'the failure is in the log');
});

test('closed: the thread doors answer as closed (notes, reply-as, a staff line relays nothing)', async () => {
  const m = makeUser('300000000000000019', 'fake-sia');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'hello'));
  const t = w.threads.get('thread1');
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  const notesTap = buttonTap(w, `conv:notes:${t.id}`, t);
  await conversations.handleConversationButton(notesTap);
  assert.deepStrictEqual(notesTap.calls.reply, [{ content: conversations.TEXT.notesClosed, ephemeral: true }]);
  const before = m.sent.length;
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'anyone there?'));
  assert.strictEqual(m.sent.length, before, 'a staff line in a closed thread reaches nobody');
});

test('reopen: a panel tap after the close revives the same conversation too', async () => {
  const m = makeUser('300000000000000020', 'fake-tea');
  const w = makeWorld({ users: [m] });
  await tickets.handleTicketButton(panelTap(w, m, 'inquiry'));
  const t = w.threads.get('thread1');
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  const i = panelTap(w, m, 'inquiry');
  await tickets.handleTicketButton(i);
  assert.deepStrictEqual(i.calls.editReply, [ALREADY_OPEN], 'the member is pointed at the conversation they already have');
  assert.strictEqual(w.parentCreated.length, 1, 'no new thread');
  assert.ok(!conversations.isClosedRecord(convStore()[t.id]), 'the conversation is open again');
  assert.ok(!t.archived && !t.locked, 'the thread stands back up');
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
  assert.ok(contText(i.calls.reply[0]).endsWith('No notes.'));
  mem.set('staff-notes.json', { nextId: 2, byUser: { [m.id]: [{ id: 1, authorId: STAFFER.id, authorTag: 'staffer-fake', text: 'SECRET-NOTE-TEXT warned for spam', at: Date.now(), postId: null, attachmentName: null }] } });
  i = buttonTap(w, `conv:notes:${t.id}`, t);
  await conversations.handleConversationButton(i);
  assert.strictEqual(i.calls.reply[0].ephemeral, true);
  assert.match(contText(i.calls.reply[0]), /SECRET-NOTE-TEXT/);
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
  assert.deepStrictEqual(membership.get(`${GUILD_ID}:${u.id}`), { standing: 'guest', at: 1, via: 'approval' }, 'standing record exactly as before, timestamp included');
  assert.deepStrictEqual(seniorityClears, [], 'seniority marker never cleared');
  assert.ok(!pw.held.has(config.roles.member), 'no Member role');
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
  assert.ok(!pw.held.has(config.roles.member), 'the Member role was taken back off');
  assert.ok(pw.held.has(config.recruit.types.guest.roleId), 'Guest put back on');
  assert.deepStrictEqual(seniorityClears, [], 'seniority marker never cleared');
  assert.strictEqual(ccEntries.length, 0, 'no checklist entry');
  assert.strictEqual(pw.generalSends.length, 0, 'no #general welcome');
  const a = keyIs(`promotion-roles-failed:${u.id}`);
  assert.ok(a && /taken back off/.test(a.text));
});

test('Become a Member: a later step fails and the Member role will not come back off -> standing stays member (role-watch has nothing to finish), alert says so', async () => {
  const u = makeUser('300000000000000061', 'fake-rho');
  membership.set(`${GUILD_ID}:${u.id}`, { standing: 'guest', at: 1, via: 'approval' });
  const pw = promoWorld(u, (id, op) => (op === 'add' && id === config.recruit.types.iron.roleId) || (op === 'remove' && id === config.roles.member));
  await tickets.handleMemberButton(pw.i);
  assert.ok(pw.held.has(config.roles.member), 'the take-back failed');
  assert.strictEqual(membership.get(`${GUILD_ID}:${u.id}`).standing, 'member', 'record matches the role still held');
  assert.ok(!JSON.stringify(pw.replies).includes('Welcome aboard'));
  assert.strictEqual(pw.generalSends.length, 0);
  assert.deepStrictEqual(seniorityClears, []);
  const a = keyIs(`promotion-roles-failed:${u.id}`);
  assert.ok(a && /could NOT be taken back off/.test(a.text), 'the alert says the Member role is still on');
});

test('Become a Member: the happy path still welcomes and records member standing', async () => {
  const u = makeUser('300000000000000017', 'fake-quin');
  const pw = promoWorld(u, () => false);
  await tickets.handleMemberButton(pw.i);
  assert.match(pw.replies[pw.replies.length - 1].content, /^Welcome aboard!/);
  assert.strictEqual(membership.get(`${GUILD_ID}:${u.id}`).standing, 'member');
  assert.deepStrictEqual(seniorityClears, [`${GUILD_ID}:${u.id}`], 'the marker is cleared once every step landed');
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
  assert.deepStrictEqual(i.calls.editReply, [ALREADY_OPEN]);
  // Staff reply in the old thread relays on the old path.
  const before = m.sent.length;
  await conversations.handleMessage(threadMsg(w, old, STAFFER, staffMember(), 'old path reply'));
  assert.strictEqual(m.sent.length, before + 1);
  assert.strictEqual(partsOf(m.sent[m.sent.length - 1])[1], 'old path reply');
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
  // Since the Dec 26, 2026 move the engine opens under the same
  // Modmail channel the old lane used, so the parent no longer
  // tells them apart: the engine's open is the one thread created,
  // and the old store staying empty (asserted below) proves the
  // old system opened nothing.
  assert.strictEqual(w.modmailParent.created.length, 1, 'one thread opened under the Modmail channel');
  assert.strictEqual(w.parentCreated.length, 1, 'the engine opened under Modmail');
  const t = w.threads.get('thread1');
  assert.deepStrictEqual(relayDescs(t), ['anyone there?']);
  assert.ok(!JSON.stringify(t.sent).includes(`<@&${DOORMAN}>`) || STAFF_ROLES.includes(DOORMAN), 'no Doorman ping');
  assert.deepStrictEqual(mem.get('modmail.json').conversations, {}, 'the dead old record dropped, as the old system always did');
  // Fix pass, Dec 20, 2026: Bot Health is told, as when the engine
  // clears a dead record of its own.
  const a = keyIs(`conversations-old-record-cleared:${m.id}`);
  assert.ok(a && a.text.includes(`<@${m.id}>`), 'Bot Health told, member named');
  assert.strictEqual(alerts.filter((x) => x.key === a.key).length, 1, 'told once');
});

test('cutover: a live old modmail record that relays normally raises no dropped-record alert', async () => {
  const m = makeUser('300000000000000062', 'fake-sig');
  const w = makeWorld({ users: [m] });
  w.makeThread('old1', MODMAIL_PARENT);
  mem.set('modmail.json', { panelMessageId: null, conversations: { [m.id]: { threadId: 'old1', openedAt: Date.now() - 1000, openedBy: 'user' } } });
  await conversations.handleMessage(dm(w, m, 'still around'));
  assert.ok(!alerts.some((a) => a.key.startsWith('conversations-old-record-cleared')));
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
  assert.deepStrictEqual(i.calls.editReply, [ALREADY_OPEN]);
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
  const out = partsOf(m.sent[m.sent.length - 1])[1];
  assert.ok(out.length <= 4096);
});

test('ordering: two quick DMs land in the thread in the order sent, even when the first post is slow', async () => {
  const m = makeUser('300000000000000022', 'fake-val');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'opener'));
  w.knobs.slowFirstSend = (p) => partsOf(p).includes('one');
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
  slowUser.send = async (p) => { if (partsOf(p).includes('A')) await new Promise((r) => setTimeout(r, 40)); return realSend(p); };
  await Promise.all([
    conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'A')),
    conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'B')),
  ]);
  slowUser.send = realSend;
  const last2 = m.sent.slice(-2).map((p) => partsOf(p)[1]);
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
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations', 'modmail.js'), 'utf8');
  assert.ok(!/alertKey: 'modmail-(open|relay)-failed'/.test(src) && !/alertHealth\([^,]+, 'modmail-open-failed'/.test(src), 'no shared per-kind key left on the old path');
});

test('transcript log: load -> push -> write with no await between (the synchronous discipline)', async () => {
  for (const [f, fn] of [['conversations.js', 'function logLine('], ['modmail.js', 'function logLine(']]) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations', f), 'utf8');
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
  const header = partsOf(t.sent.find(isHeader));
  assert.strictEqual(header.find((x) => x.startsWith('**Standing**')).split('\n')[1], 'Lookup failed');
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
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations', 'modmail.js'), 'utf8'), /CANNOT be closed from the thread/);
});

test('header shape: standing, past count across both logs with the most recent close', async () => {
  const m = makeUser('300000000000000030', 'fake-dot');
  const w = makeWorld({ users: [m] });
  const closedAt = Date.UTC(2026, 10, 5, 12);
  mem.set('modmail-log.json', { [m.id]: [{ at: closedAt - 1000, from: 'system', text: 'Conversation opened (by user).' }, { at: closedAt, from: 'system', text: 'Conversation closed by staff.' }] });
  membership.set(`${GUILD_ID}:${m.id}`, { standing: 'member', at: Date.UTC(2025, 0, 1), via: 'approval' });
  await conversations.handleMessage(dm(w, m, 'back again'));
  const header = partsOf(w.threads.get('thread1').sent.find(isHeader));
  assert.match(header.find((x) => x.startsWith('**Standing**')).split('\n')[1], /^member since/);
  assert.strictEqual(header.find((x) => x.startsWith('**Past modmails**')).split('\n')[1], `1, last closed <t:${Math.floor(closedAt / 1000)}:D>`);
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
  assert.ok(t && t.parentId === MODMAIL_PARENT, 'thread under Modmail');
  assert.ok(isPing(t.sent[0]) && t.sent[0].content === PING_ROLES.map((r) => `<@&${r}>`).join(' '), 'same ping rule: staff roles only, minus the no-ping list');
  assert.ok(!t.sent[0].content.includes(m.id) && !t.memberSet.has(m.id), 'the member is neither named nor added');
  assert.ok(isHeader(t.sent[1]));
  assert.strictEqual(m.sent.length, 0, 'nothing sent to the member yet');
  assert.strictEqual(convStore()[t.id].door, 'staff');
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'hello from staff'));
  assert.strictEqual(m.sent.length, 1);
  assert.strictEqual(partsOf(m.sent[0])[0], SIGNED.staffOpened, 'the signed line rides with the first staff message');
  assert.strictEqual(partsOf(m.sent[0])[2], 'hello from staff');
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
  assert.strictEqual(partsOf(m.sent[0])[0], SIGNED.staffOpened);
  assert.strictEqual(partsOf(m.sent[0])[2], 'we need to talk');
  const t = w.threads.get('thread1');
  assert.strictEqual(relayDescs(t)[0], 'we need to talk', 'mirrored in the thread');
  await conversations.handleStartModal(modal('again'));
  assert.strictEqual(w.parentCreated.length, 1);
  assert.strictEqual(edits[edits.length - 1].content, `**fake-hob** already has an open conversation: <#${t.id}>`);
  assert.strictEqual(m.sent.length, 1, 'the second first-message was not sent');
});

// ════════════════════════════════════════════════════════════════
// 8b. Staff start door: the confirm step (Dec 26, 2026). The
// first-message form is gone at the owner's word: the pick answers
// with a confirm card naming the person, the confirm opens the
// thread with nothing sent, and staff type in the thread.
// ════════════════════════════════════════════════════════════════
function startGuild(world, displayName) {
  return {
    ...world.guild,
    members: {
      cache: world.guild.members.cache,
      fetch: async (id) => ({ ...(await world.guild.members.fetch(id)), displayName }),
    },
  };
}
function pickTap(world, targetId, displayName, member = staffMember()) {
  const calls = { reply: [], modal: [] };
  return {
    calls, customId: 'modmail:pick', values: [targetId],
    user: STAFFER, member, guild: startGuild(world, displayName), client: world.client,
    reply: async (p) => { calls.reply.push(p); },
    showModal: async (p) => { calls.modal.push(p); },
  };
}
function confirmTap(world, targetId, displayName) {
  const calls = { reply: [], editReply: [], update: [], deferUpdate: 0 };
  return {
    calls, customId: `modmail:confirm:${targetId}`,
    user: STAFFER, member: staffMember(), guild: startGuild(world, displayName), client: world.client,
    reply: async (p) => { calls.reply.push(p); },
    deferUpdate: async () => { calls.deferUpdate++; },
    editReply: async (p) => { calls.editReply.push(p); },
    update: async (p) => { calls.update.push(p); },
  };
}

test('start door: the pick answers with a confirm card naming the person, and no form opens', async () => {
  const m = makeUser('300000000000000051', 'fake-nia');
  const w = makeWorld({ users: [m] });
  const i = pickTap(w, m.id, 'Nia Display');
  await conversations.handleStartSelect(i);
  assert.strictEqual(i.calls.modal.length, 0, 'no form opens on the pick');
  assert.strictEqual(i.calls.reply.length, 1, 'one answer: the confirm card');
  const p = i.calls.reply[0];
  assert.strictEqual(p.ephemeral, true);
  assert.ok(contText(p).includes('Are you sure you want to message **Nia Display**?'), 'the confirm names the picked person by their server display name');
  assert.deepStrictEqual(rowsOf(p)[0].components.map((c) => c.custom_id), [`modmail:confirm:${m.id}`, 'modmail:cancel'], 'the two buttons: confirm carrying the pick, and cancel');
  assert.strictEqual(w.parentCreated.length, 0, 'nothing opened yet');
  // A member who has left gets the plain not-found line, never a card.
  const gone = pickTap(w, '300000000000000099', 'Ghost');
  await conversations.handleStartSelect(gone);
  assert.strictEqual(gone.calls.reply[0].content, modmail.TEXT.badUser);
  assert.strictEqual(gone.calls.modal.length, 0);
  // A non-staff pick is refused before any of it.
  const ns = pickTap(w, m.id, 'Nia Display', plainMember(STAFFER.id));
  await conversations.handleStartSelect(ns);
  assert.strictEqual(ns.calls.reply[0].content, modmail.TEXT.staffOnly);
  assert.strictEqual(ns.calls.modal.length, 0);
});

test('start door: the confirm button opens the thread, sends the member nothing, and staff type in the thread', async () => {
  const m = makeUser('300000000000000052', 'fake-ole');
  const w = makeWorld({ users: [m] });
  const i = confirmTap(w, m.id, 'Ole Display');
  // Through the modmail button door, the way a real press lands.
  await modmail.handleModmailButton(i);
  assert.strictEqual(i.calls.deferUpdate, 1, 'the confirm card is the message that gets edited');
  const t = w.threads.get('thread1');
  assert.ok(t && t.parentId === MODMAIL_PARENT, 'the thread opened under Modmail');
  assert.strictEqual(m.sent.length, 0, 'nothing was sent to the member at open: no first message exists any more');
  assert.strictEqual(convStore()[t.id].door, 'staff');
  assert.ok(partsOf(i.calls.editReply[0]).join(' ').includes('Modmail started with **fake-ole**'), 'the started card answers on the confirm card');
  // Staff type in the thread as they do today: the first line
  // carries the signed staff-opened line, once.
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'hello from staff'));
  assert.strictEqual(m.sent.length, 1);
  assert.strictEqual(partsOf(m.sent[0])[0], SIGNED.staffOpened);
  assert.strictEqual(partsOf(m.sent[0])[2], 'hello from staff');
  // A second confirm press opens nothing new and names the open one.
  const again = confirmTap(w, m.id, 'Ole Display');
  await modmail.handleModmailButton(again);
  assert.strictEqual(w.parentCreated.length, 1, 'no second thread');
  assert.ok(contText(again.calls.editReply[0]).includes(`**fake-ole** already has an open conversation: <#${t.id}>`));
  assert.strictEqual(m.sent.length, 1, 'the member got nothing more');
});

function forUserTap(world, displayName) {
  const calls = { reply: [] };
  return {
    calls, user: STAFFER, member: staffMember(), guild: startGuild(world, displayName), client: world.client,
    reply: async (p) => { calls.reply.push(p); },
  };
}

test('start door: a post-open hook registered by a naming door runs when the open lands, not before', async () => {
  const m = makeUser('300000000000000054', 'fake-rue');
  const w = makeWorld({ users: [m] });
  let ran = 0;
  let outcome = null;
  const i = forUserTap(w, 'Rue Display');
  await conversations.handleStartForUser(i, m.id, { onOpen: async (o) => { ran++; outcome = o; } });
  assert.strictEqual(i.calls.reply.length, 1, 'the confirm card answers as usual');
  assert.strictEqual(ran, 0, 'the hook waits for the confirm');
  const c = confirmTap(w, m.id, 'Rue Display');
  await modmail.handleModmailButton(c);
  assert.ok(w.threads.get('thread1'), 'the thread opened');
  assert.strictEqual(ran, 1, 'the hook ran once, on the open');
  assert.strictEqual(outcome, 'opened', 'the hook is told the open landed');
  // One-shot: a later confirm press (the already-open answer)
  // without a fresh registration runs nothing.
  const again = confirmTap(w, m.id, 'Rue Display');
  await modmail.handleModmailButton(again);
  assert.strictEqual(ran, 1, 'the spent hook does not run again');
});

test('start door: a hook is told the already-open outcome, and a cancel runs none', async () => {
  const m = makeUser('300000000000000055', 'fake-sal');
  const w = makeWorld({ users: [m] });
  // Open the conversation with no hook in play.
  const first = confirmTap(w, m.id, 'Sal Display');
  await modmail.handleModmailButton(first);
  assert.ok(w.threads.get('thread1'), 'the conversation stands open');
  // A naming door registers a hook and the staff member confirms:
  // the answer is the already-open line, and the hook still runs,
  // told the outcome was the join - a door whose write belongs to
  // a real open alone (the Reminders contacted write) stands
  // down on exactly this word.
  let ran = 0;
  let outcome = null;
  const i = forUserTap(w, 'Sal Display');
  await conversations.handleStartForUser(i, m.id, { onOpen: async (o) => { ran++; outcome = o; } });
  const c = confirmTap(w, m.id, 'Sal Display');
  await modmail.handleModmailButton(c);
  assert.ok(contText(c.calls.editReply[0]).includes('already has an open conversation'));
  assert.strictEqual(ran, 1, 'the hook ran on the join outcome');
  assert.strictEqual(outcome, 'existing', 'the hook is told nothing new opened');
  // A hook registered and then cancelled never runs.
  let ranCancelled = 0;
  const i2 = forUserTap(w, 'Sal Display');
  await conversations.handleStartForUser(i2, m.id, { onOpen: async () => { ranCancelled++; } });
  const cancelCalls = { reply: [], update: [] };
  const cancel = {
    calls: cancelCalls, customId: 'modmail:cancel',
    user: STAFFER, member: staffMember(), guild: w.guild, client: w.client,
    reply: async (p) => { cancelCalls.reply.push(p); },
    update: async (p) => { cancelCalls.update.push(p); },
  };
  await modmail.handleModmailButton(cancel);
  assert.strictEqual(ranCancelled, 0, 'a cancelled start runs no hook');
});

test('start door: a throwing hook never breaks the confirm answer', async () => {
  const m = makeUser('300000000000000056', 'fake-teo');
  const w = makeWorld({ users: [m] });
  const i = forUserTap(w, 'Teo Display');
  await conversations.handleStartForUser(i, m.id, {
    onOpen: async () => { throw new Error('hook boom'); },
  });
  const c = confirmTap(w, m.id, 'Teo Display');
  await modmail.handleModmailButton(c);
  assert.ok(w.threads.get('thread1'), 'the thread opened');
  assert.ok(partsOf(c.calls.editReply[0]).join(' ').includes('Modmail started with **fake-teo**'),
    'the started card still answered');
});

test('start door: cancel closes the pop-up on a plain line and opens nothing', async () => {
  const m = makeUser('300000000000000053', 'fake-pim');
  const w = makeWorld({ users: [m] });
  const calls = { reply: [], update: [] };
  const i = {
    calls, customId: 'modmail:cancel',
    user: STAFFER, member: staffMember(), guild: w.guild, client: w.client,
    reply: async (p) => { calls.reply.push(p); },
    update: async (p) => { calls.update.push(p); },
  };
  await modmail.handleModmailButton(i);
  assert.strictEqual(calls.update.length, 1, 'the confirm card itself is updated');
  assert.strictEqual(contText(calls.update[0]), modmail.TEXT.startCancelled);
  assert.strictEqual(rowsOf(calls.update[0]).length, 0, 'no buttons stand after cancel');
  assert.strictEqual(w.parentCreated.length, 0, 'nothing opened');
  assert.strictEqual(m.sent.length, 0, 'the member heard nothing');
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
  assert.deepStrictEqual(i.calls.editReply, [ALREADY_OPEN]);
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

// (The corrupt-store case is asserted by behaviour in section 11, S6.)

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
  const m360 = fs.readFileSync(path.join(__dirname, '..', 'src', 'staff', 'member-360.js'), 'utf8');
  assert.ok(m360.includes("require('../conversations/conversations').historyFor(userId)"));
  assert.ok(m360.includes("const { handleStartSelect } = require('../conversations/conversations');"));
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

test('retired ticket engine: boxed off main (Dec 22, 2026), required by nothing', async () => {
  // The engine itself lives in the box now (the archive/scrapped-2026-12
  // branch), per the owner's cleanup: inactive pieces leave main entirely.
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'src', 'tickets-archive.js')), 'the retired engine is not in src/');
  const live = fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations', 'tickets.js'), 'utf8');
  assert.ok(!live.includes('function createTicketInner(') && !live.includes('store.setTicket('), 'no ticket creation or ticket store write left live');
  const walkSrc = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walkSrc(path.join(dir, e.name)) : (e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
  for (const f of walkSrc(path.join(__dirname, '..', 'src'))) {
    assert.ok(!/require\([^)]*tickets-archive/.test(fs.readFileSync(f, 'utf8')), `${path.relative(path.join(__dirname, '..'), f)} does not require the archive`);
  }
});


// ════════════════════════════════════════════════════════════════
// 11. Fix pass (Dec 20, 2026): session 3 findings
// ════════════════════════════════════════════════════════════════
const startModal = (w, target, msg, edits) => ({
  customId: `modmail:start:${target.id}`, user: STAFFER, member: staffMember(), guild: w.guild, client: w.client,
  fields: { getTextInputValue: () => msg },
  reply: async (p) => edits.push(p), deferReply: async () => {}, editReply: async (p) => edits.push(p),
});

test('double close (ruling 7): two Close presses at the same moment -> one transcript, one public closing post; the second answers plainly', async () => {
  const m = makeUser('300000000000000063', 'fake-tov');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'please close me'));
  const t = w.threads.get('thread1');
  const a = buttonTap(w, `conv:close:${t.id}`, t);
  const b = buttonTap(w, `conv:close:${t.id}`, t, { user: { id: '100000000000000002', username: 'staffer-two' } });
  await Promise.all([conversations.handleConversationButton(a), conversations.handleConversationButton(b)]);
  assert.strictEqual(w.logSends.length, 1, 'one Mod-Log transcript');
  const publicPosts = [...a.calls.followUp, ...b.calls.followUp].filter((p) => !p.ephemeral);
  assert.strictEqual(publicPosts.length, 1, 'one public closing post');
  const plain = [...a.calls.followUp, ...b.calls.followUp].filter((p) => p.ephemeral);
  assert.deepStrictEqual(plain, [{ content: conversations.TEXT.closeInFlight, ephemeral: true }], 'the second press is told plainly');
  assert.strictEqual(events.filter((e) => e === `archive:${t.id}:true`).length, 1, 'archived once');
  assert.ok(conversations.isClosedRecord(convStore()[t.id]), 'closed');
  assert.strictEqual(convLog(m.id).filter((e) => e.from === 'system' && /closed by staff/.test(e.text)).length, 1, 'one close in the log');
  // Once the first close finished, a later press is the ordinary "nothing open".
  const c = buttonTap(w, `conv:close:${t.id}`, t);
  await conversations.handleConversationButton(c);
  assert.strictEqual(c.calls.followUp[0].content, 'There is no open conversation with that member to close.');
});

test('per-line // (ruling 9): a mixed staff message relays every line but the // line; the thread keeps the whole message', async () => {
  const m = makeUser('300000000000000064', 'fake-uli');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'hi'));
  const t = w.threads.get('thread1');
  const msg = threadMsg(w, t, STAFFER, staffMember(), 'Thanks for waiting.\n// secret: check their alts first\nWe will sort it today.');
  await conversations.handleMessage(msg);
  const out = m.sent[m.sent.length - 1];
  assert.strictEqual(partsOf(out)[1], 'Thanks for waiting.\nWe will sort it today.', 'only the visible lines reach the member');
  assert.ok(!JSON.stringify(m.sent).includes('secret') && !JSON.stringify(m.sent).includes('//'), 'the held line never reaches the member');
  assert.deepStrictEqual(convLog(m.id).filter((e) => e.from === 'staff').map((e) => e.text), ['Thanks for waiting.\nWe will sort it today.'], 'the transcript logs what was sent');
  assert.ok(msg.deleted, 'mirrored as the staff embed');
  assert.match(partsOf(t.sent[t.sent.length - 1]).join('\n'), /secret: check their alts first/, 'staff still see the whole message in the thread');
  // A held line first, an indented held line, and only held lines.
  const before = m.sent.length;
  await conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), '// note up top\nVisible answer'));
  assert.strictEqual(partsOf(m.sent[m.sent.length - 1])[1], 'Visible answer');
  const only = threadMsg(w, t, STAFFER, staffMember(), '// one\n   // two');
  await conversations.handleMessage(only);
  assert.strictEqual(m.sent.length, before + 1, 'a message of only // lines relays nothing');
  assert.ok(!only.deleted, 'and stays as typed in the thread');
});

test('per-line // (ruling 9): the staff Start modal first message holds back its // lines; only // lines relays nothing', async () => {
  const m = makeUser('300000000000000065', 'fake-val');
  const n = makeUser('300000000000000066', 'fake-wen');
  const w = makeWorld({ users: [m, n] });
  const edits = [];
  await conversations.handleStartModal(startModal(w, m, '// internal: check their alts first\nHi, staff here. Got a minute?', edits));
  assert.strictEqual(m.sent.length, 1);
  assert.strictEqual(partsOf(m.sent[0])[0], SIGNED.staffOpened);
  assert.strictEqual(partsOf(m.sent[0])[2], 'Hi, staff here. Got a minute?');
  assert.ok(!JSON.stringify(m.sent).includes('internal') && !JSON.stringify(m.sent).includes('//'), 'the // line never reaches the member');
  const t1 = w.threads.get('thread1');
  assert.match(relayDescs(t1)[0], /internal: check their alts first/, 'the thread mirror keeps the whole message');
  assert.deepStrictEqual(convLog(m.id).filter((e) => e.from === 'staff').map((e) => e.text), ['Hi, staff here. Got a minute?']);
  // Only // lines: nothing reaches the member; the staff-opened line waits for the first real message.
  await conversations.handleStartModal(startModal(w, n, '// just a note for staff', edits));
  assert.strictEqual(n.sent.length, 0, 'nothing relayed');
  const t2 = w.threads.get('thread2');
  assert.match(relayDescs(t2)[0], /just a note for staff/, 'the note is kept in the thread for staff');
  assert.strictEqual(convStore()[t2.id].staffLinePending, true, 'the staff-opened line still waits');
  await conversations.handleMessage(threadMsg(w, t2, STAFFER, staffMember(), 'Hello'));
  assert.strictEqual(partsOf(n.sent[0])[0], SIGNED.staffOpened);
  assert.strictEqual(partsOf(n.sent[0])[2], 'Hello');
});

test('R1e: a staff start for a member with an OLD modmail conversation points at it and opens nothing', async () => {
  const m = makeUser('300000000000000067', 'fake-xia');
  const w = makeWorld({ users: [m] });
  w.makeThread('oldmm1', MODMAIL_PARENT);
  mem.set('modmail.json', { panelMessageId: null, conversations: { [m.id]: { threadId: 'oldmm1', openedAt: Date.now() - 1000, openedBy: 'user' } } });
  const edits = [];
  await conversations.handleStartModal(startModal(w, m, 'hello', edits));
  assert.deepStrictEqual(edits, [{ content: `**fake-xia** already has an open conversation: <#oldmm1>` }]);
  assert.strictEqual(w.modmailParent.created.length, 0, 'nothing opened');
  assert.strictEqual(m.sent.length, 0, 'nothing sent to the member');
  assert.deepStrictEqual(convStore(), {});
  assert.strictEqual(alerts.length, 0);
});

test('R1e: a staff start for a member with an OLD open ticket points at it and opens nothing', async () => {
  const m = makeUser('300000000000000068', 'fake-yul');
  const w = makeWorld({ users: [m] });
  const tk = w.makeThread('tk9', CONTACT_ID);
  w.guild.channels.cache.set('tk9', tk);
  ticketRows.set(`${GUILD_ID}:${m.id}`, 'tk9');
  const edits = [];
  await conversations.handleStartModal(startModal(w, m, 'hello', edits));
  assert.deepStrictEqual(edits, [{ content: `**fake-yul** already has an open conversation: <#tk9>` }]);
  assert.strictEqual(w.parentCreated.length, 0, 'nothing opened');
  assert.strictEqual(m.sent.length, 0);
  assert.strictEqual(ticketRows.get(`${GUILD_ID}:${m.id}`), 'tk9', 'old record untouched');
});

test('R1f: a panel tap, two DMs and a staff start for one member at the same moment -> ONE conversation', async () => {
  const m = makeUser('300000000000000069', 'fake-zed');
  const w = makeWorld({ users: [m] });
  // Slow thread creation widens the window two unserialised opens would race through.
  const create = w.contact.threads.create;
  w.contact.threads.create = async (opts) => { await new Promise((r) => setTimeout(r, 30)); return create(opts); };
  const tap = panelTap(w, m, 'report');
  const edits = [];
  await Promise.all([
    tickets.handleTicketButton(tap),
    conversations.handleMessage(dm(w, m, 'first dm')),
    conversations.handleMessage(dm(w, m, 'second dm')),
    conversations.handleStartModal(startModal(w, m, '', edits)),
  ]);
  assert.strictEqual(w.parentCreated.length, 1, 'one thread');
  assert.strictEqual(Object.keys(convStore()).length, 1, 'one record');
  const t = w.threads.get('thread1');
  assert.deepStrictEqual(relayDescs(t).filter((d) => /dm$/.test(d)), ['first dm', 'second dm'], 'both DMs in the one thread, in order');
  assert.strictEqual(m.sent.filter((p) => partsOf(p).includes(SIGNED_LITERAL.openedDm)).length, 1, 'one opening DM');
});

test('S6: a corrupt conversation store is quarantined and Bot Health is told (behaviour, real files in a scratch copy)', async () => {
  const out = runInScratch(`
    const fs = require('fs'); const path = require('path');
    const alerts = [];
    const hp = require.resolve('./src/bot-health');
    require.cache[hp] = { id: hp, filename: hp, loaded: true, exports: { ...require('./src/bot-health'), alertHealth: async (c, key, text, opts) => { alerts.push({ key, text: String(text), opts: opts === undefined ? null : opts }); return true; } } };
    const conv = require('./src/conversations/conversations');
    fs.writeFileSync(conv.STORE_FILE, '{ not json');
    const state = conv.loadStore({ fake: true });
    setImmediate(() => {
      console.log('RESULT ' + JSON.stringify({ state, alerts, files: fs.readdirSync(path.dirname(conv.STORE_FILE)) }));
    });
  `);
  assert.deepStrictEqual(out.state, { conversations: {} }, 'the engine reads no conversations from it');
  assert.ok(!out.files.includes('conversations.json'), 'the corrupt file is no longer in place');
  assert.ok(out.files.some((f) => f.startsWith('conversations.json.corrupt-')), 'moved aside, not overwritten');
  const a = out.alerts.find((x) => x.key === 'conversations-store-quarantined');
  assert.ok(a, 'Bot Health told');
  assert.ok(/quarantined/.test(a.text));
  assert.ok(!(a.opts && a.opts.pingOwner), 'asks for no owner ping');
  allAlerts.push({ key: a.key, text: a.text, opts: a.opts || undefined });
});

test('alert sites: the opening ping failing and the Mod-Log transcript failing each alert, naming the member', async () => {
  const m = makeUser('300000000000000070', 'fake-amo');
  const w = makeWorld({ users: [m] });
  w.knobs.pingThrows = true;
  await tickets.handleTicketButton(panelTap(w, m, 'inquiry'));
  assert.ok(keyIs(`conversations-ping-failed:${m.id}`));
  w.knobs.pingThrows = false;
  w.knobs.logThrows = true;
  const t = w.threads.get('thread1');
  await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  assert.ok(keyIs(`conversations-log-failed:${m.id}`));
  // A staff start that cannot open.
  const n = makeUser('300000000000000071', 'fake-bix');
  w.directory.set(n.id, n);
  w.knobs.createThrows = true;
  await conversations.handleStartModal(startModal(w, n, 'hi', []));
  assert.ok(alerts.some((a) => a.key === `conversations-open-failed:${n.id}` && /staff-started/.test(a.text)));
});

// Every alert site in src/conversations/conversations.js and src/conversations/tickets.js, each
// identified by its key and text. Session 3 ruling 10: the per-site
// ping must be guarded, so every site has to have fired at least once
// in this run, and no call may ask for an owner ping (main's default:
// alerts ping nobody; opts.pingOwner is the one opt-in).
const ALERT_SITES = [
  ['store quarantined', /^conversations-store-quarantined$/],
  ['engine record cleared', /^conversations-record-cleared:/],
  ['closed record cleared', /^conversations-closed-record-cleared:/],
  ['ping config missing', /^conversations-ping-config-missing$/],
  ['opening ping failed', /^conversations-ping-failed:/],
  ['standing lookup failed', /^conversations-standing-failed:/],
  ['header failed', /^conversations-header-failed:/],
  ['panel open failed', /^conversations-open-failed:/, /Contact Staff/],
  ['DM open failed', /^conversations-open-failed:/, /a DM from .* could not be opened/],
  ['DM relay failed / nothing relayable', /^conversations-relay-failed:/],
  ['old record dropped at handback', /^conversations-old-record-cleared:/],
  ['close failed', /^conversations-close-failed:/],
  ['transcript to Mod-Log failed', /^conversations-log-failed:/],
  ['staff start open failed', /^conversations-open-failed:/, /staff-started/],
  ['promotion did not complete', /^promotion-roles-failed:/],
];
// ════════════════════════════════════════════════════════════════
// Bug pass, Dec 21, 2026. Each of these fails without its fix.
// ════════════════════════════════════════════════════════════════
test('bug pass: closing with a user object as the closer still posts the transcript, naming them (old path)', async () => {
  const m = makeUser('300000000000000101', 'fake-p1');
  const w = makeWorld({ users: [m] });
  mem.set('modmail.json', { panelMessageId: null, conversations: { [m.id]: { threadId: 'gone', openedAt: Date.now(), openedBy: 'user' } } });
  const r = await modmail.closeConversation(w.client, m.id, { id: STAFFER.id, username: STAFFER.username });
  assert.strictEqual(r.logPosted, true);
  assert.strictEqual(w.logSends.length, 1);
  assert.strictEqual(partsOf(w.logSends[0]).find((x) => x.startsWith('**Closed by**')).split('\n')[1], STAFFER.username);
  assert.match(w.logSends[0].files[0].attachment.toString('utf8'), /Closed by: staffer-fake/);
});

test('bug pass: a refused Mod-Log post is tried once more without the embed, on both close paths', async () => {
  for (const engine of [true, false]) {
    const m = makeUser(engine ? '300000000000000102' : '300000000000000103', 'fake-p2');
    const w = makeWorld({ users: [m] });
    const log = await w.client.channels.fetch(LOG_ID);
    const send = log.send;
    log.send = async (p) => { if (p.components) throw new Error('Received one or more errors'); return send(p); };
    if (engine) {
      await conversations.handleMessage(dm(w, m, 'my words'));
      const t = w.threads.get('thread1');
      await conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
    } else {
      mem.set('modmail.json', { panelMessageId: null, conversations: { [m.id]: { threadId: 'gone', openedAt: Date.now() - 1000, openedBy: 'user' } } });
      mem.set('modmail-log.json', { [m.id]: [{ at: Date.now(), from: 'user', text: 'my words' }] });
      assert.strictEqual((await modmail.closeConversation(w.client, m.id, 'staffer')).logPosted, true);
    }
    assert.strictEqual(w.logSends.length, 1, engine ? 'engine' : 'old path');
    assert.match(w.logSends[0].files[0].attachment.toString('utf8'), /my words/);
  }
});

test('bug pass: the old close path tells Bot Health when the transcript cannot post', async () => {
  const m = makeUser('300000000000000104', 'fake-p4');
  const w = makeWorld({ users: [m] });
  w.knobs.logThrows = true;
  mem.set('modmail.json', { panelMessageId: null, conversations: { [m.id]: { threadId: 'gone', openedAt: Date.now(), openedBy: 'user' } } });
  assert.strictEqual((await modmail.closeConversation(w.client, m.id, 'staffer')).logPosted, false);
  assert.ok(keyIs(`modmail-log-failed:${m.id}`));
});

test('bug pass: a DM sent while Close is running opens a new conversation instead of waking the closing thread', async () => {
  const m = makeUser('300000000000000105', 'fake-p5');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'first'));
  const t = w.threads.get('thread1');
  const archive = t.setArchived;
  t.setArchived = async (v) => { await archive(v); await new Promise((r) => setTimeout(r, 30)); };
  const closing = conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  await new Promise((r) => setTimeout(r, 10));
  await Promise.all([closing, conversations.handleMessage(dm(w, m, 'one more thing'))]);
  assert.ok(t.archived, 'the closed thread stays closed');
  const live = Object.keys(convStore());
  assert.strictEqual(live.length, 1, 'the late DM has a recorded conversation');
  assert.deepStrictEqual(relayDescs(w.threads.get(live[0])).filter((d) => d === 'one more thing').length, 1);
});

test('bug pass: a staff line still sending when Close is pressed is in the transcript; a later one is not sent and says so', async () => {
  const m = makeUser('300000000000000106', 'fake-p6');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'hello'));
  const t = w.threads.get('thread1');
  const send = m.send;
  m.send = async (p) => { await new Promise((r) => setTimeout(r, 20)); return send(p); };
  const before = m.sent.length;
  const slow = conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'answer'));
  const late = conversations.handleMessage(threadMsg(w, t, STAFFER, staffMember(), 'second answer'));
  const close = conversations.handleConversationButton(buttonTap(w, `conv:close:${t.id}`, t));
  await Promise.all([slow, late, close]);
  assert.match(w.logSends[0].files[0].attachment.toString('utf8'), /second answer/);
  assert.strictEqual(m.sent.length, before + 3, 'both staff lines, then the closing notice');
  assert.ok(partsOf(m.sent[m.sent.length - 1]).includes(SIGNED_LITERAL.closedDm), 'the last send is the closing notice');
  // Now one that reads the record before the close and gets its turn after it.
  await conversations.handleMessage(dm(w, m, 'again'));
  const t2 = w.threads.get('thread1');
  assert.ok(t2 && !t2.archived && !conversations.isClosedRecord(convStore()[t2.id]), 'the reply revived the same thread');
  const n = m.sent.length;
  let release; const gate = new Promise((r) => { release = r; });
  const hold = conversations.serial(`t:${t2.id}`, () => gate);
  const closing = conversations.handleConversationButton(buttonTap(w, `conv:close:${t2.id}`, t2));
  await flush();
  const tooLate = conversations.handleMessage(threadMsg(w, t2, STAFFER, staffMember(), 'too late'));
  release();
  await Promise.all([hold, closing, tooLate]);
  const after = m.sent.slice(n);
  assert.strictEqual(after.length, 1, 'only the closing notice reaches the member after the close');
  assert.ok(partsOf(after[0]).includes(SIGNED_LITERAL.closedDm));
  assert.ok(!JSON.stringify(m.sent).includes('too late'), 'the late staff line never reaches the member');
  assert.ok(t2.sent.some((p) => p.content === modmail.TEXT.dmNotDelivered), 'the thread says it was not sent');
  assert.ok(t2.archived);
});

test('bug pass: a close whose record cannot be saved is a failed close: thread reopened, closer told, no throw', async () => {
  const m = makeUser('300000000000000107', 'fake-p7');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'hello'));
  const t = w.threads.get('thread1');
  const set = mem.set;
  mem.set = function failing(k, v) { if (k === 'conversations.json') throw new Error('ENOSPC (injected)'); return set.call(this, k, v); };
  const i = buttonTap(w, `conv:close:${t.id}`, t);
  try { await conversations.handleConversationButton(i); } finally { mem.set = set; }
  assert.ok(convStore()[t.id], 'still recorded');
  assert.ok(!t.archived && !t.locked, 'the thread is usable again');
  assert.ok(i.calls.followUp.some((p) => p.ephemeral && p.content === conversations.TEXT.closeFailed));
  assert.ok(keyIs(`conversations-close-failed:${m.id}`));
  assert.strictEqual(w.logSends.length, 0, 'no transcript for a conversation that is still open');
});

test('bug pass: a store that cannot be saved during an open tells the member; nothing escapes', async () => {
  const m = makeUser('300000000000000108', 'fake-p8');
  const w = makeWorld({ users: [m] });
  mem.set('conversations.json', { conversations: { dead: { threadId: 'dead', userId: m.id, door: 'dm', openedAt: 1 } } });
  const set = mem.set;
  mem.set = function failing(k, v) { if (k === 'conversations.json') throw new Error('ENOSPC (injected)'); return set.call(this, k, v); };
  try { await conversations.handleMessage(dm(w, m, 'hello?')); } finally { mem.set = set; }
  assert.deepStrictEqual(m.sent.map((p) => p.content), [SIGNED.failureNotice]);
});

test('bug pass: the message router lets no rejection out', async () => {
  const m = makeUser('300000000000000109', 'fake-p9');
  const w = makeWorld({ users: [m] });
  const bad = dm(w, m, 'x');
  Object.defineProperty(bad, 'attachments', { get() { throw new Error('injected'); } });
  await conversations.handleMessage(bad);
});

test('bug pass: a thread rename (a Discord notice) is never relayed to the member', async () => {
  const m = makeUser('300000000000000110', 'fake-q1');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'hello'));
  const t = w.threads.get('thread1');
  const before = m.sent.length;
  await conversations.handleMessage(Object.assign(threadMsg(w, t, STAFFER, staffMember(), 'liar - watch this one'), { system: true }));
  assert.strictEqual(m.sent.length, before);
});

test('bug pass: a staff line that mentions the member takes them straight back out of the thread, // lines included', async () => {
  const m = makeUser('300000000000000111', 'fake-q2');
  const w = makeWorld({ users: [m] });
  await conversations.handleMessage(dm(w, m, 'hello'));
  const t = w.threads.get('thread1');
  t.members.remove = async (id) => { t.memberSet.delete(String(id)); };
  for (const text of [`<@${m.id}> hi`, `// <@${m.id}> is on thin ice`]) {
    t.memberSet.add(m.id); // what Discord does with the mention
    await conversations.handleMessage(Object.assign(threadMsg(w, t, STAFFER, staffMember(), text), { mentions: { users: new Map([[m.id, m]]) } }));
    assert.ok(!t.memberSet.has(m.id), text);
  }
});

test('bug pass: two quick first staff lines carry the staff-opened words once', async () => {
  const m = makeUser('300000000000000112', 'fake-q3');
  const w = makeWorld({ users: [m] });
  const r = await conversations.openConversation(w.client, m, { door: 'staff', openedBy: 'staff', guild: w.guild });
  await Promise.all(['one', 'two'].map((x) => conversations.handleMessage(threadMsg(w, r.thread, STAFFER, staffMember(), x))));
  assert.strictEqual(m.sent.length, 2);
  assert.strictEqual(m.sent.filter((p) => partsOf(p)[0] === SIGNED.staffOpened).length, 1);
});

test('bug pass: an old ticket whose thread will not archive keeps its record, so Close can be pressed again', async () => {
  const m = makeUser('300000000000000113', 'fake-q4');
  const w = makeWorld({ users: [m] });
  const t = w.makeThread('old-ticket', CONTACT_ID);
  ticketRows.set(`${GUILD_ID}:${m.id}`, t.id);
  w.knobs.archiveThrows = true;
  const tap = () => ({ ...buttonTap(w, 'ticket:close', t), guildId: GUILD_ID });
  await tickets.handleTicketButton(tap());
  assert.strictEqual(ticketRows.get(`${GUILD_ID}:${m.id}`), t.id);
  w.knobs.archiveThrows = false;
  await tickets.handleTicketButton(tap());
  assert.ok(!ticketRows.has(`${GUILD_ID}:${m.id}`));
});

test('bug pass: the plain-line copy of a very long staff message fits Discord', async () => {
  const sent = [];
  const channel = { send: async (p) => { if (p.components) throw new Error('injected'); sent.push(p); } };
  await modmail.replaceWithStaffEmbed({ author: STAFFER, content: 'x'.repeat(3500), attachments: new Map(), channel, delete: async () => {} });
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].content.length <= 2000);
});

// ════════════════════════════════════════════════════════════════
// Self-modmail (Dec 27, 2026): the Dec 20 member-never-added ruling
// was written for members generally and caught staff members too, so
// a staff member's conversation with themselves was useless. The
// split is by role now, in both spots: the thread add and the
// thread-message side. Plain members are untouched.
// ════════════════════════════════════════════════════════════════
// Populate the fake guild's staff role with the given holders, the
// shape ensureStaffInThread reads (the role cache first).
function staffRoleHolders(w, ids) {
  w.guild.roles.cache.set(STAFF_ROLES[0], { id: STAFF_ROLES[0], members: new Map(ids.map((id) => [id, { id }])) });
}

test('self-modmail: a staff member who opens a conversation on themselves is added to their own thread; a plain member is not', async () => {
  const s = makeUser('300000000000000201', 'fake-self');
  const w = makeWorld({ users: [s] });
  staffRoleHolders(w, [STAFFER.id, s.id]);
  const r = await conversations.openConversation(w.client, s, { door: 'staff', openedBy: 'staff', guild: w.guild });
  assert.ok(r.thread, 'the conversation opens');
  assert.ok(r.thread.memberSet.has(s.id), 'the staff member is in their own thread');
  assert.ok(r.thread.memberSet.has(STAFFER.id), 'the other staff holder is added too');

  const p = makeUser('300000000000000202', 'fake-plain');
  const w2 = makeWorld({ users: [p] });
  staffRoleHolders(w2, [STAFFER.id]);
  const r2 = await conversations.openConversation(w2.client, p, { door: 'dm', openedBy: 'dm', guild: w2.guild });
  assert.ok(r2.thread, 'the plain conversation opens');
  assert.ok(!r2.thread.memberSet.has(p.id), 'the plain member is never added (the Dec 20, 2026 ruling stands)');
  assert.ok(r2.thread.memberSet.has(STAFFER.id), 'staff are added to the plain member\'s thread as before');
});

test('self-modmail: the staff member\'s thread post relays to their own DMs as a staff reply; their DM still arrives as the member line', async () => {
  const s = makeUser('300000000000000203', 'fake-self2');
  const w = makeWorld({ users: [s] });
  staffRoleHolders(w, [STAFFER.id, s.id]);
  const r = await conversations.openConversation(w.client, s, { door: 'staff', openedBy: 'staff', guild: w.guild });
  const t = r.thread;
  assert.strictEqual(s.sent.length, 0, 'nothing in the DMs before the first staff line');
  await conversations.handleMessage(threadMsg(w, t, s, staffMember(s.id), 'a staff line to myself'));
  assert.strictEqual(s.sent.length, 1, 'the thread post reached the DMs');
  assert.strictEqual(partsOf(s.sent[0])[0], SIGNED.staffOpened, 'carried as a staff reply (the signed staff-opened line leads)');
  assert.ok(partsOf(s.sent[0]).join(' ').includes('a staff line to myself'));
  assert.deepStrictEqual(convLog(s.id).filter((e) => e.from === 'staff').map((e) => e.text), ['a staff line to myself']);
  // The DM side does not change: a DM from the same person relays
  // into the thread as the member's words.
  await conversations.handleMessage(dm(w, s, 'my member answer'));
  assert.ok(relayDescs(t).includes('my member answer'), 'the DM lands in the thread as a member line');
  assert.deepStrictEqual(convLog(s.id).filter((e) => e.from === 'user').map((e) => e.text), ['my member answer']);
  assert.strictEqual(s.sent.length, 1, 'the DM relay sends nothing back to the DMs');
});

test('self-modmail: a staff line naming the staff member in their own thread does not take them out; a plain member named in theirs still comes out', async () => {
  const s = makeUser('300000000000000204', 'fake-self3');
  const w = makeWorld({ users: [s] });
  staffRoleHolders(w, [STAFFER.id, s.id]);
  const r = await conversations.openConversation(w.client, s, { door: 'staff', openedBy: 'staff', guild: w.guild });
  const t = r.thread;
  const removed = [];
  t.members.remove = async (id) => { removed.push(String(id)); t.memberSet.delete(String(id)); };
  t.memberSet.add(s.id); // what Discord does with the mention
  await conversations.handleMessage(Object.assign(
    threadMsg(w, t, s, staffMember(s.id), `<@${s.id}> noting this here`),
    { mentions: { users: new Map([[s.id, s]]), members: new Map([[s.id, staffMember(s.id)]]) } },
  ));
  assert.deepStrictEqual(removed, [], 'nobody is taken out of a self-conversation');
  assert.ok(t.memberSet.has(s.id), 'the staff member stays in their own thread');

  const p = makeUser('300000000000000205', 'fake-plain2');
  const w2 = makeWorld({ users: [p] });
  await conversations.handleMessage(dm(w2, p, 'hello'));
  const t2 = w2.threads.get('thread1');
  const removed2 = [];
  t2.members.remove = async (id) => { removed2.push(String(id)); t2.memberSet.delete(String(id)); };
  t2.memberSet.add(p.id); // what Discord does with the mention
  await conversations.handleMessage(Object.assign(
    threadMsg(w2, t2, STAFFER, staffMember(), `<@${p.id}> hi`),
    { mentions: { users: new Map([[p.id, p]]) } },
  ));
  assert.deepStrictEqual(removed2, [p.id], 'the plain member is still taken straight back out');
  assert.ok(!t2.memberSet.has(p.id));
});

test('alert sites (ruling 10): every alert site fired in this run with its options recorded, and none asks for an owner ping', async () => {
  // Make sure the sites only some tests reach have fired too.
  {
    const u = makeUser('300000000000000072', 'fake-cyr');
    const w = makeWorld({ users: [u] });
    w.knobs.createThrows = true;
    await tickets.handleTicketButton(panelTap(w, u, 'report'));
  }
  const seen = allAlerts.concat(alerts);
  const missing = ALERT_SITES.filter(([, k, t]) => !seen.some((a) => k.test(a.key) && (!t || t.test(a.text)))).map(([n]) => n);
  assert.deepStrictEqual(missing, [], 'every alert site was exercised');
  const pinging = seen.filter(asksOwnerPing).map((a) => a.key);
  assert.deepStrictEqual(pinging, [], 'no alert asks for an owner ping');
  // The site list is complete: one entry per alertHealth call in the
  // two files; notDelivered is one call carrying two of the listed
  // sites (DM open failed, DM relay failed), hence one fewer call.
  const calls = ['conversations.js', 'tickets.js']
    .map((f) => (fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations', f), 'utf8').match(/\balertHealth\(/g) || []).length)
    .reduce((x, y) => x + y, 0);
  assert.strictEqual(calls, ALERT_SITES.length - 1, `alertHealth call count (${calls}) matches the site list`);
});

// Runs a short script against a throwaway copy of src/ (real files,
// never the real data/), printing one RESULT line of JSON.
function runInScratch(script) {
  const { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conv-scratch-'));
  try {
    const root = path.join(__dirname, '..');
    fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true });
    for (const f of ['config.json', 'package.json']) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(dir, f));
    if (fs.existsSync(path.join(root, 'node_modules'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'run.js'), script);
    const stdout = execFileSync(process.execPath, ['run.js'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
    if (!line) throw new Error(`scratch run printed no RESULT:\n${stdout}`);
    return JSON.parse(line.slice('RESULT '.length));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

(async () => {
  for (const t of queue) await t();
  await flush();
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
