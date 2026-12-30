// Needs Attention panel (overnight betterment scan item 2;
// Dec 19, 2026: "build the Needs Attention inbox; no new pings, no
// changed ping targets; it is a window only"). One pinned staff
// panel in Bot-Commands-Staff (config.staffControls.parentChannelId,
// the same home the Staff Controls panel hangs off; never
// Staff-Chat) rolling the staff queues into one look: per queue, how
// many items are waiting and which one has waited longest, a link
// button straight to that queue, and a Refresh button.
//
// A WINDOW ONLY. This module reads the stores the queue-owning
// modules already keep and writes none of them. It never quarantines
// or moves another module's file: a missing or unreadable store
// shows "unavailable" on its line and the rest of the panel renders.
// Its only write is its own panel record (panel-store key
// 'needs-attention'). It sends no pings: every payload carries
// allowedMentions { parse: [] } and the jump buttons are Link
// buttons (no interaction, nothing posted).
//
// Waiting, per queue, by the owning module's own definition:
//  - Applications (src/applications/recruit.js, the applications store): an OPEN
//    application, by the one rule in src/applications/application-open.js (the
//    same rule recruit.handleApplicantLeave and the WOM applicant
//    cases use): submitted, no standing record, no decided mark on
//    its thread, and no decision row for this submission. An
//    approved application counts as closed even when the person
//    holds no membership record (Friends of the Clan never do).
//    Keys starting "__" (the __decided thread marks) are not
//    applicants. The record carries no submit time, so the
//    application's forum thread id (created at submit and stamped
//    on the record) gives it: a Discord id encodes its creation
//    time.
//  - CC Rank Checklist (src/cc-checklist.js, the checklist store):
//    every entry on the list. Done removes an entry; a held entry is
//    still on the list, so it still waits. `at` is in seconds.
//  - WOM Sync (src/wom-sync/wom-sync-alerts.js, data/wom-sync-alerts.json):
//    every case on the panel (state.cases). The case's first-ping
//    time (state.sent[key]) is when it opened.
//  - Modmail: every open conversation. Since merge session 2 (Dec 20,
//    2026) that is the conversation engine's store
//    (src/conversations/conversations.js, data/conversations.json, one record per
//    thread) PLUS the old modmail store (src/conversations/modmail.js)
//    for the conversations that were open at the switch and finish
//    there. Opened at openedAt, else the thread's
//    creation time. No engine store yet is an empty queue, not an
//    unavailable one; a corrupt one is unavailable.
//
//  - Reminders and Gone Quiet (Dec 19, 2026: "Reminders
//    counts everyone currently on the Reminders panel as waiting;
//    Gone Quiet counts everyone past a quiet mark as waiting"). No
//    store holds these: they are live counts from the Reminders
//    panel's own row computation (src/reminders/reminder-panel.js loadRows),
//    called ONCE per refresh and shared by both queues. Reminders =
//    rows.notApplied + rows.guests + rows.guestExt + rows.memberReach
//    (the last two since the Dec 30, 2026 clan rules); Gone Quiet = rows.goneQuiet past
//    a quiet mark (row.mark set). Oldest: Reminders by the row's
//    `since` (earliest start), Gone Quiet by the row's `days`
//    (largest). This panel only reads what the sweep computes: no
//    pings, no write to the sweep's state. Each queue jumps to its
//    own card's message (data/reminder-panel.json): Reminders to
//    messageId in the Reminders thread (threadId), and - since
//    the Dec 24, 2026 thread move - Gone Quiet to messageIdGq in
//    the Gone Quiet card's own thread (threadIdGq). The
//    counts follow the cards' visible view (Dec 24, 2026): a name
//    handled at the stage or mark it sits on is off its card and
//    out of these counts - see visibleReminderRows below.
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const store = require('../store');
const { postOrEdit, recordFor } = require('../panel-store');
const { pinMessage } = require('../pin-door');
const { ZAMORAK_RED, isStaff, HOUR_MS, DAY_MS, idTime } = require('../utils');
const { fmtWaited } = require('./staff-card');
const { isOpenApplication } = require('../applications/application-open');

const TAG = '[needs-attention]';
const PANEL_KEY = 'needs-attention';
// Trial (Dec 19, 2026: "Try it."): the panel renders as a
// picture card in the house style instead of the embed. One-step
// restore: set this to false and the next refresh puts the embed
// back (the embed payload clears the picture). If the card service
// is down, a refresh falls back to the embed on its own.
const CARD_TRIAL = true;
// Retired (Dec 19, 2026): the Staff Hub card replaced this
// panel in Bot-Commands-Staff and holds everything it had. The
// panel no longer posts or refreshes; the machinery stays in code
// so it can come back with one flip if the owner ever wants it.
const PANEL_LIVE = false;
const REFRESH_MS = 30 * 60 * 1000;
const DATA_DIR = path.join(__dirname, '..', '..', 'data');

