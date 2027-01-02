// Staff Hub card (Dec 19, 2026: "Build it", on the one-card
// merge idea). ONE staff card in Bot-Commands-Staff carrying the six
// Needs Attention queues as a summary only: how many are waiting in
// each queue and which one has waited longest. The detail lives in
// the queue threads, never on this card (Dec 20, 2026: "This
// should be just needs attention.").
//
// The v4 treatment (from the Dec 19, 2026 mock the owner approved):
// a verdict line at the top ("3 things need a person today" - the
// line came off the card at the owner's word on Dec 27, 2026: the
// rows carry the counts, so the card opens into its list), a
// START HERE banner naming the single longest wait, wait chips
// coloured by urgency (blue today, amber days, red two weeks or
// more) with a plain legend, counts neutral, empty queues shrunk to
// one calm line, oldest first in every queue, mascot off, names
// shown once, no raw IDs.
//
// A WINDOW ONLY, like Needs Attention: this module reads the stores
// and row builders the owning modules already keep and writes none
// of them. Its only write is its own panel record (panel-store key
// 'staff-hub'). It sends no pings: every payload carries
// allowedMentions { parse: [] }. The hub is a DASHBOARD ONLY
// (Dec 19, 2026: "Maybe it's a dashboard and then you go
// into the different threads to control them"): the card shows,
// it does not control. Under it sit only the jump links into the
// queue threads, where the working controls already live, plus
// Refresh and one link to the Staff Bot Commands thread under
// this channel, where staff run bot commands. Marking, clearing
// and closing happen inside the Reminders and WOM Sync threads,
// as they did before the hub.
//
// The new card style (Dec 24, 2026: "Try the menu on the hub
// first", then "Don't hold me back, we should be improving"): the
// post stands as a Components V2 message. The same card picture
// sits in a red container; under it, all six queue links stand out
// front. The More queues menu the first conversion tried was
// removed the same day at the owner's ruling ("Can you just show
// more?"): the everyday queues (Applications, CC Checklist,
// Reminders, Gone Quiet) lead the first row in the order staff
// already know, and the less-used queues sit together on the
// second row with Refresh beside them, so Refresh needs no row
// of its own. Refresh is unchanged. (The list has since grown:
// Mod and Notes and Staff Controls joined it, so the two rows
// split five and four, and Bounty Controls joined the doors row
// on Dec 28, 2026, making the hub eleven buttons. RSN Lookup
// stood on the list for one
// evening before the owner's correction took it back off the
// hub; its panel still stands in its own thread. See
// QUEUE_ORDER below.) A pre-style post cannot take
// the new style by edit (Discord sets the style at creation), so
// the first refresh after the conversion deletes the old post and
// the panel record lands on the new one, pinned as before.
//
// Images only (Dec 26, 2026, the owner's standing rule: "Don't
// let that text card thing come back again, it should only be
// images"): the drawn picture is the only form this post stands
// in. When the card service is down, a standing picture post is
// never edited into the text version - the refresh keeps the
// picture, logs the failure, raises it in Bot Health (throttled),
// and retries the picture on the next pass. The same-words text
// fallback remains only for a first post, when no picture stands
// yet; and a standing post ever found in the text shape is
// restored to the picture by the next refresh, even one whose
// counts have not moved (the keeping check in doRefresh).
//
// Above the hub post stands a header post of its own (Dec 26,
// 2026, the header set's second wave): the desert temple art
// ships as assets/staff-hub/Staff-Hub-Header-v1.png, the shared
// door in src/staff/panel-header.js keeps it pinned above the
// hub post, and the tracked id rides the panel record as
// headerPostId. The header step runs at the head of every
// refresh, before the panel pass, in the settled panels' order.
//
// The wiring is shared, not copied (Dec 27, 2026 fold): the name
// lookup, the one-at-a-time refresh chain, the all-cards refresh
// chain and the refreshed stamp live in needs-attention.js, the
// module this card was built on, and the hub builds its own from
// those doors; the panel record is read through panel-store's
// recordFor door, the same read the Needs Attention panel makes.
// The Refresh button handler is the hub's own (Dec 30, 2026:
// the button refreshes every staff card, so its answer line is
// the chain's count, not the shared handler's one line; the
// staff gate's shape is the shared one). What stands in this
// file is the hub's own shape: the model, the rows, the header
// step and the keeping rules.
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const path = require('path');
const config = require('../config');
const store = require('../store');
const { postOrEdit, recordFor } = require('../panel-store');
const layouts = require('../layouts');
const { pinMessage } = require('../pin-door');
const { DAY_MS, isStaff, messageHasPicture, deleteThreadNotification } = require('../utils');
const { fetchCard } = require('../cards/showoff');
const { alertHealth } = require('../bot-health');
const na = require('./needs-attention');
const modnotesDashboard = require('./modnotes-dashboard');
const staffControls = require('./staff-controls');
const bountyControls = require('./bounty-controls');
const panelHeader = require('./panel-header');

const TAG = '[staff-hub]';
const PANEL_KEY = 'staff-hub';
// The surface name in the layout store (src/layouts) and Menu Forge.
const SURFACE = 'Staff Hub';
// The hub's header post (Dec 26, 2026, the owner's order: "Build
// a header for the staff hub", ruled "Do the top one then" and
// shipped with the header set's go): the desert temple at night,
// in the settled house frame. The art ships as a repo asset and
// the shared header door (panel-header.js) keeps the post pinned
// above the hub post, the same shape as the four panels before
// it. The tracked header id rides this panel's own record in
// panel-messages.json as headerPostId, beside messageId.
const HEADER_ART_FILE = path.join(__dirname, '..', '..', 'assets', 'staff-hub', 'Staff-Hub-Header-v1.png');
const HEADER_ART_NAME = 'Staff-Hub-Header-v1.png';
const PANEL_FILE = path.join(__dirname, '..', '..', 'data', 'panel-messages.json');
const REFRESH_MS = 30 * 60 * 1000;
// The time-driven check (Dec 25, 2026, fix-everything batch): a
// short timer compares the reminder rows' stage and mark snapshot
// against the last one seen and pokes the same guarded refresh
// only when a boundary has been crossed, so time-driven movement
// reaches the hub within a minute instead of riding the
// 30-minute backstop alone. The backstop job stays.
const TIME_CHECK_MS = 60 * 1000;
const ZAMORAK_RED = 0xA31621;

