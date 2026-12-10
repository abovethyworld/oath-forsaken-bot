// Reminder panel (owner ruling, Dec 10, 2026): one standing panel in
// its own "Reminders" thread under Bot-Commands-Staff
// (config.reminders.panelChannelId), modelled on the WOM Sync panel
// (src/wom-sync-alerts.js). It tracks two groups and pings ONLY the
// clan owner (config.reminders.pingUserId) when someone crosses a
// stage:
//
//  - Not applied: members holding the "Not in the Clan Yet" marker
//    role (src/not-in-clan.js) with no standing record in
//    data/membership.json. Stages: Day 1, Day 3, Day 7 after the
//    server join date (data/join-dates.json first-ever date when
//    known, else member.joinedAt).
//  - Guests: members whose recorded standing is "guest". Stages:
//    Day 3, Day 7, Day 14 after the guest approval timestamp (the
//    membership record's `at`).
//
// The bot sends NOTHING to the tracked people: no DMs, no kicks, no
// auto messages of any kind. The only ping is a short post in the
// panel thread mentioning the owner alone. A row clears on its own
// once the person gains standing (not applied) or stops being a
// guest / leaves the server (guests). Sent stages live in
// data/reminder-panel.json so a restart never re-pings a stage.
//
// Panel wording is DRAFT (Dec 10, 2026), not yet ruled on by the
// owner; it is a private owner-only surface, kept plain and short.
//
// Presentation spruce (Dec 10, 2026, owner request): the panel now
// follows the WOM Sync panel's house shape - blood-red colour,
// sections as separate embed fields (spacing instead of one cramped
// description block), a short footer, and NO timestamp (the auto
// timestamp is what made the old footer run on). Stage pings are
// grouped: one message per sweep mentions the owner once and lists
// each crossing compactly, instead of one full restatement per
// person.
const {
  ChannelType,
  EmbedBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const store = require('./store');
const { atomicWrite } = require('./store');
const { needChannel, deleteThreadNotification } = require('./utils');
const { markerRoleId } = require('./not-in-clan');
const { getOriginalJoinDate } = require('./join-dates');

const TAG = '[reminder-panel]';
const STATE_FILE = path.join(__dirname, '..', 'data', 'reminder-panel.json');
const PANEL_THREAD_NAME = 'Reminders';
const PANEL_TITLE = '⛧ Reminders ⛧';
const PANEL_COLOR = 0xA31621; // the WOM Sync panel's blood red
const STYLE_VERSION = 2; // in the panel signature: a restyle re-renders once
const DAY_MS = 24 * 3600 * 1000;
const NOT_APPLIED_STAGES = [1, 3, 7];
const GUEST_STAGES = [3, 7, 14];

const TEXT = {
  // DRAFT strings (Dec 10, 2026), not yet ruled on by the owner.
  notAppliedHeading: 'Not applied yet',
  guestsHeading: 'Guests to check in with',
  empty: 'All caught up. Nobody is waiting on a check-in.',
  notAppliedRow: (n, id, stage, since) => `**${n}.** <@${id}> — day ${stage}${since ? `\nJoined <t:${Math.floor(since / 1000)}:R>` : ''}`,
  guestRow: (n, id, stage, since) => `**${n}.** <@${id}> — day ${stage}${since ? `\nGuest since <t:${Math.floor(since / 1000)}:R>` : ''}`,
  footer: 'Nothing is sent to these members.',
  pingLead: (ownerId) => `<@${ownerId}> New reminders:`,
  pingItem: (name, kind, stage) => `${name} (${kind === 'na' ? 'not applied' : 'guest check-in'}, day ${stage})`,
};

function ownerId() {
  return (config.reminders && config.reminders.pingUserId) || null;
}

function excludedIds() {
  const ids = new Set((config.reminders && config.reminders.excludeUserIds) || []);
  const owner = ownerId();
  if (owner) ids.add(owner);
  return ids;
}

// Highest stage crossed at `now` for a start timestamp, or 0.
// Pure: tests drive this directly.
function stageFor(startMs, stages, now) {
  if (!Number.isFinite(startMs) || !Number.isFinite(now)) return 0;
  const days = Math.floor((now - startMs) / DAY_MS);
  let stage = 0;
  for (const s of stages) if (days >= s) stage = s;
  return stage;
}

// Build the tracked rows from plain inputs. Pure: callers pass the
// guild member list ([{ id, bot, roleIds, joinedAtMs }]), the
// recorded membership map for the guild, and a join-date lookup
// (userId -> ms or null). Guests who left the server simply do not
// appear in `members`, so their rows clear on their own.
function computeRows({ members, membership, joinDateFor, now }) {
  const marker = markerRoleId();
  const excluded = excludedIds();
  const records = membership && typeof membership === 'object' ? membership : {};
  const notApplied = [];
  const guests = [];
  for (const m of members || []) {
    if (!m || m.bot || excluded.has(m.id)) continue;
    const rec = records[m.id];
    const roleIds = m.roleIds instanceof Set ? m.roleIds : new Set(m.roleIds || []);
    if (rec && rec.standing === 'guest') {
      const stage = stageFor(Number(rec.at), GUEST_STAGES, now);
      guests.push({ userId: m.id, since: Number(rec.at) || null, stage });
      continue;
    }
    if (rec) continue; // any other standing record: not waiting
    if (marker && roleIds.has(marker)) {
      const firstJoin = typeof joinDateFor === 'function' ? joinDateFor(m.id) : null;
      const since = Number.isFinite(firstJoin) ? firstJoin : (Number.isFinite(m.joinedAtMs) ? m.joinedAtMs : null);
      const stage = stageFor(since, NOT_APPLIED_STAGES, now);
      notApplied.push({ userId: m.id, since, stage });
    }
  }
  const byStageThenAge = (a, b) => (b.stage - a.stage) || ((a.since || 0) - (b.since || 0));
  notApplied.sort(byStageThenAge);
  guests.sort(byStageThenAge);
  return { notApplied, guests };
}

// Stages newly crossed since the last sweep, per tracked person.
// `pinged` is the state map { "na:<id>": [stages], "guest:<id>": [stages] }.
// Returns [{ key, kind, userId, stage }] for stages >= 1 never sent.
function newStagePings(rows, pinged) {
  const out = [];
  const sent = pinged && typeof pinged === 'object' ? pinged : {};
  const scan = (list, kind, stages) => {
    for (const row of list) {
      if (!row.stage) continue;
      const key = `${kind}:${row.userId}`;
      const done = new Set(Array.isArray(sent[key]) ? sent[key] : []);
      for (const s of stages) {
        if (row.stage >= s && !done.has(s)) out.push({ key, kind, userId: row.userId, stage: s });
      }
    }
  };
  scan(rows.notApplied, 'na', NOT_APPLIED_STAGES);
  scan(rows.guests, 'guest', GUEST_STAGES);
  return out;
}

// Drop ping memory for people no longer tracked, keep the rest.
function prunePinged(rows, pinged) {
  const live = new Set();
  for (const r of rows.notApplied) live.add(`na:${r.userId}`);
  for (const r of rows.guests) live.add(`guest:${r.userId}`);
  const out = {};
  for (const [key, stages] of Object.entries(pinged || {})) {
    if (live.has(key) && Array.isArray(stages) && stages.length) out[key] = stages;
  }
  return out;
}

function buildEmbed(rows) {
  const embed = new EmbedBuilder()
    .setColor(PANEL_COLOR)
    .setTitle(PANEL_TITLE)
    .setFooter({ text: TEXT.footer });
  if (!rows.notApplied.length && !rows.guests.length) {
    embed.setDescription(TEXT.empty);
    return embed;
  }
  if (rows.notApplied.length) {
    embed.addFields({
      name: TEXT.notAppliedHeading,
      value: rows.notApplied.map((r, i) => TEXT.notAppliedRow(i + 1, r.userId, Math.max(r.stage, 1), r.since)).join('\n'),
    });
  }
  if (rows.guests.length) {
    embed.addFields({
      name: TEXT.guestsHeading,
      value: rows.guests.map((r, i) => TEXT.guestRow(i + 1, r.userId, Math.max(r.stage, 1), r.since)).join('\n'),
    });
  }
  return embed;
}

// One grouped ping message for a whole sweep: the owner is
// mentioned once, then each crossing is one compact item (display
// names only - tracked people are never mentioned). Pure.
function buildPingMessage(pings, ownerId, nameFor) {
  if (!pings || !pings.length || !ownerId) return null;
  const items = pings.map((p) => TEXT.pingItem(nameFor(p.userId), p.kind, p.stage));
  return `${TEXT.pingLead(ownerId)} ${items.join(' • ')}`;
}

// ---- State --------------------------------------------------------------
function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      return {
        threadId: raw.threadId || null,
        messageId: raw.messageId || null,
        sig: raw.sig || null,
        pinged: raw.pinged && typeof raw.pinged === 'object' ? raw.pinged : {},
      };
    }
  } catch { /* first run or unreadable: start empty */ }
  return { threadId: null, messageId: null, sig: null, pinged: {} };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    threadId: state.threadId || null,
    messageId: state.messageId || null,
    sig: state.sig || null,
    pinged: state.pinged || {},
  });
}