// The stores this panel reads (read-only). A null path means the
// store no longer comes from a file here: readStores reads it
// through its owner's door instead (applications and its stats
// through the store, the checklist through cc-checklist, the old
// modmail store through modmail, membership through the store).
// A caller that passes a real path for one of those keys (the
// test seam) keeps the file read, the same bargain membership
// struck in Stage 3.
const FILES = {
  applications: null,
  appStats: null,
  checklist: null,
  wom: path.join(DATA_DIR, 'wom-sync-alerts.json'),
  modmail: null,
  conversations: path.join(DATA_DIR, 'conversations.json'),
  reminderPanel: path.join(DATA_DIR, 'reminder-panel.json'),
};

// Panel order. Each queue: key, the name staff see, the jump button
// label.
const QUEUES = [
  { key: 'applications', name: 'Applications', button: 'Applications' },
  { key: 'checklist', name: 'CC Rank Checklist', button: 'CC Checklist' },
  { key: 'wom', name: 'WOM Sync', button: 'WOM Sync' },
  { key: 'modmail', name: 'Modmail', button: 'Modmail' },
  { key: 'reminders', name: 'Reminders', button: 'Reminders' },
  { key: 'gonequiet', name: 'Gone Quiet', button: 'Gone Quiet' },
];

// =====================================================================
// PANEL TEXT. Plain words, no em dashes, no store or class names.
// =====================================================================
const TEXT = {
  title: 'Needs Attention',
  intro: 'What is waiting on staff right now. Tap a button to jump to that queue.',
  unavailable: (name) => `**${name}:** Unavailable`,
  none: (name) => `**${name}:** Nothing Waiting`,
  line: (name, count, oldest) => `**${name}:** ${count} Waiting${oldest ? `. Oldest: ${oldest}` : ''}`,
  oldest: (label, waited) => (waited ? `${label}, Waiting ${waited}` : label),
  footer: 'Refreshes every 30 minutes, or tap Refresh.',
  refresh: 'Refresh',
  staffOnly: 'That button is for staff only.',
  refreshed: 'Needs Attention is up to date.',
  refreshFailed: 'Could not refresh the panel right now. Try again in a bit.',
};

// ---- Small helpers ------------------------------------------------------

