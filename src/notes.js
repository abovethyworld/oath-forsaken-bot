// Staff notes: private notes about members, staff-only, never sent to
// the member. Built to the design sketched Dec 3, 2026 (memory
// 2026-12-03): /note add/view/remove, notes keyed to the member's
// Discord ID, the member found by name search (Discord names + linked
// RSNs, reusing the RSN Lookup matcher) or by pasting their Discord
// ID, and every note saved with its author and timestamp. Notes
// REPLACE the strike system (the owner's ruling Dec 9, 2026; strikes were
// removed Dec 11, 2026) — a note is a record for staff, not a step on
// a ladder, and nothing about a note ever reaches the member.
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
const path = require('node:path');
const {
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
} = require('discord.js');
const config = require('./config');
const store = require('./store');
const { ZAMORAK_RED, isStaff } = require('./utils');
const { findMatches } = require('./rsn-lookup');

const NOTES_FILE = path.join(__dirname, '..', 'data', 'staff-notes.json');
const LINKS_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');
const NOTE_TEXT_MAX = 1500;
const ID_RE = /^\d{17,20}$/;

// ─── Storage ────────────────────────────────────────────────────────
// Shape: { nextId: 1, byUser: { [userId]: [note, ...] } } with note =
// { id, authorId, authorTag, text, at, postId }. Notes are stored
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

