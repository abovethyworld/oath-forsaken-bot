// Staff notes: private notes about members, staff-only, never sent to
// the member. Built to the design sketched Dec 3, 2026 (memory
// 2026-12-03): /note add/view/remove, notes keyed to the member's
// Discord ID, and every note saved with its author and timestamp.
// The slash door (returned Dec 19, 2026) picks the member with
// Discord's person picker; the Staff Controls button door finds
// them by name search (Discord names + linked RSNs, reusing the RSN
// Lookup matcher) or a pasted Discord ID. Notes REPLACE the strike
// system (the owner's ruling Dec 9, 2026; strikes were removed Dec 11,
// 2026) — a note is a record for staff, not a step on a ladder, and
// nothing about a note ever reaches the member.
//
// Storage is the bot's own data file (data/staff-notes.json): the
// record of truth. Every added note is also posted to Mod-And-Notes
// (config.channels.modLog) so staff see it in the flow of the notes
// channel, and the post's message ID is kept on the note so removing
// the note can take the post down with it. The channel post is a
// copy, never the storage: /note view answers from the data file even
// if a post was deleted by hand. Posts are sent with mentions off —
// notes never ping anyone.
//
// A second door onto the same store: the Notes button on the Staff
// Controls panel (Dec 11, 2026 — Staff Controls only, nothing in
// modmail). It reuses this module's resolver, add modal, view embed
// and removal; see openNotesPicker / handleNoteButton below.
//
// Photos (Owner approved Dec 11, 2026, both doors): a note can carry
// ONE photo. The slash door takes it as the command's optional photo
// attachment, downloaded at save time (since the Dec 19, 2026
// amendment the command saves directly — the note text is typed in
// the command, no modal on that door at all). Modals cannot take uploads, so the button door instead
// prompts after the note saves: the staffer posts the photo as their
// next message in the Staff Controls thread within two minutes, and
// the bot takes it, deletes their message, and attaches the file to
// the note. Either way the file itself is RE-UPLOADED onto the
// note's own Mod-And-Notes post — never the original upload's CDN
// link, which expires — so the photo lives and dies with that post,
// and /note remove takes it down with the note as before. The note
// record keeps only the file's name, so /note view can say a photo
// is attached and point at the post.
const path = require('node:path');
const {
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../config');
const store = require('../store');
const { ZAMORAK_RED, isStaff, labelForTextInput } = require('../utils');
const { findMatches } = require('./rsn-lookup');

const NOTES_FILE = path.join(__dirname, '..', '..', 'data', 'staff-notes.json');
const NOTE_TEXT_MAX = 1500;
const ID_RE = /^\d{17,20}$/;

// Photo support: image attachments only, and Discord's own upload
// ceiling (25 MB) is the size limit — anything bigger is refused
// with the reason, and the note still saves text-only.
const IMAGE_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];
const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
// How long a stashed slash-door attachment (or door marker) waits
// for its modal submit before it is dropped as abandoned.
const PENDING_ADD_TTL_MS = 15 * 60 * 1000;
// The button door's photo prompt window.
const PHOTO_PROMPT_WINDOW_MS = 2 * 60 * 1000;

// ─── Storage ────────────────────────────────────────────────────────
// Shape: { nextId: 1, byUser: { [userId]: [note, ...] } } with note =
// { id, authorId, authorTag, text, at, postId, attachmentName }.
// attachmentName is the file name of the note's photo, or null — the
// photo bytes live only on the note's Mod-And-Notes post. Notes are stored
// oldest first; ids are global and never reused, so the number a
// staffer sees in /note view is the number /note remove takes.
function emptyNotes() {
  return { nextId: 1, byUser: {} };
}

function validNotes(d) {
  return d && typeof d === 'object' && d.byUser && typeof d.byUser === 'object'
    && Number.isInteger(d.nextId) && d.nextId >= 1;
}

function loadNotes() {
  const d = store.loadJsonSafe(NOTES_FILE, emptyNotes, validNotes);
  return validNotes(d) ? d : emptyNotes();
}

function saveNotes(data) {
  store.atomicWrite(NOTES_FILE, data);
}

function addNote(data, { userId, authorId, authorTag, text, at, attachmentName }) {
  const note = {
    id: data.nextId,
    authorId,
    authorTag: authorTag || '',
    text: String(text || '').trim(),
    at: at || Date.now(),
    postId: null,
    attachmentName: attachmentName || null,
  };
  data.nextId += 1;
  if (!Array.isArray(data.byUser[userId])) data.byUser[userId] = [];
  data.byUser[userId].push(note);
  return note;
}

function getNotes(data, userId) {
  const list = data.byUser && data.byUser[userId];
  return Array.isArray(list) ? list.slice() : [];
}

function removeNote(data, userId, noteId) {
  const list = data.byUser && data.byUser[userId];
  if (!Array.isArray(list)) return null;
  const idx = list.findIndex((n) => n && n.id === noteId);
  if (idx < 0) return null;
  const [removed] = list.splice(idx, 1);
  if (list.length === 0) delete data.byUser[userId];
  return removed;
}

