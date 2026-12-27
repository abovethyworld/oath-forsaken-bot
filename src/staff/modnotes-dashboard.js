// Mod-And-Notes dashboard (Dec 26, 2026, the owner's order "Now
// build the system"): one standing card pinned in Mod-And-Notes
// (config.channels.modLog), replacing the plain what-lands-here
// guide card that stood there. The card is a working surface, not
// a notice: the five newest notes and the two buttons staff act
// through — View notes and Leave a note.
//
// The panel split (Dec 26, 2026, later the same day, the owner's
// order "Build both panels that way"): the dashboard stopped
// sharing the Modmail panel's body. This card is the record,
// list-led where the panel is count-led: the newest notes lead as
// rows (the person, the note's first words, who filed it), the
// total note count and the week's counts shrink to one small line
// at the bottom, and the most-notes-standing section gave way —
// the per-person standing counts live one tap away in View notes.
// View notes stands first in the button row: looking a person up
// is the card's main use.
//
// The panel-look build (Dec 26, 2026, later the same day): the
// card now carries its words as a drawn picture at the top, the
// CC Rank Checklist's shape, with the two buttons live under the
// picture. The text render below stays as the fallback for when
// the card service is down.
//
// The header photo post (Dec 26, 2026, the owner's correction
// "You removed my headers"): the panel-look build took the
// separate header photo post down, on the thinking that the
// picture inside the card replaced it. It does not — the owner's
// standing rule is that a panel's header card stands above the
// panel as its own post. The header is a KEPT post again, ensured
// by the same boot door that keeps the dashboard: the accepted
// art (assets/modnotes/Mod-And-Notes-Card-v13.png, the owner's
// own concept-sheet figures) stands pinned above the dashboard,
// and this door never deletes it. Its post id is tracked in the
// dashboard state (headerPostId), seeded from config's
// modnotes.headerMessageId.
//
// Everything on the card reads the ONE notes store through the
// notes module's own doors (the same loadJsonSafe + getNotes read
// the Member 360 card uses), and both buttons run the notes
// module's own flows: Leave a note picks the person with Discord's
// user picker and opens the shared note:add modal, whose submit
// saves through saveNoteNow into the store only (no note posts a
// copy to the channel since Dec 26, 2026). View notes answers with
// the same notesViewPayload /note view renders. No second store,
// no second count: if this card and /note view ever disagreed, one
// of them would be lying, so both read the same record the same
// way.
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
// when it is still there. The header photo post is the opposite
// case — a kept post, ensured above the dashboard (see the
// header section below). Note copies are the notes module's
// business, never this card's: no note has posted one since the
// recall change (Dec 26, 2026), and a standing copy from before it
// comes down with its note's removal. No flow here pings anyone:
// every payload pins mentions off and every step answer is
// ephemeral, so the channel stays clean.
const path = require('node:path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../config');
const store = require('../store');
const { isStaff, DAY_MS, messageHasPicture } = require('../utils');
const { alertHealth } = require('../bot-health');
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
// The header photo post that stands pinned above the dashboard:
// the owner's accepted art, shipped as a repo asset and posted by
// the ensure door whenever it is missing. The tracked post id
// lives in the dashboard state (headerPostId); this config value
// is the seed — the post that stands today — read when the state
// holds none. A message id under modnotes, like the guide's, so
// the boot config probe never reads it as a channel.
const CONFIG_HEADER_POST_ID = (config.modnotes && config.modnotes.headerMessageId) || null;
const HEADER_ART_FILE = path.join(__dirname, '..', '..', 'assets', 'modnotes', 'Mod-And-Notes-Card-v13.png');
const HEADER_ART_NAME = 'Mod-And-Notes-Card-v13.png';