function cleanName(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/_/g, ' ').replace(/[*`~|<>@#]/g, '').trim();
  if (!s || /^\d{15,22}$/.test(s)) return null; // never a raw user id as a label
  return s.slice(0, 40);
}

function listNames(names) {
  const list = (Array.isArray(names) ? names : []).map(cleanName).filter(Boolean);
  if (!list.length) return null;
  return list.length > 3 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', ');
}

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function link(guildId, channelId, messageId) {
  if (!guildId || !channelId) return null;
  return `https://discord.com/channels/${guildId}/${channelId}${messageId ? `/${messageId}` : ''}`;
}

// Read one store without side effects: missing, unreadable or
// non-object content is null (shown as "unavailable"). Unlike
// store.loadJsonSafe this never moves the file aside: the file
// belongs to another module, and this panel only looks. Stage 5:
// the read is the store's plain snapshot read, so it follows
// STORE_BACKEND; a caller-passed fixture path stays a file read.
function readStore(file) {
  const raw = store.loadJsonPlain(file, () => null);
  return isObj(raw) ? raw : null;
}

// Same, but a store that does not exist yet reads as an empty
// store: the engine's store only appears with its first
// conversation. Existence goes through the store too, so a store
// that lives only in the database still counts as existing.
function readStoreOrEmpty(file, empty) {
  if (!file) return null;
  if (!store.storeExists(file)) return empty();
  return readStore(file);
}

function readStores(files = FILES) {
  const out = {};
  for (const [k, f] of Object.entries(files)) {
    if (!f) continue; // a door store (below), not a file
    out[k] = k === 'conversations' ? readStoreOrEmpty(f, () => ({ conversations: {} })) : readStore(f);
  }
  // Membership comes through the store door, never the file: the
  // door hands back this guild's record map, so wrap it in the
  // whole-file shape the counters expect. A caller that passes its
  // own membership entry in the files map (the test seam) keeps the
  // file read above.
  if (!('membership' in out)) {
    out.membership = { [config.guildId]: store.getMembership(config.guildId) };
  }
  // The moved stores, through their owners' doors, in the
  // whole-file shapes the counters expect. The two snapshot reads
  // (checklist, modmail) are the owners' plain reads: they never
  // quarantine or rewrite the file, so this panel stays a window
  // only. A door that fails reads as null: that queue shows
  // unavailable and the rest of the panel renders.
  if (!('applications' in out)) {
    try { out.applications = { [config.guildId]: store.getApplications(config.guildId) }; }
    catch { out.applications = null; }
  }
  if (!('appStats' in out)) {
    try { out.appStats = { [config.guildId]: store.getApplicationStats(config.guildId) }; }
    catch { out.appStats = null; }
  }
  if (!('checklist' in out)) {
    try { out.checklist = require('../cc-checklist').loadSnapshot(); }
    catch { out.checklist = null; }
  }
  if (!('modmail' in out)) {
    try { out.modmail = require('../conversations/modmail').loadStateSnapshot(); }
    catch { out.modmail = null; }
  }
  return out;
}

// Pick the earliest-created item; items without a time sort last.
function oldestOf(items) {
  let best = null;
  for (const it of items) {
    if (!best) { best = it; continue; }
    const a = Number.isFinite(it.at) ? it.at : Infinity;
    const b = Number.isFinite(best.at) ? best.at : Infinity;
    if (a < b) best = it;
  }
  return best;
}

// ---- Per-queue counts (pure) ----------------------------------------------

function countApplications(apps, membership, appStats, { guildId, nameFor }) {
  if (!isObj(apps) || !isObj(membership)) return null;
  const records = isObj(apps[guildId]) ? apps[guildId] : {};
  const ctx = {
    standing: isObj(membership[guildId]) ? membership[guildId] : {},
    decidedThreads: isObj(records.__decided) ? records.__decided : {},
    decisions: isObj(appStats) && Array.isArray(appStats[guildId]) ? appStats[guildId] : [],
  };
  const items = [];
  for (const [userId, rec] of Object.entries(records)) {
    if (userId.startsWith('__')) continue; // __decided thread marks
    if (!isObj(rec)) continue;
    if (!isOpenApplication(userId, rec, ctx)) continue; // decided: not an open application
    const answers = isObj(rec.answers) ? rec.answers : {};
    const rsn = typeof answers.rsn === 'string' ? answers.rsn.split(/[,/]/)[0] : null;
    const who = cleanName(rsn) || cleanName(nameFor(userId));
    items.push({
      at: idTime(rec.channelId),
      label: who ? `${who}'s Application` : 'An Application',
    });
  }
  return { items };
}

function countChecklist(data, { nameFor }) {
  if (!isObj(data)) return null;
  const entries = Array.isArray(data.entries) ? data.entries : [];
  const items = [];
  for (const e of entries) {
    if (!isObj(e)) continue;
    const who = cleanName(e.name) || cleanName(e.filedRsn) || cleanName(e.rsn)
      || (e.userId ? cleanName(nameFor(e.userId)) : null) || 'A Member';
    const rank = cleanName(e.newRank);
    const what = e.newRank === 'Remove' ? 'Remove CC Rank' : rank ? `to ${rank}` : null;
    items.push({
      at: Number.isFinite(e.at) ? e.at * 1000 : null,
      label: what ? `${who} (${what})` : who,
    });
  }
  return { items };
}

const WOM_LABEL = {
  remove: (n) => (n ? `${n} Left, Still In The Group` : 'A Leaver Still In The Group'),
  missing: (n) => (n ? `${n} Missing From The Group` : 'A Member Missing From The Group'),
  rename: (n) => (n ? `${n} Looks Renamed` : 'A Possible Rename'),
  unknown: (n) => (n ? `Unknown Names In The Group (${n})` : 'Unknown Names In The Group'),
  applicant: () => 'An Applicant Name Not Found On Wise Old Man',
};

function countWom(state) {
  if (!isObj(state)) return null;
  const cases = Array.isArray(state.cases) ? state.cases : [];
  const sent = isObj(state.sent) ? state.sent : {};
  const items = [];
  for (const c of cases) {
    if (!isObj(c) || typeof c.key !== 'string') continue;
    const names = listNames(c.rsns || c.settle);
    const fn = WOM_LABEL[c.kind] || (() => 'A Sync Case');
    items.push({ at: Number.isFinite(sent[c.key]) ? sent[c.key] : null, label: fn(names) });
  }
  return { items };
}

// oldState: the old modmail store ({ conversations: { userId: conv } }).
// engineState: data/conversations.json ({ conversations: { threadId:
// { userId, threadId, openedAt } } }); undefined when the caller only
// passes the old store (older callers and fixtures). Either store
// unreadable makes the queue unavailable.
function countModmail(oldState, { nameFor }, engineState) {
  if (!isObj(oldState)) return null;
  if (engineState !== undefined && !isObj(engineState)) return null;
  // The test account's conversations never count here either
  // (owner ruling, Dec 26, 2026: "Leave the test account out of
  // the counts"), through conversations' own door, read lazily
  // like the other cross-module reads in this file. A failed read
  // excludes nobody rather than failing the queue.
  let isTestAccount = () => false;
  try { isTestAccount = require('../conversations/conversations').isTestAccount; } catch { /* exclude nobody */ }
  const items = [];
  const push = (userId, conv) => {
    if (isTestAccount(userId)) return;
    const who = cleanName(nameFor(userId));
    items.push({
      at: Number.isFinite(conv.openedAt) ? conv.openedAt : idTime(conv.threadId),
      label: who ? `Modmail With ${who}` : 'A Modmail',
      threadId: typeof conv.threadId === 'string' ? conv.threadId : null,
    });
  };
  const convs = isObj(oldState.conversations) ? oldState.conversations : {};
  for (const [userId, conv] of Object.entries(convs)) {
    if (isObj(conv)) push(userId, conv);
  }
  const engine = engineState && isObj(engineState.conversations) ? engineState.conversations : {};
  // A soft-closed engine record (Dec 26, 2026) stays in the store
  // so a reply can revive it; it is not waiting, here or on the
  // Modmail panel (the same test, through the engine's own door).
  const { isClosedRecord } = require('../conversations/conversations');
  for (const [threadId, rec] of Object.entries(engine)) {
    if (isObj(rec) && typeof rec.userId === 'string' && !isClosedRecord(rec)) push(rec.userId, { ...rec, threadId: rec.threadId || threadId });
  }
  return { items };
}

// Reminders and Gone Quiet read the Reminders panel's own rows
// (reminder-panel loadRows(client).rows), passed in as
// stores.reminderRows; null (a failed or skipped loadRows) makes
// both queues unavailable.
function rowWho(row, nameFor) {
  return cleanName(row.name) || cleanName(row.rsn) || cleanName(nameFor(row.userId));
}

const REMINDER_KIND = { na: 'Not Applied', guest: 'Guest Check-In', ext: 'Guest Extension', m90: 'Member Reach-Out' };

function countReminders(rows, { nameFor }) {
  if (!isObj(rows) || !Array.isArray(rows.notApplied) || !Array.isArray(rows.guests)) return null;
  const items = [];
  const add = (list, kind) => {
    for (const r of list || []) {
      const who = isObj(r) ? rowWho(r, nameFor) : null;
      items.push({
        at: isObj(r) && Number.isFinite(r.since) ? r.since : null,
        label: `${who || 'A Member'} (${REMINDER_KIND[kind]})`,
      });
    }
  };
  add(rows.notApplied, 'na');
  add(rows.guests, 'guest');
  // The new clan rules' stages (Dec 30, 2026): the hub counts
  // what the Reminders card shows, extension check-ins and
  // member reach-outs included. A row set from before the change
  // simply lacks the lists and counts without them.
  add(rows.guestExt, 'ext');
  add(rows.memberReach, 'm90');
  return { items };
}

function countGoneQuiet(rows, { nameFor, now }) {
  if (!isObj(rows) || !Array.isArray(rows.goneQuiet)) return null;
  const items = [];
  for (const r of rows.goneQuiet) {
    if (!isObj(r) || !(Number(r.mark) > 0)) continue; // not past a quiet mark
    const who = rowWho(r, nameFor) || 'A Member';
    const standing = cleanName(r.standing);
    items.push({
      // `days` quiet as a start time, so the oldest pick (earliest
      // start) is the largest day count and the line reads "N days".
      at: Number.isFinite(r.days) ? now - r.days * DAY_MS : null,
      label: standing ? `${who} (${standing})` : who,
    });
  }
  return { items };
}

// The Reminders and Gone Quiet counters read the rows the two
// cards actually show. loadRows hands back the raw rows; the
// cards render reminder-panel's visibleRows (a not-applied or
// guest row shows only once its stage has landed - the day 5
// reach-out, the day 14 check-in - and is hidden while a
// contacted record exists at or above its stage, a gone-quiet
// row while one sits at or above its mark in the same spell). The hub counts the same view, fed with the panel's own
// contacted record from the store set - before Dec 24, 2026 the
// hub kept counting handled names the cards had dropped, so the
// hub disagreed with both cards on the two queues worked from it.
// Any failure falls back to the raw rows: a count never throws.
function visibleReminderRows(s) {
  const rows = s && s.reminderRows;
  if (!isObj(rows)) return rows;
  // A row set missing one of its three lists is the counters' own
  // "unavailable" case; visibleRows would paper over it with
  // empty lists, so leave malformed rows exactly as they were.
  if (!Array.isArray(rows.notApplied) || !Array.isArray(rows.guests) || !Array.isArray(rows.goneQuiet)) return rows;
  try {
    const { visibleRows } = require('../reminders/reminder-panel');
    const contacted = isObj(s.reminderPanel) && isObj(s.reminderPanel.contacted) ? s.reminderPanel.contacted : {};
    return visibleRows(rows, contacted);
  } catch {
    return rows;
  }
}

// The pure counts function. `stores` holds the parsed store contents
// (null for a store that is missing or unreadable); `opts` carries
// the guild id, the config to link from, the clock, and a name
// lookup (userId -> display name or null; never shown as an id).
// Returns one row per queue in panel order:
//   { key, name, button, available, count, oldestLabel, oldestAt, url }
// Never throws: a queue that fails to read is unavailable.
function computeCounts(stores = {}, opts = {}) {
  const cfg = opts.config || config;
  const guildId = opts.guildId || cfg.guildId;
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const nameFor = (id) => {
    try { return typeof opts.nameFor === 'function' ? opts.nameFor(id) : null; } catch { return null; }
  };
  const ctx = { guildId, nameFor, now };
  const s = stores || {};

  // The Reminders panel thread; no recorded thread falls back to
  // Bot-Commands-Staff.
  const reminderPanelUrl = () => {
    const st = isObj(s.reminderPanel) ? s.reminderPanel : {};
    if (typeof st.threadId === 'string' && st.threadId) {
      return link(guildId, st.threadId, typeof st.messageId === 'string' ? st.messageId : null);
    }
    return link(guildId, cfg.staffControls && cfg.staffControls.parentChannelId);
  };

  const urls = {
    applications: () => link(guildId, cfg.recruit && cfg.recruit.applicationsChannelId),
    checklist: () => {
      const threadId = cfg.ccChecklist && cfg.ccChecklist.threadId;
      const msgId = isObj(s.checklist) && typeof s.checklist.messageId === 'string' ? s.checklist.messageId : null;
      return link(guildId, threadId, msgId);
    },
    wom: () => {
      const st = isObj(s.wom) ? s.wom : {};
      if (typeof st.threadId === 'string') return link(guildId, st.threadId, typeof st.messageId === 'string' ? st.messageId : null);
      return link(guildId, cfg.womSync && cfg.womSync.panelChannelId);
    },
    modmail: (oldest) => {
      if (oldest && oldest.threadId) return link(guildId, oldest.threadId);
      // Conversations live under the Modmail channel (Dec 26, 2026;
      // before that, under Contact Staff, merge session 2).
      return link(guildId, (cfg.modmail && cfg.modmail.parentChannelId) || (cfg.tickets && cfg.tickets.panelChannelId));
    },
    reminders: () => reminderPanelUrl(),
    // The thread move (Dec 24, 2026): the Gone Quiet hub button
    // lands on the Gone Quiet card's message in the card's own
    // thread (the panel state records threadIdGq + messageIdGq).
    // A state recorded before the move has no threadIdGq: the
    // card then still sits in the Reminders thread, so the old
    // target stands until the first post-move sweep records the
    // new thread. Before any card message is recorded, it falls
    // back to the Reminders card's message.
    gonequiet: () => {
      const st = isObj(s.reminderPanel) ? s.reminderPanel : {};
      if (typeof st.messageIdGq === 'string' && st.messageIdGq) {
        if (typeof st.threadIdGq === 'string' && st.threadIdGq) {
          return link(guildId, st.threadIdGq, st.messageIdGq);
        }
        if (typeof st.threadId === 'string' && st.threadId) {
          return link(guildId, st.threadId, st.messageIdGq);
        }
      }
      return reminderPanelUrl();
    },
  };

  const counters = {
    applications: () => countApplications(s.applications, s.membership, s.appStats, ctx),
    checklist: () => countChecklist(s.checklist, ctx),
    wom: () => countWom(s.wom),
    modmail: () => countModmail(s.modmail, ctx, s.conversations),
    reminders: () => countReminders(visibleReminderRows(s), ctx),
    gonequiet: () => countGoneQuiet(visibleReminderRows(s), ctx),
  };

  return QUEUES.map((q) => {
    let res = null;
    try { res = counters[q.key](); } catch (err) {
      console.error(`${TAG} ${q.key} count failed:`, err.message);
      res = null;
    }
    const base = { key: q.key, name: q.name, button: q.button };
    if (!res) {
      let url = null;
      try { url = urls[q.key](null); } catch { url = null; }
      return { ...base, available: false, count: null, oldestLabel: null, oldestAt: null, url };
    }
    const oldest = res.items.length ? oldestOf(res.items) : null;
    let url = null;
    try { url = urls[q.key](oldest); } catch { url = null; }
    return {
      ...base,
      available: true,
      count: res.items.length,
      oldestLabel: oldest ? oldest.label : null,
      oldestAt: oldest && Number.isFinite(oldest.at) ? oldest.at : null,
      waited: oldest && Number.isFinite(oldest.at) ? fmtWaited(now - oldest.at) : null,
      url,
    };
  });
}

// ---- Render ----------------------------------------------------------------

function lineFor(row) {
  if (!row.available) return TEXT.unavailable(row.name);
  if (!row.count) return TEXT.none(row.name);
  return TEXT.line(row.name, row.count, row.oldestLabel ? TEXT.oldest(row.oldestLabel, row.waited) : null);
}

// The buttons under the panel, shared by the embed and the card:
// one Link button per queue (Link buttons carry a URL only: no
// handler, nothing posted, no ping) and the staff-gated Refresh
// button on its own row.
function componentsFor(rows, guildId) {
  const fallback = link(guildId, config.staffControls && config.staffControls.parentChannelId)
    || `https://discord.com/channels/${guildId}`;
  const linkButtons = rows.map((row) => new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel(row.button)
    .setURL(row.url || fallback));
  const components = [];
  for (let i = 0; i < linkButtons.length; i += 5) {
    components.push(new ActionRowBuilder().addComponents(...linkButtons.slice(i, i + 5)));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('needs:refresh').setLabel(TEXT.refresh).setStyle(ButtonStyle.Secondary),
  ));
  return components;
}

