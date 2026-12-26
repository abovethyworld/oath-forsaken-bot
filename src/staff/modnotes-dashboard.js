// Mod-And-Notes dashboard (Dec 26, 2026, the owner's order "Now
// build the system"): one standing card pinned in Mod-And-Notes
// (config.channels.modLog), under the header photo, replacing the
// plain what-lands-here guide card that stood there. The card is a
// working surface, not a notice: the week's counts at the top, the
// people with the most notes standing, the five newest notes, and
// the two buttons staff act through — Leave a note and View notes.
//
// Everything on the card reads the ONE notes store through the
// notes module's own doors (the same loadJsonSafe + getNotes read
// the Member 360 card uses), and both buttons run the notes
// module's own flows: Leave a note picks the person with Discord's
// user picker and opens the shared note:add modal, whose submit
// saves through saveNoteNow — the note's copy post lands in
// Mod-And-Notes exactly like every other note, authored by the
// pressing staffer. View notes answers with the same notesPayload
// /note view renders. No second store, no second count: if this
// card and /note view ever disagreed, one of them would be lying,
// so both read the same record the same way.
//
// Text only on this door: photos stay on the doors that already
// carry them (/note add's attachment option and the Staff Controls
// Notes button's post-the-photo prompt). The dashboard's pending
// add is stamped door 'dashboard' so the shared submit never
// offers the photo prompt here.
//
// The card stays current the way the Modmail panel does: a boot
// step ensures the post stands pinned (ensureModnotesDashboard),
// and the store's change door re-renders it — every note write,
// from any door (a staffer's add, a removal, an AutoMod block
// filing), lands through notes.js's saveNotes, which writes the
// staff-notes store, so one listener on that store name covers
// every source. The re-render is debounced and signature-guarded:
// a write that moves nothing on the card makes no Discord edit.
//
// The guide card this replaces (LEGACY_GUIDE_POST_ID) comes down
// once the dashboard stands: the ensure deletes that exact post
// when it is still there. Nothing else in the channel is touched —
// the header photo above and every note copy below stand as they
// are. No flow here pings anyone: every payload pins mentions off
// and every step answer is ephemeral, so the channel stays clean.
const path = require('node:path');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../config');
const store = require('../store');
const { isStaff, DAY_MS } = require('../utils');
const notes = require('./notes');

// The note posts in this channel carry the notes module's house
// red; the dashboard stands in the same frame.
const HOUSE_RED = 0xA31621;
const WEEK_MS = 7 * DAY_MS;
const ID_RE = /^\d{17,20}$/;
// The what-lands-here guide card the dashboard replaces (posted
// Dec 26, 2026 in the Mod-And-Notes cleanup). A one-time
// migration pointer: once the dashboard stands, this exact post
// comes down; nothing else is ever deleted by id. The id lives in
// config under modnotes.guideMessageId, not under channels: it
// names a message, and the boot config probe resolves every
// channels entry as a channel, so a message id there read as a
// missing channel on every boot.
const LEGACY_GUIDE_POST_ID = (config.modnotes && config.modnotes.guideMessageId) || null;

const TEXT = {
  title: 'Mod and Notes',
  weekNotes: (n) => `Notes filed in the last 7 days: **${n}**`,
  weekBlocks: (n) => `AutoMod blocks in the last 7 days: **${n}**`,
  topTitle: 'Most notes standing',
  topLine: (name, n) => `${name} — ${n} note${n === 1 ? '' : 's'}`,
  topEmpty: 'No notes on file yet.',
  newestTitle: 'Newest notes',
  newestLine: (name, first, date) => `${name} · ${first} · ${date}`,
  newestEmpty: 'Nothing yet.',
  addButton: 'Leave a note',
  viewButton: 'View notes',
  addPick: 'Leave a note — pick the person:',
  viewPick: 'View notes — pick the person:',
  addPickPlaceholder: 'Pick the person',
  viewPickPlaceholder: 'Pick the person',
};

// ─── State ──────────────────────────────────────────────────────────
// The dashboard's own record: only the standing post's id, so a
// boot edits the same post instead of stacking a new one. Shape:
// { postId: string|null } in data/modnotes-dashboard.json.
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'modnotes-dashboard.json');

function emptyState() {
  return { postId: null };
}

function validState(d) {
  return d && typeof d === 'object' && (d.postId === null || typeof d.postId === 'string');
}

function loadState() {
  const d = store.loadJsonSafe(STATE_FILE, emptyState, validState);
  return validState(d) ? d : emptyState();
}