const TEXT = {
  title: 'Staff Hub',
  footer: 'Refreshes every 30 minutes, or tap Refresh.',
  refresh: 'Refresh',
  botCommands: 'Bot Commands',
  modnotes: 'Mod And Notes',
  modnotesReady: 'Member Notes',
  controls: 'Staff Controls',
  controlsReady: 'Staff Commands',
  bounty: 'Bounty Controls',
  bountyReady: 'Post And Run Bounties',
  staffOnly: 'That button is for staff only.',
  refreshedAll: (total) => `Refreshed all ${total} staff cards.`,
  refreshedSome: (doneCount, total, failedNames) => `Refreshed ${doneCount} of ${total} staff cards. ${joinNames(failedNames)} failed, ${failedNames.length === 1 ? 'it is' : 'they are'} logged.`,
  refreshFailed: 'Could not refresh the cards right now. Try again in a bit.',
};

// One name, two names, a list: "Reminders", "Reminders and Gone
// Quiet", "Reminders, Gone Quiet and WOM Sync".
function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// Urgency tone for a wait: blue under a day, amber under two weeks,
// red at two weeks or more (the v4 legend).
function toneForAge(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs < 0) return 'none';
  if (ageMs < DAY_MS) return 'today';
  if (ageMs < 14 * DAY_MS) return 'days';
  return 'overdue';
}

// ---- Model ---------------------------------------------------------------
// Everything the card shows, computed once per refresh from the
// Needs Attention queue rows. Pure, so tests can drive it with
// fixtures. Summary only: one entry per queue with its count and
// oldest wait; the per-person detail stays in the queue threads.
function buildModel({ queueRows, now }) {
  const candidates = []; // { age, text, chip } for the START HERE banner
  let total = 0;
  let anyWaiting = false;

  // The card's rows stand in the one surface order (QUEUE_ORDER
  // below), the same list the buttons are built from, so a row
  // and its button can never drift apart or stand in different
  // orders (Dec 26, 2026).
  const orderedRows = [...(queueRows || [])].sort(
    (a, b) => QUEUE_ORDER.indexOf(a.key) - QUEUE_ORDER.indexOf(b.key),
  );
  const queueEntries = [];
  const plainEntries = [];
  for (const row of orderedRows) {
    if (!row.available) {
      queueEntries.push({ name: row.name, countText: 'Count Unavailable' });
      continue;
    }
    if (row.plainText) {
      // No count at all (the plain rows: Mod and Notes, Staff
      // Controls): the surface holds no queue. One calm line in
      // the panel's own words; it never feeds the verdict total
      // or START HERE.
      // plain marks it a door, not a queue: the card draws it
      // without the all-clear tick (hub cards pass, Dec 27, 2026).
      // The doors stand in their own Panels section, boxed with
      // dividers like the staff panels draw their rows (Jan 2,
      // 2027, owner order), apart from the queues above them.
      plainEntries.push({ name: row.name, countText: row.plainText, calm: true, plain: true });
      continue;
    }
    if (row.standing) {
      // A standing count, not a waiting queue: the row carries
      // its count as a calm fact. It never feeds the verdict
      // total or START HERE - nothing is waiting on it. (No live
      // row takes this shape since the Mod and Notes row went
      // plain, Dec 26, 2026; the shape stays for any surface
      // that is a count by nature.)
      queueEntries.push({
        name: row.name,
        countText: `${row.count} Note${row.count === 1 ? '' : 's'} On File`,
        calm: !row.count,
      });
      continue;
    }
    total += row.count || 0;
    if (!row.count) {
      queueEntries.push({ name: row.name, countText: 'Nothing Waiting', calm: true });
      continue;
    }
    anyWaiting = true;
    const entry = {
      name: row.name,
      countText: row.count === 1 ? '1 Waiting' : `${row.count} Waiting`,
      facts: row.oldestLabel ? `Oldest: ${row.oldestLabel}` : null,
      chip: row.waited ? { text: `Waiting ${row.waited}`, tone: toneForAge(now - row.oldestAt) } : null,
    };
    queueEntries.push(entry);
    if (Number.isFinite(row.oldestAt) && row.waited) {
      const label = row.oldestLabel;
      let text;
      if (label && row.key === 'applications') text = `${label} has an application waiting. Longest wait on the card.`;
      else if (label && row.key === 'checklist') text = `${label} is waiting on the CC Rank Checklist. Longest wait on the card.`;
      else if (label && row.key === 'gonequiet') text = `${label} has gone quiet. Longest wait on the card.`;
      else if (row.key === 'modmail') text = label
        ? `${label} has waited in Modmail. Longest wait on the card.`
        : `A Modmail conversation has waited ${row.waited}. Longest wait on the card.`;
      else if (label) text = `${label}. Longest wait on the card.`;
      else text = `${row.name} has waited ${row.waited}. Longest wait on the card.`;
      candidates.push({ age: now - row.oldestAt, text, chip: row.waited, entry });
    }
  }

  candidates.sort((a, b) => b.age - a.age);
  const startHere = anyWaiting && candidates.length
    ? { text: candidates[0].text, chip: candidates[0].chip }
    : null;
  // Each fact once on the card (hub cards pass, Dec 27, 2026): the
  // START HERE box repeated the person and the wait its queue's row
  // already carries. The row itself now takes the START HERE mark
  // (lead), and the card draws no separate box when a row is
  // marked. startHere stays on the model for the text fallback,
  // which has no rows to mark.
  if (startHere) candidates[0].entry.lead = true;
  return {
    // The waiting total rides the model for its readers, but no
    // verdict line is drawn or posted from it (Dec 27, 2026, the
    // owner's word: the "things need a person today" line came off
    // the card; the rows carry the counts). A queue that could not
    // be read says so on its own row ("Count unavailable"), never
    // under an all-clear.
    total,
    startHere,
    sections: [
      { title: 'Needs Attention', groups: [{ label: null, entries: queueEntries }] },
      ...(plainEntries.length
        ? [{ title: 'Panels', joined: true, groups: [{ label: null, entries: plainEntries }] }]
        : []),
    ],
    queueRows: orderedRows,
  };
}