// The "Reminders" thread under Bot-Commands-Staff, found the same way
// the WOM Sync panel finds its home: stored id first, then a search
// of active and archived threads by name in that parent only, else a
// new thread. Never Staff-Chat.
async function findPanelThread(client, state) {
  const parentId = (config.reminders && config.reminders.panelChannelId)
    || (config.womSync && config.womSync.panelChannelId);
  if (state.threadId) {
    let existing = null;
    try { existing = await client.channels.fetch(state.threadId); } catch { existing = null; }
    if (existing && parentId && existing.parentId !== parentId) existing = null;
    if (existing) return existing;
    state.threadId = null;
    state.messageId = null;
    state.sig = null;
  }
  const parent = parentId ? await needChannel(client, parentId, 'reminder panel parent') : null;
  if (!parent || !parent.threads) return null;
  let found = null;
  try {
    const active = await parent.threads.fetchActive();
    found = [...active.threads.values()].find((t) => t.name === PANEL_THREAD_NAME) || null;
  } catch { /* fall through to archived */ }
  if (!found) {
    try {
      const archived = await parent.threads.fetchArchived({ limit: 100 });
      found = [...archived.threads.values()].find((t) => t.name === PANEL_THREAD_NAME) || null;
    } catch { /* fall through to create */ }
  }
  if (!found) {
    try {
      found = await parent.threads.create({
        name: PANEL_THREAD_NAME,
        autoArchiveDuration: 10080,
        type: ChannelType.PublicThread,
        reason: 'Reminder panel',
      });
      await deleteThreadNotification(parent, found);
    } catch (err) {
      console.error(`${TAG} could not create the Reminders thread:`, err.message);
      return null;
    }
  }
  if (found.archived) { try { await found.setArchived(false); } catch { /* keepawake will retry */ } }
  state.threadId = found.id;
  return found;
}

