// Member activity: our own Statbot-shaped card (Dec 11, 2026:
// "Just copy stat bot"), with the counts kept in OUR data on the bot
// VM. One command, three views — Mine / Top / Server — switched by
// buttons on a single card. The card image is drawn by the website
// card service in the house style (same renderer as /profile and
// /skills); if it is down, the command answers with a plain embed
// instead.
//
// WHAT IS COUNTED — counts only, never content:
// - Messages: every non-bot member message in guild channels and
//   threads, bucketed per member per channel per hour. Bot-command
//   invocations count too (Statbot counts everything; this is an
//   activity picture, not a content log). No message text, no
//   attachments, nothing about the message is stored.
// - Voice: voice-channel presence time, bucketed per member per
//   channel per hour, stored as seconds. Muted/deafened still counts
//   (presence, like Statbot). The guild's AFK channel does not count.
// - Emoji: per member per hour, which emojis a member used — in
//   message text (custom guild emojis by id, unicode emojis by
//   glyph) and in reactions they add. The message text is scanned
//   for emoji tokens only and never stored. A member-hour holds at
//   most EMOJI_HOUR_CAP distinct emojis; anything past the cap folds
//   into an "other" count, so the store cannot grow without bound.
//   Emoji counting starts at this deploy — it is NOT backfilled (the
//   message backfill recorded no emojis and old reactions are
//   unrecoverable), so early windows simply show what has accrued.
// - Clan chat (CC): the DropTracker bridge relays in-game clan chat
//   into #clan-chat as the DropTracker bot account, in the shape
//   "[rank emoji] [account-type emoji] **RSN**: text". Only posts in
//   that one channel, from that one account, matching that chat
//   shape tally — per RSN, per UTC day, into the store's `cc`
//   section. The same channel also carries game-event broadcasts
//   (level-ups, drops, clog items) in a different shape; those never
//   count. The speaker name is the only thing read from the text,
//   and it is never stored beyond the normalized key. CC history
//   before this deploy is filled in once by
//   tools/one-shot/cc-backfill.js (the relay has run since
//   Nov 16, 2026). Coverage is relay-dependent by nature: a CC zero
//   means the member was not heard while a relay client was online,
//   not that they never spoke — the quiet roster prints exactly
//   that next to its CC numbers. The same store feeds /activity:
//   a member's card shows their CC lines folded over their linked
//   RSNs (no linked RSN, no CC stat — never a guessed zero), the
//   server card shows CC totals and speaker counts next to the
//   message/voice totals, and the Top view stays Discord-only.
// - NOT tracked: presence/status and game/application activity.
//   Deliberate, permanent exclusion (Dec 11, 2026).
// - STAFF LOCATIONS ARE NEVER NAMED on a card (Dec 12, 2026:
//   "Don't show staff"). The card posts publicly, so a channel only
//   appears in a top-channels list if a base Member can view it.
//   Staff channels and staff threads are dropped from every list on
//   every view; the next public channel is promoted into the slot.
//   Totals and ranks still count everything — only names are hidden.
//
// STORAGE: data/activity.json — hourly buckets for the last 35 days,
// a daily rollup that keeps per-day totals beyond that, and running
// all-time totals for the ranks. Writes are debounced: events only
// touch memory; a 60s loop flushes when dirty (and on shutdown), so
// a crash loses at most ~1 minute of counts plus the partial voice
// minute in flight.
//
// BACKFILL: live tracking starts at deploy. Messages before that are
// filled in once by tools/one-shot/activity-backfill.js, which walks
// channel history and drops data/activity-merge.json; the merge
// below folds in only hours BEFORE tracking started (live counting
// owns everything after, so the two can never double-count) and only
// once per channel (a marker records the oldest message reached).
// Deleted messages are unrecoverable — the backfill counts what
// still exists. VOICE CANNOT be backfilled: no record of past voice
// presence exists, so voice tracking starts at deploy, honestly.
const fs = require('node:fs');
const path = require('node:path');
const {
  AttachmentBuilder, EmbedBuilder, SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  PermissionFlagsBits, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MediaGalleryBuilder,
  MediaGalleryItemBuilder, MessageFlags,
} = require('discord.js');
const config = require('../config');
const store = require('../store');
const { HOUR_MS, DAY_MS } = require('../utils');
const { normName, loadLinks, entryRsns, computeOwnerMap } = require('../membership');
const { fmtNum } = require('./party-board');

const FILE = path.join(__dirname, '..', '..', 'data', 'activity.json');
const MERGE_FILE = path.join(__dirname, '..', '..', 'data', 'activity-merge.json');
const CC_MERGE_FILE = path.join(__dirname, '..', '..', 'data', 'activity-cc-merge.json');
// The DropTracker.io bot account (config.droptrackerUserId): the
// only author whose posts in #clan-chat are the clan-chat relay
// (verified live Dec 12, 2026 — every relayed line and broadcast
// in the channel is posted by this account, directly, not via
// webhook).
const DROPTRACKER_BOT_ID = config.droptrackerUserId;
const KEEP_HOURS_MS = 35 * DAY_MS; // hourly buckets older than this fold into the daily rollup
const FLUSH_MS = 60 * 1000;
// Emoji growth guard: at most this many distinct emojis are kept per
// member per hour bucket (and per member per day in the rollup);
// further distinct emojis fold into the bucket's `eo` "other" count.
const EMOJI_HOUR_CAP = 50;
const EMOJI_DAY_CAP = 50;

const hourKey = (ms) => Math.floor(ms / HOUR_MS);
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

function emptyData() {
  return {
    v: 1, startedAt: 0, hours: {}, days: {}, totals: {}, backfill: {}, emojiNames: {},
    cc: { days: {}, totals: {}, startedAt: 0, backfilledThrough: null },
  };
}

function validShape(d) {
  return d && typeof d === 'object' && d.hours && d.days && d.totals;
}

let data = null;
let dirty = false;
let started = false;
// Open voice sessions: userId -> { ch, since }. In memory only; the
// 60s tick accrues elapsed time into the buckets and advances
// `since`, so a crash loses under a minute per open session.
const sessions = new Map();

function ensureLoaded(now = Date.now()) {
  if (data) return data;
  data = store.loadJsonSafe(FILE, emptyData, validShape);
  if (!data.startedAt) { data.startedAt = now; dirty = true; }
  if (!data.emojiNames) data.emojiNames = {};
  // CC section: files written before clan-chat counting have none.
  // cc.startedAt is the moment live CC counting began on this store;
  // the one-time backfill only imports days before it, so the two
  // can never double-count (same rule as the message backfill).
  if (!data.cc || typeof data.cc !== 'object') {
    data.cc = { days: {}, totals: {}, startedAt: 0, backfilledThrough: null };
  }
  if (!data.cc.days) data.cc.days = {};
  if (!data.cc.totals) data.cc.totals = {};
  if (!data.cc.startedAt) { data.cc.startedAt = now; dirty = true; }
  return data;
}

function hourBucket(d, hk, userId) {
  const h = d.hours[hk] || (d.hours[hk] = {});
  return h[userId] || (h[userId] = { m: {}, v: {}, e: {}, eo: 0 });
}

function bumpTotals(d, userId, dm, dv) {
  const t = d.totals[userId] || (d.totals[userId] = { m: 0, v: 0 });
  t.m += dm; t.v += dv;
}

// ─── Emoji extraction (counts only; the text itself is never kept) ──