function saveState(state) {
  store.atomicWrite(STATE_FILE, state);
}

// ─── The store read ─────────────────────────────────────────────────
// The notes module's own read, the Member 360 way: its file, its
// empty shape, its validator, through the house loader.
function loadNotesData() {
  const d = store.loadJsonSafe(notes.NOTES_FILE, notes.emptyNotes, notes.validNotes);
  return notes.validNotes(d) ? d : notes.emptyNotes();
}

// ─── Counts and lists (pure) ────────────────────────────────────────
// One pass over the store. weekNotes counts every note filed in
// the window, weekBlocks only the AutoMod-authored ones (the notes
// sync files every block as a note authored "AutoMod" through
// fileSystemNote, so the block count is that split of the same
// store — never a second record). top is the standing count per
// person, most first, ties broken by whose newest note is newer,
// then by id so the order never wobbles between renders. newest
// is the five highest note ids across everyone: ids are global
// and never reused, so id order is filing order.
function computeDashboard(data, now) {
  const byUser = (data && data.byUser) || {};
  const cutoff = now - WEEK_MS;
  let weekNotes = 0;
  let weekBlocks = 0;
  const people = [];
  const all = [];
  for (const [userId, list] of Object.entries(byUser)) {
    if (!Array.isArray(list) || list.length === 0) continue;
    let newestId = 0;
    for (const n of list) {
      if (!n) continue;
      if (n.at >= cutoff) {
        weekNotes += 1;
        if (n.authorTag === 'AutoMod') weekBlocks += 1;
      }
      if (n.id > newestId) newestId = n.id;
      all.push({ userId, note: n });
    }
    people.push({ userId, count: list.length, newestId });
  }
  people.sort((a, b) => b.count - a.count || b.newestId - a.newestId
    || (a.userId < b.userId ? -1 : 1));
  all.sort((a, b) => b.note.id - a.note.id);
  return {
    weekNotes,
    weekBlocks,
    top: people.slice(0, 5).map(({ userId, count }) => ({ userId, count })),
    newest: all.slice(0, 5),
  };
}

// The note's first words: one line, whitespace folded, cut with an
// ellipsis when it runs long.
function firstWords(text, max = 60) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

// The notes module's date shape (en-US, Eastern), so a date here
// reads the same as the same note's date in /note view.
function noteDate(at) {
  return new Date(at).toLocaleDateString('en-US', { timeZone: 'America/New_York' });
}

// ─── Rendering ──────────────────────────────────────────────────────
// nameFor(userId) answers the person's display name (the caller
// resolves the ids on the card first); an unresolved id falls back
// to a plain phrase — never the raw id as text.
function dashboardPayload(stats, nameFor) {
  const name = (userId) => {
    const n = typeof nameFor === 'function' ? nameFor(userId) : null;
    return n || 'A former member';
  };
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${TEXT.title}`));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `${TEXT.weekNotes(stats.weekNotes)}\n${TEXT.weekBlocks(stats.weekBlocks)}`,
  ));
  const topLines = stats.top.length
    ? stats.top.map((p) => TEXT.topLine(name(p.userId), p.count))
    : [TEXT.topEmpty];
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**${TEXT.topTitle}**\n${topLines.join('\n')}`,
  ));
  const newestLines = stats.newest.length
    ? stats.newest.map(({ userId, note }) => TEXT.newestLine(
      name(userId), firstWords(note.text), noteDate(note.at),
    ))
    : [TEXT.newestEmpty];
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**${TEXT.newestTitle}**\n${newestLines.join('\n')}`,
  ));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('moddash:add').setLabel(TEXT.addButton).setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('moddash:view').setLabel(TEXT.viewButton).setStyle(ButtonStyle.Secondary),
  ));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

// The render signature: the whole visible card as data. A refresh
// whose signature matches the last render makes no Discord edit.
function dashboardSig(stats, names) {
  return JSON.stringify({
    w: stats.weekNotes,
    b: stats.weekBlocks,
    top: stats.top.map((p) => [p.userId, p.count, names.get(p.userId) || null]),
    newest: stats.newest.map(({ userId, note }) => [note.id, userId, names.get(userId) || null]),
  });
}

// Resolve the names the card needs: guild members by display
// name, anyone else (a banned person, a departed member) by their
// account tag through the client. Bounded by the card itself —
// at most ten ids.
async function resolveNames(client, guild, stats) {
  const ids = [...new Set([
    ...stats.top.map((p) => p.userId),
    ...stats.newest.map(({ userId }) => userId),
  ])];
  const names = new Map();
  for (const userId of ids) {
    const member = guild && guild.members && guild.members.cache
      ? guild.members.cache.get(userId)
      : null;
    if (member) {
      names.set(userId, member.displayName || (member.user && member.user.tag) || null);
      continue;
    }
    const fetched = guild && guild.members && typeof guild.members.fetch === 'function'
      ? await guild.members.fetch(userId).catch(() => null)
      : null;
    if (fetched) {
      names.set(userId, fetched.displayName || (fetched.user && fetched.user.tag) || null);
      continue;
    }
    const user = client && client.users && typeof client.users.fetch === 'function'
      ? await client.users.fetch(userId).catch(() => null)
      : null;
    if (user) names.set(userId, user.tag || user.username || null);
  }
  return names;
}

async function buildLivePayload(client, guild) {
  const stats = computeDashboard(loadNotesData(), Date.now());
  const names = await resolveNames(client, guild, stats);
  return { payload: dashboardPayload(stats, (id) => names.get(id) || null), sig: dashboardSig(stats, names) };
}

// The Staff Hub's jump link lands here (Dec 26, 2026): on the
// dashboard post itself once its id is stored, on the channel
// until then (before the first boot step has stood the card up).
// The hub reads this at render time, so the link follows the
// post if the card is ever reposted.
function dashboardPostUrl(guildId) {
  const channelId = config.channels && config.channels.modLog;
  if (!channelId) return `https://discord.com/channels/${guildId}`;
  const state = loadState();
  return state.postId
    ? `https://discord.com/channels/${guildId}/${channelId}/${state.postId}`
    : `https://discord.com/channels/${guildId}/${channelId}`;
}