// ---- Buttons ---------------------------------------------------------------
// Under the card: every surface's jump link out front, plus
// Refresh (Dec 24, 2026 ruling: the More queues menu goes away,
// "Can you just show more?"). QUEUE_ORDER is the ONE ordered
// list of the hub's surfaces: the card's rows (buildModel) and
// the buttons below both build from it, in this order, so a
// surface cannot stand on the buttons without its row on the
// card and the two can never fall out of order (Dec 26, 2026:
// "The buttons and the card should be in order and sync", and
// the Mod and Notes row the card was missing joins the list).
// The layout: the queues stand three to a row, and the doors
// close the set on a last row with Refresh at its end as the
// one control. Every link lands where its button lands
// today, except Modmail: its link lands on the Modmail channel
// itself (Dec 26, 2026, see modmailChannelUrl below). Staff
// Controls closes the list after Mod and Notes (Dec 26, 2026,
// the owner's order: "Put staff controls as a button on staff
// hub"). RSN Lookup stood between them for one evening before
// the owner's correction the same night ("take it off the
// hub"); its panel still stands in its own thread, only the
// hub entry is gone. Eight surfaces plus the Bot Commands link
// plus Refresh make ten buttons: the six queues split three
// and three, and the doors row carries the last four.
//
// The hub cards pass (Dec 27, 2026, the owner's amendment: the
// buttons are in scope) lays the set out three to a row, so the
// rows mirror the card: the six queues fill the first two rows in
// card order, and the last row carries the two doors (Mod and
// Notes, Staff Controls) with Refresh at its end. Three to a row
// also gives every label room on a phone. Each link reads exactly
// as its row on the card ("CC Rank Checklist", not "CC
// Checklist"). The doors and the destinations are unchanged.
// The Bot Commands thread link (Dec 27, 2026, the owner's order,
// corrected the same morning: "No I want a thread") is not a
// surface and carries no card row: it stands on the last row with
// the doors, just before Refresh.
const QUEUE_ORDER = ['applications', 'checklist', 'reminders', 'gonequiet', 'wom', 'modmail', 'modnotes', 'controls', 'bountycontrols'];
const BUTTONS_PER_ROW = 3;

// The Modmail exception (Dec 26, 2026, owner order): the hub's
// Modmail link lands on the Modmail channel itself, where the
// panel stands. The queue destination the row still carries
// (the oldest waiting conversation's thread) moved to the
// panel's own Open modmails button, so the queue stays one tap
// past the channel and the hub's count beside the link is
// unchanged. Every other row keeps the destination its queue
// math gives it.
function modmailChannelUrl(guildId) {
  const channelId = config.modmail && config.modmail.parentChannelId;
  return channelId
    ? `https://discord.com/channels/${guildId}/${channelId}`
    : `https://discord.com/channels/${guildId}`;
}

// The Bot Commands thread link (Dec 27, 2026, the owner's
// order, corrected the same morning: first "a link to a channel
// to use bot commands. For like staff", then "No I want a
// thread"): one tap from the hub to a dedicated thread under
// this channel, "Staff Bot Commands", where staff run bot
// commands. The button reads its target from the thread's
// stored record, the RSN Lookup button's shape (its state
// record in data/staff-bot-commands.json); the ensure door
// below keeps that record standing. Until a record stands, the
// button falls back to the hub channel itself.
const BOT_COMMANDS_THREAD_NAME = 'Staff Bot Commands';
const BOT_COMMANDS_STATE_FILE = path.join(__dirname, '..', '..', 'data', 'staff-bot-commands.json');

function loadBotCommandsState() {
  return store.loadJsonSafe(BOT_COMMANDS_STATE_FILE, () => ({ threadId: null }), (v) => isObj(v));
}

function saveBotCommandsState(state) {
  store.atomicWrite(BOT_COMMANDS_STATE_FILE, { threadId: state.threadId || null });
}

function botCommandsThreadUrl(guildId) {
  const state = loadBotCommandsState();
  if (state.threadId) return `https://discord.com/channels/${guildId}/${state.threadId}`;
  const homeId = na.homeChannelId();
  return homeId
    ? `https://discord.com/channels/${guildId}/${homeId}`
    : `https://discord.com/channels/${guildId}`;
}

function botCommandsButton(guildId) {
  return new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel(TEXT.botCommands)
    .setURL(botCommandsThreadUrl(guildId));
}