function setNotePostId(data, userId, noteId, postId) {
  const list = data.byUser && data.byUser[userId];
  if (!Array.isArray(list)) return false;
  const note = list.find((n) => n && n.id === noteId);
  if (!note) return false;
  note.postId = postId;
  return true;
}

function setNoteAttachmentName(data, userId, noteId, attachmentName) {
  const list = data.byUser && data.byUser[userId];
  if (!Array.isArray(list)) return false;
  const note = list.find((n) => n && n.id === noteId);
  if (!note) return false;
  note.attachmentName = attachmentName || null;
  return true;
}

// ─── Member lookup (Dec 3 design: name search or pasted ID) ────────
// The RSN Lookup matcher covers linked RSNs and the Discord names of
// linked members; members with no link record are matched on their
// Discord names directly, so a note can be filed about anyone in the
// server. A pasted Discord ID always works, member or not.
const rsnLinks = require('../rsn-links');
function loadLinks() { return rsnLinks.loadLinksSafe(); }

function foldName(s) { return rsnLinks.normRsnName(s); }

function membersByIdOf(guild) {
  const out = {};
  const cache = guild && guild.members && guild.members.cache;
  if (cache && typeof cache.forEach === 'function') {
    cache.forEach((m) => {
      out[m.id] = { username: m.user ? m.user.username : '', displayName: m.displayName || '' };
    });
  }
  return out;
}

// Returns { status: 'id'|'one'|'many'|'none', userId?, candidates }.
function resolveMemberQuery(query, links, membersById) {
  const typed = String(query || '').trim();
  if (!typed) return { status: 'none', candidates: [] };
  if (ID_RE.test(typed)) return { status: 'id', userId: typed, candidates: [] };
  const byUser = new Map();
  for (const m of findMatches(typed, links || {}, membersById || {})) {
    byUser.set(m.userId, { userId: m.userId, rank: m.rank, displayName: m.displayName, activeRsn: m.activeRsn });
  }
  // Members with no link record: match on Discord names alone.
  const q = foldName(typed);
  for (const [userId, m] of Object.entries(membersById || {})) {
    if (byUser.has(userId)) continue;
    let rank = null;
    for (const n of [m.username, m.displayName]) {
      const f = foldName(n);
      if (!f) continue;
      if (f === q) { rank = 0; break; }
      if (f.includes(q)) rank = 2;
    }
    if (rank !== null) {
      byUser.set(userId, { userId, rank, displayName: m.displayName || m.username || '', activeRsn: null });
    }
  }
  const candidates = [...byUser.values()].sort((a, b) => a.rank - b.rank
    || String(a.displayName).toLowerCase().localeCompare(String(b.displayName).toLowerCase()));
  if (candidates.length === 0) return { status: 'none', candidates: [] };
  const exact = candidates.filter((c) => c.rank < 2);
  if (exact.length === 1) return { status: 'one', userId: exact[0].userId, candidates };
  if (candidates.length === 1) return { status: 'one', userId: candidates[0].userId, candidates };
  return { status: 'many', candidates };
}

// ─── Rendering ──────────────────────────────────────────────────────
function noteDate(at) {
  return new Date(at).toLocaleDateString('en-US', { timeZone: 'America/New_York' });
}

// Newest first, each note under its stable number. Long histories are
// cut at the embed limit with a line saying how many older notes were
// left off; the data file always holds the full list.
function notesEmbed(targetTag, notes) {
  const sorted = notes.slice().sort((a, b) => b.id - a.id);
  const blocks = sorted.map((n) => {
    const photo = n.attachmentName
      ? `\nPhoto attached: ${n.attachmentName} — on the note's post in Mod-And-Notes.`
      : '';
    return `**#${n.id}** — ${n.authorTag || 'unknown'} · ${noteDate(n.at)}\n${n.text}${photo}`;
  });
  let body = '';
  let lastShown = -1;
  blocks.forEach((b, i) => {
    const next = body ? `${body}\n\n${b}` : b;
    if (next.length > 3900) return;
    body = next;
    lastShown = i;
  });
  // The footer calls the unshown notes "older", so count only the
  // ones that are: the blocks past the oldest shown one (the list is
  // newest-first). A note skipped for its own length can sit ABOVE
  // shorter notes that did show - it is unshown, but it is not
  // older, and the count must not call it that.
  const hidden = blocks.length - 1 - lastShown;
  if (hidden > 0) body += `\n\n*…and ${hidden} older note${hidden === 1 ? '' : 's'} not shown. The full list is on file.*`;
  return new EmbedBuilder()
    .setTitle(`Notes for ${targetTag} (${notes.length})`)
    .setDescription(body || 'No notes.')
    .setColor(ZAMORAK_RED);
}

function notePostEmbed(targetTag, userId, note) {
  const embed = new EmbedBuilder()
    .setTitle(`Note #${note.id}: ${targetTag}`)
    .setDescription(note.text)
    .addFields({ name: 'About', value: `<@${userId}>`, inline: true },
      { name: 'By', value: note.authorTag || 'unknown', inline: true })
    .setColor(ZAMORAK_RED)
    .setTimestamp(new Date(note.at));
  // The photo rides on this same post as a file; pointing the embed
  // at it renders it inline instead of as a bare attachment.
  if (note.attachmentName) embed.setImage(`attachment://${note.attachmentName}`);
  return embed;
}

