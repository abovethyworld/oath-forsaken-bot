// Transcript finder (BOT-6, Dec 21, 2026): staff-only search over
// the combined conversation store, opened from the Staff Controls
// panel ("Find a transcript"). A staffer picks a member, sees their
// past Contact Staff / modmail conversations (date, door, open or
// closed), picks one, and its transcript posts in the Staff Controls
// thread as a file, the same shape Mod-Log gets at close.
//
// Read-only. It reads three existing stores and writes nothing:
//   - data/conversations.json (open records, via conversations.loadStore)
//   - data/conversations-log.json (the engine's transcript log, via
//     conversations.loadLog)
//   - data/modmail-log.json (the old modmail log; same per-user line
//     shape, no thread ids - conversations there are split on their
//     "Conversation opened" system lines)
// No new data format, no member-facing surface, no pings. Every step
// is staff-gated, and the panel lives only in the Staff Controls
// thread, so nothing here can surface in Staff-Chat or to members.
const fs = require('node:fs');
const path = require('node:path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
} = require('discord.js');
const { isStaff } = require('../utils');
const { loadJsonSafe } = require('../store');
const layouts = require('../layouts');
const conversations = require('./conversations');
const modmail = require('./modmail');

const OLD_LOG_FILE = path.join(__dirname, '..', '..', 'data', 'modmail-log.json');
const MAX_LISTED = 25;

const TEXT = {
  staffOnly: 'That is for staff only.',
  unavailable: 'The transcript log could not be read right now.',
  none: (name) => `No Contact Staff conversations on file for ${name}.`,
  listHeader: (name, n) => `Contact Staff conversations for ${name} (${n}):`,
  more: (n) => `Showing the newest ${MAX_LISTED} of ${n}.`,
  posted: (label) => `Transcript: ${label}`,
};

// ---- Pure core ------------------------------------------------------

// Split one user's log lines into conversations. A new conversation
// starts at each "Conversation opened" system line; lines before the
// first opened line (an old log's tail) form a segment of their own.
// The thread id is taken from any line in the segment that carries
// one (the engine log stamps every line; the old log stamps none).
function segmentsFor(entries) {
  const segs = [];
  let cur = null;
  for (const e of entries || []) {
    if (!e || typeof e !== 'object') continue;
    const isOpen = e.from === 'system' && typeof e.text === 'string' && e.text.startsWith('Conversation opened');
    if (isOpen || !cur) {
      cur = { threadId: null, entries: [] };
      segs.push(cur);
    }
    if (e.threadId && !cur.threadId) cur.threadId = String(e.threadId);
    cur.entries.push(e);
  }
  return segs;
}

const KIND_LABELS = {
  report: 'Report',
  inquiry: 'Inquiry',
  claim: 'Claim',
  member: 'Become a Member',
};

// The door label for one conversation: the live record when the
// conversation is still open (its door and kind are exact), else
// what the opening log line carries - the kind for panel doors,
// "by staff" for staff-opened, and a plain DM otherwise (the old
// modmail log only ever held DM conversations).
function doorLabel(seg, openRec) {
  if (openRec) {
    if (openRec.door === 'panel') return KIND_LABELS[openRec.kind] || 'Contact Staff panel';
    if (openRec.door === 'staff') return 'Opened by staff';
    return 'DM';
  }
  const open = seg.entries.find((e) => e.from === 'system' && typeof e.text === 'string' && e.text.startsWith('Conversation opened'));
  if (open) {
    const m = /\(by ([^,)]+)(?:, ([^)]+))?\)/.exec(open.text);
    if (m) {
      if (m[2] && KIND_LABELS[m[2].trim()]) return KIND_LABELS[m[2].trim()];
      if (m[1].trim() === 'staff') return 'Opened by staff';
    }
  }
  return 'DM';
}

// One member's conversations across both logs, newest first. Each:
// { threadId, openedAt, lastAt, door, open, entries }.
function listConversations({ engineEntries = [], oldEntries = [], openRecords = [] } = {}, userId) {
  const byThread = new Map();
  for (const rec of openRecords || []) {
    // A soft-closed record (Dec 26, 2026) still stands in the
    // store; it does not make its conversation "Open" here.
    if (rec && rec.userId === String(userId) && rec.threadId && !conversations.isClosedRecord(rec)) byThread.set(String(rec.threadId), rec);
  }
  const out = [];
  for (const entries of [engineEntries, oldEntries]) {
    for (const seg of segmentsFor(entries)) {
      if (!seg.entries.length) continue;
      const openRec = seg.threadId ? byThread.get(seg.threadId) : null;
      const first = seg.entries[0];
      const last = seg.entries[seg.entries.length - 1];
      out.push({
        threadId: seg.threadId,
        openedAt: openRec && Number.isFinite(openRec.openedAt) ? openRec.openedAt : (Number.isFinite(first.at) ? first.at : null),
        lastAt: Number.isFinite(last.at) ? last.at : null,
        door: doorLabel(seg, openRec),
        open: !!openRec,
        entries: seg.entries,
      });
    }
  }
  out.sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
  return out;
}

function fmtDate(at) {
  if (!Number.isFinite(at)) return 'Unknown date';
  return new Date(at).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
}