// The Bot Commands thread's ensure door, in the hub's own
// refresh path (the boot step and the 30-minute job both enter
// through doRefresh, so the thread stands before the first
// render that carries its link): the recorded thread when it
// stands, else a thread of the name under the hub channel
// (active, then archived), else a new public thread there. A
// transient fetch proves nothing and creates nothing (the
// rsn-lookup discipline): the stored id is kept and the button
// keeps pointing at it. The thread is created by the bot with
// no starter post; its thread-start system post is handled by
// the standing watcher, and the create path also runs the
// shared deleteThreadNotification door like the other panels.
// Returns the thread, or null when no home could be proven.
async function ensureBotCommandsThread(client, channel) {
  try {
    if (!channel || !channel.threads) return null;
    const state = loadBotCommandsState();
    if (state.threadId) {
      let fetchErr = null;
      let existing = null;
      try { existing = await client.channels.fetch(state.threadId); } catch (err) { fetchErr = err; }
      if (!existing && fetchErr && fetchErr.code !== 10003 && fetchErr.code !== 10008) {
        console.error(`${TAG} bot commands thread fetch failed (transient), stored id kept:`, fetchErr.message);
        return null;
      }
      if (existing) {
        if (existing.archived) await existing.setArchived(false).catch(() => {});
        return existing;
      }
      // Proven gone: fall through to the search / create below.
    }
    let found = null;
    try {
      const active = await channel.threads.fetchActive();
      found = [...active.threads.values()].find((t) => t.name === BOT_COMMANDS_THREAD_NAME) || null;
    } catch { /* fall through to archived */ }
    if (!found) {
      try {
        const archived = await channel.threads.fetchArchived({ limit: 100 });
        found = [...archived.threads.values()].find((t) => t.name === BOT_COMMANDS_THREAD_NAME) || null;
      } catch { /* fall through to create */ }
    }
    if (!found) {
      found = await channel.threads.create({
        name: BOT_COMMANDS_THREAD_NAME,
        autoArchiveDuration: 10080,
        type: ChannelType.PublicThread,
        reason: 'Staff Bot Commands thread',
      });
      await deleteThreadNotification(channel, found).catch(() => {});
    }
    if (found.archived) await found.setArchived(false).catch(() => {});
    if (!state.threadId || state.threadId !== found.id) {
      saveBotCommandsState({ threadId: found.id });
    }
    return found;
  } catch (err) {
    console.error(`${TAG} bot commands thread ensure failed:`, err.message);
    return null;
  }
}

function linkButtonFor(row, guildId) {
  const url = row.key === 'modmail'
    ? modmailChannelUrl(guildId)
    : (row.url || `https://discord.com/channels/${guildId}`);
  return new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel(row.name || row.button)
    .setURL(url);
}

// The Mod and Notes link (Dec 26, 2026, owner order): a jump to
// the dashboard post in Mod-And-Notes, the same special-case
// shape as the Modmail channel jump above. The destination is
// read from the dashboard module at render time: the dashboard
// post itself once its id is stored (the dashboard's boot step
// runs before the hub's), the channel until then. The surface
// also carries a plain row on the card (see modnotesQueueRow
// below); only its button destination is special.
function modnotesButton(guildId) {
  return new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel(TEXT.modnotes)
    .setURL(modnotesDashboard.dashboardPostUrl(guildId));
}

// The rows that stand on the post: the six queues three to a
// row in card order, then a last row carrying the doors (Mod
// and Notes, Staff Controls, and Bounty Controls since Dec 28,
// 2026), the Bot Commands link, and Refresh at its end. Every
// surface button comes from the same QUEUE_ORDER list the
// card's rows build from; the Mod and Notes button is the
// dashboard-door special case (its destination is the dashboard
// post, read at render time). The Bot Commands link is the one
// button that is not a surface; Refresh stays last.
function buttonRowsFor(model, guildId) {
  const rows = model.queueRows || [];
  const buttonFor = (key) => (key === 'modnotes'
    ? modnotesButton(guildId)
    : linkButtonFor(rows.find((row) => row.key === key), guildId));
  const present = QUEUE_ORDER.filter((key) => key === 'modnotes' || rows.some((row) => row.key === key));
  const refreshBtn = new ButtonBuilder()
    .setCustomId('hub:refresh').setLabel(TEXT.refresh).setStyle(ButtonStyle.Secondary);
  const queueButtons = present.slice(0, 6).map(buttonFor);
  const doorRow = [...present.slice(6).map(buttonFor), botCommandsButton(guildId), refreshBtn];
  const out = [];
  for (let i = 0; i < queueButtons.length; i += BUTTONS_PER_ROW) {
    out.push(new ActionRowBuilder().addComponents(...queueButtons.slice(i, i + BUTTONS_PER_ROW)));
  }
  out.push(new ActionRowBuilder().addComponents(...doorRow));
  return out;
}

// The container both payloads share: the red frame, the lead
// parts (the card picture, or the fallback words), a rule, then
// the button rows.
function containerFor(model, guildId, lead) {
  const container = new ContainerBuilder().setAccentColor(ZAMORAK_RED);
  for (const part of lead) {
    if (part instanceof MediaGalleryBuilder) container.addMediaGalleryComponents(part);
    else if (part instanceof TextDisplayBuilder) container.addTextDisplayComponents(part);
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(...buttonRowsFor(model, guildId));
  return container;
}

// ---- Payloads --------------------------------------------------------------

function cardPayload(model, now) {
  const stamp = na.etStamp(now);
  return {
    title: TEXT.title,
    startHere: model.startHere,
    sections: model.sections,
    footer: TEXT.footer,
    refreshedText: `Last refreshed ${stamp} ET`,
  };
}

async function renderCard(model, { now, guildId, fetchCard: get }) {
  const fn = typeof get === 'function' ? get : fetchCard;
  const png = await fn('/staff-hub', cardPayload(model, now));
  if (!png || !png.length) throw new Error('card service returned no image');
  const gallery = new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL('attachment://staff-hub.png').setDescription(TEXT.title),
  );
  return {
    flags: MessageFlags.IsComponentsV2,
    files: [new AttachmentBuilder(png, { name: 'staff-hub.png' })],
    components: [containerFor(model, guildId, [gallery])],
    allowedMentions: { parse: [] },
  };
}