// ─── The new card style (Dec 25, 2026, Surface 8 of the
// card-style run) ────────────────────────────────────────────────
// Every embed this module answers with stands as container text
// in the house red frame: the notes list (notesPayload, from
// notesEmbed) and the note's Mod-And-Notes post (notePostPayload,
// from notePostEmbed). The embed builders stay as the words'
// single sources and the payloads read them back as JSON, so the
// two forms can never drift. The flow's step replies that a later
// step updates in place (the pickers, the action step, the remove
// picker and its outcome) stand in the same style through
// stepPayload, because an update can only carry the new style
// onto a post that already stands in it.
const HOUSE_RED = 0xA31621;

function notesPayload(targetTag, notes) {
  const j = notesEmbed(targetTag, notes).toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`## ${j.title}\n\n${j.description}`),
  );
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

function notePostPayload(targetTag, userId, note) {
  const j = notePostEmbed(targetTag, userId, note).toJSON();
  const lines = [`## ${j.title}`, j.description];
  const about = (j.fields || []).find((f) => f.name === 'About');
  const by = (j.fields || []).find((f) => f.name === 'By');
  const bits = [];
  if (about) bits.push(`About ${about.value}`);
  if (by) bits.push(`By ${by.value}`);
  if (bits.length) lines.push(bits.join(' · '));
  if (j.timestamp) lines.push(`<t:${Math.floor(new Date(j.timestamp).getTime() / 1000)}:F>`);
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n\n')));
  if (note.attachmentName) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(`attachment://${note.attachmentName}`),
    ));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

// A step reply: the words as container text, a divider, then the
// step's rows (picker, menu, or buttons) where it carries them.
function stepPayload(text, rows) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  if (rows && rows.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...rows);
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

async function targetTagForGuild(guild, userId, client) {
  const member = guild && guild.members
    ? guild.members.cache.get(userId)
    : null;
  if (member) return member.user.tag;
  const fetcher = client || (guild && guild.client);
  const user = fetcher && fetcher.users
    ? await fetcher.users.fetch(userId).catch(() => null)
    : null;
  return user ? user.tag : userId;
}

async function targetTag(interaction, userId) {
  return targetTagForGuild(
    interaction && interaction.guild,
    userId,
    interaction && interaction.client,
  );
}

async function postToModLog(interaction, payload) {
  const channelId = config.channels && config.channels.modLog;
  if (!channelId || !interaction.guild) return null;
  const channel = interaction.guild.channels.cache.get(channelId)
    || await interaction.guild.channels.fetch(channelId).catch(() => null);
  if (!channel) return null;
  return channel.send({ ...payload, allowedMentions: { parse: [] } }).catch((e) => {
    console.error('[notes] mod log post failed:', e.message);
    return null;
  });
}

// ─── Photos ─────────────────────────────────────────────────────────
// The pending-add stash: /note add and the button flow's Add both
// know things the shared note:add modal submit cannot see (the slash
// command's attachment; which door opened the modal), so the opener
// stashes them under author + target and the submit consumes them.
// An abandoned modal's stash just expires.
const pendingAdds = new Map();

function pendingAddKey(authorId, userId) {
  return `${authorId}:${userId}`;
}

function setPendingAdd(authorId, userId, entry) {
  const at = entry && Number.isFinite(entry.at) ? entry.at : Date.now();
  pendingAdds.set(pendingAddKey(authorId, userId), { ...entry, at });
}

function takePendingAdd(authorId, userId) {
  const key = pendingAddKey(authorId, userId);
  const entry = pendingAdds.get(key);
  if (!entry) return null;
  pendingAdds.delete(key);
  if (Date.now() - entry.at > PENDING_ADD_TTL_MS) return null;
  return entry;
}

function clearPendingAdds() {
  pendingAdds.clear();
  pendingCommandNotes.clear();
}

// The /note banned typed-text stash (Dec 19, 2026 amendment): the
// command carries note text typed in the command bar, but the
// banned person is only picked afterwards, so the text waits here
// under the staffer's ID. The next Add tap from that staffer (the
// action step the ban pick lands on) saves it with no popup; View
// and Remove taps leave it in place, and it expires like the
// pending-add stash. Only the command door sets it — the button
// door's Add keeps its modal unless the staffer just typed text
// into /note banned, in which case saving that text IS the intent.
const pendingCommandNotes = new Map();

function setCommandNote(authorId, text) {
  pendingCommandNotes.set(authorId, { text, at: Date.now() });
}

function takeCommandNote(authorId) {
  const entry = pendingCommandNotes.get(authorId);
  if (!entry) return null;
  pendingCommandNotes.delete(authorId);
  if (Date.now() - entry.at > PENDING_ADD_TTL_MS) return null;
  return entry;
}

// Keep only the plain fields the submit needs — the live Attachment
// object belongs to an interaction that is already over.
function snapshotAttachment(att) {
  if (!att) return null;
  return {
    name: att.name || 'photo.png',
    url: att.url || null,
    size: att.size || 0,
    contentType: att.contentType || null,
  };
}