function addNote(data, { userId, authorId, authorTag, text, at }) {
  const note = {
    id: data.nextId,
    authorId,
    authorTag: authorTag || '',
    text: String(text || '').trim(),
    at: at || Date.now(),
    postId: null,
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

// ─── Member lookup (Dec 3 design: name search or pasted ID) ────────
// The RSN Lookup matcher covers linked RSNs and the Discord names of
// linked members; members with no link record are matched on their
// Discord names directly, so a note can be filed about anyone in the
// server. A pasted Discord ID always works, member or not.
function loadLinks() {
  const d = store.loadJsonSafe(LINKS_FILE, () => ({}));
  return d && typeof d === 'object' ? d : {};
}

function foldName(s) {
  return String(s || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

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
  const blocks = sorted.map((n) => `**#${n.id}** — ${n.authorTag || 'unknown'} · ${noteDate(n.at)}\n${n.text}`);
  let hidden = 0;
  let body = '';
  for (const b of blocks) {
    const next = body ? `${body}\n\n${b}` : b;
    if (next.length > 3900) { hidden += 1; continue; }
    body = next;
  }
  if (hidden > 0) body += `\n\n*…and ${hidden} older note${hidden === 1 ? '' : 's'} not shown. The full list is on file.*`;
  return new EmbedBuilder()
    .setTitle(`Notes for ${targetTag} (${notes.length})`)
    .setDescription(body || 'No notes.')
    .setColor(ZAMORAK_RED);
}

function notePostEmbed(targetTag, userId, note) {
  return new EmbedBuilder()
    .setTitle(`Note #${note.id}: ${targetTag}`)
    .setDescription(note.text)
    .addFields({ name: 'About', value: `<@${userId}>`, inline: true },
      { name: 'By', value: note.authorTag || 'unknown', inline: true })
    .setColor(ZAMORAK_RED)
    .setTimestamp(new Date(note.at));
}

async function targetTag(interaction, userId) {
  const member = interaction.guild && interaction.guild.members
    ? interaction.guild.members.cache.get(userId)
    : null;
  if (member) return member.user.tag;
  const user = await interaction.client.users.fetch(userId).catch(() => null);
  return user ? user.tag : userId;
}

// Shared first step for all three subcommands: resolve the member
// option to one Discord ID, or answer with why not and return null.
async function resolveOrReply(interaction, query) {
  const res = resolveMemberQuery(query, loadLinks(), membersByIdOf(interaction.guild));
  if (res.status === 'id' || res.status === 'one') return res.userId;
  if (res.status === 'many') {
    const lines = res.candidates.slice(0, 5).map((c) => {
      const rsn = c.activeRsn ? ` (RSN: ${c.activeRsn})` : '';
      return `• ${c.displayName || c.userId}${rsn} — \`${c.userId}\``;
    });
    await interaction.reply({
      content: `That name matches more than one member. Run it again with the exact name, or paste their Discord ID:\n${lines.join('\n')}`,
      ephemeral: true,
    });
    return null;
  }
  await interaction.reply({
    content: `No member matches "${String(query || '').trim()}". Try their Discord name, a linked RSN, or paste their Discord ID.`,
    ephemeral: true,
  });
  return null;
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

// ─── Shared pieces (slash command + Staff Controls button flow) ────
// The add modal, built once and shown by both /note add and the
// button flow's Add action, so both doors submit through the same
// note:add:<userId> modal and the same handleNoteModal path.
function buildNoteModal(userId, tag) {
  return new ModalBuilder()
    .setCustomId(`note:add:${userId}`)
    .setTitle(`Note about ${tag}`.slice(0, 45))
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('text')
        .setLabel('Note (staff only, never sent to them)')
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

// ─── Handlers ───────────────────────────────────────────────────────
async function noteCommand(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This command is for staff.', ephemeral: true });
    return;
  }
  const sub = interaction.options.getSubcommand();
  const query = interaction.options.getString('member', true);

  if (sub === 'view') {
    const userId = await resolveOrReply(interaction, query);
    if (!userId) return;
    const notes = getNotes(loadNotes(), userId);
    if (notes.length === 0) {
      const tag = await targetTag(interaction, userId);
      await interaction.reply({ content: `${tag} has no notes.`, ephemeral: true });
      return;
    }
    const tag = await targetTag(interaction, userId);
    await interaction.reply({ embeds: [notesEmbed(tag, notes)], ephemeral: true });
    return;
  }

  if (sub === 'remove') {
    const userId = await resolveOrReply(interaction, query);
    if (!userId) return;
    const noteId = interaction.options.getInteger('number', true);
    const removed = await removeNoteEverywhere(interaction, userId, noteId);
    if (!removed) {
      await interaction.reply({ content: `No note #${noteId} for that member. Run /note view to see the numbers.`, ephemeral: true });
      return;
    }
    const tag = await targetTag(interaction, userId);
    await interaction.reply({ content: `Removed note #${removed.id} for ${tag}.`, ephemeral: true });
    return;
  }

  // sub === 'add': the note text goes in a modal (long notes need the
  // room, and the modal keeps the text out of the command line).
  const userId = await resolveOrReply(interaction, query);
  if (!userId) return;
  const tag = await targetTag(interaction, userId);
  await interaction.showModal(buildNoteModal(userId, tag));
}

async function handleNoteModal(interaction) {
  const parts = String(interaction.customId || '').split(':');
  if (parts[0] !== 'note') return false;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
  // Staff Controls button flow: the member-query modal. Resolve the
  // typed name/RSN/ID exactly like the slash command does, then hand
  // back the per-member action buttons (all ephemeral).
  if (parts[1] === 'pick') {
    const query = interaction.fields.getTextInputValue('member');
    const userId = await resolveOrReply(interaction, query);
    if (!userId) return true;
    const tag = await targetTag(interaction, userId);
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`note:act:add:${userId}`).setLabel('Add note').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`note:act:view:${userId}`).setLabel('View notes').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`note:act:remove:${userId}`).setLabel('Remove a note').setStyle(ButtonStyle.Danger),
    );
    await interaction.reply({
      content: `Notes for **${tag}** — pick an action. Remove asks for the note number (shown by View notes).`,
      components: [row],
      ephemeral: true,
    });
    return true;
  }
  // Staff Controls button flow: the remove-by-number modal.
  if (parts[1] === 'remove') {
    const userId = parts[2];
    if (!userId || !ID_RE.test(userId)) return true;
    const raw = interaction.fields.getTextInputValue('number');
    const noteId = Number.parseInt(String(raw || '').trim(), 10);
    if (!Number.isInteger(noteId) || noteId < 1) {
      await interaction.reply({ content: `"${String(raw || '').trim()}" is not a note number. View the notes to see the numbers.`, ephemeral: true });
      return true;
    }
    const removed = await removeNoteEverywhere(interaction, userId, noteId);
    if (!removed) {
      await interaction.reply({ content: `No note #${noteId} for that member. Run /note view to see the numbers.`, ephemeral: true });
      return true;
    }
    const tag = await targetTag(interaction, userId);
    await interaction.reply({ content: `Removed note #${removed.id} for ${tag}.`, ephemeral: true });
    return true;
  }
  if (parts[1] !== 'add') return true;
  const userId = parts[2];
  if (!userId || !ID_RE.test(userId)) return true;
  const text = interaction.fields.getTextInputValue('text');
  const tag = await targetTag(interaction, userId);
  const data = loadNotes();
  const note = addNote(data, {
    userId,
    authorId: interaction.user.id,
    authorTag: interaction.user.tag,
    text,
    at: Date.now(),
  });
  saveNotes(data);
  const posted = await postToModLog(interaction, { embeds: [notePostEmbed(tag, userId, note)] });
  if (posted && posted.id) {
    const fresh = loadNotes();
    if (setNotePostId(fresh, userId, note.id, posted.id)) saveNotes(fresh);
  }
  await interaction.reply({ content: `Note #${note.id} saved for ${tag}.`, ephemeral: true });
  return true;
}