const CUSTOM_EMOJI_RE = /<(a)?:([A-Za-z0-9_]+):(\d+)>/g;
// Unicode emoji sequences: pictographs with optional skin-tone /
// variation-selector and ZWJ chains, regional-indicator flags, and
// keycap sequences. Plain '#', '*' and digits are Extended_Pictographic
// too, so a bare one of those is filtered out after matching (only a
// real keycap sequence, which the first alternative consumes whole,
// counts).
const UNICODE_EMOJI_RE = /([#*0-9]\uFE0F?\u20E3)|(\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?)*)|([\u{1F1E6}-\u{1F1FF}]{2})/gu;

// Returns [{ key, id?, name?, glyph? }]. Custom keys are 'c:<id>',
// unicode keys are 'u:<glyph with variation selectors stripped>'.
function extractEmojis(content) {
  const out = [];
  if (!content || typeof content !== 'string') return out;
  let m;
  CUSTOM_EMOJI_RE.lastIndex = 0;
  while ((m = CUSTOM_EMOJI_RE.exec(content)) !== null) {
    out.push({ key: `c:${m[3]}`, id: m[3], name: m[2], animated: !!m[1] });
  }
  const rest = content.replace(CUSTOM_EMOJI_RE, ' ');
  for (const match of rest.matchAll(UNICODE_EMOJI_RE)) {
    const raw = match[0];
    if (/^[#*0-9]$/.test(raw)) continue; // a bare hash/star/digit is not an emoji
    const glyph = raw.replace(/\uFE0F/g, '');
    if (glyph) out.push({ key: `u:${glyph}`, glyph });
  }
  return out;
}

// ─── Counting engine (pure over the store; `now` injected) ──────────

function recordMessage(userId, channelId, now = Date.now()) {
  if (!userId || !channelId) return;
  const d = ensureLoaded(now);
  const b = hourBucket(d, hourKey(now), userId);
  b.m[channelId] = (b.m[channelId] || 0) + 1;
  bumpTotals(d, userId, 1, 0);
  dirty = true;
}

// Count emoji uses into the member's hour bucket, honouring the
// distinct-emoji cap; overflow folds into the bucket's `eo` count.
function recordEmojis(userId, emojis, now = Date.now()) {
  if (!userId || !emojis || !emojis.length) return;
  const d = ensureLoaded(now);
  const b = hourBucket(d, hourKey(now), userId);
  if (!b.e) { b.e = {}; b.eo = 0; }
  for (const e of emojis) {
    if (e.id && e.name) {
      const prev = d.emojiNames[e.id];
      if (!prev || prev.name !== e.name || prev.animated !== !!e.animated) {
        d.emojiNames[e.id] = { name: e.name, animated: !!e.animated };
      }
    }
    if (b.e[e.key]) { b.e[e.key]++; continue; }
    if (Object.keys(b.e).length >= EMOJI_HOUR_CAP) { b.eo = (b.eo || 0) + 1; continue; }
    b.e[e.key] = 1;
  }
  dirty = true;
}

// ─── Clan-chat relay counting (counts only; text never kept) ───────
// A relayed clan-chat line looks like:
//   <:rank_owner:…> <:ironman:…> **ExampleIron**: 118 kc bruh
// The leading clan-rank / account-type emoji codes are optional (a
// few lines arrive with one or none); the speaker is the bold name
// at the start of what remains, followed by a colon. Game-event
// broadcasts in the same channel never take that shape (they read
// "Whuki has completed a medium combat task: …"), and a bold name
// appearing later in a multi-line post is part of a broadcast, not
// its start — so the match is anchored at the start of the content.
// Validated against the channel's full history Dec 12, 2026: 728
// lines, 32 speakers, zero broadcasts matched.
function parseCcRsn(content) {
  if (!content || typeof content !== 'string') return null;
  const s = content.replace(/^\s*(?:<a?:[A-Za-z0-9_]+:\d+>\s*)*/, '');
  const m = /^\*\*([^*]+)\*\*:/.exec(s);
  if (!m) return null;
  const rsn = m[1].trim();
  return rsn || null;
}

// One relayed clan-chat line: bump the speaker's day bucket and
// all-time total under their normalized RSN. Day grain is the
// store's CC grain — enough for the roster's 14d / 28d / all-time
// windows, and the section stays tiny (a few dozen speakers).
// RSN-keyed maps are plain objects (they round-trip through JSON),
// so a speaker literally named "constructor" would read the
// prototype's constructor function through the chain and corrupt
// the count (security hunt B-19). Own-property reads keep every
// name a plain number.
function bumpKey(map, key, n) {
  map[key] = (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : 0) + n;
}

function recordCcLine(rsn, now = Date.now()) {
  const key = normName(rsn);
  if (!key) return false;
  const d = ensureLoaded(now);
  const cc = d.cc;
  const dk = dayKey(now);
  const day = cc.days[dk] || (cc.days[dk] = {});
  bumpKey(day, key, 1);
  bumpKey(cc.totals, key, 1);
  dirty = true;
  return true;
}

// Add `seconds` of voice in `channelId` for `userId`, split across
// the hour buckets the span [startMs, startMs + seconds) crosses.
function accrueVoice(userId, channelId, startMs, seconds) {
  if (!userId || !channelId || !(seconds > 0)) return;
  const d = ensureLoaded(startMs);
  let cursor = startMs;
  let left = seconds;
  while (left > 0) {
    const hk = hourKey(cursor);
    const hourEnd = (hk + 1) * HOUR_MS;
    const slice = Math.min(left, (hourEnd - cursor) / 1000);
    const b = hourBucket(d, hk, userId);
    b.v[channelId] = (b.v[channelId] || 0) + slice;
    cursor += slice * 1000;
    left -= slice;
  }
  bumpTotals(d, userId, 0, seconds);
  dirty = true;
}

function openSession(userId, channelId, now) {
  if (sessions.has(userId)) closeSession(userId, now);
  sessions.set(userId, { ch: channelId, since: now });
}

function closeSession(userId, now = Date.now()) {
  const s = sessions.get(userId);
  if (!s) return;
  sessions.delete(userId);
  accrueVoice(userId, s.ch, s.since, (now - s.since) / 1000);
}

// One voice-state transition. Channel ids are pre-normalized by the
// caller: the AFK channel arrives as null (it does not count).
function onVoiceTransition(userId, oldCh, newCh, now = Date.now()) {
  if (oldCh === newCh) {
    // Same channel (mute/deafen toggles land here): if we somehow
    // have no session for a member sitting in a channel, open one.
    if (newCh && !sessions.has(userId)) openSession(userId, newCh, now);
    return;
  }
  if (oldCh) closeSession(userId, now);
  if (newCh) openSession(userId, newCh, now);
}

// Accrue every open session up to `now` (the 60s tick). Sessions
// stay open; only their `since` marker advances.
function tickVoice(now = Date.now()) {
  for (const [userId, s] of sessions) {
    if (now > s.since) {
      accrueVoice(userId, s.ch, s.since, (now - s.since) / 1000);
      s.since = now;
    }
  }
}

// Fold hour buckets older than 35 days into the daily rollup and
// drop them. Totals are already counted at accrual time, so ranks
// never move here; the rollup is the long-term per-day record. The
// day's emoji map is trimmed to the EMOJI_DAY_CAP most-used keys;
// the trimmed remainder folds into the day's `eo` count.
function rollup(now = Date.now()) {
  const d = ensureLoaded(now);
  const cutoff = hourKey(now - KEEP_HOURS_MS);
  let changed = false;
  for (const hk of Object.keys(d.hours)) {
    if (Number(hk) >= cutoff) continue;
    const dk = dayKey(Number(hk) * HOUR_MS);
    const day = d.days[dk] || (d.days[dk] = {});
    for (const [userId, b] of Object.entries(d.hours[hk])) {
      const du = day[userId] || (day[userId] = { m: 0, v: 0, mc: {}, vc: {}, e: {}, eo: 0 });
      for (const [ch, n] of Object.entries(b.m || {})) { du.m += n; du.mc[ch] = (du.mc[ch] || 0) + n; }
      for (const [ch, s] of Object.entries(b.v || {})) { du.v += s; du.vc[ch] = (du.vc[ch] || 0) + s; }
      for (const [k, n] of Object.entries(b.e || {})) { du.e[k] = (du.e[k] || 0) + n; }
      du.eo = (du.eo || 0) + (b.eo || 0);
    }
    delete d.hours[hk];
    changed = true;
  }
  if (changed) {
    for (const day of Object.values(d.days)) {
      for (const du of Object.values(day)) {
        if (!du.e) continue;
        const keys = Object.keys(du.e);
        if (keys.length <= EMOJI_DAY_CAP) continue;
        keys.sort((a, b2) => du.e[b2] - du.e[a]);
        for (const k of keys.slice(EMOJI_DAY_CAP)) { du.eo = (du.eo || 0) + du.e[k]; delete du.e[k]; }
      }
    }
    dirty = true;
  }
  return changed;
}

function flush() {
  if (!data || !dirty) return false;
  store.atomicWrite(FILE, data);
  dirty = false;
  return true;
}

// ─── Backfill merge (one-time message history merge) ───────────────
// Import shape (from tools/one-shot/activity-backfill.js):
//   { mergeId, generatedAt,
//     channels: { [channelId]: { oldestId, messages,
//                   hours: { [hourKey]: { [userId]: count } } } } }
// A channel merges only if it has no marker yet, and only its hours
// before tracking started — live counting owns the rest. Re-running
// the sweep therefore changes nothing. (The sweep predates emoji
// tracking; merged hours carry no emoji counts, by design.)
function mergeBackfill(imp, now = Date.now()) {
  const d = ensureLoaded(now);
  const out = { channels: 0, messages: 0 };
  if (!imp || !imp.channels) return out;
  d.backfill = d.backfill || {};
  const startHour = hourKey(d.startedAt || now);
  for (const [chanId, sec] of Object.entries(imp.channels)) {
    if (!sec || d.backfill[chanId]) continue;
    let merged = 0;
    for (const [hk, users] of Object.entries(sec.hours || {})) {
      if (Number(hk) >= startHour) continue;
      for (const [userId, n] of Object.entries(users || {})) {
        if (!(n > 0)) continue;
        const b = hourBucket(d, Number(hk), userId);
        b.m[chanId] = (b.m[chanId] || 0) + n;
        bumpTotals(d, userId, n, 0);
        merged += n;
      }
    }
    d.backfill[chanId] = { oldestId: sec.oldestId || null, at: now, messages: merged };
    out.channels++;
    out.messages += merged;
  }
  if (out.channels) dirty = true;
  return out;
}

// Pick up data/activity-merge.json if the one-shot sweep dropped
// one. Runs at boot and on every flush tick; the file is consumed
// (deleted) either way so a bad merge file cannot loop forever.
function checkMerge(now = Date.now()) {
  let raw;
  try {
    raw = fs.readFileSync(MERGE_FILE, 'utf8');
  } catch {
    return null; // no merge file waiting: the normal case
  }
  let imp = null;
  try {
    imp = JSON.parse(raw);
  } catch (e) {
    console.error('[activity] backfill file is not valid JSON; dropping it:', e.message);
  }
  try { fs.unlinkSync(MERGE_FILE); } catch { /* already gone */ }
  if (!imp) return null;
  const res = mergeBackfill(imp, now);
  console.log(`[activity] backfill merged: ${res.messages} messages across ${res.channels} channels`);
  return res;
}

// ─── CC backfill merge (one-time relay-history merge) ──────────────
// Import shape (from tools/one-shot/cc-backfill.js):
//   { mergeId, generatedAt,
//     days: { 'YYYY-MM-DD': { [normalizedRsn]: count } } }
// Only days BEFORE the day live CC counting started on this store
// are imported — live counting owns that day onward, so the two can
// never double-count (the message backfill's rule, at day grain).
// The merge runs at most once: backfilledThrough records the import,
// and re-running the sweep afterwards changes nothing.
function mergeCcBackfill(imp, now = Date.now()) {
  const d = ensureLoaded(now);
  const out = { days: 0, lines: 0 };
  if (!imp || !imp.days || typeof imp.days !== 'object') return out;
  const cc = d.cc;
  if (cc.backfilledThrough) return out;
  const startDay = dayKey(cc.startedAt || now);
  for (const [dk, speakers] of Object.entries(imp.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dk) || dk >= startDay) continue;
    let added = 0;
    const day = cc.days[dk] || (cc.days[dk] = {});
    for (const [rawKey, n] of Object.entries(speakers || {})) {
      const key = normName(rawKey);
      if (!key || !(n > 0)) continue;
      bumpKey(day, key, n);
      bumpKey(cc.totals, key, n);
      added += n;
    }
    if (added > 0) { out.days++; out.lines += added; }
  }
  cc.backfilledThrough = imp.generatedAt || now;
  dirty = true;
  return out;
}

// Pick up data/activity-cc-merge.json if the one-shot sweep dropped
// one. Same consumption contract as the message merge: the file is
// deleted either way so a bad file cannot loop forever.
function checkCcMerge(now = Date.now()) {
  let raw;
  try {
    raw = fs.readFileSync(CC_MERGE_FILE, 'utf8');
  } catch {
    return null; // no merge file waiting: the normal case
  }
  let imp = null;
  try {
    imp = JSON.parse(raw);
  } catch (e) {
    console.error('[activity] cc backfill file is not valid JSON; dropping it:', e.message);
  }
  try { fs.unlinkSync(CC_MERGE_FILE); } catch { /* already gone */ }
  if (!imp) return null;
  const res = mergeCcBackfill(imp, now);
  console.log(`[activity] cc backfill merged: ${res.lines} clan-chat lines across ${res.days} days`);
  return res;
}

// ─── Clan-chat aggregates (shared by the roster and /activity) ─────
// Per-normalized-RSN counts from the CC day buckets: all-time, the
// calendar-day windows (d1 is today so far at day grain; d7 / d14 /
// d28 are today plus the 6 / 13 / 27 UTC days before it), each
// RSN's last counted day, and the store's CC floor — the first day
// any line was counted (the relay floor, Nov 16, 2026, once the
// backfill has landed).
function ccAggregates(now = Date.now()) {
  const d = ensureLoaded(now);
  const byRsn = {};
  let since = null;
  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const inWindow = (dk, daysBack) => {
    const dayStart = Date.parse(`${dk}T00:00:00Z`);
    return Number.isFinite(dayStart) && dayStart > todayStart - daysBack * DAY_MS && dayStart <= todayStart;
  };
  for (const [dk, speakers] of Object.entries((d.cc && d.cc.days) || {})) {
    for (const [key, n] of Object.entries(speakers || {})) {
      if (!(n > 0)) continue;
      if (since === null || dk < since) since = dk;
      const e = Object.prototype.hasOwnProperty.call(byRsn, key)
        ? byRsn[key]
        : (byRsn[key] = { all: 0, d1: 0, d7: 0, d14: 0, d28: 0, lastActive: null });
      e.all += n;
      if (inWindow(dk, 1)) e.d1 += n;
      if (inWindow(dk, 7)) e.d7 += n;
      if (inWindow(dk, 14)) e.d14 += n;
      if (inWindow(dk, 28)) e.d28 += n;
      if (e.lastActive === null || dk > e.lastActive) e.lastActive = dk;
    }
  }
  return { byRsn, since };
}

// One member's clan-chat counts, folded over every RSN they have
// linked (alts included). Null when the member has NO linked RSN
// at all — the cards show no CC stat then, never a guessed zero
// (Dec 12, 2026). A linked-but-silent member gets real zeros.
function ccForUser(userId, links, now = Date.now(), agg) {
  const rsns = [...new Set(entryRsns((links || {})[userId]).map(normName).filter(Boolean))];
  if (!rsns.length) return null;
  const { byRsn } = agg || ccAggregates(now);
  const out = { d1: 0, d7: 0, d14: 0, d28: 0, all: 0, lastActive: null };
  for (const key of rsns) {
    const a = byRsn[key];
    if (!a) continue;
    out.d1 += a.d1; out.d7 += a.d7; out.d14 += a.d14; out.d28 += a.d28; out.all += a.all;
    if (a.lastActive && (out.lastActive === null || a.lastActive > out.lastActive)) {
      out.lastActive = a.lastActive;
    }
  }
  return out;
}

// Server-wide clan-chat totals per window, plus the speaker count:
// distinct people heard, folding each RSN onto its linked owner
// where a link exists (an unlinked RSN counts as its own speaker).
function ccServerTotals(links, now = Date.now(), agg) {
  const { byRsn, since } = agg || ccAggregates(now);
  const owners = computeOwnerMap(links || {});
  const totals = { d1: 0, d7: 0, d14: 0 };
  const heard = { d1: new Set(), d7: new Set(), d14: new Set() };
  for (const [key, a] of Object.entries(byRsn)) {
    totals.d1 += a.d1; totals.d7 += a.d7; totals.d14 += a.d14;
    const who = owners.get(key) || `rsn:${key}`;
    if (a.d1 > 0) heard.d1.add(who);
    if (a.d7 > 0) heard.d7.add(who);
    if (a.d14 > 0) heard.d14.add(who);
  }
  return {
    totals,
    speakers: { d1: heard.d1.size, d7: heard.d7.size, d14: heard.d14.size },
    since,
  };
}

// A member's last Discord-active day (messages or voice), from the
// hour buckets and the day rollup — the rosterStats derivation,
// scoped to one member for the Mine card's last-active line.
function lastActiveDay(userId, now = Date.now()) {
  const d = ensureLoaded(now);
  let last = null;
  const noteDay = (day, m, v) => {
    if ((m > 0 || v > 0) && (last === null || day > last)) last = day;
  };
  for (const [hk, members] of Object.entries(d.hours)) {
    const b = members[userId];
    if (!b) continue;
    let m = 0;
    let v = 0;
    for (const n of Object.values(b.m || {})) m += n;
    for (const s of Object.values(b.v || {})) v += s;
    noteDay(dayKey(Number(hk) * HOUR_MS), m, v);
  }
  for (const [day, members] of Object.entries(d.days)) {
    const du = members[userId];
    if (du) noteDay(day, du.m || 0, du.v || 0);
  }
  return last;
}

// 'YYYY-MM-DD' -> the card family's date label, or null.
function fmtDayKey(dk) {
  if (!dk) return null;
  const dt = new Date(`${dk}T00:00:00Z`);
  return Number.isNaN(dt.getTime()) ? null : fmtDate(dt);
}

// ─── Aggregation (pure reads over the store) ────────────────────────

function mergeEmojiInto(out, b) {
  for (const [k, n] of Object.entries(b.e || {})) out.e[k] = (out.e[k] || 0) + n;
  out.eo += b.eo || 0;
}

// Trailing window: the last `hoursBack` hours, from the hourly buckets.
function windowTotals(userId, hoursBack, now = Date.now()) {
  const d = ensureLoaded(now);
  const from = hourKey(now - hoursBack * HOUR_MS);
  const out = { m: 0, v: 0, mc: {}, vc: {}, e: {}, eo: 0 };
  for (const [hk, users] of Object.entries(d.hours)) {
    if (Number(hk) < from) continue;
    const b = users[userId];
    if (!b) continue;
    for (const [ch, n] of Object.entries(b.m || {})) { out.m += n; out.mc[ch] = (out.mc[ch] || 0) + n; }
    for (const [ch, s] of Object.entries(b.v || {})) { out.v += s; out.vc[ch] = (out.vc[ch] || 0) + s; }
    mergeEmojiInto(out, b);
  }
  return out;
}

// The same window summed over every member: server totals, per-user
// and per-channel breakdowns, the contributor count (members with
// any counted activity), and the server's emoji map.
function serverWindow(hoursBack, now = Date.now()) {
  const d = ensureLoaded(now);
  const from = hourKey(now - hoursBack * HOUR_MS);
  const out = { m: 0, v: 0, mc: {}, vc: {}, e: {}, eo: 0, users: new Map(), contributors: 0 };
  for (const [hk, users] of Object.entries(d.hours)) {
    if (Number(hk) < from) continue;
    for (const [userId, b] of Object.entries(users)) {
      let um = 0, uv = 0;
      for (const [ch, n] of Object.entries(b.m || {})) { out.m += n; um += n; out.mc[ch] = (out.mc[ch] || 0) + n; }
      for (const [ch, s] of Object.entries(b.v || {})) { out.v += s; uv += s; out.vc[ch] = (out.vc[ch] || 0) + s; }
      mergeEmojiInto(out, b);
      if (um > 0 || uv > 0) {
        const u = out.users.get(userId) || { m: 0, v: 0 };
        u.m += um; u.v += uv;
        out.users.set(userId, u);
      }
    }
  }
  out.contributors = out.users.size;
  return out;
}

// Hourly series for the chart booth, aligned to UTC calendar days:
// `days` whole days ending today (today is partial). userId null
// sums the whole server. Voice comes out in hours.
function hourlySeries(userId, days, now = Date.now()) {
  const d = ensureLoaded(now);
  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const startMs = todayStart - (days - 1) * DAY_MS;
  const count = Math.floor((now - startMs) / HOUR_MS) + 1;
  const m = new Array(count).fill(0);
  const v = new Array(count).fill(0);
  for (let i = 0; i < count; i++) {
    const users = d.hours[hourKey(startMs + i * HOUR_MS)] || {};
    const buckets = userId ? (users[userId] ? [users[userId]] : []) : Object.values(users);
    for (const b of buckets) {
      for (const n of Object.values(b.m || {})) m[i] += n;
      for (const s of Object.values(b.v || {})) v[i] += s / 3600;
    }
  }
  const dayLabels = [];
  for (let k = 0; k < days; k++) {
    dayLabels.push(new Date(startMs + k * DAY_MS)
      .toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }));
  }
  return { m, v, dayLabels, days };
}

// Per-UTC-day series for one member, oldest first, today last.
function dailySeries(userId, days, now = Date.now()) {
  const d = ensureLoaded(now);
  const out = [];
  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  for (let i = days - 1; i >= 0; i--) {
    const dayStart = todayStart - i * DAY_MS;
    const dk = dayKey(dayStart);
    let m = 0, v = 0;
    for (let h = 0; h < 24; h++) {
      const b = (d.hours[hourKey(dayStart + h * HOUR_MS)] || {})[userId];
      if (!b) continue;
      for (const n of Object.values(b.m || {})) m += n;
      for (const s of Object.values(b.v || {})) v += s;
    }
    // Days beyond the hourly window read from the rollup instead.
    if (m === 0 && v === 0 && d.days[dk] && d.days[dk][userId]) {
      m = d.days[dk][userId].m || 0;
      v = d.days[dk][userId].v || 0;
    }
    out.push({ day: dk, m, v });
  }
  return out;
}

// Distinct active members per UTC day (the chart's contributor bars
// and a cross-check on the Contributors tiles).
function contributorsDaily(days, now = Date.now()) {
  const d = ensureLoaded(now);
  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const dayStart = todayStart - i * DAY_MS;
    const seen = new Set();
    for (let h = 0; h < 24; h++) {
      const users = d.hours[hourKey(dayStart + h * HOUR_MS)] || {};
      for (const [userId, b] of Object.entries(users)) {
        const m = Object.values(b.m || {}).reduce((a, n) => a + n, 0);
        const v = Object.values(b.v || {}).reduce((a, s) => a + s, 0);
        if (m > 0 || v > 0) seen.add(userId);
      }
    }
    out.push(seen.size);
  }
  return out;
}