function isImageAttachment(att) {
  if (!att) return false;
  const ct = String(att.contentType || '').toLowerCase();
  if (ct) return IMAGE_CONTENT_TYPES.some((t) => ct.startsWith(t));
  const name = String(att.name || '').toLowerCase();
  return IMAGE_EXTENSIONS.some((ext) => name.endsWith(ext));
}

async function downloadAttachment(att) {
  if (!att || !att.url || typeof fetch !== 'function') return null;
  const res = await fetch(att.url).catch(() => null);
  if (!res || !res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

async function fetchModLogChannel(guild) {
  const channelId = config.channels && config.channels.modLog;
  if (!channelId || !guild) return null;
  return guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
}

// Attach an already-downloaded photo to a saved note: re-upload it
// onto the note's own Mod-And-Notes post (editing that post), then
// record the file name on the note. Returns true only when the post
// actually carries the file — the record never claims a photo that
// is not there.
async function attachPhotoToNote(interaction, userId, noteId, photo) {
  const data = loadNotes();
  const note = getNotes(data, userId).find((n) => n && n.id === noteId);
  if (!note || !note.postId) return false;
  const channel = await fetchModLogChannel(interaction.guild);
  if (!channel) return false;
  const msg = await channel.messages.fetch(note.postId).catch(() => null);
  if (!msg || typeof msg.edit !== 'function') return false;
  const tag = await targetTag(interaction, userId);
  const edited = await msg.edit({
    ...notePostPayload(tag, userId, { ...note, attachmentName: photo.name }),
    files: [new AttachmentBuilder(photo.buffer, { name: photo.name })],
  }).catch(() => null);
  if (!edited) return false;
  const fresh = loadNotes();
  if (setNoteAttachmentName(fresh, userId, noteId, photo.name)) saveNotes(fresh);
  return true;
}

// The button door's photo prompt: watch the Staff Controls thread
// for the staffer's next message carrying a file. One pending
// prompt per staffer — starting a new one supersedes the old, whose
// watcher then stands down without acting. A timeout is silent: the
// note simply stands text-only.
const pendingPhotoPrompts = new Map();
let photoPromptSeq = 0;

function hasPendingPhotoPrompt(authorId) {
  return pendingPhotoPrompts.has(authorId);
}

function clearPendingPhotoPrompts() {
  pendingPhotoPrompts.clear();
}

function firstAttachmentOf(msg) {
  const atts = msg && msg.attachments;
  if (!atts) return null;
  if (typeof atts.first === 'function') return atts.first() || null;
  if (typeof atts.values === 'function') return atts.values().next().value || null;
  return null;
}

function startPhotoPrompt({ interaction, userId, noteId, windowMs }) {
  const channel = interaction && interaction.channel;
  const authorId = interaction && interaction.user && interaction.user.id;
  if (!channel || typeof channel.awaitMessages !== 'function' || !authorId) return false;
  const token = (photoPromptSeq += 1);
  pendingPhotoPrompts.set(authorId, { token });
  const followUp = async (content) => {
    if (typeof interaction.followUp === 'function') {
      await interaction.followUp({ content, ephemeral: true }).catch(() => {});
    }
  };
  (async () => {
    try {
      const collected = await channel.awaitMessages({
        filter: (m) => Boolean(m && m.author && m.author.id === authorId
          && m.attachments && m.attachments.size > 0),
        max: 1,
        time: windowMs || PHOTO_PROMPT_WINDOW_MS,
      }).catch(() => null);
      const current = pendingPhotoPrompts.get(authorId);
      if (!current || current.token !== token) return; // superseded
      pendingPhotoPrompts.delete(authorId);
      const msg = collected && typeof collected.first === 'function' ? collected.first() : null;
      if (!msg) return; // window closed with no photo: no noise
      const att = firstAttachmentOf(msg);
      if (!att) return;
      if (!isImageAttachment(att)) {
        await followUp(`That file is not an image, so note #${noteId} stays text-only. Photos need to be png, jpg, gif or webp.`);
        return;
      }
      if (att.size && att.size > MAX_PHOTO_BYTES) {
        await followUp(`That photo is over Discord's 25 MB upload limit, so note #${noteId} stays text-only.`);
        return;
      }
      const buffer = await downloadAttachment(snapshotAttachment(att));
      if (!buffer) {
        await followUp(`I could not fetch that photo, so note #${noteId} stays text-only.`);
        return;
      }
      // The file is in hand: take the staffer's message down, then
      // put the photo on the note's own post.
      if (typeof msg.delete === 'function') await msg.delete().catch(() => {});
      const attached = await attachPhotoToNote(interaction, userId, noteId, {
        name: att.name || 'photo.png',
        buffer,
      });
      await followUp(attached
        ? `Photo attached to note #${noteId}.`
        : `I could not attach that photo to note #${noteId} — the note itself is saved.`);
    } catch (e) {
      console.error('[notes] photo prompt failed:', e.message);
    }
  })();
  return true;
}

// ─── Shared pieces (slash command + Staff Controls button flow) ────
// The add modal, built once and shown by both /note add and the
// button flow's Add action, so both doors submit through the same
// note:add:<userId> modal and the same handleNoteModal path.
function buildNoteModal(userId, tag) {
  return new ModalBuilder()
    .setCustomId(`note:add:${userId}`)
    .setTitle(`Note about ${tag}`.slice(0, 45))
    .addLabelComponents(labelForTextInput(
      new TextInputBuilder()
        .setCustomId('text')
        .setLabel('Note (never sent to them)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(NOTE_TEXT_MAX),
    ));
}

// The removal itself: drop the note from the store, take its
// Mod-And-Notes post down with it (best effort — a post deleted by
// hand never blocks the removal), and leave the one-line audit post.
// Returns the removed note, or null when there is no such note.
async function removeNoteEverywhere(interaction, userId, noteId) {
  const data = loadNotes();
  const removed = removeNote(data, userId, noteId);
  if (!removed) return null;
  saveNotes(data);
  if (removed.postId) {
    const channelId = config.channels && config.channels.modLog;
    const channel = channelId && interaction.guild
      ? interaction.guild.channels.cache.get(channelId)
        || await interaction.guild.channels.fetch(channelId).catch(() => null)
      : null;
    if (channel) {
      const msg = await channel.messages.fetch(removed.postId).catch(() => null);
      if (msg) await msg.delete().catch(() => {});
    }
  }
  const tag = await targetTag(interaction, userId);
  await postToModLog(interaction, {
    content: `Note #${removed.id} for ${tag} removed by ${interaction.user.tag}.`,
  });
  return removed;
}

// The system door onto the same store (Dec 26, 2026): a note filed
// by the bot itself, with no staffer and no interaction — the
// AutoMod sync (src/staff/automod-notes.js) files one for every
// blocked message. The save path is the same as every other door:
// the record lands in the store first, its copy posts to
// Mod-And-Notes with mentions off, and the post's ID is kept on
// the note so a removal takes the post down with it. The author
// is a label, not a person, so the note reads as a system record;
// nothing reaches the member, exactly like a staff-written note.
// Returns the saved note, or null when the filing was refused.
async function fileSystemNote({ guild, userId, authorTag, text }) {
  if (!guild || !ID_RE.test(String(userId || ''))) return null;
  const clean = String(text || '').trim();
  if (!clean) return null;
  const data = loadNotes();
  const note = addNote(data, {
    userId,
    authorId: null,
    authorTag: authorTag || 'System',
    text: clean,
    at: Date.now(),
    attachmentName: null,
  });
  saveNotes(data);
  const channel = await fetchModLogChannel(guild);
  if (channel) {
    const tag = await targetTagForGuild(guild, userId);
    const posted = await channel.send({
      ...notePostPayload(tag, userId, note),
      allowedMentions: { parse: [] },
    }).catch((e) => {
      console.error('[notes] system note post failed:', e.message);
      return null;
    });
    if (posted && posted.id) {
      const fresh = loadNotes();
      if (setNotePostId(fresh, userId, note.id, posted.id)) saveNotes(fresh);
    }
  }
  return note;
}

// ─── Handlers ───────────────────────────────────────────────────────
// The slash door (returned Dec 19, 2026, the owner's order: "needs a
// command and be easier to use"). Every subcommand takes the member
// through Discord's own person picker (a required User option) —
// no typed names, no pasted IDs on this door; the button door keeps
// its name/RSN/ID search. Remove answers with a select menu of the
// member's notes (newest first) instead of a typed note number.
async function noteCommand(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This command is for staff.', ephemeral: true });
    return;
  }
  const sub = interaction.options.getSubcommand();
  // The banned path has no member option: banned users are not in
  // the server to pick. It answers with the ban list instead. Note
  // text typed in the command waits in the command-note stash; the
  // Add tap after the pick saves it with no popup.
  if (sub === 'banned') {
    const typed = interaction.options.getString
      ? String(interaction.options.getString('note') || '').trim()
      : '';
    if (typed) setCommandNote(interaction.user.id, typed);
    await sendBanPicker(interaction);
    return;
  }
  const picked = interaction.options.getUser('member', true);
  const userId = picked.id;
  const tag = await targetTag(interaction, userId);

  if (sub === 'view') {
    const notes = getNotes(loadNotes(), userId);
    if (notes.length === 0) {
      await interaction.reply({ content: `${tag} has no notes.`, ephemeral: true });
      return;
    }
    await interaction.reply({ ...notesPayload(tag, notes), ephemeral: true });
    return;
  }

  if (sub === 'remove') {
    const notes = getNotes(loadNotes(), userId);
    if (notes.length === 0) {
      await interaction.reply({ content: `${tag} has no notes.`, ephemeral: true });
      return;
    }
    await interaction.reply({
      ...stepPayload(`Pick the note to remove for **${tag}**:`, [buildRemoveMenuRow(userId, notes)]),
      ephemeral: true,
    });
    return;
  }

  // sub === 'add' (Dec 19, 2026 amendment, the owner's ruling: "type
  // the note right in the command, no popup"): the text is a
  // required option on the command itself and submitting saves
  // immediately — no modal anywhere in this flow. The optional
  // photo still rides the command as an attachment option.
  const text = String(interaction.options.getString('note', true) || '').trim();
  if (!text) {
    await interaction.reply({ content: 'The note is empty — nothing was saved.', ephemeral: true });
    return;
  }
  const att = typeof interaction.options.getAttachment === 'function'
    ? interaction.options.getAttachment('photo')
    : null;
  await saveNoteNow(interaction, userId, text, { attachment: snapshotAttachment(att), door: 'slash' });
}

// The remove picker, shared by both doors: a select menu of the
// member's notes, newest first (number + text preview, date +
// author), capped at the menu's 25 options.
function buildRemoveMenuRow(userId, notes) {
  const options = notes.slice().sort((a, b) => b.id - a.id).slice(0, 25).map((n) => ({
    label: `#${n.id} — ${String(n.text || '').replace(/\s+/g, ' ').trim().slice(0, 70)}`.slice(0, 100),
    description: `${noteDate(n.at)} · by ${n.authorTag || 'unknown'}`.slice(0, 100),
    value: String(n.id),
  }));
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`note:rm:${userId}`)
      .setPlaceholder('Pick the note to remove')
      .addOptions(options),
  );
}