// ─── Staff Controls button flow ─────────────────────────────────────
// The Notes button on the Staff Controls panel (the owner's ruling,
// Dec 11, 2026: button tool on Staff Controls only — nothing in
// modmail). The panel handler gates isStaff before dispatching, and
// every step here gates again, exactly like /note: a forwarded
// component id gains a non-staff member nothing. The flow: tap →
// member query modal (note:pick, same resolver as the slash command)
// → per-member action buttons (note:act:…) → Add opens the same
// note:add modal the slash command uses, View answers with the same
// notes embed, Remove asks for the note number in a modal and runs
// the same removal as /note remove.
async function openNotesPicker(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true });
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId('note:pick')
    .setTitle('Staff notes')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('member')
        .setLabel('Member: Discord name, linked RSN, or ID')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(100),
    ));
  await interaction.showModal(modal);
}

async function handleNoteButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  if (parts[0] !== 'note' || parts[1] !== 'act') return false;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This is for staff.', ephemeral: true }).catch(() => {});
    return true;
  }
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
    await interaction.reply({ embeds: [notesEmbed(tag, notes)], ephemeral: true });
    return true;
  }
  if (action === 'add') {
    await interaction.showModal(buildNoteModal(userId, tag));
    return true;
  }
  if (action === 'remove') {
    const modal = new ModalBuilder()
      .setCustomId(`note:remove:${userId}`)
      .setTitle(`Remove a note: ${tag}`.slice(0, 45))
      .addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('number')
          .setLabel('Note number (shown by View notes)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10),
      ));
    await interaction.showModal(modal);
    return true;
  }
  return true;
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('note')
      .setDescription('Staff notes about members (Staff only)')
      .addSubcommand((c) => c.setName('add').setDescription('Add a private staff note about a member')
        .addStringOption((o) => o.setName('member').setDescription('Discord name, linked RSN, or Discord ID').setRequired(true)))
      .addSubcommand((c) => c.setName('view').setDescription("See a member's staff notes")
        .addStringOption((o) => o.setName('member').setDescription('Discord name, linked RSN, or Discord ID').setRequired(true)))
      .addSubcommand((c) => c.setName('remove').setDescription('Remove one staff note by its number')
        .addStringOption((o) => o.setName('member').setDescription('Discord name, linked RSN, or Discord ID').setRequired(true))
        .addIntegerOption((o) => o.setName('number').setDescription('The note number shown by /note view').setRequired(true).setMinValue(1))),
    run: noteCommand,
  },
];

module.exports = {
  commands,
  handleNoteModal,
  openNotesPicker,
  handleNoteButton,
  // For tests.
  NOTES_FILE,
  emptyNotes,
  validNotes,
  addNote,
  getNotes,
  removeNote,
  setNotePostId,
  resolveMemberQuery,
  notesEmbed,
  notePostEmbed,
  noteCommand,
};