// Embed payload for a set of rows. `attachments: []` is explicit so
// an edit back from the card version removes the picture.
function render(rows, { now = Date.now(), guildId = config.guildId } = {}) {
  const embed = new EmbedBuilder()
    .setTitle(TEXT.title)
    .setColor(ZAMORAK_RED)
    .setDescription([TEXT.intro, '', ...rows.map(lineFor), '', `Last refreshed <t:${Math.floor(now / 1000)}:R>`].join('\n'))
    .setFooter({ text: TEXT.footer });
  return { embeds: [embed], attachments: [], components: componentsFor(rows, guildId), allowedMentions: { parse: [] } };
}

// The same line as the embed shows, in plain words for the card
// (no markdown: the card draws the text itself).
// The card's structured row (Dec 19, 2026 readability rework): the
// count, the oldest case and the wait travel as separate parts so
// the card can give each its own weight instead of one long line.
function cardRowFor(row) {
  if (!row.available) return { name: row.name, count: null, countText: 'Count Unavailable', detail: null, waitText: null };
  if (!row.count) return { name: row.name, count: 0, countText: 'Nothing Waiting', detail: null, waitText: null };
  return {
    name: row.name,
    count: row.count,
    countText: `${row.count} Waiting`,
    detail: row.oldestLabel ? `Oldest: ${row.oldestLabel}` : null,
    waitText: row.waited ? `Waiting ${row.waited}` : null,
  };
}