// The /note remove select: one pick runs the same removal as every
// other door (store, Mod-And-Notes post, audit line) and rewrites
// the picker message with the outcome.
async function handleNoteRemoveSelect(interaction) {
  const parts = String(interaction.customId || '').split(':');
  if (parts[0] !== 'note' || parts[1] !== 'rm') return false;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
  const userId = parts[2];
  if (!userId || !ID_RE.test(userId)) return true;
  const noteId = Number.parseInt(String((interaction.values || [])[0] || ''), 10);
  if (!Number.isInteger(noteId) || noteId < 1) return true;
  const removed = await removeNoteEverywhere(interaction, userId, noteId);
  if (!removed) {
    await interaction.update(stepPayload('That note is already gone.')).catch(() => {});
    return true;
  }
  const tag = await targetTag(interaction, userId);
  await interaction.update(stepPayload(`Removed note #${removed.id} for ${tag}.`)).catch(() => {});
  return true;
}

async function handleNoteModal(interaction) {
  const parts = String(interaction.customId || '').split(':');
  if (parts[0] !== 'note') return false;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
  // Only the add modal remains: the button door's old member-query
  // modal and remove-by-number modal were retired Dec 19, 2026 when
  // the button flow moved to the person picker and the shared
  // remove menu (Owner: the button was "too hard" — no typing).
  if (parts[1] !== 'add') return true;
  const userId = parts[2];
  if (!userId || !ID_RE.test(userId)) return true;
  await submitNoteAdd(interaction, userId);
  return true;
}