// ─── Roster aggregates (Owner Controls quiet roster) ────────────────
// Per-member totals for the quiet roster card: all-time totals, the
// trailing 14d / 28d windows, each member's last active day, the
// store's real coverage floors — the first day any message and the
// first day any voice was counted — and the clan-chat aggregates
// (per RSN; see the CC block at the end of this function). Messages reach back to the
// backfill floor; voice exists only since tracking started, so the
// two floors differ, and the card prints both so a voice zero is
// never read as "never been in voice, ever". Days are UTC day keys
// ('YYYY-MM-DD'), the store's own grain. The windows read the hourly
// buckets only: buckets are kept 35 days, so 14d and 28d are always
// fully covered.
function rosterStats(now = Date.now()) {
  const d = ensureLoaded(now);
  const users = {};
  const get = (id) => users[id] || (users[id] = {
    m: 0, v: 0, lastActive: null, d14: { m: 0, v: 0 }, d28: { m: 0, v: 0 },
  });
  for (const [userId, t] of Object.entries(d.totals)) {
    const u = get(userId);
    u.m = t.m || 0;
    u.v = t.v || 0;
  }
  let messagesSince = null;
  let voiceSince = null;
  const note = (day, userId, m, v) => {
    if (m > 0 && (messagesSince === null || day < messagesSince)) messagesSince = day;
    if (v > 0 && (voiceSince === null || day < voiceSince)) voiceSince = day;
    if (m > 0 || v > 0) {
      const u = get(userId);
      if (u.lastActive === null || day > u.lastActive) u.lastActive = day;
    }
  };
  for (const [hk, members] of Object.entries(d.hours)) {
    const day = dayKey(Number(hk) * HOUR_MS);
    for (const [userId, b] of Object.entries(members)) {
      let m = 0;
      let v = 0;
      for (const n of Object.values(b.m || {})) m += n;
      for (const s of Object.values(b.v || {})) v += s;
      note(day, userId, m, v);
    }
  }
  for (const [day, members] of Object.entries(d.days)) {
    for (const [userId, du] of Object.entries(members)) {
      note(day, userId, du.m || 0, du.v || 0);
    }
  }
  for (const userId of Object.keys(users)) {
    const w14 = windowTotals(userId, 14 * 24, now);
    const w28 = windowTotals(userId, 28 * 24, now);
    users[userId].d14 = { m: w14.m, v: w14.v };
    users[userId].d28 = { m: w28.m, v: w28.v };
  }
  // Clan chat, per normalized RSN (the roster folds RSNs onto
  // people through the link records — this layer stays RSN-keyed).
  // coverage.ccSince is the first day any CC line was counted —
  // the relay floor (Nov 16, 2026 once the backfill has landed),
  // printed on the card so a CC zero is read honestly.
  const ccAgg = ccAggregates(now);
  return { coverage: { messagesSince, voiceSince, ccSince: ccAgg.since }, users, cc: { byRsn: ccAgg.byRsn } };
}