function plainLineFor(row) {
  if (!row.available) return { name: row.name, status: 'Unavailable' };
  // A plain row (the hub's Mod and Notes and Staff Controls
  // rows): no count at all, only its ready line in the panel's
  // own words.
  if (row.plainText) return { name: row.name, status: row.plainText };
  // A standing count, in the dashboard's own words. (No live
  // row takes this shape since the hub's Mod and Notes row went
  // plain, Dec 26, 2026; the shape stays for any surface that
  // is a count by nature.)
  if (row.standing) return { name: row.name, status: `${row.count} Note${row.count === 1 ? '' : 's'} On File` };
  if (!row.count) return { name: row.name, status: 'Nothing Waiting' };
  const oldest = row.oldestLabel ? TEXT.oldest(row.oldestLabel, row.waited) : null;
  return { name: row.name, status: `${row.count} Waiting${oldest ? `. Oldest: ${oldest}` : ''}` };
}

// The refreshed stamp both staff cards carry ("4:05 PM"), in
// Eastern time. One home here: the Staff Hub's card payload reads
// it through this door too, so the two cards can never drift onto
// different clocks or formats.
function etStamp(now = Date.now()) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(now));
}

// Card payload for a set of rows: the rendered picture plus the
// same buttons. The refreshed stamp is plain text (a picture
// cannot show a live relative timestamp). Throws when the card
// service does not answer; the caller falls back to the embed.
async function renderCard(rows, { now = Date.now(), guildId = config.guildId, fetchCard = null } = {}) {
  const get = typeof fetchCard === 'function' ? fetchCard : require('../cards/showoff').fetchCard;
  const stamp = etStamp(now);
  const png = await get('/needs-attention', {
    title: TEXT.title,
    // no intro or foot line on the picture: they only explain the buttons
    intro: '',
    rows: rows.map(cardRowFor),
    footer: '',
    refreshedText: `Last refreshed ${stamp} ET`,
  });
  if (!png || !png.length) throw new Error('card service returned no image');
  return {
    embeds: [],
    files: [new AttachmentBuilder(png, { name: 'needs-attention.png' })],
    components: componentsFor(rows, guildId),
    allowedMentions: { parse: [] },
  };
}

