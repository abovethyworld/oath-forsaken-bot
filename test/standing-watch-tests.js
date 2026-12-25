// Tests for the standing watcher (Dec 11, 2026): src/leavers/standing-watch.js
// tracks standing-role changes made by hand in Discord - audit-log
// attribution, Bot Health entries with Record / Dismiss buttons,
// dismissal signatures, departed and settled skips, and event
// coalescing. Run with: node test/standing-watch-tests.js
// Stubs only: in-memory store, fake guild/members/channel, stubbed
// sibling modules. No Discord, no data/ writes.
const assert = require('node:assert');
const { MessageFlags } = require('discord.js');
// New card style (Surface 7): entry posts are Components V2
// containers; the words live in the container's text display and
// the buttons in its action rows.
function payloadText(p) {
  if (!p) return '';
  if (typeof p.content === 'string' && p.content) return p.content;
  const c = (p.components || [])[0];
  const j = c && typeof c.toJSON === 'function' ? c.toJSON() : c;
  const t = ((j && j.components) || []).find((x) => x.type === 10);
  return t ? t.content : '';
}
function payloadButtons(p) {
  const c = (p.components || [])[0];
  const j = c && typeof c.toJSON === 'function' ? c.toJSON() : c;
  return ((j && j.components) || []).filter((x) => x.type === 1).flatMap((r) => r.components);
}

const config = require('../src/config');
const GID = config.guildId;
const MEMBER = config.roles.member;
const GUEST = config.roles.guest;
const FRIEND = config.roles.friend;
const OWNER_ROLE = config.roles.owner;
const RANK = config.seniorityRanks.find((r) => r.minMonths === 0).roleId; // Initiate
const HUMAN = '424242424242424242';
const BOT = '989898989898989898';

// ---- In-memory world -------------------------------------------------
let membership;        // { [GID]: { userId: { standing, at, via } } }
let watchState;        // standing-watch.json contents (null = no file)
let standingWrites;    // [userId, standing, via]
let standingClears;    // [userId]
let reconcileCalls;    // [userId, to]
let refreshCount;
let clearFlagCalls;    // [action, userId]
let recentActions;     // role-sync panel recent list
let departedIds;       // Set of userIds the departed index holds
let settledIds;        // Set of settled userIds
let cleanupCases;      // Map userId -> case

function resetWorld() {
  membership = { [GID]: {} };
  watchState = null;
  standingWrites = [];
  standingClears = [];
  reconcileCalls = [];
  refreshCount = 0;
  clearFlagCalls = [];
  recentActions = [];
  departedIds = new Set();
  settledIds = new Set();
  cleanupCases = new Map();
}

// ---- Store stub --------------------------------------------------------
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  getMembership: (guildId) => membership[guildId] || {},
  setMembershipStanding: (guildId, userId, standing, via) => {
    standingWrites.push([userId, standing, via]);
    membership[guildId] ??= {};
    membership[guildId][userId] = { standing, at: Date.now(), via };
  },
  clearMembershipStanding: (guildId, userId) => {
    standingClears.push(userId);
    if (membership[guildId]) delete membership[guildId][userId];
  },
  loadJsonSafe: (file, fallback) => {
    if (String(file).includes('standing-watch')) {
      return watchState === null ? fallback() : JSON.parse(JSON.stringify(watchState));
    }
    return fallback();
  },
  atomicWrite: (file, data) => {
    if (String(file).includes('standing-watch')) watchState = JSON.parse(JSON.stringify(data));
  },
};