// ─── The standing post ──────────────────────────────────────────────
async function fetchModLogChannel(client) {
  const channelId = config.channels && config.channels.modLog;
  if (!channelId || !client || !client.channels) return null;
  return client.channels.fetch(channelId).catch(() => null);
}

// The guide card migration: once the dashboard stands, the exact
// guide post comes down if it is still there. Best effort — a
// post already deleted by hand is the finished state, not an
// error.
async function removeLegacyGuidePost(channel) {
  if (!LEGACY_GUIDE_POST_ID || LEGACY_GUIDE_POST_ID === loadState().postId) return;
  const msg = await channel.messages.fetch(LEGACY_GUIDE_POST_ID).catch(() => null);
  if (msg) await msg.delete().catch(() => {});
}

// Boot entry: the dashboard stands pinned in Mod-And-Notes,
// edited in place when it already exists (so a wording or count
// change lands on the live post), posted fresh when it is gone.
// Only a 10008 (Unknown Message) proves the stored post is gone —
// a transient fetch error keeps the stored id and posts nothing,
// the modmail panel's rule, so a rough boot never stacks a
// duplicate dashboard.
async function ensureModnotesDashboard(client) {
  const channel = await fetchModLogChannel(client);
  if (!channel) {
    console.error('[modnotes-dashboard] Mod-And-Notes channel could not be fetched; the dashboard cannot stand');
    return false;
  }
  const { payload } = await buildLivePayload(client, channel.guild);
  const state = loadState();
  if (state.postId) {
    try {
      const existing = await channel.messages.fetch(state.postId);
      await existing.edit(payload);
      if (!existing.pinned) await existing.pin().catch(() => {});
      await removeLegacyGuidePost(channel);
      return true;
    } catch (err) {
      if (!err || err.code !== 10008) {
        console.error('[modnotes-dashboard] dashboard fetch failed (transient), stored id kept:', err && err.message);
        return false;
      }
    }
  }
  const sent = await channel.send(payload);
  const fresh = loadState();
  fresh.postId = sent.id;
  saveState(fresh);
  await sent.pin().catch(() => {});
  await removeLegacyGuidePost(channel);
  return true;
}

// ─── Refresh ────────────────────────────────────────────────────────
// Kept current the Modmail panel's way: the store's change door
// pokes a debounced re-render on every write to the staff-notes
// store — the one write path every note door shares (staffer
// adds, removals, the AutoMod sync's filings all land through
// notes.js's saveNotes). A render whose signature matches the
// last one makes no edit, so a burst of writes lands as one edit
// and a write that moves nothing on the card lands as none. The
// week's counts also move with time alone (a note aging out of
// the window); the boot step re-renders on every restart, and a
// note event is what moves them between restarts — no timer
// backstop is armed behind the door, the modmail panel's shape.
const REFRESH_DEBOUNCE_MS = 1500;
let dashClient = null;
let dashTimer = null;
let lastDashSig = null;