async function updatePanel(thread, state, rows) {
  const sig = JSON.stringify({ v: STYLE_VERSION, rows });
  const embed = buildEmbed(rows);
  const payload = { embeds: [embed], allowedMentions: { parse: [] } };
  if (state.messageId) {
    try {
      const msg = await thread.messages.fetch(state.messageId);
      if (state.sig !== sig) await msg.edit(payload);
      return;
    } catch { state.messageId = null; /* deleted: post a fresh one */ }
  }
  const msg = await thread.send(payload);
  state.messageId = msg.id;
}

// One sweep: recompute the rows, post any stage pings owed (owner
// only), refresh the panel, and persist the ping memory. Safe to run
// on a timer and at boot.
async function sweepReminders(client) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) return false;
  const state = loadState();
  const thread = await findPanelThread(client, state);
  if (!thread) { saveState(state); return false; }

  const { getMembers } = require('./guild-cache');
  const members = await getMembers(guild);
  // getMembers returns null when the fetch failed and no fresh
  // enough cache exists (its documented caller-skip contract): skip
  // this sweep instead of throwing, the next one retries.
  if (!members) { saveState(state); return false; }
  const membership = store.getMembership(guild.id);
  const rows = computeRows({
    members: [...members.values()].map((m) => ({
      id: m.id,
      bot: !!m.user?.bot,
      roleIds: new Set(m.roles.cache.keys()),
      joinedAtMs: m.joinedAt ? m.joinedAt.getTime() : null,
    })),
    membership,
    joinDateFor: (id) => {
      const d = getOriginalJoinDate(id);
      return d ? d.getTime() : null;
    },
    now: Date.now(),
  });

  const owner = ownerId();
  const pings = owner ? newStagePings(rows, state.pinged) : [];
  if (pings.length) {
    // One grouped message per sweep, owner mentioned once. Stages
    // are only marked sent when the message actually lands, so a
    // failed send retries on the next sweep.
    const content = buildPingMessage(pings, owner, (id) => {
      const member = members.get(id);
      return member ? (member.displayName || member.user.username) : id;
    });
    try {
      await thread.send({ content, allowedMentions: { users: [owner] } });
      for (const ping of pings) {
        const done = new Set(Array.isArray(state.pinged[ping.key]) ? state.pinged[ping.key] : []);
        done.add(ping.stage);
        state.pinged[ping.key] = [...done].sort((a, b) => a - b);
      }
    } catch (err) {
      console.error(`${TAG} grouped stage ping failed:`, err.message);
    }
  }
  state.pinged = prunePinged(rows, state.pinged);

  await updatePanel(thread, state, rows);
  state.sig = JSON.stringify({ v: STYLE_VERSION, rows });
  saveState(state);
  return true;
}

// Boot entry: post/refresh the panel once. The hourly timer in
// index.js keeps it and the stage pings moving from there.
async function ensureReminderPanel(client) {
  return sweepReminders(client);
}

module.exports = {
  TEXT,
  PANEL_THREAD_NAME,
  PANEL_COLOR,
  NOT_APPLIED_STAGES,
  GUEST_STAGES,
  stageFor,
  computeRows,
  newStagePings,
  prunePinged,
  buildEmbed,
  buildPingMessage,
  sweepReminders,
  ensureReminderPanel,
};
