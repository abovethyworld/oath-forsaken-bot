'use strict';

// Front room sync (Dec 25, 2026): the new-member copies of the
// standing Rules and Clan-Ranks channels stay one for one with the
// standing channels. The owner's words: "Ok they need to be synced"
// and "One for one."
//
// The standing posts are hand-kept by the owner and staff, and the bot
// never posts in the standing channels. The copies in THE GATE are
// bot-authored, so the bot can keep them exact: every post in a
// standing channel has exactly one matching post in its copy, same
// order, same words, same pictures. Sync flows standing to copy
// only, never back; nothing in a standing channel is ever written,
// edited, or deleted here.
//
// Two legs:
// - Events: a create, edit, or delete in a standing channel is
//   mirrored into its copy as it happens (wired in src/index.js).
// - The front-room-sync job (hourly): walks both pairs and repairs
//   any drift the events missed (bot downtime, a missed event). A
//   clean walk is silent. A repair that cannot be completed raises
//   ONE Bot Health entry per failure spell, no pings (the standing
//   alert rule); the spell is kept in the state file so the same
//   failure does not re-post every run, and a clean run re-arms it.
//
// The pairing lives in data/front-room-sync.json:
// { pairs: { <standingChannelId>: { copyId, map: { standingMsgId:
// copyMsgId } } }, alertSig }. The map is seeded by the first walk
// that finds a pair unmapped: posts pair by order, and the content
// pass below then edits any copy whose words have drifted, so the
// seed cannot bless a wrong copy.

const fs = require('node:fs');
const path = require('node:path');
const { AttachmentBuilder, MessageFlags } = require('discord.js');
const config = require('../config');
const store = require('../store');

const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'front-room-sync.json');
const ALERT_KEY = 'front-room-sync';
const PAGE = 100;

// The two pairs, named from config so the ids live in one place.
function pairs(cfg = config) {
  const ch = (cfg && cfg.channels) || {};
  const out = [];
  if (ch.rules && ch.rulesCopy) out.push({ name: 'rules', standingId: String(ch.rules), copyId: String(ch.rulesCopy) });
  if (ch.clanRanks && ch.clanRanksCopy) out.push({ name: 'clan-ranks', standingId: String(ch.clanRanks), copyId: String(ch.clanRanksCopy) });
  return out;
}

function pairForChannel(channelId, cfg = config) {
  return pairs(cfg).find((p) => p.standingId === String(channelId)) || null;
}

// ─── Message shape ────────────────────────────────────────────────

function listOf(coll) {
  if (!coll) return [];
  if (Array.isArray(coll)) return coll;
  if (typeof coll.values === 'function') return [...coll.values()];
  return [];
}

function embedsOf(message) {
  return listOf(message.embeds).map((e) => (e && typeof e.toJSON === 'function' ? e.toJSON() : e));
}

function attachmentsOf(message) {
  return listOf(message.attachments).map((a) => ({
    name: a && a.name ? a.name : null,
    size: a && Number.isFinite(a.size) ? a.size : 0,
    url: a && a.url ? a.url : null,
  }));
}

function componentsOf(message) {
  return listOf(message.components).map((c) => (c && typeof c.toJSON === 'function' ? c.toJSON() : c));
}

// What "the same post" means: words, embeds, picture names and
// sizes, and components. Attachment urls are NOT part of it - a
// re-uploaded picture lives at a new url by definition.
function signatureOf(message) {
  return JSON.stringify({
    content: (message && message.content) || '',
    embeds: embedsOf(message || {}),
    attachments: attachmentsOf(message || {}).map(({ name, size }) => ({ name, size })),
    components: componentsOf(message || {}),
  });
}