const TEXT = {
  title: 'Mod and Notes',
  weekNotes: (n) => `Notes filed in the last 7 days: **${n}**`,
  weekBlocks: (n) => `AutoMod blocks in the last 7 days: **${n}**`,
  newestTitle: 'Newest notes',
  newestLine: (name, first, filer, date) => `${name} · ${first} · filed by ${filer} · ${date}`,
  newestEmpty: 'Nothing yet.',
  // The small line at the bottom (the split): the total standing
  // count, with the week's counts beside it. The text render keeps
  // the full count lines; the picture's foot uses the short forms
  // (one line of room).
  totalLine: (n) => `${n} note${n === 1 ? '' : 's'} on file`,
  filedWeekShort: (n) => `${n} filed this week`,
  cardTotalLabel: (n) => `note${n === 1 ? '' : 's'} on file`,
  cardWeekLabel: 'filed this week',
  cardBlocksLabel: (n) => `AutoMod block${n === 1 ? '' : 's'} this week`,
  blocksWeekShort: (n) => `${n} AutoMod block${n === 1 ? '' : 's'} this week`,
  addButton: 'Leave a note',
  viewButton: 'View notes',
  addPick: 'Leave a note — pick the person:',
  viewPick: 'View notes — pick the person:',
  addPickPlaceholder: 'Pick the person',
  viewPickPlaceholder: 'Pick the person',
};

// ─── State ──────────────────────────────────────────────────────────
// The dashboard's own record: the standing post's id, so a boot
// edits the same post instead of stacking a new one, whether
// that post carries the picture shape (the conversion in the
// ensure below reads it), and the header post's id (the kept
// post above the dashboard). Shape: { postId: string|null,
// picture: boolean, headerPostId: string|null } in
// data/modnotes-dashboard.json.
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'modnotes-dashboard.json');

function emptyState() {
  return { postId: null, picture: false, headerPostId: null };
}

function validState(d) {
  return d && typeof d === 'object' && (d.postId === null || typeof d.postId === 'string');
}