// Fallback when the card service is down and no hub post stands
// yet: the same words as container text (the banner and the queue
// lines), so a first post still lands in the new
// style. A standing picture post is never replaced by this text
// version (the owner's ruling, Dec 26, 2026: images only) - see
// the render catch in doRefresh.
function renderFallback(model, { now, guildId }) {
  const head = [`## ${TEXT.title}`];
  if (model.startHere) head.push(`**Start Here:** ${model.startHere.text} (${model.startHere.chip})`);
  const lines = [...head, ''];
  for (const row of model.queueRows || []) {
    const { name, status } = na.plainLineFor(row);
    lines.push(`**${name}:** ${status}`);
  }
  lines.push('', `Last refreshed <t:${Math.floor(now / 1000)}:R>`, TEXT.footer);
  const text = new TextDisplayBuilder().setContent(lines.join('\n'));
  return {
    flags: MessageFlags.IsComponentsV2,
    files: [],
    components: [containerFor(model, guildId, [text])],
    allowedMentions: { parse: [] },
  };
}

// ---- Refresh ---------------------------------------------------------------

// The panel record is read through panel-store's recordFor door,
// the same read the Needs Attention panel makes of its own record
// (the hub hand-read the file here before the Dec 27, 2026 fold).
function recordedMessageId(channelId) {
  const rec = recordFor(PANEL_KEY);
  return rec && rec.channelId === channelId ? rec.messageId || null : null;
}

// The header's tracked id, from the same panel record: the other
// panels carry headerPostId in their own state beside their
// panel's message id, and the hub's state is this record, so the
// id rides here. The write preserves the rest of the record (the
// panel-store's own writes land beside it, never through here),
// and a fresh panel post through postOrEdit rewrites the record
// without the header id, so doRefresh re-asserts it after the
// panel lands.
function recordedHeaderPostId(channelId) {
  const rec = recordFor(PANEL_KEY);
  return rec && rec.channelId === channelId ? rec.headerPostId || null : null;
}

// The one write this file still makes to the record file itself:
// panel-store's write doors replace a whole record, and this one
// must preserve the fields standing beside the header id (the
// panel-store's own writes land beside it, never through here).
// Its checks read through recordFor like every other read here;
// the file is loaded only when the write actually happens.
function writeHeaderPostId(channelId, headerPostId) {
  if (!headerPostId) return;
  const rec = recordFor(PANEL_KEY);
  if (rec && rec.channelId !== channelId) return; // another channel's record: never write into it
  if (rec && rec.headerPostId === headerPostId) return;
  const all = store.loadJsonSafe(PANEL_FILE, () => ({}), (v) => isObj(v));
  all[PANEL_KEY] = { ...(rec || {}), channelId, headerPostId };
  store.atomicWrite(PANEL_FILE, all);
}

// The header step of a refresh, through the shared door: the
// header is adopted untouched when it stands, posted from the
// shipped art when it is missing, pinned either way (the door
// deletes the pin notice in the same pass). Returns null when a
// transient fetch proved nothing — the caller then leaves the
// panel alone this pass, the settled panels' rule, so a rough
// pass never stacks a duplicate of either post. Otherwise
// { headerId, repostOwed }: a re-post of the panel under the
// header is owed when the header had to be posted this pass, or
// when the standing header is newer than the panel post (the
// header standing below it).
async function ensureHubHeader(client, channel) {
  const panelPostId = recordedMessageId(channel.id);
  let headerId = recordedHeaderPostId(channel.id);
  const header = await panelHeader.ensurePanelHeader({
    channel,
    botId: client && client.user && client.user.id,
    tag: 'staff-hub',
    artFile: HEADER_ART_FILE,
    artName: HEADER_ART_NAME,
    headerPostId: headerId,
    panelPostId,
    recordHeaderPostId: (id) => { headerId = id; writeHeaderPostId(channel.id, id); },
  });
  if (header.unknown) return null;
  let repostOwed = !!header.posted;
  if (!repostOwed && header.msg && panelPostId) {
    const standing = await channel.messages.fetch(panelPostId).catch(() => null);
    if (standing) repostOwed = panelHeader.headerBelowPanel(header.msg, standing);
  }
  return { headerId, repostOwed };
}

// Change-driven refresh (Dec 24, 2026): the stores whose writes
// can move a hub number or label. A write to any of them, through
// the store's one write door, pokes the debounced refresh below -
// the same pattern the Reminders panel's membership listener uses,
// widened to every feeding store through store's store-change
// door. Gone Quiet stages and quiet marks also move with time;
// no write fires then, so the 30-minute job stays as the backstop,
// the same shape as the panel's hourly sweep.
const HUB_FEED_STORES = new Set([
  'applications', 'application-stats', 'membership',
  'cc-checklist', 'wom-sync-alerts', 'modmail', 'conversations',
  'reminder-panel', 'join-dates', 'rsn-links', 'activity',
  // The dashboard's own record: a reposted Mod-And-Notes
  // dashboard moves the hub's Mod and Notes link, nothing else.
  'modnotes-dashboard',
  // The Staff Controls panel's own record: a reposted panel
  // moves the hub's Staff Controls link, nothing else.
  'staff-controls-panel',
  // The Bounty Controls panel's own record: a reposted panel
  // moves the hub's Bounty Controls link, nothing else.
  'bounty-controls-panel',
]);

// The last queue rows this process rendered. A change-driven
// refresh (the poke below, which passes guarded) whose computed
// rows match them makes no Discord edit: a burst of writes that
// moves nothing (a link merge, an activity tick) never churns the
// post. Every other refresh - the Refresh button, the 30-minute
// job, the boot step - renders as it always did, so the card's
// refreshed stamp keeps its cadence.
let lastRenderedSig = null;