function listLine(conv) {
  return `${fmtDate(conv.openedAt)} · ${conv.door} · ${conv.open ? 'Open' : 'Closed'}`;
}

// The transcript text for one conversation, in the exact shape the
// engine posts to Mod-Log at close (modmail.buildTranscript). An
// open conversation has no close yet: buildTranscript would print
// "Closed: Unknown / Closed by: Staff", so those two header lines
// are swapped for the plain fact.
function transcriptFor(conv, { username, userId } = {}) {
  const text = modmail.buildTranscript({
    username,
    userId,
    entries: conv.entries,
    openedAt: conv.openedAt,
    closedAt: conv.open ? null : conv.lastAt,
    closedBy: undefined,
  });
  if (!conv.open) return text;
  return text
    .replace('Closed: Unknown', 'Still open')
    .replace('Closed by: Staff\n', '');
}

// ---- Live readers ---------------------------------------------------

function loadOldLog() {
  if (!fs.existsSync(OLD_LOG_FILE)) return {};
  const raw = loadJsonSafe(OLD_LOG_FILE, () => null, (v) => v && typeof v === 'object' && !Array.isArray(v));
  return raw || {};
}

// Throws when the engine log is unavailable, so the finder answers
// "could not be read", never a false "none on file".
function gather(userId) {
  if (!conversations.logAvailable()) {
    conversations.loadLog();
    throw new Error('conversation log unavailable');
  }
  const engine = conversations.loadLog();
  const old = loadOldLog();
  const state = conversations.loadStore();
  return listConversations({
    engineEntries: Array.isArray(engine[String(userId)]) ? engine[String(userId)] : [],
    oldEntries: Array.isArray(old[String(userId)]) ? old[String(userId)] : [],
    openRecords: Object.values(state.conversations || {}),
  }, userId);
}

async function memberName(interaction, userId) {
  const member = interaction.guild
    ? await interaction.guild.members.fetch(userId).catch(() => null)
    : null;
  if (member) return member.user.username;
  const user = await interaction.client.users.fetch(userId).catch(() => null);
  return user ? user.username : String(userId);
}

// ---- Handlers ---------------------------------------------------------

async function openFinderPicker(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  await interaction.reply(finderPickerPayload());
}

// The person picker, through the layout store ("Staff Controls —
// Transcript Finder Picker"). The pick updates this same message
// with plain content, so the style is pinned.
function finderPickerPayload() {
  const row = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId('tfinder:pick')
      .setPlaceholder('Pick the person')
      .setMaxValues(1),
  );
  return layouts.applyLayout('Staff Controls — Transcript Finder Picker',
    { content: 'Whose conversations?', components: [row], ephemeral: true }, { editsInPlace: true });
}

async function handleFinderMemberSelect(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.values && interaction.values[0];
  if (!userId) return;
  let convs = null;
  try { convs = gather(userId); } catch { convs = null; }
  if (!convs) {
    await interaction.update({ content: TEXT.unavailable, components: [] }).catch(async () => {
      await interaction.reply({ content: TEXT.unavailable, ephemeral: true });
    });
    return;
  }
  const name = await memberName(interaction, userId);
  if (!convs.length) {
    await interaction.update({ content: TEXT.none(name), components: [] });
    return;
  }
  const shown = convs.slice(0, MAX_LISTED);
  const lines = [TEXT.listHeader(name, convs.length), ...shown.map(listLine)];
  if (convs.length > shown.length) lines.push(TEXT.more(convs.length));
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`tfinder:conv:${userId}`)
    .setPlaceholder('Pick a conversation to read')
    .setMaxValues(1)
    .addOptions(shown.map((c, i) => ({ label: listLine(c).slice(0, 100), value: String(i) })));
  await interaction.update({ content: lines.join('\n'), components: [new ActionRowBuilder().addComponents(menu)] });
}

async function handleFinderConvSelect(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.customId.split(':')[2];
  const idx = Number(interaction.values && interaction.values[0]);
  let convs = null;
  try { convs = gather(userId); } catch { convs = null; }
  if (!convs || !Number.isInteger(idx) || !convs[idx]) {
    await interaction.update({ content: TEXT.unavailable, components: [] }).catch(() => {});
    return;
  }
  const conv = convs[idx];
  const name = await memberName(interaction, userId);
  const text = transcriptFor(conv, { username: name, userId });
  const safe = String(name).replace(/[^\w-]+/g, '_');
  const day = Number.isFinite(conv.lastAt) ? new Date(conv.lastAt).toISOString().slice(0, 10) : 'unknown';
  const file = new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: `conversation-${safe}-${day}.md` });
  await interaction.update({ content: TEXT.posted(listLine(conv)), components: [] }).catch(() => {});
  await interaction.followUp({ content: TEXT.posted(listLine(conv)), files: [file] });
}

module.exports = {
  TEXT,
  MAX_LISTED,
  segmentsFor,
  doorLabel,
  listConversations,
  listLine,
  transcriptFor,
  openFinderPicker,
  finderPickerPayload,
  handleFinderMemberSelect,
  handleFinderConvSelect,
};