// 1-based rank by all-time tracked total; null when the member has
// no tracked total of that kind. Ties share the better rank.
function rankOf(userId, kind) {
  const d = ensureLoaded();
  const mine = (d.totals[userId] || {})[kind] || 0;
  if (mine <= 0) return null;
  let rank = 1;
  for (const [uid, t] of Object.entries(d.totals)) {
    if (uid !== userId && (t[kind] || 0) > mine) rank++;
  }
  return rank;
}

function topChannel(chanMap) {
  let best = null;
  for (const [ch, n] of Object.entries(chanMap || {})) {
    if (!best || n > best.n) best = { ch, n };
  }
  return best;
}

// The same ranking as a list, highest first, so the card can walk
// past channels that may not be named (see resolveChannelList).
// Without an explicit limit the full ranking comes back: the card
// filters first and limits after, so a dropped channel's slot is
// filled by the next public one.
function topChannels(chanMap, limit) {
  const ranked = Object.entries(chanMap || {})
    .map(([ch, n]) => ({ ch, n }))
    .sort((a, b) => b.n - a.n);
  return limit ? ranked.slice(0, limit) : ranked;
}

function topUsers(userMap, kind, limit = 5) {
  return [...userMap.entries()]
    .map(([userId, t]) => ({ userId, n: t[kind] || 0 }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, limit);
}

// An emoji map as a ranked list: [{ key, count }], highest first.
function topEmojis(emojiMap, limit = 5) {
  return Object.entries(emojiMap || {})
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

function fmtHours(seconds) {
  const h = (seconds || 0) / 3600;
  if (h > 0 && h < 0.05) return '<0.1 hours';
  return `${h.toFixed(1)} hours`;
}

function fmtDate(date) {
  if (!date) return '-';
  return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

// ─── Discord adapters ───────────────────────────────────────────────

function onMessage(message) {
  try {
    if (!message || !message.guild || message.guild.id !== config.guildId) return;
    if (!message.author) return;
    // Clan-chat relay: DropTracker's posts in #clan-chat are the
    // in-game clan chat mirrored. A chat-shaped one tallies into
    // the CC store under the speaker's RSN (see parseCcRsn); the
    // broadcasts in the same channel do not parse and drop here.
    // These posts are never a member's Discord message, so the
    // relay check runs before the bot-author return below.
    if (message.channelId === (config.channels || {}).clanChat
      && message.author.id === DROPTRACKER_BOT_ID) {
      const rsn = parseCcRsn(message.content);
      if (rsn) recordCcLine(rsn, Date.now());
      return;
    }
    if (message.author.bot) return;
    // System messages (pin notices, join messages, thread-name
    // edits) are not the member talking: discord.js flags them with
    // `system` and a non-default type. Counting them inflated a
    // member's tally for actions they never took (Dec 16, 2026,
    // security hunt follow-up).
    if (message.system) return;
    if (typeof message.type === 'number' && message.type !== 0 && message.type !== 19) return;
    recordMessage(message.author.id, message.channelId, Date.now());
    // Emoji counts only: the text is scanned for emoji tokens and
    // never stored.
    const emojis = extractEmojis(message.content);
    if (emojis.length) recordEmojis(message.author.id, emojis, Date.now());
  } catch (e) {
    console.error('[activity] message count failed:', e.message);
  }
}

// One reaction added. Counts for the member who reacted (never the
// message author), in this guild only, bots excluded.
function onReaction(reaction, user) {
  try {
    if (!reaction || !user || user.bot) return;
    const guildId = (reaction.message && (reaction.message.guildId
      || (reaction.message.guild && reaction.message.guild.id))) || null;
    if (guildId !== config.guildId) return;
    const emoji = reaction.emoji;
    if (!emoji) return;
    let entry = null;
    if (emoji.id) {
      entry = { key: `c:${emoji.id}`, id: emoji.id, name: emoji.name, animated: !!emoji.animated };
    } else if (emoji.name) {
      const glyph = emoji.name.replace(/\uFE0F/g, '');
      if (glyph) entry = { key: `u:${glyph}`, glyph };
    }
    if (entry) recordEmojis(user.id, [entry], Date.now());
  } catch (e) {
    console.error('[activity] reaction count failed:', e.message);
  }
}

function normChannel(guild, channelId) {
  if (!channelId) return null;
  if (guild && guild.afkChannelId && channelId === guild.afkChannelId) return null;
  return channelId;
}

function onVoiceStateUpdate(oldState, newState) {
  try {
    const member = (newState && newState.member) || (oldState && oldState.member);
    if (!member || member.user.bot) return;
    const guild = (newState && newState.guild) || (oldState && oldState.guild);
    if (!guild || guild.id !== config.guildId) return;
    onVoiceTransition(
      member.id,
      normChannel(guild, oldState && oldState.channelId),
      normChannel(guild, newState && newState.channelId),
      Date.now(),
    );
  } catch (e) {
    console.error('[activity] voice transition failed:', e.message);
  }
}

function onMemberRemove(member) {
  try {
    if (member && member.id) closeSession(member.id, Date.now());
  } catch (e) {
    console.error('[activity] leave close failed:', e.message);
  }
}

// ─── Card payload (command + buttons share it) ──────────────────────
//
// The card itself is drawn by the website card service (the same
// renderer as /profile and /skills: POST the numbers, post the PNG
// that comes back). When the service is down the payload falls back
// to a plain embed with the same numbers — never to a local render.

const CARD_API = process.env.CARD_API_URL || 'https://oathforsaken.cc/api/cards';

async function fetchCardOnce(path, body) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const res = await fetch(CARD_API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'OathForsaken-Bot/1.0 (https://oathforsaken.cc)' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (res.ok) return { buf: Buffer.from(await res.arrayBuffer()) };
    return { status: res.status, retryAfter: res.headers.get('retry-after') };
  } catch {
    return { status: 0 };
  }
}

// Same retry shape as showoff's fetchCard: a burst of card commands
// can trip the renderer's rate limit (429); retry those twice with
// backoff before giving up, everything else fails at once.
async function fetchActivityCard(body) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetchCardOnce('/activity', body);
    if (r.buf) return r.buf;
    if (r.status !== 429 || attempt === 2) return null;
    const retryAfter = Number(r.retryAfter);
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 10000)
      : 1000 * (attempt + 1);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return null;
}