// The Mod and Notes row (Dec 26, 2026): a plain row, no count.
// It first stood as a standing count (the notes-on-file total,
// read through the dashboard's doors), but a number on the hub
// read like unchecked work, and the owner ruled it plain the
// same night: "Drop the number, plain row like RSN Lookup". The
// row now carries only its plain line; the dashboard in
// Mod-And-Notes keeps its own figures untouched. The row reads
// nothing but its jump destination, read through the dashboard
// module's door at render time.
function modnotesQueueRow(guildId) {
  return {
    key: 'modnotes', name: TEXT.modnotes, button: TEXT.modnotes, available: true,
    count: null, oldestAt: null, oldestLabel: null, waited: null,
    plainText: TEXT.modnotesReady, url: modnotesDashboard.dashboardPostUrl(guildId),
  };
}

// The Staff Controls row (Dec 26, 2026): the same plain shape
// as the Mod and Notes row - the panel leads with words and no
// count ("Staff Commands", the owner's description, Dec 27,
// 2026), so the row carries no count, only that lead as its
// plain line. Its jump
// destination is read through the panel module's own door at
// render time.
function controlsQueueRow(guildId) {
  return {
    key: 'controls', name: TEXT.controls, button: TEXT.controls, available: true,
    count: null, oldestAt: null, oldestLabel: null, waited: null,
    plainText: TEXT.controlsReady, url: staffControls.panelPostUrl(guildId),
  };
}

// The Bounty Controls row (Dec 28, 2026): the same plain shape
// as the Staff Controls row - no count, the owner's hub line
// ("Post And Run Bounties") as its plain text, and its jump
// destination read through the panel module's own door at
// render time.
function bountyQueueRow(guildId) {
  return {
    key: 'bountycontrols', name: TEXT.bounty, button: TEXT.bounty, available: true,
    count: null, oldestAt: null, oldestLabel: null, waited: null,
    plainText: TEXT.bountyReady, url: bountyControls.panelPostUrl(guildId),
  };
}

// The one read behind the post:
// every queue's count, oldest wait and jump link, computed the
// Needs Attention way from the live stores, plus the Mod and
// Notes and Staff Controls plain rows.
async function computeQueueRows(client, { files = na.FILES, now = Date.now(), loadRows = null } = {}) {
  const guild = client && client.guilds && client.guilds.cache.get(config.guildId);
  if (!guild) return null;
  const stores = na.readStores(files);
  stores.reminderRows = await na.loadReminderRows(client, loadRows);
  const rows = na.computeCounts(stores, { guildId: guild.id, now, nameFor: na.nameLookup(client, guild) });
  rows.push(modnotesQueueRow(guild.id));
  rows.push(controlsQueueRow(guild.id));
  rows.push(bountyQueueRow(guild.id));
  return rows;
}

async function doRefresh(client, { files = na.FILES, now = Date.now(), loadRows = null, fetchCard: get = null, guarded = false } = {}) {
  try {
    const guild = client && client.guilds && client.guilds.cache.get(config.guildId);
    if (!guild) return false;
    const channelId = na.homeChannelId();
    if (!channelId) {
      console.error(`${TAG} no panel home (config.staffControls.parentChannelId missing, or it is Staff-Chat)`);
      return false;
    }
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || typeof channel.send !== 'function' || channel.id !== channelId) return false;
    // The header step runs before the panel pass (the settled
    // panels' order): the header post is adopted when it stands,
    // posted from the shipped art when it is missing, pinned
    // either way. A transient header fetch ends the pass with
    // nothing posted, so a rough pass never stacks a duplicate
    // of either post.
    const header = await ensureHubHeader(client, channel);
    if (!header) return false;
    // The Bot Commands thread step (Dec 27, 2026): the hub's
    // Bot Commands link reads its thread from the record this
    // door keeps, so the thread is ensured before the render
    // that carries the link. Best effort: a rough pass never
    // fails the refresh over it - the button falls back to this
    // channel until a record stands.
    await ensureBotCommandsThread(client, channel).catch(() => null);
    const queueRows = await computeQueueRows(client, { files, now, loadRows });
    if (!queueRows) return false;
    // The Mod and Notes link's destination rides in the
    // signature too: a reposted dashboard changes no queue row,
    // but the hub must still re-render to follow it.
    // The stored layout's version rides in the signature as well, so
    // an owner's edit (or its removal) re-renders the hub even when
    // no count has moved.
    const sig = JSON.stringify({ rows: queueRows, modnotes: modnotesDashboard.dashboardPostUrl(guild.id), ...layouts.sigField(SURFACE) });
    if (guarded && !header.repostOwed && lastRenderedSig !== null && sig === lastRenderedSig) {
      // Counts unchanged: normally no edit. One exception, the
      // keeping half of the images-only ruling (Dec 26, 2026): a
      // standing post in the text shape (an old fallback render)
      // is restored to the picture form by this same refresh,
      // even though nothing it counts has moved.
      const standingId = recordedMessageId(channel.id);
      const standing = standingId ? await channel.messages.fetch(standingId).catch(() => null) : null;
      if (!standing || messageHasPicture(standing)) return true;
    }
    const model = buildModel({ queueRows, now });

    let payload;
    try {
      payload = await renderCard(model, { now, guildId: guild.id, fetchCard: get });
    } catch (err) {
      // Images only (the owner's ruling, Dec 26, 2026): a failed
      // card render never replaces a standing picture post with
      // the text version. The standing post keeps its picture,
      // the failure is logged and raised in Bot Health
      // (alertHealth throttles it), and lastRenderedSig stays
      // unset so the next change-driven refresh retries the
      // picture instead of reading the kept post as current. The
      // text fallback remains only for a first post, when no
      // picture stands yet (no record, or the recorded post is
      // proven gone).
      const standingId = recordedMessageId(channel.id);
      const standing = standingId ? await channel.messages.fetch(standingId).catch(() => null) : null;
      if (standing) {
        console.error(`${TAG} card render failed, standing picture kept:`, err.message);
        await alertHealth(client, 'staff-hub-card-down',
          'Staff Hub: the card service did not answer, so the standing picture was kept and the text version was not posted. The next refresh retries the picture.').catch(() => {});
        return true;
      }
      console.error(`${TAG} card render failed, text shown instead:`, err.message);
      payload = renderFallback(model, { now, guildId: guild.id });
    }
    // The owner's stored layout, when there is one, posts in place of
    // the built-in frame; the drawn picture stays live (the store
    // repoints the layout's picture at this pass's drawing), and a
    // layout that fails the payload check leaves the built-in
    // payload to post.
    payload = layouts.applyPanelLayout(SURFACE, payload);
    const before = recordedMessageId(channel.id);
    // Conversion (Dec 24, 2026): a post from before the new card
    // style cannot take the style by edit, so the first refresh
    // that finds one deletes it and postOrEdit lands the record on
    // the new post below (pinned by the step after, as any new
    // post is). A message whose flags cannot be read is left to
    // the plain edit path. The header ordering rule rides the
    // same re-post (Dec 26, 2026): a header posted this pass, or
    // standing below the panel, puts the fresh panel under the
    // header the same way, so the pair stands in order.
    if (before) {
      const existing = await channel.messages.fetch(before).catch(() => null);
      const preStyle = existing && existing.flags && typeof existing.flags.has === 'function'
        && !existing.flags.has(MessageFlags.IsComponentsV2);
      if (existing && (preStyle || header.repostOwed)) {
        await existing.delete().catch((err) => console.error(`${TAG} old post delete failed:`, err.message));
      }
    }
    const msg = await postOrEdit(channel, PANEL_KEY, payload);
    if (!msg) return false;
    // postOrEdit rewrites the panel record on a fresh post,
    // without the header id: re-assert it, so the next pass
    // adopts the standing header instead of posting a second.
    if (header.headerId) writeHeaderPostId(channel.id, header.headerId);
    lastRenderedSig = sig;
    if (msg.id !== before) {
      await pinMessage(client, msg, { key: 'staff-hub', label: 'the Staff Hub panel' });
    }
    return true;
  } catch (err) {
    console.error(`${TAG} refresh failed:`, err.message);
    return false;
  }
}