async function refreshDashboard(client) {
  try {
    const channel = await fetchModLogChannel(client);
    if (!channel) return false;
    const { sig } = await buildLivePayload(client, channel.guild);
    if (lastDashSig !== null && sig === lastDashSig) return true;
    const ok = await ensureModnotesDashboard(client);
    if (ok) lastDashSig = sig;
    return ok;
  } catch (err) {
    console.error('[modnotes-dashboard] refresh failed:', err.message);
    return false;
  }
}

function pokeDashboardRefresh() {
  if (!dashClient) return;
  if (dashTimer) clearTimeout(dashTimer);
  dashTimer = setTimeout(() => {
    dashTimer = null;
    refreshDashboard(dashClient).catch(() => {});
  }, REFRESH_DEBOUNCE_MS);
  if (typeof dashTimer.unref === 'function') dashTimer.unref();
}

function armDashboardRefresh(client) {
  if (!client || dashClient === client) return;
  dashClient = client;
  store.addStoreChangeListener((name) => {
    if (name === 'staff-notes') pokeDashboardRefresh();
  });
}

// ─── Interactions ───────────────────────────────────────────────────
// Both buttons answer with the notes module's step shape: the
// words in the house frame, a divider, then Discord's own user
// picker — person picking is always the native picker, never a
// typed name or id. Every answer is ephemeral, so the channel
// itself only ever holds the dashboard, the header photo and the
// note copies.
function pickerPayload(text, customId, placeholder) {
  const row = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setMaxValues(1),
  );
  return { ...notes.stepPayload(text, [row]), ephemeral: true };
}

async function handleDashboardButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  if (parts[0] !== 'moddash') return false;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
  if (parts[1] === 'add') {
    await interaction.reply(pickerPayload(TEXT.addPick, 'moddash:pickadd', TEXT.addPickPlaceholder));
    return true;
  }
  if (parts[1] === 'view') {
    await interaction.reply(pickerPayload(TEXT.viewPick, 'moddash:pickview', TEXT.viewPickPlaceholder));
    return true;
  }
  return true;
}

// The Leave a note pick: open the notes module's shared add modal
// for the picked person. The submit lands on handleNoteModal →
// saveNoteNow, which files the note, posts its copy to
// Mod-And-Notes and sets the post id — the same path as every
// other door. The pending add is stamped door 'dashboard' so the
// submit never offers the button door's photo prompt here: this
// door is text only, by the contract.
async function handleDashboardAddSelect(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
  const userId = String((interaction.values || [])[0] || '');
  if (!ID_RE.test(userId)) return true;
  notes.setPendingAdd(interaction.user.id, userId, { door: 'dashboard', attachment: null });
  const tag = await notes.targetTagForGuild(interaction.guild, userId, interaction.client);
  await interaction.showModal(notes.buildNoteModal(userId, tag));
  return true;
}

// The View notes pick: the person's standing notes in the /note
// view shape (notesPayload), newest first, ephemeral.
async function handleDashboardViewSelect(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
  const userId = String((interaction.values || [])[0] || '');
  if (!ID_RE.test(userId)) return true;
  const tag = await notes.targetTagForGuild(interaction.guild, userId, interaction.client);
  const list = notes.getNotes(loadNotesData(), userId);
  if (list.length === 0) {
    await interaction.reply({ content: `${tag} has no notes.`, ephemeral: true });
    return true;
  }
  await interaction.reply({ ...notes.notesPayload(tag, list), ephemeral: true });
  return true;
}

module.exports = {
  TEXT,
  HOUSE_RED,
  LEGACY_GUIDE_POST_ID,
  STATE_FILE,
  emptyState,
  validState,
  loadState,
  loadNotesData,
  computeDashboard,
  firstWords,
  noteDate,
  dashboardPayload,
  dashboardSig,
  resolveNames,
  buildLivePayload,
  dashboardPostUrl,
  ensureModnotesDashboard,
  refreshDashboard,
  armDashboardRefresh,
  handleDashboardButton,
  handleDashboardAddSelect,
  handleDashboardViewSelect,
  // For tests.
  _setLastSig: (v) => { lastDashSig = v; },
  _getLastSig: () => lastDashSig,
};