// ---- Ensure / refresh ----------------------------------------------------

// The panel's home: Bot-Commands-Staff. Never Staff-Chat (ruling,
// Dec 3, 2026): a config that points the panel there is refused.
function homeChannelId(cfg = config) {
  const id = cfg.staffControls && cfg.staffControls.parentChannelId;
  if (!id) return null;
  const staffChat = cfg.ccChecklist && cfg.ccChecklist.staffChatId;
  if (staffChat && id === staffChat) return null;
  return id;
}

function recordedMessageId(channelId) {
  const rec = recordFor(PANEL_KEY);
  return rec && rec.channelId === channelId ? rec.messageId || null : null;
}

// Display names for user ids, from what the bot already has cached:
// the guild member's display name, else the cached user's name.
// The one home for this lookup: the Staff Hub reads names through
// this door too (it was built on this module's shape), so a name
// can never render one way on the panel and another on the hub.
function nameLookup(client, guild) {
  return (id) => {
    const m = guild && guild.members && guild.members.cache && guild.members.cache.get(id);
    if (m) return m.displayName || (m.user && m.user.username) || null;
    const u = client && client.users && client.users.cache && client.users.cache.get(id);
    return u ? u.globalName || u.username || null : null;
  };
}

// The Reminders panel's rows, ONE loadRows call per refresh, shared
// by the Reminders and Gone Quiet queues. Null on a skipped pass or
// any throw (both queues then read "unavailable").
async function loadReminderRows(client, loader) {
  try {
    const fn = typeof loader === 'function' ? loader : require('../reminders/reminder-panel').loadRows;
    const loaded = await fn(client);
    return loaded && isObj(loaded.rows) ? loaded.rows : null;
  } catch (err) {
    console.error(`${TAG} reminder rows failed:`, err.message);
    return null;
  }
}