async function defaultFetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`attachment fetch HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// The send/edit payload that reproduces a standing post in its
// copy: same words, same embeds, the pictures re-uploaded under
// their own names, same components. Nothing is allowed to ping.
async function payloadOf(message, fetchBuffer = defaultFetchBuffer) {
  const files = [];
  for (const a of attachmentsOf(message)) {
    if (!a.url) continue;
    let data = null;
    try { data = await fetchBuffer(a.url); } catch { data = null; }
    files.push(new AttachmentBuilder(data || a.url, { name: a.name || 'file' }));
  }
  const payload = {
    content: (message && message.content) || '',
    embeds: embedsOf(message || {}),
    files,
    allowedMentions: { parse: [] },
  };
  const components = componentsOf(message || {});
  if (components.length) {
    payload.components = components;
    if (message.flags && typeof message.flags.has === 'function' && message.flags.has(MessageFlags.IsComponentsV2)) {
      payload.flags = MessageFlags.IsComponentsV2;
    }
  }
  return payload;
}

function isEmptyPayload(payload) {
  return !payload.content && !(payload.embeds && payload.embeds.length)
    && !(payload.files && payload.files.length) && !(payload.components && payload.components.length);
}

// Every post in a channel, oldest first. Discord serves newest
// first in pages of at most 100; walk back with `before`.
async function fetchAll(channel) {
  const out = [];
  let before;
  for (;;) {
    const batch = await channel.messages.fetch({ limit: PAGE, ...(before ? { before } : {}) });
    const arr = listOf(batch);
    if (!arr.length) break;
    out.push(...arr);
    if (arr.length < PAGE) break;
    before = arr[arr.length - 1].id;
  }
  return out.reverse();
}

// ─── State ────────────────────────────────────────────────────────

function defaultLoadState() {
  const raw = store.loadJsonPlain(STATE_FILE, () => null);
  return raw && typeof raw === 'object' && raw.pairs && typeof raw.pairs === 'object'
    ? raw
    : { pairs: {}, alertSig: null };
}

function defaultSaveState(state) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    store.atomicWrite(STATE_FILE, state);
  } catch (e) {
    console.error('[front-room-sync] state write failed:', e.message);
  }
}

// ─── Shared context (deps seams, the card-population pattern) ────

function buildCtx(client, deps = {}) {
  return {
    client,
    config: deps.config || config,
    loadState: deps.loadState || defaultLoadState,
    saveState: deps.saveState || defaultSaveState,
    fetchBuffer: deps.fetchBuffer || defaultFetchBuffer,
    alert: deps.alert || ((text) => require('../bot-health').alertHealth(client, ALERT_KEY, text)),
    resolveChannel: deps.resolveChannel || (async (id) => {
      const cached = client.channels && client.channels.cache ? client.channels.cache.get(id) : null;
      if (cached) return cached;
      return client.channels && client.channels.fetch ? client.channels.fetch(id).catch(() => null) : null;
    }),
  };
}

// One queue for every leg: an event mirror and a reconcile walk
// never work the same pair at the same moment.
let queueTail = Promise.resolve();
function enqueue(fn) {
  const run = queueTail.then(fn, fn);
  queueTail = run.catch(() => {});
  return run;
}

function pairEntry(state, pair) {
  if (!state.pairs[pair.standingId] || typeof state.pairs[pair.standingId] !== 'object') {
    state.pairs[pair.standingId] = { copyId: pair.copyId, map: {} };
  }
  const entry = state.pairs[pair.standingId];
  entry.copyId = pair.copyId;
  if (!entry.map || typeof entry.map !== 'object') entry.map = {};
  return entry;
}

// ─── Event legs ───────────────────────────────────────────────────

async function mirrorCreate(ctx, pair, message) {
  const copyCh = await ctx.resolveChannel(pair.copyId);
  if (!copyCh) throw new Error(`copy channel ${pair.copyId} did not resolve`);
  const payload = await payloadOf(message, ctx.fetchBuffer);
  if (isEmptyPayload(payload)) return null;
  const sent = await copyCh.send(payload);
  const state = ctx.loadState();
  pairEntry(state, pair).map[message.id] = sent.id;
  ctx.saveState(state);
  return sent.id;
}

async function mirrorUpdate(ctx, pair, message) {
  const state = ctx.loadState();
  const copyId = pairEntry(state, pair).map[message.id];
  if (!copyId) return false; // unmapped: the reconcile walk pairs it
  const copyCh = await ctx.resolveChannel(pair.copyId);
  if (!copyCh) throw new Error(`copy channel ${pair.copyId} did not resolve`);
  const copyMsg = await copyCh.messages.fetch(copyId).catch(() => null);
  if (!copyMsg) { // the copy post is gone; the walk reposts it
    delete pairEntry(state, pair).map[message.id];
    ctx.saveState(state);
    return false;
  }
  if (signatureOf(copyMsg) === signatureOf(message)) return true;
  await copyMsg.edit(await payloadOf(message, ctx.fetchBuffer));
  return true;
}

async function mirrorDelete(ctx, pair, messageId) {
  const state = ctx.loadState();
  const entry = pairEntry(state, pair);
  const copyId = entry.map[messageId];
  if (!copyId) return false;
  delete entry.map[messageId];
  ctx.saveState(state);
  const copyCh = await ctx.resolveChannel(pair.copyId);
  if (!copyCh) throw new Error(`copy channel ${pair.copyId} did not resolve`);
  const copyMsg = await copyCh.messages.fetch(copyId).catch(() => null);
  if (copyMsg) await copyMsg.delete().catch(() => {});
  return true;
}

// Event handlers, wired in src/index.js. Each one ignores every
// channel but the two standing ones, never throws (a failed mirror
// is the reconcile walk's job to repair, and the walk alerts when
// IT cannot), and runs inside the shared queue.
async function onMessageCreate(client, message, deps = {}) {
  try {
    if (!message || !message.channelId) return;
    const pair = pairForChannel(message.channelId, deps.config || config);
    if (!pair) return;
    const ctx = buildCtx(client, deps);
    await enqueue(() => mirrorCreate(ctx, pair, message));
  } catch (e) {
    console.error('[front-room-sync] create mirror failed:', e.message);
  }
}

async function onMessageUpdate(client, oldMessage, newMessage, deps = {}) {
  try {
    if (!newMessage) return;
    let message = newMessage;
    if (message.partial && typeof message.fetch === 'function') {
      message = await message.fetch().catch(() => null);
      if (!message) return;
    }
    if (!message.channelId) return;
    const pair = pairForChannel(message.channelId, deps.config || config);
    if (!pair) return;
    const ctx = buildCtx(client, deps);
    await enqueue(() => mirrorUpdate(ctx, pair, message));
  } catch (e) {
    console.error('[front-room-sync] update mirror failed:', e.message);
  }
}

async function onMessageDelete(client, message, deps = {}) {
  try {
    if (!message || !message.channelId || !message.id) return;
    const pair = pairForChannel(message.channelId, deps.config || config);
    if (!pair) return;
    const ctx = buildCtx(client, deps);
    await enqueue(() => mirrorDelete(ctx, pair, message.id));
  } catch (e) {
    console.error('[front-room-sync] delete mirror failed:', e.message);
  }
}

async function onMessageBulkDelete(client, messages, deps = {}) {
  for (const message of listOf(messages)) {
    await onMessageDelete(client, message, deps);
  }
}

// ─── Reconcile leg (the front-room-sync job) ─────────────────────

// Walk one pair and make the copy match the standing channel one
// for one. Returns the actions taken; throws when a repair cannot
// be completed, and the caller decides the alert.
async function reconcilePair(ctx, pair) {
  const standingCh = await ctx.resolveChannel(pair.standingId);
  const copyCh = await ctx.resolveChannel(pair.copyId);
  if (!standingCh) throw new Error(`standing channel ${pair.standingId} did not resolve`);
  if (!copyCh) throw new Error(`copy channel ${pair.copyId} did not resolve`);
  const standing = await fetchAll(standingCh);
  const copies = await fetchAll(copyCh);
  const copyById = new Map(copies.map((m) => [m.id, m]));

  const state = ctx.loadState();
  const entry = pairEntry(state, pair);
  const map = entry.map;

  // Drop pairings whose either end is gone.
  const standingIds = new Set(standing.map((m) => m.id));
  for (const sid of Object.keys(map)) {
    if (!standingIds.has(sid) || !copyById.has(map[sid])) delete map[sid];
  }

  // Seed an untouched pair by order (the posts copied by hand when
  // the front room was built): same count, paired oldest to
  // oldest. The content pass below still verifies every pair, so a
  // seed can only stand when the words match or get repaired.
  if (Object.keys(map).length === 0 && standing.length === copies.length) {
    standing.forEach((m, i) => { map[m.id] = copies[i].id; });
  }

  const actions = [];

  // Structure: the copy's post order must be the standing order
  // through the map. From the first place the two sequences part,
  // the copy tail is rebuilt (Discord cannot insert a post into
  // the middle of a channel, so a mid-list change lands as
  // delete-and-repost from that point; the end of the list, the
  // only place posts are added in practice, rebuilds nothing
  // before it).
  const expected = standing.map((m) => map[m.id] || null);
  const actual = copies.map((m) => m.id);
  let i = 0;
  while (i < expected.length && expected[i] && actual[i] === expected[i]) i++;
  if (i < expected.length || actual.length !== expected.length) {
    for (let j = i; j < actual.length; j++) {
      const extra = copyById.get(actual[j]);
      if (extra) await extra.delete();
      actions.push(`removed copy post ${actual[j]}`);
    }
    for (let j = i; j < standing.length; j++) delete map[standing[j].id];
    for (let j = i; j < standing.length; j++) {
      const payload = await payloadOf(standing[j], ctx.fetchBuffer);
      if (isEmptyPayload(payload)) throw new Error(`standing post ${standing[j].id} reads empty; not mirrored`);
      const sent = await copyCh.send(payload);
      map[standing[j].id] = sent.id;
      actions.push(`posted copy of ${standing[j].id}`);
    }
  }

  // Content: every mapped copy post carries its standing post's
  // exact words. A drifted copy is edited in place.
  for (const s of standing) {
    const copyMsg = copyById.get(map[s.id]);
    if (!copyMsg) continue; // just posted above, or the structure pass owns it
    if (signatureOf(copyMsg) !== signatureOf(s)) {
      await copyMsg.edit(await payloadOf(s, ctx.fetchBuffer));
      actions.push(`edited copy of ${s.id}`);
    }
  }

  ctx.saveState(state);
  return { pair: pair.name, standing: standing.length, copies: copies.length, actions };
}

// One full walk over both pairs. Never throws (the card-population
// pattern): a pair that agrees stays silent; a repair that cannot
// be completed raises one Bot Health entry per failure spell.
async function reconcileFrontRoom(client, deps = {}) {
  const ctx = buildCtx(client, deps);
  const results = [];
  let failure = null;
  for (const pair of pairs(ctx.config)) {
    try {
      results.push(await enqueue(() => reconcilePair(ctx, pair)));
    } catch (e) {
      console.error(`[front-room-sync] reconcile of ${pair.name} failed:`, e.message);
      if (!failure) failure = `${pair.name}: ${e.message}`;
    }
  }
  const state = ctx.loadState();
  if (failure) {
    if (state.alertSig !== failure) {
      const sent = await ctx.alert(
        `Front room sync: a repair could not be completed (${failure}). `
        + 'The standing Rules or Clan-Ranks and their new-member copies may differ until a later run repairs them.'
      ).catch(() => false);
      if (sent) { state.alertSig = failure; ctx.saveState(state); }
    }
  } else if (state.alertSig) {
    state.alertSig = null;
    ctx.saveState(state);
  }
  return { pairs: results, failure };
}

module.exports = {
  pairs,
  pairForChannel,
  signatureOf,
  payloadOf,
  fetchAll,
  reconcilePair,
  reconcileFrontRoom,
  onMessageCreate,
  onMessageUpdate,
  onMessageDelete,
  onMessageBulkDelete,
  STATE_FILE,
  ALERT_KEY,
};