// ---- Sibling stubs -------------------------------------------------------
const stub = (rel, exports) => {
  const p = require.resolve(rel);
  if (!require.cache[p]) require.cache[p] = { exports: {} };
  require.cache[p].exports = exports;
};
stub('../src/ranks/role-sync-panel', {
  loadState: () => ({ recent: recentActions }),
  clearFlag: (action, userId) => { clearFlagCalls.push([action, userId]); return true; },
});
stub('../src/actionable', { isDepartedUser: (id) => departedIds.has(String(id)) });
stub('../src/wom-sync/sync-settled', {
  loadSettled: () => ({ userIds: settledIds }),
  isUserSettled: (s, id) => s.userIds.has(String(id)),
});
stub('../src/leavers/standing-reconcile', {
  // The real reconcile announces standing.changed and the comp
  // roster refresh is that announcement's subscriber (src/events.js);
  // the stub schedules the refresh directly to model the same
  // same-action effect.
  reconcileStandingSwap: async (c, g, id, to) => {
    reconcileCalls.push([id, to]);
    require('../src/competitions/comp-roster').scheduleRefresh(g);
    return {};
  },
  summaryLine: () => '',
});
stub('../src/competitions/comp-roster', { scheduleRefresh: () => { refreshCount++; } });
stub('../src/leavers/leaver-cleanup', { getCase: (id) => cleanupCases.get(String(id)) || null });

// ---- Fake Discord ----------------------------------------------------------
const healthMsgs = new Map();
let healthSeq = 0;
let healthSends;
let healthEdits;
const healthChannel = {
  id: 'health-chan',
  send: async (payload) => {
    const msg = {
      id: `hm${++healthSeq}`,
      payload,
      pinned: false,
      flags: { has: (f) => !!(msg.payload && msg.payload.flags === f) },
      edit: async (p) => { msg.payload = p; healthEdits.push(p); return msg; },
    };
    healthMsgs.set(msg.id, msg);
    healthSends.push(payload);
    return msg;
  },
  messages: { fetch: async (id) => healthMsgs.get(id) || null },
};
stub('../src/bot-health', { ensureHealthChannel: async () => healthChannel });

const client = {
  user: { id: BOT },
  channels: { fetch: async (id) => (id === 'health-chan' ? healthChannel : null) },
};

function fakeMember(id, roleIds, { bot = false } = {}) {
  const cache = new Map(roleIds.map((r) => [r, { id: r }]));
  return { id, displayName: `User${id}`, user: { id, username: `user${id}`, bot }, roles: { cache }, guild: null };
}

function fakeGuild(members) {
  const cache = new Map(members.map((m) => [String(m.id), m]));
  const g = {
    id: GID,
    members: {
      cache,
      fetch: async (id) => {
        const m = cache.get(String(id));
        if (!m) { const e = new Error('Unknown Member'); e.code = 10007; throw e; }
        return m;
      },
    },
    channels: { cache: new Map() },
  };
  for (const m of members) m.guild = g;
  return g;
}

// An audit log page naming one actor for one member's role change.
const auditWith = (targetId, executor, roleId) => async () => ({
  entries: new Map([['e1', {
    target: { id: targetId },
    executor,
    createdTimestamp: Date.now(),
    changes: [{ key: '$add', new: [{ id: roleId }], old: [] }],
  }]]),
});
const auditEmpty = async () => ({ entries: new Map() });
const humanAudit = (targetId, roleId) => auditWith(targetId, { id: HUMAN, bot: false }, roleId);
const botAudit = (targetId, roleId) => auditWith(targetId, { id: BOT, bot: true }, roleId);

const sw = require('../src/leavers/standing-watch');

function resetAll() {
  resetWorld();
  healthSends = [];
  healthEdits = [];
  healthMsgs.clear();
}
const openOf = (id) => sw.loadState().open[String(id)];