async function doRefresh(client, { files = FILES, now = Date.now(), loadRows = null, card = null, fetchCard = null, live = null } = {}) {
  const isLive = live === null ? PANEL_LIVE : live;
  if (!isLive) return false; // retired: the Staff Hub holds these queues now
  try {
    const guild = client && client.guilds && client.guilds.cache.get(config.guildId);
    if (!guild) return false;
    const channelId = homeChannelId();
    if (!channelId) {
      console.error(`${TAG} no panel home (config.staffControls.parentChannelId missing, or it is Staff-Chat)`);
      return false;
    }
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || typeof channel.send !== 'function' || channel.id !== channelId) return false;
    const stores = readStores(files);
    stores.reminderRows = await loadReminderRows(client, loadRows);
    const rows = computeCounts(stores, { guildId: guild.id, now, nameFor: nameLookup(client, guild) });
    let payload = render(rows, { now, guildId: guild.id });
    const useCard = card === null ? CARD_TRIAL : card;
    if (useCard) {
      try {
        payload = await renderCard(rows, { now, guildId: guild.id, fetchCard });
      } catch (err) {
        console.error(`${TAG} card render failed, embed shown instead:`, err.message);
      }
    }
    const before = recordedMessageId(channel.id);
    const msg = await postOrEdit(channel, PANEL_KEY, payload);
    if (!msg) return false; // transient fetch failure: the recorded panel stays, nothing posted
    // A fresh post (first run, or the recorded one was deleted) is
    // pinned once. An edit in place leaves the pin state alone.
    if (msg.id !== before) {
      await pinMessage(client, msg, { key: 'needs-attention', label: 'the Needs Attention panel' });
    }
    return true;
  } catch (err) {
    console.error(`${TAG} refresh failed:`, err.message);
    return false;
  }
}

