// Member activity: our own version of Statbot's /me card (the owner,
// Dec 11, 2026), with the counts kept in OUR data on the bot VM.
// The card image is drawn by the website card service in the house
// style (same renderer as /profile and /skills); if it is down, the
// command answers with a plain embed instead.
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
// - NOT tracked: presence/status, game activity, emoji use. (v1
//   exclusions, deliberate.)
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
} = require('discord.js');
const config = require('./config');
const store = require('./store');
const { fmtNum } = require('./party-board');

const FILE = path.join(__dirname, '..', 'data', 'activity.json');
const MERGE_FILE = path.join(__dirname, '..', 'data', 'activity-merge.json');
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const KEEP_HOURS_MS = 35 * DAY_MS; // hourly buckets older than this fold into the daily rollup
const FLUSH_MS = 60 * 1000;

const hourKey = (ms) => Math.floor(ms / HOUR_MS);
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

function emptyData() {
  return { v: 1, startedAt: 0, hours: {}, days: {}, totals: {}, backfill: {} };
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
  return data;
}

function hourBucket(d, hk, userId) {
  const h = d.hours[hk] || (d.hours[hk] = {});
  return h[userId] || (h[userId] = { m: {}, v: {} });
}

function bumpTotals(d, userId, dm, dv) {
  const t = d.totals[userId] || (d.totals[userId] = { m: 0, v: 0 });
  t.m += dm; t.v += dv;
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
// never move here; the rollup is the long-term per-day record.
function rollup(now = Date.now()) {
  const d = ensureLoaded(now);
  const cutoff = hourKey(now - KEEP_HOURS_MS);
  let changed = false;
  for (const hk of Object.keys(d.hours)) {
    if (Number(hk) >= cutoff) continue;
    const dk = dayKey(Number(hk) * HOUR_MS);
    const day = d.days[dk] || (d.days[dk] = {});
    for (const [userId, b] of Object.entries(d.hours[hk])) {
      const du = day[userId] || (day[userId] = { m: 0, v: 0, mc: {}, vc: {} });
      for (const [ch, n] of Object.entries(b.m || {})) { du.m += n; du.mc[ch] = (du.mc[ch] || 0) + n; }
      for (const [ch, s] of Object.entries(b.v || {})) { du.v += s; du.vc[ch] = (du.vc[ch] || 0) + s; }
    }
    delete d.hours[hk];
    changed = true;
  }
  if (changed) dirty = true;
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
// the sweep therefore changes nothing.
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

// ─── Aggregation (pure reads over the store) ────────────────────────

// Trailing window: the last `hoursBack` hours, from the hourly buckets.
function windowTotals(userId, hoursBack, now = Date.now()) {
  const d = ensureLoaded(now);
  const from = hourKey(now - hoursBack * HOUR_MS);
  const out = { m: 0, v: 0, mc: {}, vc: {} };
  for (const [hk, users] of Object.entries(d.hours)) {
    if (Number(hk) < from) continue;
    const b = users[userId];
    if (!b) continue;
    for (const [ch, n] of Object.entries(b.m || {})) { out.m += n; out.mc[ch] = (out.mc[ch] || 0) + n; }
    for (const [ch, s] of Object.entries(b.v || {})) { out.v += s; out.vc[ch] = (out.vc[ch] || 0) + s; }
  }
  return out;
}

// Per-UTC-day series for the chart, oldest first, today last.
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
// past channels that no longer exist (see pickTopChannel).
function topChannels(chanMap, limit = 5) {
  return Object.entries(chanMap || {})
    .map(([ch, n]) => ({ ch, n }))
    .sort((a, b) => b.n - a.n)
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

// Everything the card draws, minus display names (the caller resolves
// channel names from the guild). metric/periodDays are the view state.
function cardData(userId, metric, periodDays, now = Date.now()) {
  const w1 = windowTotals(userId, 24, now);
  const w7 = windowTotals(userId, 7 * 24, now);
  const w28 = windowTotals(userId, 28 * 24, now);
  const period = periodDays === 28 ? w28 : w7;
  const mr = rankOf(userId, 'm');
  const vr = rankOf(userId, 'v');
  return {
    msgRank: mr ? `#${mr}` : 'No data',
    voiceRank: vr ? `#${vr}` : 'No data',
    msgRows: [['1d', fmtNum(w1.m)], ['7d', fmtNum(w7.m)], ['28d', fmtNum(w28.m)]],
    voiceRows: [['1d', fmtHours(w1.v)], ['7d', fmtHours(w7.v)], ['28d', fmtHours(w28.v)]],
    topTextList: topChannels(period.mc),
    topVoiceList: topChannels(period.vc),
    series: dailySeries(userId, periodDays, now).map((p) => ({ m: p.m, v: Math.round((p.v / 3600) * 10) / 10 })),
    metric,
    periodLabel: periodDays === 28 ? 'Last 28 days' : 'Last 7 days',
  };
}

// ─── Discord adapters ───────────────────────────────────────────────

function onMessage(message) {
  try {
    if (!message || !message.guild || message.guild.id !== config.guildId) return;
    if (!message.author || message.author.bot) return;
    recordMessage(message.author.id, message.channelId, Date.now());
  } catch (e) {
    console.error('[activity] message count failed:', e.message);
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

// Pick the headline channel for a top list: the highest-counted
// channel that still exists in the guild. Deleted channels (the
// join-to-create temp rooms, mostly) never headline the card; only
// when every counted channel is gone does the top one appear, under
// the clean label "Deleted channel".
function pickTopChannel(guild, list) {
  if (!list || !list.length) return null;
  if (guild) {
    for (const cand of list) {
      const ch = guild.channels.cache.get(cand.ch);
      if (ch) return { name: sanitizeChannelName(ch.name), n: cand.n };
    }
  }
  return { name: 'Deleted channel', n: list[0].n };
}

const METRIC_LABEL = { both: 'Chart: Both', messages: 'Chart: Messages', voice: 'Chart: Voice' };
const NEXT_METRIC = { both: 'messages', messages: 'voice', voice: 'both' };

function buttonsFor(userId, metric, periodDays) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`act:m:${userId}:${metric}:${periodDays}`).setLabel(METRIC_LABEL[metric]).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`act:p:${userId}:${metric}:${periodDays}`).setLabel(periodDays === 28 ? 'Last 28 days' : 'Last 7 days').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`act:r:${userId}:${metric}:${periodDays}`).setLabel('Refresh').setStyle(ButtonStyle.Secondary),
  )];
}