function loadState() {
  const d = store.loadJsonSafe(STATE_FILE, emptyState, validState);
  if (!validState(d)) return emptyState();
  return {
    postId: d.postId,
    picture: d.picture === true,
    headerPostId: typeof d.headerPostId === 'string' ? d.headerPostId : null,
  };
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
// One pass over the store. total is every note standing. weekNotes
// counts every note filed in the window, weekBlocks only the
// AutoMod-authored ones (the notes sync files every block as a note
// authored "AutoMod" through fileSystemNote, so the block count is
// that split of the same store — never a second record). top is
// the standing count per person, most first, ties broken by whose
// newest note is newer, then by id so the order never wobbles
// between renders; the card stopped drawing it in the split (the
// per-person counts live in View notes now), and the math stays
// as the store's standing order. newest is the five highest note
// ids across everyone: ids are global and never reused, so id
// order is filing order.
function computeDashboard(data, now) {
  const byUser = (data && data.byUser) || {};
  const cutoff = now - WEEK_MS;
  let weekNotes = 0;
  let weekBlocks = 0;
  let total = 0;
  const people = [];
  const all = [];
  for (const [userId, list] of Object.entries(byUser)) {
    if (!Array.isArray(list) || list.length === 0) continue;
    total += list.length;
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
    total,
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
// The card's note text. The hub cards pass (Dec 27, 2026: no card
// ships with words trailing off) gives the note room to stand
// whole: up to 300 characters, wrapped on up to six lines under the
// name. Only a note longer than that still ends in an ellipsis; the
// whole note stays one tap away behind View notes.
function cardNoteText(text) {
  return firstWords(text, 300);
}

// The card's short day ("Dec 26"), Eastern like noteDate.
function noteDayShort(at) {
  return new Date(at).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
}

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
  const newestLines = stats.newest.length
    ? stats.newest.map(({ userId, note }) => TEXT.newestLine(
      name(userId), firstWords(note.text), note.authorTag || 'unknown', noteDate(note.at),
    ))
    : [TEXT.newestEmpty];
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**${TEXT.newestTitle}**\n${newestLines.join('\n')}`,
  ));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(...dashboardButtons()));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `-# ${TEXT.totalLine(stats.total)} · ${TEXT.weekNotes(stats.weekNotes)} · ${TEXT.weekBlocks(stats.weekBlocks)}`,
  ));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function dashboardButtons() {
  return [
    new ButtonBuilder().setCustomId('moddash:view').setLabel(TEXT.viewButton).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('moddash:add').setLabel(TEXT.addButton).setStyle(ButtonStyle.Secondary),
  ];
}

// ─── The picture (the panel-look build) ─────────────────────────────
// The same words in the card service's staff-panel shape, drawn
// into a picture that stands at the top of the card with the two
// buttons live under it — the CC Rank Checklist's build. Since
// the split the picture is list-led: the newest notes are the
// body (the person as the entry's name, the note's first words
// and who filed it under it), and the totals ride in the
// picture's foot as one small line. dashboardPayload above stays
// as the fallback for when the card service is down.

function dashboardCardData(stats, nameFor) {
  const name = (userId) => {
    const n = typeof nameFor === 'function' ? nameFor(userId) : null;
    return n || 'A former member';
  };
  // The improvement pass (Dec 26, 2026): the standing panel layout.
  // Each row: the person's name large, who filed it and the day on
  // the right, the note itself on its own line underneath. The
  // totals close the card as a full-size row, not a small foot line.
  const section = stats.newest.length
    ? {
      title: TEXT.newestTitle,
      rows: stats.newest.map(({ userId, note }) => ({
        name: name(userId),
        side: `filed by ${note.authorTag || 'unknown'} · ${noteDayShort(note.at)}`,
        sub: cardNoteText(note.text),
      })),
    }
    : { title: TEXT.newestTitle, calm: TEXT.newestEmpty };
  return {
    layout: 'panel',
    title: TEXT.title,
    sections: [section],
    stats: [
      { value: String(stats.total), label: TEXT.cardTotalLabel(stats.total) },
      { value: String(stats.weekNotes), label: TEXT.cardWeekLabel },
      { value: String(stats.weekBlocks), label: TEXT.cardBlocksLabel(stats.weekBlocks) },
    ],
  };
}

// The picture payload, or null when the card service does not
// answer (the caller then falls back to the text render).
async function dashboardPicturePayload(stats, nameFor) {
  const staffCard = require('./staff-card');
  const files = await staffCard.cardFiles('modnotes-dashboard.png', dashboardCardData(stats, nameFor));
  if (!files) return null;
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL('attachment://modnotes-dashboard.png').setDescription(TEXT.title),
  ));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(...dashboardButtons()));
  return { flags: MessageFlags.IsComponentsV2, files, components: [container], allowedMentions: { parse: [] } };
}

// The render signature: the whole visible card as data. A refresh
// whose signature matches the last render makes no Discord edit.
function dashboardSig(stats, names) {
  return JSON.stringify({
    t: stats.total,
    w: stats.weekNotes,
    b: stats.weekBlocks,
    newest: stats.newest.map(({ userId, note }) => [
      note.id, userId, names.get(userId) || null,
      note.authorTag || null, cardNoteText(note.text),
    ]),
  });
}