// The one save path every add lands on: settle the photo (when one
// rides along), save the note, post its copy to Mod-And-Notes,
// confirm privately. Callers: the note:add modal submit (button
// door), /note add itself (Dec 19, 2026 amendment — the text is
// typed in the command, no popup), and the Add button after a
// /note banned pick when text was typed in that command.
async function saveNoteNow(interaction, userId, text, opts = {}) {
  const tag = await targetTag(interaction, userId);
  const attachment = opts.attachment || null;
  const door = opts.door || null;

  // Settle the photo before anything is saved, so a bad file never
  // leaves a half-claim behind. Any failure leaves the note
  // text-only and is explained in the reply.
  let photoFile = null;
  let photoProblem = '';
  let deferred = false;
  if (attachment) {
    const att = attachment;
    if (!isImageAttachment(att)) {
      photoProblem = ' The photo was not attached: only image files (png, jpg, gif, webp) work.';
    } else if (att.size && att.size > MAX_PHOTO_BYTES) {
      photoProblem = " The photo was not attached: it is over Discord's 25 MB upload limit.";
    } else {
      // The download can outlast the modal's answer window, so the
      // reply is deferred first when the door supports it.
      if (typeof interaction.deferReply === 'function') {
        deferred = Boolean(await interaction.deferReply({ ephemeral: true }).then(() => true).catch(() => false));
      }
      const buffer = await downloadAttachment(att);
      if (buffer) photoFile = { name: att.name || 'photo.png', buffer };
      else photoProblem = ' The photo was not attached: I could not fetch the file.';
    }
  }

  const data = loadNotes();
  const note = addNote(data, {
    userId,
    authorId: interaction.user.id,
    authorTag: interaction.user.tag,
    text,
    at: Date.now(),
    attachmentName: photoFile ? photoFile.name : null,
  });
  saveNotes(data);
  const payload = { ...notePostPayload(tag, userId, note) };
  if (photoFile) payload.files = [new AttachmentBuilder(photoFile.buffer, { name: photoFile.name })];
  let posted = await postToModLog(interaction, payload);
  if (!posted && photoFile) {
    // The upload itself was refused (e.g. the file is still too
    // large for the channel): the note stands, the photo does not.
    photoFile = null;
    photoProblem = ' The photo was not attached: Discord refused the upload.';
    posted = await postToModLog(interaction, {
      ...notePostPayload(tag, userId, { ...note, attachmentName: null }),
    });
  }
  {
    const fresh = loadNotes();
    let dirty = false;
    if (posted && posted.id) dirty = setNotePostId(fresh, userId, note.id, posted.id);
    // If a photo was attempted but did not land on a post, the
    // record must not claim one.
    if (attachment && !photoFile) {
      dirty = setNoteAttachmentName(fresh, userId, note.id, null) || dirty;
    }
    if (dirty) saveNotes(fresh);
  }

  // Button door: no attachment can ride a modal, so after the save
  // the staffer is prompted to post the photo in this thread.
  let promptText = '';
  if (!photoFile && !photoProblem && door === 'button') {
    promptText = ' To add a photo, post it as your next message here within 2 minutes'
      + ' — I will attach it to the note and take your message down.';
  }
  const replyContent = `Note #${note.id} saved for ${tag}.`
    + (photoFile ? ` Photo attached: ${photoFile.name}.` : '')
    + photoProblem + promptText;
  if (deferred && typeof interaction.editReply === 'function') {
    await interaction.editReply({ content: replyContent });
  } else {
    await interaction.reply({ content: replyContent, ephemeral: true });
  }
  if (promptText) {
    startPhotoPrompt({ interaction, userId, noteId: note.id });
  }
}