// The plain-embed fallback for a card-service outage: the same
// numbers, no image. Mirrors showoff's cardDownEmbed.
function activityFallbackEmbed(name, cd, body) {
  const lines = [
    `**Message rank:** ${cd.msgRank} · **Voice rank:** ${cd.voiceRank}`,
    `**Messages:** ${cd.msgRows.map(([k, v]) => `${v} (${k})`).join(' · ')}`,
    `**Voice:** ${cd.voiceRows.map(([k, v]) => `${v} (${k})`).join(' · ')}`,
  ];
  if (body.topText) lines.push(`**Top text channel:** # ${body.topText.name} — ${body.topText.value}`);
  if (body.topVoice) lines.push(`**Top voice channel:** ${body.topVoice.name} — ${body.topVoice.value}`);
  return new EmbedBuilder()
    .setColor(0x6b0e0e)
    .setTitle(`${name} — Activity`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'The card service is down right now, so this is the plain version.' });
}

async function activityPayload(guild, user, metric = 'both', periodDays = 7) {
  const cd = cardData(user.id, metric, periodDays);
  let member = null;
  if (guild) {
    member = guild.members.cache.get(user.id)
      || await guild.members.fetch(user.id).catch(() => null);
  }
  const name = (member && member.displayName) || user.username;
  const topText = pickTopChannel(guild, cd.topTextList);
  const topVoice = pickTopChannel(guild, cd.topVoiceList);
  const body = {
    name,
    createdLabel: fmtDate(user.createdAt),
    joinedLabel: fmtDate(member ? member.joinedAt : null),
    msgRank: cd.msgRank,
    voiceRank: cd.voiceRank,
    messages: { d1: cd.msgRows[0][1], d7: cd.msgRows[1][1], d28: cd.msgRows[2][1] },
    voice: { d1: cd.voiceRows[0][1], d7: cd.voiceRows[1][1], d28: cd.voiceRows[2][1] },
    topText: topText ? { name: topText.name, value: `${fmtNum(topText.n)} messages` } : null,
    topVoice: topVoice ? { name: topVoice.name, value: fmtHours(topVoice.n) } : null,
    series: cd.series,
    metric,
    periodLabel: cd.periodLabel,
  };
  const card = await fetchActivityCard(body);
  if (card) {
    return {
      files: [new AttachmentBuilder(card, { name: 'activity.png' })],
      components: buttonsFor(user.id, metric, periodDays),
    };
  }
  return {
    embeds: [activityFallbackEmbed(name, cd, body)],
    files: [],
    attachments: [],
    components: [],
  };
}

async function handleActivityCommand(interaction) {
  const user = interaction.options.getUser('member') || interaction.user;
  if (user.bot) {
    await interaction.reply({ content: 'Bots do not get activity cards.', ephemeral: true });
    return;
  }
  await interaction.deferReply();
  const payload = await activityPayload(interaction.guild, user);
  await interaction.editReply(payload);
}

// Button state rides in the customId: act:<kind>:<userId>:<metric>:<days>.
// Anyone may press them (it is a public flex card); they only ever
// re-render the same member's card in place.
async function handleActivityButton(interaction) {
  const parts = interaction.customId.split(':');
  const kind = parts[1];
  const userId = parts[2];
  let metric = parts[3] || 'both';
  let periodDays = Number(parts[4]) === 28 ? 28 : 7;
  if (kind === 'm') metric = NEXT_METRIC[metric] || 'both';
  if (kind === 'p') periodDays = periodDays === 28 ? 7 : 28;
  const user = await interaction.client.users.fetch(userId).catch(() => null);
  if (!user) {
    await interaction.reply({ content: 'That member could not be loaded anymore.', ephemeral: true });
    return;
  }
  const payload = await activityPayload(interaction.guild, user, metric, periodDays);
  await interaction.update(payload);
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('activity')
      .setDescription('Your Discord activity card: messages, voice time, and server ranks')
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
  rollup();
  flush();
  seedVoiceSessions(client);
  const loop = setInterval(() => {
    try { checkMerge(); } catch (e) { console.error('[activity] merge check failed:', e.message); }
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
  onVoiceStateUpdate,
  onMemberRemove,
  start,
  rollup,
  flush,
  // Engine internals, exported for the test suite.
  _test: {
    FILE, MERGE_FILE, hourKey, dayKey, emptyData, ensureLoaded, recordMessage, accrueVoice,
    onVoiceTransition, tickVoice, windowTotals, dailySeries, rankOf, topChannel, topChannels,
    fmtHours, cardData, mergeBackfill, checkMerge, rollup,
    sanitizeChannelName, pickTopChannel,
    sessions,
    reset() { data = null; dirty = false; sessions.clear(); },
    isDirty: () => dirty,
    raw: () => data,
    setFile(f) { /* tests sandbox the whole tree, so FILE is already the copy's */ void f; },
  },
};