// Channel names in this server carry emoji and mathematical-bold
// unicode (e.g. "💬-𝐆𝐞𝐧𝐞𝐫𝐚𝐥"). NFKC folds the styled letters back
// to plain ones; everything that is not a letter, digit, or simple
// separator is dropped, and separator runs at the edges are trimmed,
// leaving the readable name ("General", "Bot-Commands").
function sanitizeChannelName(name) {
  let s = String(name || '').normalize('NFKC');
  s = s.replace(/[^\p{L}\p{N}\s\-_·/]/gu, '');
  s = s.replace(/^[\s\-_·/]+|[\s\-_·/]+$/g, '');
  s = s.replace(/\s{2,}/g, ' ').trim();
  return s || 'Unknown channel';
}

// ─── Privacy filter: staff locations are never named on a card ─────
// The card posts publicly, whoever it is about and whoever ran the
// command. A channel may be NAMED on it only if it is viewable by
// the base Member role (config.roles.member) — i.e. its effective
// View permission for a plain member, which is @everyone's view as
// modified by the channel's overwrites for @everyone and for the
// Member role. Staff-Chat, Bot-Commands-Staff, the mod channels,
// Owner-Notes, ticket threads and the like all fail that check and
// are excluded from every channel list on every view. A thread is
// judged by its PARENT channel's visibility. Totals, ranks and the
// chart still count those channels — only their names are hidden.
function channelVisibleToMembers(guild, channel) {
  if (!guild || !channel) return false;
  let ch = channel;
  if (typeof ch.isThread === 'function' && ch.isThread()) {
    ch = ch.parent
      || (ch.parentId && guild.channels && guild.channels.cache
        ? guild.channels.cache.get(ch.parentId)
        : null)
      || ch;
  }
  if (typeof ch.permissionsFor !== 'function') {
    // Real guild channels always expose permissionsFor. A bare
    // object without one is a test double, treated as visible.
    return true;
  }
  try {
    const perms = ch.permissionsFor(config.roles.member);
    return !!(perms && perms.has(PermissionFlagsBits.ViewChannel));
  } catch {
    return false; // unresolvable: fail closed, never name it
  }
}