// The refresh runs one at a time through the shared chain door
// in needs-attention (serializeRefresh): this panel's own chain,
// built from the same wiring the Needs Attention panel uses.
const refresh = na.serializeRefresh(doRefresh);

// ---- Refresh all -----------------------------------------------------------
// The Refresh button refreshes EVERY staff card (Dec 30, 2026,
// the owner's order: "When I click refresh it should refresh all
// the staff cards"). One tap runs each standing staff panel's own
// refresh door, one at a time in the settled panels' order (the
// hub first, then its surfaces in QUEUE_ORDER), through the
// shared all-cards chain in needs-attention. No render path is
// copied: every step is the door the panel already refreshes
// through (the same doors the layout store's watcher registers),
// so each panel keeps its own keeping rules and the layout store
// applies exactly as it does on any other refresh. Reminders and
// Gone Quiet share the reminder sweep, the one door both cards
// refresh through, so the sweep is one step naming both cards.
// RSN Lookup is not in the set: it is a lookup thread, not a
// standing card (its own refresh door is ensureLookupThread,
// registered with the layout watcher like the rest).
// A step that fails never stops the chain: the failure is logged
// to Bot-Health through alertHealth (no ping) and the tapper's
// answer names the card. The 30-minute job and the boot step are
// unchanged: they enter through refresh above and refresh the
// hub alone.
function refreshAllSteps(client, guild) {
  const recruit = require('../applications/recruit');
  const ccChecklist = require('../cc-checklist');
  const reminderPanel = require('../reminders/reminder-panel');
  const womSync = require('../wom-sync/wom-sync-alerts');
  const modmail = require('../conversations/modmail');
  return [
    { names: ['Staff Hub'], key: 'staff-hub', run: () => refresh(client) },
    { names: ['Applications'], key: 'applications', run: () => recruit.repostApplicationPanel(guild) },
    { names: ['CC Rank Checklist'], key: 'cc-checklist', run: () => ccChecklist.refreshChecklist(guild) },
    { names: ['Reminders', 'Gone Quiet'], key: 'reminders', run: () => reminderPanel.sweepReminders(client) },
    // The WOM Sync door's own contract (Dec 30, 2026): refreshPanel
    // resolves true only when the panel changed. Its writer calls
    // the no-change answer "silent" - the standing post already
    // matches word for word - and the module answers input gaps
    // the same silent way, so false from this door is "checked,
    // already current", never a failure; the panel's real failure
    // signal rides the daily sweep's own Bot-Health path, not
    // this door. falseMeansCurrent carries that contract into
    // the chain, so a normal Refresh tap counts the card done
    // instead of naming it failed and posting a Bot-Health note
    // about a panel that is not broken.
    { names: ['WOM Sync'], key: 'wom-sync', falseMeansCurrent: true, run: () => womSync.refreshPanel(client) },
    { names: ['Modmail'], key: 'modmail', run: () => modmail.refreshModmailPanel(client) },
    { names: ['Mod And Notes'], key: 'modnotes', run: () => modnotesDashboard.refreshDashboard(client) },
    { names: ['Staff Controls'], key: 'staff-controls', run: () => staffControls.refresh(guild) },
    { names: ['Bounty Controls'], key: 'bounty-controls', run: () => bountyControls.refresh(guild) },
  ];
}

