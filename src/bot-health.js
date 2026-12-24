// Staff-only health channel: bot start-up notes and job failure alerts.
const fs = require('node:fs');
const path = require('node:path');
const { ChannelType } = require('discord.js');
const config = require('./config');
const store = require('./store');
const { HOUR_MS } = require('./utils');

const FILE = path.join(__dirname, '..', 'data', 'bot-health.json');
const CHANNEL_NAME = '𝐁𝐨𝐭 𝐇𝐞𝐚𝐥𝐭𝐡';
const THROTTLE_MS = HOUR_MS;

const lastSent = new Map();

// Short uptime string: "3d 4h", "5h 12m", "42m" (under a minute reads "0m").
function formatUptime(seconds) {
  const mins = Math.floor(seconds / 60);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
let pending = null;

// Boot session stamps (data/boot-state.json): when this run came up and
// when it was last seen alive. The boot post reports the PREVIOUS run's
// uptime, measured from these stamps — a post written at boot can only
// ever say the new run is 0m old. lastSeenAt rides the gateway heartbeat
// (60s tick in index.js), so even a crashed run leaves an honest end
// stamp for the next boot to measure.
const STATE_FILE = path.join(__dirname, '..', 'data', 'boot-state.json');
let stateFile = STATE_FILE;
let session = null; // { startedAt, prevSeconds } once beginBootSession runs

// Previous run's uptime in seconds from stored stamps, or null when the
// stamps are missing, malformed, or impossible (lastSeen before start,
// or either stamp ahead of now — a skewed clock wrote them).
function previousRunSeconds(state, now = Date.now()) {
  if (!state || typeof state !== 'object') return null;
  const { startedAt, lastSeenAt } = state;
  if (!Number.isFinite(startedAt) || !Number.isFinite(lastSeenAt)) return null;
  if (startedAt > now || lastSeenAt > now || lastSeenAt < startedAt) return null;
  return Math.floor((lastSeenAt - startedAt) / 1000);
}

function readBootState() {
  // Stage 5: through the store's snapshot read (STORE_BACKEND
  // aware; the test seam's temp state file stays a plain read).
  const raw = store.loadJsonPlain(stateFile, () => null);
  return raw && typeof raw === 'object' ? raw : null;
}

function writeBootState(state) {
  try {
    store.atomicWrite(stateFile, state);
  } catch (e) {
    console.error('Boot state write failed:', e.message);
  }
}

// Once per process, before the boot post: measure the previous run from
// its stamps, then start this run's stamps (read BEFORE overwriting).
// Returns the previous run's uptime in seconds, or null when there is no
// usable prior session.
function beginBootSession(now = Date.now()) {
  if (session) return session.prevSeconds;
  const prevSeconds = previousRunSeconds(readBootState(), now);
  session = { startedAt: now, prevSeconds };
  writeBootState({ startedAt: now, lastSeenAt: now });
  return prevSeconds;
}

// Keeps lastSeenAt fresh while the gateway is up (called from the 60s
// heartbeat in index.js). No-op until beginBootSession has run.
function touchBootSession(now = Date.now()) {
  if (!session) return;
  writeBootState({ startedAt: session.startedAt, lastSeenAt: now });
}

// Test seam (same pattern as reminder-panel's exported seams): point the
// session code at a temp state file and forget any begun session.
function _resetBootSessionForTest(file) {
  stateFile = file || STATE_FILE;
  session = null;
}

function readSaved() {
  // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
  const raw = store.loadJsonPlain(FILE, () => null);
  return (raw && raw.channelId) || null;
}

async function resolveChannel(client) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) return null;

  const savedId = readSaved();
  if (savedId) {
    const saved = guild.channels.cache.get(savedId) || await guild.channels.fetch(savedId).catch(() => null);
    if (saved) return saved;
  }

  const staffId = config.ccChecklist?.staffChatId;
  const staff = staffId ? (guild.channels.cache.get(staffId) || await guild.channels.fetch(staffId).catch(() => null)) : null;
  if (!staff) return null;

  let channel = guild.channels.cache.find((c) => c.name === CHANNEL_NAME && c.parentId === staff.parentId);
  if (!channel) {
    const overwrites = [...(staff.permissionOverwrites?.cache?.values() || [])].map((o) => ({
      id: o.id,
      type: o.type,
      allow: o.allow,
      deny: o.deny,
    }));
    channel = await guild.channels.create({
      name: CHANNEL_NAME,
      type: ChannelType.GuildText,
      parent: staff.parentId || undefined,
      permissionOverwrites: overwrites,
    });
  }
  store.atomicWrite(FILE, { channelId: channel.id });
  return channel;
}

// Finds or creates the health channel. Concurrent calls share one run,
// so a second channel is never created.
function ensureHealthChannel(client) {
  if (!pending) {
    pending = resolveChannel(client)
      .catch((e) => { console.error('Health channel setup failed:', e.message); return null; })
      .finally(() => { pending = null; });
  }
  return pending;
}

// Same key at most once an hour. Never throws. opts.suffix replaces the
// usual current-uptime line (the boot post passes the previous run's
// figure instead; '' posts no uptime line at all).
// Failure alerts ping NOBODY (Dec 20, 2026): error posts land in
// Bot-Health and Muse picks them up from there; the owner hears about an
// error only when it needs him or in the fix report. opts.pingOwner is
// the one exception, reserved for an error that needs the owner personally.
// opts.noPing is still accepted and now matches the default.
async function alertHealth(client, key, text, opts = {}) {
  try {
    const now = Date.now();
    const last = lastSent.get(key);
    if (last !== undefined && now - last < THROTTLE_MS) return false;
    lastSent.set(key, now);
    const channel = await ensureHealthChannel(client);
    if (!channel) { lastSent.delete(key); return false; }
    const suffix = opts.suffix !== undefined ? opts.suffix : `\nUptime: ${formatUptime(process.uptime())}`;
    const pingId = opts.pingOwner && !opts.noPing && config.reminders && config.reminders.pingUserId
      ? config.reminders.pingUserId
      : null;
    const body = (pingId ? `<@${pingId}> ` : '') + String(text).slice(0, 1900) + suffix;
    await channel.send({ content: body, allowedMentions: { users: pingId ? [pingId] : [] } });
    return true;
  } catch (e) {
    // The stamp above is tentative: an alert that never landed
    // must not burn its throttle hour, or the failure report is
    // lost AND every retry inside the hour is silently dropped.
    // A landed alert keeps its stamp and throttles as before.
    lastSent.delete(key);
    console.error('Health alert failed:', e.message);
    return false;
  }
}

module.exports = { ensureHealthChannel, alertHealth, CHANNEL_NAME, formatUptime, previousRunSeconds, beginBootSession, touchBootSession, _resetBootSessionForTest };