// One refresh at a time, so the boot ensure, the timer and a Refresh
// tap can never post the panel twice. The chain is shared wiring:
// serializeRefresh wraps a panel's doRefresh in the one-at-a-time
// chain, and every caller builds its OWN chain from it (the Staff
// Hub builds its refresh from this same door), so two panels never
// share one chain and neither can post twice.
function serializeRefresh(doRefreshFn) {
  let chain = Promise.resolve();
  return function refresh(client, opts) {
    const run = chain.then(() => doRefreshFn(client, opts));
    chain = run.catch(() => false);
    return run.catch(() => false);
  };
}

const refresh = serializeRefresh(doRefresh);

// The all-cards refresh chain (Dec 30, 2026, the owner's order:
// the Staff Hub's Refresh button refreshes every staff card, not
// just the hub). Runs a list of panels' own refresh doors one at
// a time, in the order given, and reports the outcome per card.
// A step is { names, run }: names is every card the step's door
// refreshes (most doors refresh one card; the reminder sweep
// refreshes two, Reminders and Gone Quiet, in the one pass), and
// run is the door itself, resolving true when its cards stand
// refreshed (a door whose own keeping check decides nothing
// changed resolves true: the card counts as checked). A step
// may also carry falseMeansCurrent: the step's door documents
// false as its already-current answer (the panel stands word
// for word as the door would post it, so nothing was edited),
// and that false counts the cards checked, never failed. Only
// one standing door answers that way (the WOM Sync panel, whose
// writer calls the answer "silent"); every other door resolves
// true on no change and keeps false for failure alone, and a
// step that throws names its cards failed either way. The
// chain carries on to the next step regardless; onFailure hears
// about each failed step once, with the error when there is one,
// and a failure inside onFailure never reaches the chain.
// Returns { total, done, failed } with card names in chain order.
async function runRefreshChain(steps, { onFailure = null } = {}) {
  const done = [];
  const failed = [];
  let total = 0;
  for (const step of steps || []) {
    const names = Array.isArray(step.names) && step.names.length
      ? step.names
      : [step.name].filter(Boolean);
    total += names.length;
    let ok = false;
    let err = null;
    try { ok = !!(await step.run()); } catch (e) { err = e; }
    if (ok || (!err && step.falseMeansCurrent)) { done.push(...names); continue; }
    failed.push(...names);
    if (typeof onFailure === 'function') {
      try { await onFailure({ step, names, error: err }); } catch { /* the chain carries on */ }
    }
  }
  return { total, done, failed };
}

// ---- Button --------------------------------------------------------------
// The staff-gated Refresh button both panels carry: a non-staff tap
// is refused ephemerally, a staff tap defers privately and answers
// with the panel's own words. One home here; each panel builds its
// handler from its own refresh and its own TEXT (the Staff Hub's
// handler is built from this same door).
function refreshButtonHandler(refreshFn, text) {
  return async function handleRefreshButton(interaction) {
    if (!isStaff(interaction)) {
      await interaction.reply({ content: text.staffOnly, ephemeral: true });
      return;
    }
    await interaction.deferReply({ ephemeral: true });
    const ok = await refreshFn(interaction.client);
    await interaction.editReply(ok ? text.refreshed : text.refreshFailed);
  };
}

const handleNeedsAttentionButton = refreshButtonHandler(refresh, TEXT);

module.exports = {
  PANEL_KEY,
  REFRESH_MS,
  QUEUES,
  TEXT,
  FILES,
  idTime,
  fmtWaited,
  readStore,
  readStores,
  computeCounts,
  loadReminderRows,
  render,
  renderCard,
  plainLineFor,
  cardRowFor,
  CARD_TRIAL,
  PANEL_LIVE,
  homeChannelId,
  refresh,
  handleNeedsAttentionButton,
  nameLookup,
  etStamp,
  serializeRefresh,
  runRefreshChain,
  refreshButtonHandler,
};