// Pick the headline channel for a top list: the highest-counted
// channel the card may name. Deleted channels (the join-to-create
// temp rooms, mostly) never headline the card while a nameable one
// exists; only when every nameable channel is gone does a deleted
// one appear, under the clean label "Deleted channel". When every
// counted channel still exists but is staff-only, there is nothing
// the card may show and the pick is null.
function pickTopChannel(guild, list) {
  if (!list || !list.length) return null;
  if (guild) {
    for (const cand of list) {
      const ch = guild.channels.cache.get(cand.ch);
      if (ch && channelVisibleToMembers(guild, ch)) {
        return { name: sanitizeChannelName(ch.name), n: cand.n };
      }
    }
    const gone = list.find((cand) => !guild.channels.cache.get(cand.ch));
    if (gone) return { name: 'Deleted channel', n: gone.n };
    return null;
  }
  return { name: 'Deleted channel', n: list[0].n };
}

// A ranked channel list with display names resolved, privacy
// filtered (see channelVisibleToMembers): existing channels a base
// Member cannot view are dropped entirely, and the limit applies
// AFTER the drop, so the next public channel is promoted into the
// freed slot. Channels that no longer exist keep their count under
// the "Deleted channel" label — there is no name left to leak.
// Every card body (and therefore the plain-embed fallback, which is
// built from the same body) goes through this one function.
function resolveChannelList(guild, list, limit = 5) {
  const rows = [];
  for (const c of list || []) {
    if (rows.length >= limit) break;
    const ch = guild ? guild.channels.cache.get(c.ch) : null;
    if (!ch) { rows.push({ name: 'Deleted channel', value: c.n }); continue; }
    if (!channelVisibleToMembers(guild, ch)) continue;
    rows.push({ name: sanitizeChannelName(ch.name), value: c.n });
  }
  return rows;
}

// ─── Icon fetches (avatars + emoji images for the card service) ─────
// The card service is a pure renderer, so images ride in the payload
// as base64, the same way item icons do for the other cards. Fetches
// are cached per URL for the life of the process (bounded); a failed
// fetch caches null and the card draws its text fallback instead.

const iconCache = new Map();