async function runRefreshAll(client) {
  const guild = client && client.guilds && client.guilds.cache.get(config.guildId);
  if (!guild) return null;
  return na.runRefreshChain(refreshAllSteps(client, guild), {
    onFailure: async ({ step, names, error }) => {
      const label = joinNames(names);
      console.error(`${TAG} refresh all: ${label} failed:`, error ? error.message : 'the panel refresh came back false');
      await alertHealth(client, `hub-refresh:${step.key || 'unknown'}`,
        `Staff Hub Refresh: the ${label} card${names.length > 1 ? 's' : ''} did not refresh. The rest of the staff cards carried on.`).catch(() => {});
    },
  });
}

// The chain runs one at a time through the same shared door as
// the hub's own refresh, so two taps can never run two chains at
// once.
const refreshAll = na.serializeRefresh(runRefreshAll);

// The tapper's answer, in plain words: every card, or the count
// with the failed ones named.
function refreshAllLine({ total, done, failed }) {
  if (!failed.length) return TEXT.refreshedAll(total);
  return TEXT.refreshedSome(done.length, total, failed);
}

// The armed refresh, mirroring the Reminders panel's
// armPanelRefresh: index.js arms it once at startup with the
// live client; every write to a feeding store then pokes a
// 1.5s-debounced refresh, so a burst of writes lands as one
// re-render and a handled name leaves the hub's counts in the
// same short order the panel proved.
const REFRESH_DEBOUNCE_MS = 1500;
let armedClient = null;
let refreshTimer = null;
let pendingRefreshOpts = {};
function pokeHubRefresh(opts) {
  if (!armedClient) return;
  if (opts) pendingRefreshOpts = { ...pendingRefreshOpts, ...opts };
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    const o = pendingRefreshOpts;
    pendingRefreshOpts = {};
    refresh(armedClient, { guarded: true, ...o }).catch(() => {});
  }, REFRESH_DEBOUNCE_MS);
  if (typeof refreshTimer.unref === 'function') refreshTimer.unref();
}

// The stage and mark snapshot the time-driven check compares: one
// entry per waiting person, their current stage (Reminders rows)
// or mark and spell (Gone Quiet rows). Pure.
function stageMarkSnapshot(rows) {
  const snap = {};
  for (const r of (rows && rows.notApplied) || []) snap[`na:${r.userId}`] = Number(r.stage) || 0;
  for (const r of (rows && rows.guests) || []) snap[`guest:${r.userId}`] = Number(r.stage) || 0;
  for (const r of (rows && rows.goneQuiet) || []) snap[`gq:${r.userId}`] = `${r.spell || ''}:${Number(r.mark) || 0}`;
  return snap;
}

// Whether any stage or mark boundary has been crossed between two
// snapshots: a stage or mark that rose, a person newly standing
// past a boundary, or a Gone Quiet spell change at a live mark.
// Pure.
function timeMovementCrossed(prev, next) {
  if (!prev || !next) return false;
  for (const [key, value] of Object.entries(next)) {
    const before = prev[key];
    if (typeof value === 'number') {
      if (before === undefined ? value > 0 : value > before) return true;
    } else {
      const [spell, mark] = String(value).split(':');
      const n = Number(mark) || 0;
      if (before === undefined) { if (n > 0) return true; continue; }
      const [oldSpell, oldMark] = String(before).split(':');
      if (n > (Number(oldMark) || 0)) return true;
      if (spell !== oldSpell && n > 0) return true;
    }
  }
  return false;
}

let timeSnapshot = null;
let timeTimer = null;

// One time-driven check: recompute the rows, compare the snapshot,
// and poke the same guarded refresh only when a stage or mark
// boundary has passed. The first check seeds the snapshot and
// pokes nothing. Returns whether a boundary was crossed.
async function checkTimeMovement(client, { now = Date.now(), loadRows = null } = {}) {
  const rows = await na.loadReminderRows(client, loadRows);
  if (!rows) return false;
  const snap = stageMarkSnapshot(rows);
  const moved = timeMovementCrossed(timeSnapshot, snap);
  timeSnapshot = snap;
  if (moved) pokeHubRefresh({ loadRows, now });
  return moved;
}

function armHubRefresh(client, opts = {}) {
  if (!client || armedClient === client) return;
  armedClient = client;
  store.addStoreChangeListener((name) => {
    if (HUB_FEED_STORES.has(name)) pokeHubRefresh();
  });
  if (!timeTimer) {
    timeTimer = setInterval(() => {
      checkTimeMovement(client, opts).catch(() => {});
    }, TIME_CHECK_MS);
    if (typeof timeTimer.unref === 'function') timeTimer.unref();
  }
}

// The Refresh button: the staff gate in the shared handler's
// shape (a non-staff tap refused ephemerally, a staff tap
// deferred privately), but the tap runs the all-cards chain and
// answers with its count.
async function handleStaffHubButton(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const result = await refreshAll(interaction.client);
  await interaction.editReply(result ? refreshAllLine(result) : TEXT.refreshFailed);
}

module.exports = {
  PANEL_KEY,
  REFRESH_MS,
  TEXT,
  QUEUE_ORDER,
  modmailChannelUrl,
  BOT_COMMANDS_THREAD_NAME,
  BOT_COMMANDS_STATE_FILE,
  botCommandsThreadUrl,
  botCommandsButton,
  ensureBotCommandsThread,
  modnotesButton,
  controlsQueueRow,
  bountyQueueRow,
  toneForAge,
  buildModel,
  buttonRowsFor,
  containerFor,
  cardPayload,
  renderCard,
  renderFallback,
  messageHasPicture,
  refresh,
  refreshAll,
  refreshAllSteps,
  refreshAllLine,
  handleStaffHubButton,
  armHubRefresh,
  pokeHubRefresh,
  stageMarkSnapshot,
  timeMovementCrossed,
  checkTimeMovement,
  TIME_CHECK_MS,
  HUB_FEED_STORES,
};