// The note:add modal submit (button door only since the Dec 19,
// 2026 amendment took the popup out of the command door): read the
// typed text and run the shared save.
async function submitNoteAdd(interaction, userId) {
  const text = interaction.fields.getTextInputValue('text');
  const pending = takePendingAdd(interaction.user.id, userId);
  await saveNoteNow(interaction, userId, text, {
    attachment: pending ? pending.attachment : null,
    door: pending ? pending.door : null,
  });
}

// ─── Staff Controls button flow ─────────────────────────────────────
// The Notes button on the Staff Controls panel (the owner's ruling,
// Dec 11, 2026: button tool on Staff Controls only — nothing in
// modmail). The panel handler gates isStaff before dispatching, and
// every step here gates again, exactly like /note: a forwarded
// component id gains a non-staff member nothing. The flow (Dec 19,
// 2026, same shape as the slash door so staff learn it once): tap →
// Discord's person picker (note:pickmember, no typing) → per-member
// action buttons (note:act:…) → Add opens the same note:add modal
// the slash command uses, View answers with the same notes embed,
// Remove shows the same note picker menu as /note remove. The old
// type-a-name modal and remove-by-number modal were retired the
// same day (Owner: the button was "too hard").
async function openNotesPicker(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true });
    return;
  }
  const row = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId('note:pickmember')
      .setPlaceholder('Pick the person')
      .setMaxValues(1),
  );
  const banRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('note:banned').setLabel('Banned users').setStyle(ButtonStyle.Secondary),
  );
  await interaction.reply({
    ...stepPayload('Staff notes — pick the person:', [row, banRow]),
    ephemeral: true,
  });
}

// The per-person action step, shared by the member pick and the
// banned pick: hand back the Add / View / Remove buttons in place
// of the picker (all ephemeral).
function buildActionRow(userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`note:act:add:${userId}`).setLabel('Add note').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`note:act:view:${userId}`).setLabel('View notes').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`note:act:remove:${userId}`).setLabel('Remove a note').setStyle(ButtonStyle.Danger),
  );
}

async function showActionStep(interaction, userId) {
  const tag = await targetTag(interaction, userId);
  await interaction.update(
    stepPayload(`Notes for **${tag}** — pick an action.`, [buildActionRow(userId)]),
  ).catch(() => {});
  return true;
}

// The person pick: hand back the per-member action buttons in place
// of the picker (all ephemeral), exactly the step the old query
// modal produced.
async function handleNoteMemberSelect(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
  const userId = String((interaction.values || [])[0] || '');
  if (!ID_RE.test(userId)) return true;
  return showActionStep(interaction, userId);
}

// ─── Banned users ───────────────────────────────────────────────────
// Banned people are exactly who staff need lasting notes on (why
// banned, never unban), but they are not in the server, so neither
// person picker can reach them. Both doors carry a banned path
// alongside the member pick: the server's ban list as a select
// menu (name, plus the ban reason when there is one), and a pick
// lands on the same action step as a member pick — the notes are
// keyed by user ID in the same store, so they persist while the
// person is banned and follow them automatically if they are ever
// unbanned and rejoin.
async function fetchBanList(guild) {
  if (!guild || !guild.bans || typeof guild.bans.fetch !== 'function') return null;
  const bans = await guild.bans.fetch().catch((e) => {
    console.error('[notes] ban list fetch failed:', e.message);
    return null;
  });
  if (!bans) return null;
  const list = [];
  bans.forEach((ban) => {
    if (ban && ban.user && ban.user.id) {
      list.push({ id: ban.user.id, tag: ban.user.tag || ban.user.username || ban.user.id, reason: ban.reason || '' });
    }
  });
  return list.sort((a, b) => a.tag.toLowerCase().localeCompare(b.tag.toLowerCase()));
}

async function sendBanPicker(interaction) {
  const bans = await fetchBanList(interaction.guild);
  if (bans === null) {
    await interaction.reply({ content: 'I could not read the ban list. Try again in a moment.', ephemeral: true });
    return;
  }
  if (bans.length === 0) {
    await interaction.reply({ content: 'There are no banned users.', ephemeral: true });
    return;
  }
  const options = bans.slice(0, 25).map((b) => ({
    label: b.tag.slice(0, 100),
    description: (b.reason ? `Ban reason: ${b.reason}` : 'No reason recorded').slice(0, 100),
    value: b.id,
  }));
  const row = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('note:bansel')
      .setPlaceholder('Pick the banned user')
      .addOptions(options),
  );
  const extra = bans.length > 25 ? ` Showing the first 25 of ${bans.length}.` : '';
  await interaction.reply({
    ...stepPayload(`Banned users — pick the person:${extra}`, [row]),
    ephemeral: true,
  });
}