async function run() {
  // ---- Pure decisions ---------------------------------------------------
  resetAll();
  assert.strictEqual(sw.impliedStanding(new Set([MEMBER])), 'member');
  assert.strictEqual(sw.impliedStanding(new Set([RANK])), 'member', 'a rank role implies member');
  assert.strictEqual(sw.impliedStanding(new Set([GUEST])), 'guest');
  assert.strictEqual(sw.impliedStanding(new Set([FRIEND])), 'friend');
  assert.strictEqual(sw.impliedStanding(new Set([FRIEND, RANK])), 'friend', 'Friend beats a held rank');
  assert.strictEqual(sw.impliedStanding(new Set([GUEST, RANK])), 'member', 'a rank beats Guest');
  assert.strictEqual(sw.impliedStanding(new Set([MEMBER, FRIEND])), 'member');
  assert.strictEqual(sw.impliedStanding(new Set()), null);
  assert.strictEqual(sw.effectiveStanding(null, new Set([FRIEND])), 'friend', 'no record + Friend role is the Friend state');
  assert.strictEqual(sw.effectiveStanding(null, new Set([MEMBER])), null);
  assert.strictEqual(sw.effectiveStanding('guest', new Set([FRIEND])), 'guest');
  assert.notStrictEqual(
    sw.signatureFor(new Set([MEMBER]), null),
    sw.signatureFor(new Set([MEMBER]), 'guest'),
    'the signature covers the record leg as well as the roles');

  // ---- A bot's own change is never tracked ------------------------------
  resetAll();
  {
    const id = '1001';
    const newM = fakeMember(id, [MEMBER]);
    const g = fakeGuild([newM]);
    const seen = await sw.onMemberUpdate(client, fakeMember(id, []), newM,
      { coalesceMs: 0, fetchAuditLogs: botAudit(id, MEMBER) });
    assert.strictEqual(seen, false, 'bot-actor change is skipped');
    assert.strictEqual(healthSends.length, 0, 'no entry posted for a bot change');
    assert.ok(!openOf(id), 'no open entry stored');
  }

  // ---- A human mismatch flags once; a second event edits, not stacks -----
  resetAll();
  {
    const id = '1002';
    const newM = fakeMember(id, [MEMBER]);
    const g = fakeGuild([newM]);
    const seen = await sw.onMemberUpdate(client, fakeMember(id, []), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, MEMBER) });
    assert.strictEqual(seen, true);
    assert.strictEqual(healthSends.length, 1, 'one entry posted');
    assert.ok(payloadText(healthSends[0]).includes(`<@${id}>`), 'entry names the member');
    assert.ok(payloadText(healthSends[0]).includes(`<@${HUMAN}>`), 'entry names who made the change');
    assert.ok(payloadText(healthSends[0]).includes('no record'), 'entry states the record side');
    assert.ok(openOf(id), 'open entry stored');
    assert.deepStrictEqual(clearFlagCalls, [['norecord', id], ['friend', id]],
      'posting supersedes the panel flags');
    // A follow-up tweak to the same final mismatch edits the entry.
    const newerM = fakeMember(id, [MEMBER, RANK]);
    fakeGuild([newerM]);
    const again = await sw.onMemberUpdate(client, newM, newerM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, RANK) });
    assert.strictEqual(again, true);
    assert.strictEqual(healthSends.length, 1, 'no second entry stacked');
    assert.strictEqual(healthEdits.length, 1, 'the open entry was edited instead');
  }

  // ---- No mismatch stays silent -------------------------------------------
  resetAll();
  {
    const id = '1003';
    membership[GID][id] = { standing: 'member', at: Date.now() - 86400000, via: 'approval' };
    const newM = fakeMember(id, [MEMBER, RANK]);
    fakeGuild([newM]);
    const seen = await sw.onMemberUpdate(client, fakeMember(id, [MEMBER]), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, RANK) });
    assert.strictEqual(seen, false, 'a rank change on a recorded member is silent');
    assert.strictEqual(healthSends.length, 0);
  }

  // ---- A rank role alone flags as member ----------------------------------
  resetAll();
  {
    const id = '1004';
    const newM = fakeMember(id, [RANK]);
    fakeGuild([newM]);
    const seen = await sw.onMemberUpdate(client, fakeMember(id, []), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, RANK) });
    assert.strictEqual(seen, true, 'rank held with no record flags');
    const btn = payloadButtons(healthSends[0])[0];
    assert.strictEqual(btn.custom_id, `swatch:record:${id}`);
    assert.strictEqual(btn.label, 'Record User1004 as Member');
  }

  // ---- A Guest role alone flags as guest ------------------------------------
  resetAll();
  {
    const id = '1005';
    const newM = fakeMember(id, [GUEST]);
    fakeGuild([newM]);
    const seen = await sw.onMemberUpdate(client, fakeMember(id, []), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, GUEST) });
    assert.strictEqual(seen, true, 'guest role with no record flags');
    assert.ok(payloadText(healthSends[0]).includes('**Guest**'));
  }

  // ---- Departed and settled members are skipped ------------------------------
  resetAll();
  {
    const id = '1006';
    departedIds.add(id);
    const newM = fakeMember(id, [MEMBER]);
    fakeGuild([newM]);
    const seen = await sw.onMemberUpdate(client, fakeMember(id, []), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, MEMBER) });
    assert.strictEqual(seen, false, 'a departed member gets no record offer');
    assert.strictEqual(healthSends.length, 0);

    const id2 = '1007';
    membership[GID][id2] = { standing: 'left', at: Date.now(), via: 'leaver-cleanup' };
    const newM2 = fakeMember(id2, [MEMBER]);
    fakeGuild([newM2]);
    const seen2 = await sw.onMemberUpdate(client, fakeMember(id2, []), newM2,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id2, MEMBER) });
    assert.strictEqual(seen2, false, "a 'left' record gets no record offer");
    assert.strictEqual(healthSends.length, 0);

    const id3 = '1008';
    settledIds.add(id3);
    const newM3 = fakeMember(id3, [MEMBER]);
    fakeGuild([newM3]);
    const seen3 = await sw.onMemberUpdate(client, fakeMember(id3, []), newM3,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id3, MEMBER) });
    assert.strictEqual(seen3, false, 'a settled member is left alone');
    assert.strictEqual(healthSends.length, 0);
  }

  // ---- An unnamed change: cautious when the bot just acted, open otherwise ---
  resetAll();
  {
    const id = '1009';
    membership[GID][id] = { standing: 'guest', at: Date.now(), via: 'approval' };
    const newM = fakeMember(id, [MEMBER]);
    fakeGuild([newM]);
    const seen = await sw.onMemberUpdate(client, fakeMember(id, [GUEST]), newM,
      { coalesceMs: 0, fetchAuditLogs: auditEmpty });
    assert.strictEqual(seen, false, 'unnamed change + a freshly written record: cautious skip');
    assert.strictEqual(healthSends.length, 0);

    membership[GID][id] = { standing: 'guest', at: Date.now() - 3600000, via: 'approval' };
    const seen2 = await sw.onMemberUpdate(client, fakeMember(id, [GUEST]), newM,
      { coalesceMs: 0, fetchAuditLogs: auditEmpty });
    assert.strictEqual(seen2, true, 'unnamed change + an old record: flagged without an actor');
    assert.ok(payloadText(healthSends[0]).includes('not named in the audit log'));
    assert.strictEqual(openOf(id).actorId, null);
  }

  // ---- Coalescing: a burst of edits is one entry on the final state -----------
  resetAll();
  {
    const id = '1010';
    const m1 = fakeMember(id, [GUEST]);
    const m2 = fakeMember(id, [GUEST, MEMBER]);
    const m3 = fakeMember(id, [GUEST, MEMBER, RANK]);
    const g = fakeGuild([m3]);
    m1.guild = g; m2.guild = g;
    const opts = { coalesceMs: 40, fetchAuditLogs: humanAudit(id, MEMBER) };
    const p1 = sw.onMemberUpdate(client, fakeMember(id, []), m1, opts);
    const p2 = sw.onMemberUpdate(client, m1, m2, opts);
    const p3 = sw.onMemberUpdate(client, m2, m3, opts);
    assert.strictEqual(await p1, true);
    assert.strictEqual(await p2, true, 'a coalesced follow-up is accepted, not dropped');
    assert.strictEqual(await p3, true);
    assert.strictEqual(healthSends.length, 0, 'nothing posts before the window closes');
    await new Promise((r) => setTimeout(r, 120));
    assert.strictEqual(healthSends.length, 1, 'the burst produced exactly one entry');
    assert.ok(payloadText(healthSends[0]).includes('**Member**'), 'the entry reflects the final state');
  }

  // ---- Buttons ------------------------------------------------------------------
  // discord.js Collections carry .some(); a plain Map does not.
  const roleCache = (ids) => {
    const cache = new Map(ids.map((r) => [r, { id: r }]));
    cache.some = (fn) => [...cache.values()].some(fn);
    return cache;
  };
  const ownerMember = () => ({ roles: { cache: roleCache([OWNER_ROLE]) } });
  const plainMember = () => ({ roles: { cache: roleCache([MEMBER]) } });
  function fakeInteraction(customId, member, guild) {
    const replies = [];
    return {
      customId,
      user: { id: 'owner-user', tag: 'owner#0001' },
      member,
      guild,
      guildId: GID,
      client,
      reply: async (o) => { replies.push(o); return o; },
      _replies: replies,
    };
  }

  // Record: writes through the Set standing path and resolves the entry.
  resetAll();
  {
    const id = '1011';
    membership[GID][id] = { standing: 'guest', at: Date.now() - 86400000, via: 'approval' };
    const newM = fakeMember(id, [MEMBER]);
    const g = fakeGuild([newM]);
    await sw.onMemberUpdate(client, fakeMember(id, [GUEST]), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, MEMBER) });
    assert.ok(openOf(id), 'entry open before the tap');
    const msgId = openOf(id).messageId;

    const ix = fakeInteraction(`swatch:record:${id}`, ownerMember(), g);
    await sw.handleStandingWatchButton(ix);
    assert.deepStrictEqual(standingWrites, [[id, 'member', 'standing-watch']],
      'the record is written the Set standing way');
    assert.deepStrictEqual(reconcileCalls, [[id, 'member']], 'the reconcile runs in the same action');
    assert.ok(refreshCount >= 1, 'the comp roster refresh is scheduled');
    assert.ok(!openOf(id), 'the entry is resolved');
    const stored = healthMsgs.get(msgId);
    assert.ok(payloadText(stored.payload).includes('now recorded as **Member**'), 'the entry shows the resolution');
    assert.strictEqual(stored.payload.flags, MessageFlags.IsComponentsV2, 'the resolved entry stands in the new style');
    assert.deepStrictEqual(payloadButtons(stored.payload), [], 'the buttons come off');
    assert.strictEqual(ix._replies.length, 1);
    assert.ok(ix._replies[0].ephemeral, 'the tap answer is private');
  }

  // The Record audit line goes to the real Mod-Log, never to the
  // channel config.channels.modLog names (that key points at
  // Mod-And-Notes - the known trap).
  resetAll();
  {
    assert.strictEqual(sw.auditLogChannelId(), '1558881164452696105',
      'the audit line targets the real Mod-Log channel id');
    assert.notStrictEqual(sw.auditLogChannelId(), config.channels.modLog,
      'the audit line never uses the trapped channels.modLog value');
    const id = '1015';
    membership[GID][id] = { standing: 'guest', at: Date.now() - 86400000, via: 'approval' };
    const newM = fakeMember(id, [MEMBER]);
    const g = fakeGuild([newM]);
    const modLogSends = [];
    const notesSends = [];
    g.channels.cache.set('1558881164452696105', {
      id: '1558881164452696105',
      send: async (p) => { modLogSends.push(p); return { id: 'ml1' }; },
    });
    g.channels.cache.set(config.channels.modLog, {
      id: config.channels.modLog,
      send: async (p) => { notesSends.push(p); return { id: 'mn1' }; },
    });
    await sw.onMemberUpdate(client, fakeMember(id, [GUEST]), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, MEMBER) });
    const ix = fakeInteraction(`swatch:record:${id}`, ownerMember(), g);
    await sw.handleStandingWatchButton(ix);
    assert.strictEqual(modLogSends.length, 1, 'the audit line posts once to Mod-Log');
    assert.ok(modLogSends[0].content.includes('Standing watch:'), 'the audit line is the standing watch post');
    assert.ok(modLogSends[0].content.includes('recorded'), 'the audit line names the record');
    assert.strictEqual(notesSends.length, 0, 'nothing lands in Mod-And-Notes');
  }

  // The gate: Lord of Chaos only.
  resetAll();
  {
    const id = '1012';
    const newM = fakeMember(id, [MEMBER]);
    const g = fakeGuild([newM]);
    await sw.onMemberUpdate(client, fakeMember(id, []), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, MEMBER) });
    const ix = fakeInteraction(`swatch:record:${id}`, plainMember(), g);
    await sw.handleStandingWatchButton(ix);
    assert.strictEqual(ix._replies[0].content, 'Owner only.');
    assert.strictEqual(standingWrites.length, 0, 'a non-owner tap writes nothing');
    assert.ok(openOf(id), 'the entry stays open');
  }

  // Dismiss: the same state never re-flags; a new state re-arms.
  resetAll();
  {
    const id = '1013';
    const newM = fakeMember(id, [MEMBER]);
    const g = fakeGuild([newM]);
    await sw.onMemberUpdate(client, fakeMember(id, []), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, MEMBER) });
    const ix = fakeInteraction(`swatch:dismiss:${id}`, ownerMember(), g);
    await sw.handleStandingWatchButton(ix);
    assert.ok(!openOf(id), 'dismissal resolves the entry');
    assert.ok(sw.loadState().dismissed[id], 'the dismissal is remembered');
    assert.strictEqual(sw.isDismissed(id, sw.signatureFor(new Set([MEMBER]), null)), true);

    const sendsBefore = healthSends.length;
    const again = await sw.onMemberUpdate(client, fakeMember(id, []), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, MEMBER) });
    assert.strictEqual(again, false, 'the dismissed state stays silent');
    assert.strictEqual(healthSends.length, sendsBefore);

    // The roles change again (member role swapped for a rank role):
    // a new signature, the same mismatch - the watcher re-arms.
    const swapped = fakeMember(id, [RANK]);
    fakeGuild([swapped]);
    const rearmed = await sw.onMemberUpdate(client, newM, swapped,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, RANK) });
    assert.strictEqual(rearmed, true, 'a new role state re-arms the watcher');
    assert.strictEqual(healthSends.length, sendsBefore + 1);
  }

  // Record as Friend: the record clears, the reconcile runs as 'friend'.
  resetAll();
  {
    const id = '1014';
    membership[GID][id] = { standing: 'member', at: Date.now() - 86400000, via: 'approval' };
    const newM = fakeMember(id, [FRIEND]);
    const g = fakeGuild([newM]);
    const seen = await sw.onMemberUpdate(client, fakeMember(id, [MEMBER]), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, FRIEND) });
    assert.strictEqual(seen, true, 'a hand move to Friend flags');
    assert.ok(payloadText(healthSends[0]).includes('**Friend of the Clan**'));
    const ix = fakeInteraction(`swatch:record:${id}`, ownerMember(), g);
    await sw.handleStandingWatchButton(ix);
    assert.deepStrictEqual(standingClears, [id], 'Friend is recorded by clearing the record');
    assert.deepStrictEqual(reconcileCalls, [[id, 'friend']]);
    assert.ok(!membership[GID][id], 'no record remains');
    assert.ok(!openOf(id));
  }

  // A cleanup case owns the record: the Record tap refuses like Set standing.
  resetAll();
  {
    const id = '1015';
    const newM = fakeMember(id, [MEMBER]);
    const g = fakeGuild([newM]);
    await sw.onMemberUpdate(client, fakeMember(id, []), newM,
      { coalesceMs: 0, fetchAuditLogs: humanAudit(id, MEMBER) });
    cleanupCases.set(id, { userId: id });
    const ix = fakeInteraction(`swatch:record:${id}`, ownerMember(), g);
    await sw.handleStandingWatchButton(ix);
    assert.ok(ix._replies[0].content.includes('open cleanup case'), 'the tap defers to the case');
    assert.strictEqual(standingWrites.length, 0, 'nothing is written over a case');
    assert.ok(openOf(id), 'the entry stays open for later');
  }

  // ---- Wiring ---------------------------------------------------------------------
  {
    const fs = require('node:fs');
    const indexSrc = fs.readFileSync(require.resolve('../src/index.js'), 'utf8');
    const buttonsSrc = fs.readFileSync(require.resolve('../src/buttons.js'), 'utf8');
    assert.ok(indexSrc.includes("require('./leavers/standing-watch')")
      && indexSrc.includes('onStandingWatchUpdate(client, oldMember, newMember)'),
      'index hooks the watcher into GuildMemberUpdate');
    assert.ok(buttonsSrc.includes("kind === 'swatch'"), 'buttons route the swatch kind');
  }

  console.log('standing-watch tests: all passed');
}

run().catch((err) => { console.error(err); process.exit(1); });