async function fetchIconB64(url) {
  if (!url) return null;
  if (process.env.SMOKE_OFFLINE) return null; // the smoke suites run offline by design
  if (iconCache.has(url)) return iconCache.get(url);
  let b64 = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(url, {
      headers: { 'User-Agent': 'OathForsaken-Bot/1.0 (https://oathforsaken.cc)' },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (res.ok) b64 = Buffer.from(await res.arrayBuffer()).toString('base64');
  } catch { /* the card falls back to text */ }
  if (iconCache.size >= 400) iconCache.clear();
  iconCache.set(url, b64);
  return b64;
}

async function avatarB64(userLike) {
  try {
    if (!userLike || typeof userLike.displayAvatarURL !== 'function') return null;
    return await fetchIconB64(userLike.displayAvatarURL({ extension: 'png', size: 128 }));
  } catch {
    return null;
  }
}

// Twemoji file name for a unicode glyph: codepoints joined with '-',
// dropping FE0F unless a ZWJ sequence needs it (the twemoji rule).
function twemojiCodepoints(glyph) {
  const cps = [...glyph].map((c) => c.codePointAt(0).toString(16));
  if (!cps.includes('200d')) return cps.filter((c) => c !== 'fe0f').join('-');
  return cps.join('-');
}

// Ranked emoji map -> card rows: [{ name, count, icon }]. Custom
// emojis draw from the Discord CDN by id; unicode emojis from the
// twemoji CDN by codepoint; the folded "other" count rides last
// with no icon (the service labels it).
async function emojiRows(emojiMap, otherCount, limit = 5) {
  const d = ensureLoaded();
  const rows = [];
  for (const { key, count } of topEmojis(emojiMap, limit)) {
    if (key.startsWith('c:')) {
      const id = key.slice(2);
      const meta = d.emojiNames[id] || {};
      const ext = meta.animated ? 'gif' : 'png';
      const icon = await fetchIconB64(`https://cdn.discordapp.com/emojis/${id}.${ext}?size=64`);
      rows.push({ name: meta.name || 'emoji', count, icon });
    } else {
      const glyph = key.slice(2);
      const icon = await fetchIconB64(
        `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${twemojiCodepoints(glyph)}.png`);
      rows.push({ name: glyph, count, icon, glyph });
    }
  }
  if (otherCount > 0) rows.push({ name: 'Other emojis', count: otherCount, icon: null, other: true });
  return rows;
}

// Resolve a ranked user list to card rows with names and avatars.
async function memberRows(client, guild, ranked) {
  const rows = [];
  for (const r of ranked) {
    let member = null;
    if (guild) {
      member = guild.members.cache.get(r.userId)
        || await guild.members.fetch(r.userId).catch(() => null);
    }
    let name = null;
    let avatar = null;
    if (member) {
      name = member.displayName;
      avatar = await avatarB64(member.user);
    } else if (client) {
      const u = await client.users.fetch(r.userId).catch(() => null);
      if (u) { name = u.username; avatar = await avatarB64(u); }
    }
    rows.push({ name: name || 'Unknown member', avatar, value: r.n });
  }
  return rows;
}

// ─── View bodies (what the card service draws) ──────────────────────

const PERIODS = [1, 7, 14];
const NEXT_PERIOD = { 1: 7, 7: 14, 14: 1 };
const periodLabel = (days) => (days === 1 ? 'Last 24 hours' : `Last ${days} days`);

function windowsOf(userId, now) {
  const w1 = windowTotals(userId, 24, now);
  const w7 = windowTotals(userId, 7 * 24, now);
  const w14 = windowTotals(userId, 14 * 24, now);
  return { w1, w7, w14, byPeriod: { 1: w1, 7: w7, 14: w14 } };
}

async function mineBody(client, guild, user, metric, periodDays, now = Date.now(), linksOverride) {
  const { w1, w7, w14, byPeriod } = windowsOf(user.id, now);
  const period = byPeriod[periodDays];
  let member = null;
  if (guild) {
    member = guild.members.cache.get(user.id)
      || await guild.members.fetch(user.id).catch(() => null);
  }
  const mr = rankOf(user.id, 'm');
  const vr = rankOf(user.id, 'v');
  const series = hourlySeries(user.id, periodDays, now);
  // Clan chat for this member, folded over their linked RSNs.
  // No linked RSN -> no CC stat on the card at all (never a
  // guessed zero). The last-active line takes the newest of the
  // Discord days and the CC days.
  const links = linksOverride !== undefined ? linksOverride : loadLinks();
  const ccAgg = ccAggregates(now);
  const ccUser = ccForUser(user.id, links, now, ccAgg);
  let lastActiveLabel = null;
  if (ccUser) {
    const discordDay = lastActiveDay(user.id, now);
    const newest = [discordDay, ccUser.lastActive].filter(Boolean).sort().pop() || null;
    lastActiveLabel = fmtDayKey(newest);
  }
  return {
    view: 'mine',
    guildName: (guild && guild.name) || 'Oath Forsaken',
    name: (member && member.displayName) || user.username,
    username: user.username,
    avatar: await avatarB64(user),
    createdLabel: fmtDate(user.createdAt),
    joinedLabel: fmtDate(member ? member.joinedAt : null),
    msgRank: mr ? `#${mr}` : 'No data',
    voiceRank: vr ? `#${vr}` : 'No data',
    messages: { d1: w1.m, d7: w7.m, d14: w14.m },
    voice: { d1: w1.v, d7: w7.v, d14: w14.v },
    cc: ccUser ? { d1: ccUser.d1, d7: ccUser.d7, d14: ccUser.d14 } : null,
    ccSince: ccUser ? fmtDayKey(ccAgg.since) : null,
    lastActiveLabel,
    topText: resolveChannelList(guild, topChannels(period.mc), 2),
    topVoice: resolveChannelList(guild, topChannels(period.vc), 1)[0] || null,
    emojis: await emojiRows(period.e, period.eo, 5),
    hours: { m: series.m, v: series.v.map((x) => Math.round(x * 1000) / 1000) },
    dayLabels: series.dayLabels,
    metric,
    periodDays,
    periodLabel: periodLabel(periodDays),
  };
}

async function topBody(client, guild, periodDays, now = Date.now()) {
  const sw = serverWindow(periodDays * 24, now);
  return {
    view: 'top',
    guildName: (guild && guild.name) || 'Oath Forsaken',
    membersMsg: await memberRows(client, guild, topUsers(sw.users, 'm', 5)),
    channelsMsg: resolveChannelList(guild, topChannels(sw.mc), 5),
    membersVoice: await memberRows(client, guild, topUsers(sw.users, 'v', 5)),
    channelsVoice: resolveChannelList(guild, topChannels(sw.vc), 5),
    periodDays,
    periodLabel: periodLabel(periodDays),
  };
}

async function serverBody(client, guild, periodDays, now = Date.now(), linksOverride) {
  const s1 = serverWindow(24, now);
  const s7 = serverWindow(7 * 24, now);
  const s14 = serverWindow(14 * 24, now);
  const byPeriod = { 1: s1, 7: s7, 14: s14 };
  const period = byPeriod[periodDays];
  const series = hourlySeries(null, periodDays, now);
  const topMsgMembers = await memberRows(client, guild, topUsers(period.users, 'm', 3));
  const topVoiceMember = (await memberRows(client, guild, topUsers(period.users, 'v', 1)))[0] || null;
  // Clan chat next to the message/voice totals: relayed lines per
  // window and the distinct speakers heard (RSNs folded onto their
  // linked owners). No rankings — the Top view stays Discord-only.
  const links = linksOverride !== undefined ? linksOverride : loadLinks();
  const ccSrv = ccServerTotals(links, now);
  return {
    view: 'server',
    guildName: (guild && guild.name) || 'Oath Forsaken',
    createdLabel: fmtDate(guild ? guild.createdAt : null),
    messages: { d1: s1.m, d7: s7.m, d14: s14.m },
    voice: { d1: s1.v, d7: s7.v, d14: s14.v },
    cc: ccSrv.totals,
    ccSpeakers: ccSrv.speakers,
    ccSince: fmtDayKey(ccSrv.since),
    contributors: { d1: s1.contributors, d7: s7.contributors, d14: s14.contributors },
    topMembers: topMsgMembers,
    topVoiceMember,
    topChannels: resolveChannelList(guild, topChannels(period.mc), 3),
    topVoiceChannel: resolveChannelList(guild, topChannels(period.vc), 1)[0] || null,
    emojis: await emojiRows(period.e, period.eo, 5),
    hours: { m: series.m, v: series.v.map((x) => Math.round(x * 1000) / 1000) },
    contribDays: contributorsDaily(periodDays, now),
    dayLabels: series.dayLabels,
    periodDays,
    periodLabel: periodLabel(periodDays),
  };
}

// `now` is an optional clock seam for tests (every body builder below
// already takes one); live callers omit it and get Date.now().
// `linksOverride` is the same kind of seam for the RSN-link records
// the clan-chat folds read; live callers omit it and the file loads.
async function buildBody(client, guild, user, state, now, linksOverride) {
  if (state.view === 'top') return topBody(client, guild, state.periodDays, now);
  if (state.view === 'server') return serverBody(client, guild, state.periodDays, now, linksOverride);
  return mineBody(client, guild, user, state.metric, state.periodDays, now, linksOverride);
}

// ─── Buttons ────────────────────────────────────────────────────────
// State rides in the customId:
//   act:<kind>:<userId>:<view>:<metric>:<days>
// kind: v = switch view (view field is the target), m = cycle the
// chart metric, p = cycle the period (1 -> 7 -> 14), r = refresh.
// Anyone may press them (it is a public flex card); they only ever
// re-render the same card in place. Pre-upgrade cards carry the old
// five-part form (act:<kind>:<userId>:<metric>:<days>); those parse
// as the Mine view.

const METRIC_LABEL = { both: 'Chart: Both', messages: 'Chart: Messages', voice: 'Chart: Voice' };
const NEXT_METRIC = { both: 'messages', messages: 'voice', voice: 'both' };
const VIEWS = ['mine', 'top', 'server'];
const VIEW_LABEL = { mine: 'Mine', top: 'Top', server: 'Server' };

function buttonsFor(userId, state) {
  const { view, metric, periodDays } = state;
  const viewRow = new ActionRowBuilder().addComponents(
    VIEWS.map((v) => new ButtonBuilder()
      .setCustomId(`act:v:${userId}:${v}:${metric}:${periodDays}`)
      .setLabel(VIEW_LABEL[v])
      // The open view is red and locked, the same as every game card.
      .setStyle(v === view ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .setDisabled(v === view)),
  );
  const row2 = [];
  if (view === 'mine') {
    row2.push(new ButtonBuilder()
      .setCustomId(`act:m:${userId}:${view}:${metric}:${periodDays}`)
      .setLabel(METRIC_LABEL[metric])
      .setStyle(ButtonStyle.Secondary));
  }
  row2.push(new ButtonBuilder()
    .setCustomId(`act:p:${userId}:${view}:${metric}:${periodDays}`)
    .setLabel(periodLabel(periodDays))
    .setStyle(ButtonStyle.Secondary));
  row2.push(new ButtonBuilder()
    .setCustomId(`act:r:${userId}:${view}:${metric}:${periodDays}`)
    .setLabel('Refresh')
    .setStyle(ButtonStyle.Secondary));
  return [viewRow, new ActionRowBuilder().addComponents(...row2)];
}

function parseButtonState(parts) {
  // parts[0] is 'act'. Legacy form has 5 parts, the new form 6.
  const kind = parts[1];
  const userId = parts[2];
  let view = 'mine';
  let metric = 'both';
  let periodDays = 7;
  if (parts.length >= 6) {
    view = VIEWS.includes(parts[3]) ? parts[3] : 'mine';
    metric = NEXT_METRIC[parts[4]] ? parts[4] : 'both';
    periodDays = PERIODS.includes(Number(parts[5])) ? Number(parts[5]) : 7;
  } else {
    metric = NEXT_METRIC[parts[3]] ? parts[3] : 'both';
    periodDays = Number(parts[4]) === 28 ? 14 : 7;
  }
  if (kind === 'v' && parts.length >= 6) view = VIEWS.includes(parts[3]) ? parts[3] : 'mine';
  if (kind === 'm') metric = NEXT_METRIC[metric] || 'both';
  if (kind === 'p') periodDays = NEXT_PERIOD[periodDays] || 7;
  return { userId, state: { view, metric, periodDays } };
}

// The clan-chat coverage line, shared by both fallback embeds (the
// card draws its own copy): the floor, and the relay honesty rule.
function ccCoverageLine(ccSinceLabel) {
  return ccSinceLabel
    ? `Clan chat counted since ${ccSinceLabel}. A zero means the bot has not heard you in clan chat yet.`
    : 'Clan chat: nothing counted yet.';
}

// The plain-embed fallback for a card-service outage: the same
// numbers, no image. Mirrors showoff's cardDownEmbed.
function activityFallbackEmbed(body) {
  const e = new EmbedBuilder().setColor(0x6b0e0e);
  if (body.view === 'top') {
    const list = (rows, fmt) => (rows.length
      ? rows.map((r, i) => `${i + 1}. ${r.name} — ${fmt(r.value)}`).join('\n')
      : 'No data yet');
    e.setTitle(`${body.guildName} — Top activity`)
      .setDescription([
        `**Top members — Messages**\n${list(body.membersMsg, (n) => `${fmtNum(n)} messages`)}`,
        `**Top channels — Messages**\n${list(body.channelsMsg, (n) => `${fmtNum(n)} messages`)}`,
        `**Top members — Voice**\n${list(body.membersVoice, fmtHours)}`,
        `**Top channels — Voice**\n${list(body.channelsVoice, fmtHours)}`,
      ].join('\n\n'));
  } else if (body.view === 'server') {
    const lines = [
      `**Messages:** ${fmtNum(body.messages.d1)} (1d) · ${fmtNum(body.messages.d7)} (7d) · ${fmtNum(body.messages.d14)} (14d)`,
      `**Voice:** ${fmtHours(body.voice.d1)} (1d) · ${fmtHours(body.voice.d7)} (7d) · ${fmtHours(body.voice.d14)} (14d)`,
      `**Contributors:** ${fmtNum(body.contributors.d1)} (1d) · ${fmtNum(body.contributors.d7)} (7d) · ${fmtNum(body.contributors.d14)} (14d)`,
    ];
    if (body.cc) {
      lines.push(`**Clan chat:** ${fmtNum(body.cc.d1)} (1d) · ${fmtNum(body.cc.d7)} (7d) · ${fmtNum(body.cc.d14)} (14d) lines`);
      lines.push(`**Clan chat speakers:** ${fmtNum(body.ccSpeakers.d1)} (1d) · ${fmtNum(body.ccSpeakers.d7)} (7d) · ${fmtNum(body.ccSpeakers.d14)} (14d)`);
      lines.push(ccCoverageLine(body.ccSince));
    }
    e.setTitle(`${body.guildName} — Server activity`)
      .setDescription(lines.join('\n'));
  } else {
    const lines = [
      `**Message rank:** ${body.msgRank} · **Voice rank:** ${body.voiceRank}`,
      `**Messages:** ${fmtNum(body.messages.d1)} (1d) · ${fmtNum(body.messages.d7)} (7d) · ${fmtNum(body.messages.d14)} (14d)`,
      `**Voice:** ${fmtHours(body.voice.d1)} (1d) · ${fmtHours(body.voice.d7)} (7d) · ${fmtHours(body.voice.d14)} (14d)`,
    ];
    if (body.cc) {
      lines.push(`**Clan chat:** ${fmtNum(body.cc.d1)} (1d) · ${fmtNum(body.cc.d7)} (7d) · ${fmtNum(body.cc.d14)} (14d) lines`);
      if (body.lastActiveLabel) lines.push(`**Last active:** ${body.lastActiveLabel}`);
      lines.push(ccCoverageLine(body.ccSince));
    }
    if (body.topText && body.topText.length) {
      lines.push(`**Top text channel:** # ${body.topText[0].name} — ${fmtNum(body.topText[0].value)} messages`);
    }
    if (body.topVoice) lines.push(`**Top voice channel:** ${body.topVoice.name} — ${fmtHours(body.topVoice.value)}`);
    e.setTitle(`${body.name} — Activity`).setDescription(lines.join('\n'));
  }
  return e.setFooter({ text: 'The card service is down right now, so this is the plain version.' });
}

// Card style (Surface 15 of the card-style run): both activity forms
// stand in Discord's new card style. The card picture rides in the
// frame's gallery slot; the card-down fallback's exact words (from
// activityFallbackEmbed, the words' single source, read back as JSON)
// stand as container text with its footer line small at the foot. The
// view buttons stand inside the frame under a divider, on the same
// rows buttonsFor builds. embeds: [] rides so a classic fallback post
// takes the new style on its first button-press edit.
const HOUSE_RED = 0xA31621;

function activityContainer(body, cardFile) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (cardFile) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL('attachment://activity.png'),
    ));
  } else {
    const embed = activityFallbackEmbed(body).toJSON();
    const parts = [`## ${embed.title}`, embed.description || ''];
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.join('\n').slice(0, 4000)));
    if (embed.footer && embed.footer.text) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${embed.footer.text}`));
    }
  }
  return container;
}

async function activityPayload(client, guild, user, state = { view: 'mine', metric: 'both', periodDays: 7 }) {
  const body = await buildBody(client, guild, user, state);
  const card = await fetchActivityCard(body);
  const container = activityContainer(body, !!card);
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(...buttonsFor(user.id, state));
  const payload = {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    files: card ? [new AttachmentBuilder(card, { name: 'activity.png' })] : [],
    attachments: [],
    components: [container],
  };
  return payload;
}

async function handleActivityCommand(interaction) {
  const user = interaction.options.getUser('member') || interaction.user;
  if (user.bot) {
    await interaction.reply({ content: 'Bots do not get activity cards.', ephemeral: true });
    return;
  }
  await interaction.deferReply();
  const payload = await activityPayload(interaction.client, interaction.guild, user);
  await interaction.editReply(payload);
}

async function handleActivityButton(interaction) {
  const { userId, state } = parseButtonState(interaction.customId.split(':'));
  // Answer first: the avatar, emoji and card fetches can pass
  // Discord's 3-second window.
  await interaction.deferUpdate().catch(() => {});
  const note = (content) => interaction.followUp({ content, ephemeral: true }).catch(() => {});
  const user = await interaction.client.users.fetch(userId).catch(() => null);
  if (!user) {
    await note('That member could not be found. They may have left the server. Run /activity to see your own card.');
    return;
  }
  let payload;
  try {
    payload = await activityPayload(interaction.client, interaction.guild, user, state);
  } catch (e) {
    console.error('[activity] card press failed:', e && e.stack ? e.stack : e);
    await note('That card could not be made. Try again in a bit, and tell staff if it keeps happening.');
    return;
  }
  await interaction.editReply(payload).catch((e) => console.error('[activity] card edit failed:', e.message));
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('activity')
      .setDescription('Discord activity cards: your stats, the leaderboards, and the server overview')
      .addUserOption((o) => o.setName('member').setDescription('Whose card (default: you)').setRequired(false)),
    run: handleActivityCommand,
  },
];

// Members already sitting in voice when the bot boots start their
// sessions at boot (their earlier presence is unknowable, like the
// rest of the voice past).
function seedVoiceSessions(client) {
  try {
    const guild = client.guilds.cache.get(config.guildId);
    if (!guild) return;
    const now = Date.now();
    for (const state of guild.voiceStates.cache.values()) {
      if (state.member && !state.member.user.bot && normChannel(guild, state.channelId)) {
        sessions.set(state.member.id, { ch: state.channelId, since: now });
      }
    }
  } catch (e) {
    console.error('[activity] voice seed failed:', e.message);
  }
}

// Boot wiring: load the store, seed sessions for members already in
// voice, then run the tick+flush loop. Idempotent.
function start(client) {
  if (started) return;
  started = true;
  ensureLoaded();
  checkMerge();
  checkCcMerge();
  rollup();
  flush();
  seedVoiceSessions(client);
  const loop = setInterval(() => {
    try { checkMerge(); } catch (e) { console.error('[activity] merge check failed:', e.message); }
    try { checkCcMerge(); } catch (e) { console.error('[activity] cc merge check failed:', e.message); }
    try { tickVoice(); } catch (e) { console.error('[activity] tick failed:', e.message); }
    try { flush(); } catch (e) { console.error('[activity] flush failed:', e.message); }
  }, FLUSH_MS);
  loop.unref();
  const roll = setInterval(() => {
    try { rollup(); } catch (e) { console.error('[activity] rollup failed:', e.message); }
  }, HOUR_MS);
  roll.unref();
  const shutdown = () => { try { tickVoice(); flush(); } catch { /* process is going down */ } };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

module.exports = {
  commands,
  handleActivityButton,
  onMessage,
  onReaction,
  onVoiceStateUpdate,
  onMemberRemove,
  start,
  rollup,
  flush,
  rosterStats,
  activityPayload,
  // Engine internals, exported for the test suite.
  _test: {
    FILE, MERGE_FILE, CC_MERGE_FILE, DROPTRACKER_BOT_ID, hourKey, dayKey, emptyData, ensureLoaded, recordMessage, recordEmojis,
    parseCcRsn, recordCcLine, mergeCcBackfill, checkCcMerge,
    ccAggregates, ccForUser, ccServerTotals, lastActiveDay, fmtDayKey,
    extractEmojis, accrueVoice,
    onVoiceTransition, tickVoice, windowTotals, serverWindow, hourlySeries, dailySeries,
    contributorsDaily, rankOf, topChannel, topChannels, topUsers, topEmojis,
    rosterStats,
    fmtHours, mergeBackfill, checkMerge, rollup,
    sanitizeChannelName, pickTopChannel, resolveChannelList, channelVisibleToMembers,
    activityFallbackEmbed, activityContainer, parseButtonState, buttonsFor,
    buildBody, emojiRows, EMOJI_HOUR_CAP,
    sessions,
    reset() { data = null; dirty = false; sessions.clear(); iconCache.clear(); },
    // Replace the in-memory store with a pristine one WITHOUT
    // reloading from disk: test files share one sandbox data dir,
    // and another file's flushed store must not leak into a test
    // that asserts on global state (empty-store, merge, CC tests).
    wipe() { data = emptyData(); dirty = false; sessions.clear(); },
    isDirty: () => dirty,
    raw: () => data,
    setFile(f) { /* tests sandbox the whole tree, so FILE is already the copy's */ void f; },
  },
};