async function handleBanSelect(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
  const userId = String((interaction.values || [])[0] || '');
  if (!ID_RE.test(userId)) return true;
  return showActionStep(interaction, userId);
}

async function handleNoteButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  if (parts[0] !== 'note') return false;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
  // The Banned users button beside the person picker.
  if (parts[1] === 'banned') {
    await sendBanPicker(interaction);
    return true;
  }
  if (parts[1] !== 'act') return false;
  const action = parts[2];
  const userId = parts[3];
  if (!userId || !ID_RE.test(userId)) return true;
  const tag = await targetTag(interaction, userId);
  if (action === 'view') {
    const notes = getNotes(loadNotes(), userId);
    if (notes.length === 0) {
      await interaction.reply({ content: `${tag} has no notes.`, ephemeral: true });
      return true;
    }
    await interaction.reply({ ...notesPayload(tag, notes), ephemeral: true });
    return true;
  }
  if (action === 'add') {
    // Text typed into /note banned rides the stash: save it right
    // here, no popup (Dec 19, 2026 amendment).
    const cmdNote = takeCommandNote(interaction.user.id);
    if (cmdNote) {
      await saveNoteNow(interaction, userId, cmdNote.text, { attachment: null, door: 'slash' });
      return true;
    }
    // Otherwise the modal: Discord buttons cannot take typed text
    // without one — a platform limit, not a choice (on record in
    // the Dec 19, 2026 report). Mark the door before it opens: the
    // shared submit reads it and, with no photo stashed, offers
    // the post-the-photo prompt this flow uses instead (modals
    // cannot take uploads).
    setPendingAdd(interaction.user.id, userId, { door: 'button', attachment: null });
    await interaction.showModal(buildNoteModal(userId, tag));
    return true;
  }
  if (action === 'remove') {
    const notes = getNotes(loadNotes(), userId);
    if (notes.length === 0) {
      await interaction.reply({ content: `${tag} has no notes.`, ephemeral: true });
      return true;
    }
    await interaction.reply({
      ...stepPayload(`Pick the note to remove for **${tag}**:`, [buildRemoveMenuRow(userId, notes)]),
      ephemeral: true,
    });
    return true;
  }
  return true;
}

// The slash command (one door of two onto this store; the other
// is the Staff Controls Notes button). /note was removed in the
// Dec 14, 2026 restructure and returned Dec 19, 2026 at the owner's
// order ("needs a command and be easier to use"), rebuilt around
// Discord's person picker and a select-menu remove.
const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('note')
      .setDescription('Staff notes about members (staff only, always private)')
      .addSubcommand((s) => s
        .setName('add')
        .setDescription('Add a note about a member')
        .addUserOption((o) => o.setName('member').setDescription('Who the note is about').setRequired(true))
        .addStringOption((o) => o.setName('note').setDescription('The note — typed here, saved on submit, no popup').setRequired(true).setMaxLength(4000))
        .addAttachmentOption((o) => o.setName('photo').setDescription('Optional photo to attach to the note').setRequired(false)))
      .addSubcommand((s) => s
        .setName('view')
        .setDescription("See a member's notes")
        .addUserOption((o) => o.setName('member').setDescription('Whose notes to see').setRequired(true)))
      .addSubcommand((s) => s
        .setName('remove')
        .setDescription('Remove one of a member\'s notes')
        .addUserOption((o) => o.setName('member').setDescription('Whose note to remove').setRequired(true)))
      .addSubcommand((s) => s
        .setName('banned')
        .setDescription('Notes on a banned user (pick from the ban list)')
        .addStringOption((o) => o.setName('note').setDescription('Optional: note text — Add after the pick saves this, no popup').setRequired(false).setMaxLength(4000))),
    run: noteCommand,
  },
];

module.exports = {
  commands,
  handleNoteModal,
  handleNoteRemoveSelect,
  handleNoteMemberSelect,
  handleBanSelect,
  sendBanPicker,
  fetchBanList,
  openNotesPicker,
  handleNoteButton,
  fileSystemNote,
  targetTagForGuild,
  // For tests.
  NOTES_FILE,
  emptyNotes,
  validNotes,
  addNote,
  getNotes,
  removeNote,
  setNotePostId,
  setNoteAttachmentName,
  resolveMemberQuery,
  notesEmbed,
  notePostEmbed,
  notesPayload,
  notePostPayload,
  stepPayload,
  noteCommand,
  MAX_PHOTO_BYTES,
  PENDING_ADD_TTL_MS,
  PHOTO_PROMPT_WINDOW_MS,
  setPendingAdd,
  takePendingAdd,
  clearPendingAdds,
  snapshotAttachment,
  isImageAttachment,
  attachPhotoToNote,
  startPhotoPrompt,
  hasPendingPhotoPrompt,
  clearPendingPhotoPrompts,
};