// Resolve the names the card needs: guild members by display
// name, anyone else (a banned person, a departed member) by their
// account tag through the client. Bounded by the card itself —
// at most five ids (the newest rows).
async function resolveNames(client, guild, stats) {
  const ids = [...new Set(stats.newest.map(({ userId }) => userId))];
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

// The live read behind the card (stats, resolved names, and the
// render signature), split from the payload build so the refresh
// can check the signature without spending a card-service call.
async function buildLiveData(client, guild) {
  const stats = computeDashboard(loadNotesData(), Date.now());
  const names = await resolveNames(client, guild, stats);
  return { stats, names, sig: dashboardSig(stats, names) };
}

async function buildLivePayload(client, guild) {
  const { stats, names, sig } = await buildLiveData(client, guild);
  const nameFor = (id) => names.get(id) || null;
  const picture = await dashboardPicturePayload(stats, nameFor);
  return { payload: picture || dashboardPayload(stats, nameFor), sig };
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

// ─── Pins and their notices ─────────────────────────────────────────
// Discord answers every pin with a system post in the channel
// ("pinned a message to this channel"). The owner's rule (Dec 26,
// 2026): no pin notice stands. Every pin this door makes goes
// through here — the pin lands, then the notice it just caused is
// deleted in the same pass. Best effort throughout: a notice the
// sweep cannot reach is untidy, never a reason to fail the door.
async function pinAndCleanPinNotice(channel, message, client) {
  if (!message || typeof message.pin !== 'function') return;
  await message.pin().catch(() => {});
  try {
    const recent = await channel.messages.fetch({ limit: 5 });
    const list = recent && typeof recent.values === 'function' ? [...recent.values()] : [];
    const botId = client && client.user && client.user.id;
    for (const m of list) {
      if (!m || m.type !== 6) continue; // 6: the pin system post
      if (botId && (!m.author || m.author.id !== botId)) continue;
      await m.delete().catch(() => {});
    }
  } catch { /* the notice sweep is best effort */ }
}

// ─── The header post ────────────────────────────────────────────────
// The header photo is a kept post in its own right, the same way
// the dashboard is kept: the ensure below stands it pinned above
// the dashboard, re-posts it from the shipped art when it is
// missing, and never deletes it. (The panel-look build deleted
// it once; the owner's correction the same evening — "You
// removed my headers" — is why this section exists.)
function headerPayload() {
  return {
    files: [new AttachmentBuilder(HEADER_ART_FILE, { name: HEADER_ART_NAME })],
    allowedMentions: { parse: [] },
  };
}

// The header post id this door tracks: the state's record once
// the door has posted or adopted one, the config seed until then.
function trackedHeaderPostId(state) {
  return (state && state.headerPostId) || CONFIG_HEADER_POST_ID || null;
}

// Resolve the standing header post. Returns { msg } when it
// stands, { missing: true } when it is proven gone (no tracked id
// or a 10008), and { unknown: true } on a transient fetch error —
// the dashboard's own rule: an unproven absence posts nothing, so
// a rough pass never stacks a duplicate header.
async function fetchHeaderPost(channel, state) {
  const id = trackedHeaderPostId(state);
  if (!id || id === state.postId) return { missing: true };
  try {
    const msg = await channel.messages.fetch(id);
    return msg ? { msg } : { missing: true };
  } catch (err) {
    if (err && err.code === 10008) return { missing: true };
    console.error('[modnotes-dashboard] header fetch failed (transient), stored id kept:', err && err.message);
    return { unknown: true };
  }
}

// Post the header from the shipped art, record its id, pin it
// (notice cleaned in the same pass).
async function postHeaderPost(channel, client) {
  const sent = await channel.send(headerPayload());
  const fresh = loadState();
  fresh.headerPostId = sent.id;
  saveState(fresh);
  await pinAndCleanPinNotice(channel, sent, client);
  return sent;
}

// Boot entry: two kept posts stand in Mod-And-Notes, the header
// photo above the dashboard, both pinned. The header is ensured
// first: posted from the shipped art when it is missing (and
// adopted, never touched, when it stands). The dashboard is then
// edited in place when it already exists in the same shape below
// the header (so a wording or count change lands on the live
// post), and posted fresh when it is gone, when the standing post
// still carries the old text shape and the picture is ready (a
// text card does not become the picture card by edit — the
// modmail panel's conversion rule), or whenever the header had
// to be posted or stands below the dashboard: a fresh dashboard
// post lands under the header, the record repoints, and only
// then is the old post deleted, so the header ends the pass
// above the dashboard either way. Only a 10008 (Unknown Message)
// proves a stored post is gone — a transient fetch error keeps
// the stored ids and posts nothing, the modmail panel's rule, so
// a rough boot never stacks a duplicate of either post.
async function ensureModnotesDashboard(client) {
  const channel = await fetchModLogChannel(client);
  if (!channel) {
    console.error('[modnotes-dashboard] Mod-And-Notes channel could not be fetched; the dashboard cannot stand');
    return false;
  }
  // The header first. A transient header fetch ends the pass the
  // same way a transient dashboard fetch does: nothing posts.
  const headerFetch = await fetchHeaderPost(channel, loadState());
  if (headerFetch.unknown) return false;
  let headerMsg = headerFetch.msg || null;
  let headerPosted = false;
  if (!headerMsg) {
    headerMsg = await postHeaderPost(channel, client);
    headerPosted = true;
  } else if (!headerMsg.pinned) {
    await pinAndCleanPinNotice(channel, headerMsg, client);
  }
  const { payload } = await buildLivePayload(client, channel.guild);
  const hasPicture = !!(payload.files && payload.files.length);
  const state = loadState();
  if (state.postId) {
    try {
      const existing = await channel.messages.fetch(state.postId);
      const isPicture = state.picture === true || messageHasPicture(existing);
      // The header must stand above the dashboard: a header
      // created after the dashboard (a re-post, or the restored
      // post that landed under an already-standing dashboard)
      // leaves the pair out of order until the dashboard is
      // re-posted under it.
      const outOfOrder = !!headerMsg
        && typeof headerMsg.createdTimestamp === 'number'
        && typeof existing.createdTimestamp === 'number'
        && headerMsg.createdTimestamp > existing.createdTimestamp;
      if (!headerPosted && !outOfOrder && !(hasPicture && !isPicture)) {
        if (!hasPicture && isPicture) {
          // Images only (the owner's standing rule, Dec 26,
          // 2026): the card service did not answer, so the
          // standing picture keeps its place - the text version
          // is never edited over it. The failure is raised in
          // Bot Health (alertHealth throttles it); the next pass
          // retries the picture.
          await alertHealth(client, 'modnotes-dashboard-card-down',
            'Mod and Notes dashboard: the card service did not answer, so the standing picture was kept and the text version was not posted. The next pass retries the picture.').catch(() => {});
          return true;
        }
        await existing.edit(payload);
        if (!existing.pinned) await pinAndCleanPinNotice(channel, existing, client);
        if (hasPicture && state.picture !== true) {
          const fresh = loadState();
          fresh.picture = true;
          saveState(fresh);
        }
        await removeLegacyGuidePost(channel);
        return true;
      }
      const sent = await channel.send(payload);
      const fresh = loadState();
      fresh.postId = sent.id;
      fresh.picture = hasPicture;
      saveState(fresh);
      await pinAndCleanPinNotice(channel, sent, client);
      await existing.delete().catch(() => {});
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
  fresh.picture = hasPicture;
  saveState(fresh);
  await pinAndCleanPinNotice(channel, sent, client);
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
    const { sig } = await buildLiveData(client, channel.guild);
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
// itself only ever holds the dashboard and the note copies.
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
// saveNoteNow, which files the note in the store and nowhere else
// (since Dec 26, 2026 no note posts a copy to the channel) — the
// same path as every other door. The pending add is stamped door
// 'dashboard' so the submit never offers the button door's photo
// prompt here: this door is text only, by the contract.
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
// view shape (notesViewPayload — the list plus its open-a-note
// picker, so a pick here lands on the note's recall card), newest
// first, ephemeral.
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
  await interaction.reply({ ...notes.notesViewPayload(tag, userId, list), ephemeral: true });
  return true;
}

module.exports = {
  TEXT,
  HOUSE_RED,
  LEGACY_GUIDE_POST_ID,
  CONFIG_HEADER_POST_ID,
  HEADER_ART_FILE,
  STATE_FILE,
  emptyState,
  validState,
  loadState,
  loadNotesData,
  computeDashboard,
  firstWords,
  noteDate,
  dashboardPayload,
  dashboardCardData,
  dashboardPicturePayload,
  dashboardSig,
  resolveNames,
  buildLiveData,
  buildLivePayload,
  headerPayload,
  trackedHeaderPostId,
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
