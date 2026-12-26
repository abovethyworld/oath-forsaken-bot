// Comp-cycle staff reminders, as a bot job (moved off the Muse
// cron Dec 16, 2026, full inventory audit improvement #3). Wording is
// the owner's, ruled Dec 9, 2026, byte-identical to the cron it replaces:
// on the Tuesday of comp week, a staff reminder (polls + make the
// Wise Old Man comp); on the Friday the comp starts, a start post.
// Both land in Bot-Commands-Staff and mention Ritualist + Lord of
// Chaos. Source of truth is the same Google Calendar the event
// agenda reads (via event-calendar.fetchEvents); the fixed 42-day
// cycle (anchor Friday Dec 11, 2026; offsets 0/21/28) is the fallback
// when the calendar shows no comp in the window or cannot be read.
//
// Dec 26, 2026: the posting job is retired. The Comp Card
// (src/competitions/comp-card.js) replaces these loose posts as the
// working surface for a comp week. This module stays as the calendar
// home: comp-card reads compEvents, nyParts, and addDaysYmd from
// _internals below, and duePosts stays covered by its tests.
const path = require('node:path');
const config = require('../config');
const store = require('../store');
const { DAY_MS } = require('../utils');

const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'comp-reminders.json');
// The owner only (Dec 22, 2026): these reminders used to ping the
// Ritualist and Lord of Chaos roles. The Ritualist seat is vacant
// and role pings are the owner's to make, so the reminder mentions
// the owner himself, from config like the reminder panel does.
const PING_USER_ID = (config.compReminders && config.compReminders.pingUserId)
  || (config.reminders && config.reminders.pingUserId) || null;
const PING_LEAD = PING_USER_ID ? `<@${PING_USER_ID}> ` : '';
const COMP_NAMES = ['Boss of the Week', 'Skill of the Week', 'Raid of the Week'];
const ANCHOR_YMD = '2026-12-11'; // cycle day 0: a Boss of the Week Friday
const CYCLE = new Map([[0, 'Boss of the Week'], [21, 'Skill of the Week'], [28, 'Raid of the Week']]);

const nyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

function nyParts(date) {
  const parts = {};
  for (const p of nyFmt.formatToParts(date)) parts[p.type] = p.value;
  return {
    weekday: parts.weekday,
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
  };
}

function addDaysYmd(ymd, days) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(aYmd, bYmd) {
  return Math.round((Date.parse(`${bYmd}T12:00:00Z`) - Date.parse(`${aYmd}T12:00:00Z`)) / DAY_MS);
}

// "10am ET" style label for a start instant, in America/New_York.
function etTimeLabel(date) {
  const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: true });
  const label = hourFmt.format(date).replace(/\s/g, '').toLowerCase(); // "10am"
  return `${label} ET`;
}

function compNameFor(summary) {
  return COMP_NAMES.find((n) => String(summary || '').includes(n)) || null;
}

// The comp events in a Google Calendar items array, normalised to
// New York start dates.
function compEvents(events) {
  if (!Array.isArray(events)) return [];
  const out = [];
  for (const ev of events) {
    const name = compNameFor(ev && ev.summary);
    const startRaw = ev && ev.start && (ev.start.dateTime || ev.start.date);
    if (!name || !startRaw) continue;
    const start = new Date(startRaw);
    if (Number.isNaN(start.getTime())) continue;
    const p = nyParts(start);
    out.push({ name, start, startYmd: p.ymd, weekday: p.weekday });
  }
  return out.sort((a, b) => a.start - b.start);
}

function fallbackComp(fridayYmd) {
  const offset = ((daysBetween(ANCHOR_YMD, fridayYmd) % 42) + 42) % 42;
  return CYCLE.get(offset) || null;
}

function staffText(name, when) {
  // `when` is null for the plain Friday-10am case (the ruled text,
  // byte-identical); otherwise { weekday, timeLabel } from the
  // calendar event, per the cron's adjustment rule.
  const day = when ? `this ${when.weekday}` : 'this Friday';
  const time = when ? when.timeLabel : '10am ET';
  return `${PING_LEAD}${name} will be starting ${day} at ${time}. Make sure you put up polls today and have the Wise Old Man comp created.`;
}

function startText(name, when) {
  const time = when ? when.timeLabel : '10am ET';
  return `${PING_LEAD}${name} starts today at ${time}.`;
}

// Pure decision: which posts are due at `now`, given the calendar
// items (null when the read failed) and the posted-state map.
// Returns [{ key, text }] with key "<kind>:<comp start NY date>".
function duePosts(now, events, posted = {}) {
  const today = nyParts(now);
  if (today.hour < 8 || today.hour >= 20) return []; // morning window, ET
  const comps = compEvents(events);
  const out = [];
  const push = (kind, startYmd, text) => {
    const key = `${kind}:${startYmd}`;
    if (!posted[key]) out.push({ key, text });
  };
  if (today.weekday === 'Tuesday') {
    const horizon = addDaysYmd(today.ymd, 4);
    const ev = comps.find((c) => c.startYmd >= today.ymd && c.startYmd <= horizon);
    if (ev) {
      const timeLabel = etTimeLabel(ev.start);
      const plain = ev.weekday === 'Friday' && timeLabel === '10am ET';
      push('staff', ev.startYmd, staffText(ev.name, plain ? null : { weekday: ev.weekday, timeLabel }));
    } else {
      const friday = addDaysYmd(today.ymd, 3);
      const name = fallbackComp(friday);
      if (name) push('staff', friday, staffText(name, null));
    }
  } else if (today.weekday === 'Friday') {
    const ev = comps.find((c) => c.startYmd === today.ymd);
    if (ev) {
      const timeLabel = etTimeLabel(ev.start);
      push('start', ev.startYmd, startText(ev.name, timeLabel === '10am ET' ? null : { timeLabel }));
    } else {
      const name = fallbackComp(today.ymd);
      if (name) push('start', today.ymd, startText(name, null));
    }
  }
  return out;
}

function loadState() {
  return store.loadJsonSafe(STATE_FILE, () => ({ posted: {} }), (v) => !!v && typeof v === 'object' && !Array.isArray(v)) || { posted: {} };
}

// One check: read the calendar, post whatever is due, remember it.
// Returns the number of posts sent. A failed calendar read is not an
// error (the cycle fallback covers it); a failed post throws so the
// job record shows the failure.
async function runCompReminders(client, now = new Date()) {
  const { fetchEvents } = require('../community/event-calendar');
  const events = await fetchEvents().catch(() => null);
  const state = loadState();
  const due = duePosts(now, events, state.posted || {});
  if (!due.length) return 0;
  const channelId = config.compReminders && config.compReminders.channelId;
  const channel = channelId ? await client.channels.fetch(channelId).catch(() => null) : null;
  if (!channel) throw new Error(`comp reminders: channel ${channelId} unreachable`);
  for (const post of due) {
    await channel.send({
      content: post.text,
      allowedMentions: PING_USER_ID ? { users: [PING_USER_ID] } : { parse: [] },
    });
    state.posted[post.key] = new Date().toISOString();
    store.atomicWrite(STATE_FILE, state);
    console.log(`[comp-reminders] posted ${post.key} to Bot-Commands-Staff`);
  }
  return due.length;
}

module.exports = {
  runCompReminders,
  _internals: { duePosts, compEvents, fallbackComp, staffText, startText, nyParts, addDaysYmd, etTimeLabel, STATE_FILE },
};
