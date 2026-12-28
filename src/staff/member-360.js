// Member 360 (Dec 19, 2026; overnight betterment scan item 3, the owner's
// ruling the same day: "staff-only, built from existing stores,
// nothing new shown to members"). One private staff card with
// everything the bot already holds about one person, so staff stop
// hopping between the profile card, the notes view, the RSN lookup,
// the membership records and the departed registry.
//
// Flow (every step ephemeral, every step staff-gated with the same
// isStaff check the notes flow uses):
//   Staff Controls "Member 360" button (m360:open)
//     -> Discord's person picker (m360:pick, the notes flow's shape:
//        a native User Select, never a typed ID - ruling Dec 18, 2026)
//     -> the card, with two buttons:
//          m360:notes:<id> -> the notes module's own View path
//                             (note:act:view:<id>, src/staff/notes.js)
//          m360:mm:<id>    -> the conversation engine's staff start door
//                             (handleStartSelect, src/conversations/conversations.js):
//                             the confirm card naming this person
//
// The card is assembled by buildCardData(userId, readers): pure, so
// tests drive it with fixture readers. Each field calls only its
// own reader inside its own try, so a missing or unreadable store
// degrades that one field to "Unavailable" and never the card.
// liveReaders() wires each field to the owning module's reader.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../config');
const store = require('../store');
const rsnLinks = require('../rsn-links');
const tenure = require('../ranks/tenure');
const departed = require('../leavers/departed');
const { ZAMORAK_RED, MONTH_MS, DAY_MS, isStaff } = require('../utils');
const layouts = require('../layouts');

const ID_RE = /^\d{17,20}$/;

const TEXT = {
  staffOnly: 'This is for staff.',
  pickPrompt: 'Member 360 — pick the person:',
  pickPlaceholder: 'Pick the person',
  title: (name) => `Member 360: ${name}`,
  viewNotes: 'View Notes',
  startModmail: 'Start Modmail',
  unavailable: 'Unavailable (could not read the store)',
  noRecord: 'No record',
  noRsns: 'No RSNs linked',
  noRank: 'No rank held',
  noTime: 'no time banked',
  noNotes: 'No notes',
  noModmail: 'None',
  notInServer: 'Not in the server',
  noActivity: 'No activity recorded',
};

// ─── Plain-word helpers ─────────────────────────────────────────────
function fmtDate(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York',
  });
}

// 'YYYY-MM-DD' day keys (the activity store's grain) are UTC days.
function fmtDayKey(dk) {
  if (typeof dk !== 'string') return null;
  const t = Date.parse(`${dk}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// Banked time in plain words: days under a month, months under a
// year, then years and months.
function durationWords(ms) {
  if (!(ms > 0)) return null;
  const months = Math.floor(ms / MONTH_MS);
  if (months < 1) return plural(Math.max(1, Math.floor(ms / DAY_MS)), 'day');
  if (months < 12) return plural(months, 'month');
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest ? `${plural(years, 'year')} ${plural(rest, 'month')}` : plural(years, 'year');
}

function firstLine(text, max = 120) {
  const line = String(text || '').split('\n').map((s) => s.trim()).find(Boolean) || '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function capital(word) {
  const s = String(word || '');
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function roleSet(roleIds) {
  if (roleIds instanceof Set) return roleIds;
  return new Set(Array.isArray(roleIds) ? roleIds : []);
}

// Stated-badge ids (src/teams.js BADGES) folded to the card's two
// marks: every iron mode is iron, main is main.
const IRON_BADGES = new Set(['ironman', 'hc', 'ult', 'gim', 'ugim', 'hcgim', 'ironsworn']);
function markForBadge(badge) {
  if (!badge) return null;
  if (badge === 'main') return 'main';
  if (IRON_BADGES.has(badge)) return 'iron';
  return null;
}

// ─── Fields ─────────────────────────────────────────────────────────
// Each takes the reader results it needs and returns { value, ...raw }.

function standingField(userId, r) {
  const rec = r.standingRecord(userId);
  if (rec && typeof rec.standing === 'string' && rec.standing) {
    const when = fmtDate(rec.at);
    return {
      standing: rec.standing,
      source: 'record',
      at: rec.at || null,
      value: when ? `${capital(rec.standing)} (recorded ${when})` : capital(rec.standing),
    };
  }
  // No record while holding Friend IS the Friend state (the record
  // clear is how Friend is recorded; src/leavers/standing-watch.js).
  const member = r.member(userId);
  const friendId = (config.roles || {}).friend;
  if (member && friendId && roleSet(member.roleIds).has(friendId)) {
    return { standing: 'friend', source: 'role', value: 'Friend of the Clan' };
  }
  return { standing: null, source: null, value: TEXT.noRecord };
}

function rsnsField(userId, r) {
  const links = r.links() || {};
  const entry = links[userId];
  const active = rsnLinks.activeRsnOfEntry(entry);
  const all = entry && Array.isArray(entry.rsns)
    ? entry.rsns.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
    : (active ? [active] : []);
  const ordered = active ? [active, ...all.filter((x) => x !== active)] : all;
  if (!ordered.length) return { active: null, list: [], value: TEXT.noRsns };
  const list = ordered.map((rsn) => {
    let mark = null;
    try { mark = markForBadge(r.badgeFor(userId, rsn)); } catch { mark = null; }
    return { rsn, active: rsn === active, mark };
  });
  const lines = list.map((x) => {
    const tags = [x.active ? 'active' : 'alt', x.mark].filter(Boolean).join(', ');
    return `${x.rsn} (${tags})`;
  });
  return { active, list, value: lines.join('\n') };
}

function rankField(userId, r) {
  const member = r.member(userId);
  const held = member ? roleSet(member.roleIds) : new Set();
  const rank = (config.seniorityRanks || []).find((x) => x && x.roleId && held.has(x.roleId)) || null;
  const rec = r.tenureRecord(userId);
  const ms = tenure.accruedMs(rec, r.now());
  const words = durationWords(ms);
  const paused = !!(rec && !rec.stretchStart && ms > 0);
  const rankName = rank ? rank.name : null;
  let value;
  if (rankName && words) value = `${rankName} — member for ${words}`;
  else if (rankName) value = `${rankName} — ${TEXT.noTime}`;
  else if (words) value = `${TEXT.noRank} — member for ${words}`;
  else value = `${TEXT.noRank}, ${TEXT.noTime}`;
  if (paused) value += ' (clock paused: not in the clan chat)';
  return { rank: rankName, accruedMs: ms, paused, value };
}

function notesField(userId, r) {
  const list = (r.notes(userId) || []).filter((n) => n && typeof n === 'object');
  if (!list.length) return { count: 0, latest: null, value: TEXT.noNotes };
  const latest = list.slice().sort((a, b) => (b.at || 0) - (a.at || 0) || (b.id || 0) - (a.id || 0))[0];
  const when = fmtDate(latest.at);
  const line = firstLine(latest.text);
  return {
    count: list.length,
    latest: { at: latest.at || null, text: line },
    value: `${plural(list.length, 'note')} · latest ${when || 'undated'}: ${line || '(no text)'}`,
  };
}

function modmailField(userId, r) {
  const h = r.modmailHistory(userId) || {};
  const count = Number.isInteger(h.count) && h.count > 0 ? h.count : 0;
  if (!count) return { count: 0, value: TEXT.noModmail };
  const when = fmtDate(h.lastClosedAt);
  return { count, value: when ? `${count} · last closed ${when}` : String(count) };
}

function statusField(userId, r) {
  const member = r.member(userId);
  const dep = r.departedEntry(userId);
  let rec = null;
  try { rec = r.standingRecord(userId); } catch { rec = null; }
  if (dep) {
    const when = fmtDate(dep.at);
    const how = dep.via === 'panel' ? 'removed from the clan by staff' : 'left the server';
    if (member) {
      return { status: 'departed', inServer: true, at: dep.at || null, value: `In the server · departed (${how}${when ? ` ${when}` : ''})` };
    }
    return { status: 'departed', inServer: false, at: dep.at || null, value: `Departed (${how}${when ? ` ${when}` : ''})` };
  }
  if (!member && rec && rec.standing === 'left') {
    const when = fmtDate(rec.at);
    return { status: 'left', inServer: false, at: rec.at || null, value: when ? `Left (recorded ${when})` : 'Left' };
  }
  if (member) {
    const since = fmtDate(member.joinedAt);
    return { status: 'in', inServer: true, at: member.joinedAt || null, value: since ? `In the server (joined ${since})` : 'In the server' };
  }
  return { status: 'out', inServer: false, at: null, value: TEXT.notInServer };
}

function activityField(userId, r) {
  const a = r.activity(userId) || {};
  const cc = a.cc || null;
  const newest = [a.discordLastDay, cc && cc.lastActive].filter(Boolean).sort().pop() || null;
  const lines = cc && typeof cc.all === 'number' ? cc.all : null;
  if (lines === null && !newest) return { ccLines: null, lastActive: null, value: TEXT.noActivity };
  const parts = [];
  if (lines !== null) parts.push(`${lines.toLocaleString('en-US')} clan-chat ${lines === 1 ? 'line' : 'lines'}`);
  const label = fmtDayKey(newest);
  if (label) parts.push(`last active ${label}`);
  return { ccLines: lines, lastActive: newest, value: parts.join(' · ') || TEXT.noActivity };
}

const FIELDS = [
  ['standing', 'Standing', standingField],
  ['rsns', 'RSNs', rsnsField],
  ['rank', 'Rank and time in clan', rankField],
  ['notes', 'Notes', notesField],
  ['modmail', 'Past modmails', modmailField],
  ['status', 'Status', statusField],
  ['activity', 'Activity', activityField],
];

// Missing reader functions read as empty stores (fallback words);
// a reader that throws degrades only its own field.
function withDefaults(readers) {
  const r = readers || {};
  const fn = (name, dflt) => (typeof r[name] === 'function' ? r[name] : dflt);
  return {
    standingRecord: fn('standingRecord', () => null),
    member: fn('member', () => null),
    links: fn('links', () => ({})),
    badgeFor: fn('badgeFor', () => null),
    tenureRecord: fn('tenureRecord', () => null),
    notes: fn('notes', () => []),
    modmailHistory: fn('modmailHistory', () => ({ count: 0, lastClosedAt: null })),
    departedEntry: fn('departedEntry', () => null),
    activity: fn('activity', () => ({ cc: null, discordLastDay: null })),
    now: fn('now', () => Date.now()),
  };
}

// The card's fields as plain data: { userId, fields: { key: { label,
// value, ok, ... } } }. Never throws.
function buildCardData(userId, readers) {
  const r = withDefaults(readers);
  const fields = {};
  for (const [key, label, build] of FIELDS) {
    try {
      fields[key] = { label, ok: true, ...build(String(userId), r) };
    } catch (err) {
      fields[key] = { label, ok: false, value: TEXT.unavailable, error: err && err.message ? err.message : String(err) };
    }
  }
  return { userId: String(userId), fields };
}

// ─── Live wiring: each field to its owning module's reader ─────────
// guild: the interaction's guild; member: the fetched guild member
// (or null when they are not in the server).
function liveReaders(guildId, member) {
  return {
    // The membership record: the store's own reader (store.js owns
    // the record; src/membership.js holds no record reader).
    standingRecord: (userId) => {
      const map = store.getMembership(guildId);
      return map[userId] || null;
    },
    member: () => (member
      ? { roleIds: new Set(member.roles && member.roles.cache ? [...member.roles.cache.keys()] : []), joinedAt: member.joinedTimestamp || (member.joinedAt ? member.joinedAt.getTime() : null) }
      : null),
    // data/rsn-links.json: the shared reader.
    links: () => rsnLinks.loadLinksSafe(),
    // Per-RSN iron/main mark: the stated-badge store (src/teams.js).
    badgeFor: (userId, rsn) => require('../teams').getStatedBadge(userId, rsn),
    // data/tenure.json: the ledger's reader.
    tenureRecord: (userId) => tenure.getRecord(userId),
    // data/staff-notes.json: the notes module's file, empty shape and
    // validator through the house loader (exactly its loadNotes),
    // then its own getNotes.
    notes: (userId) => {
      const notes = require('./notes');
      const data = store.loadJsonSafe(notes.NOTES_FILE, notes.emptyNotes, notes.validNotes);
      return notes.getNotes(notes.validNotes(data) ? data : notes.emptyNotes(), userId);
    },
    // Past conversations across both transcript logs (merge session 2,
    // Dec 20, 2026): data/modmail-log.json for conversations closed
    // before and at the switch, data/conversations-log.json for the
    // engine's. Read through the engine's one reader, which THROWS
    // when either log was quarantined, so the field shows unavailable
    // instead of a false "None".
    modmailHistory: (userId) => require('../conversations/conversations').historyFor(userId),
    // data/departed.json: the registry's reader.
    departedEntry: (userId) => departed.loadDeparted()[userId] || null,
    // data/activity.json: the activity engine's own per-member
    // readers (the /activity Mine card's clan-chat fold and last
    // active day).
    activity: (userId) => {
      const act = require('../cards/activity')._test;
      return {
        cc: act.ccForUser(userId, rsnLinks.loadLinksSafe()),
        discordLastDay: act.lastActiveDay(userId),
      };
    },
    now: () => Date.now(),
  };
}

// ─── Rendering ──────────────────────────────────────────────────────
function cardEmbed(data, name) {
  const embed = new EmbedBuilder()
    .setTitle(TEXT.title(name || data.userId))
    .setDescription(`<@${data.userId}> · ID ${data.userId}`)
    .setColor(ZAMORAK_RED);
  for (const [key] of FIELDS) {
    const f = data.fields[key];
    embed.addFields({ name: f.label, value: String(f.value).slice(0, 1024) || '—' });
  }
  return embed;
}

function cardButtons(userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`m360:notes:${userId}`).setLabel(TEXT.viewNotes).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`m360:mm:${userId}`).setLabel(TEXT.startModmail).setStyle(ButtonStyle.Primary),
  );
}

// The card as a drawn picture (Dec 27, 2026: the owner ruled the
// drawn draft an improvement and said send it). The picture comes
// through the standing staff-card door (staff-card.js cardFiles,
// the card service's /member-360 renderer) and stands in a media
// gallery at the head of the one red container, the two buttons
// live under it, unchanged. The words the picture carries are
// cardEmbed's fields, the single source, handed to the renderer
// as label/value pairs, so the picture and the fallback can never
// drift. When the card service does not answer, the container
// carries those same words as text (the note card's shape), so
// the card never goes blank; the picture is the form whenever the
// service answers. The raw Discord ID stands in neither form as
// text (the staff card rule: no raw IDs as text); in the text
// fallback the mention names the person, and the ID still rides
// in both buttons' ids where the handlers read it.
const HOUSE_RED = 0xA31621;

async function cardPayload(data, name) {
  const embed = cardEmbed(data, name).toJSON();
  const staffCard = require('./staff-card');
  const drawData = {
    name: name || data.userId,
    fields: (embed.fields || []).map((f) => ({ label: f.name, value: f.value })),
  };
  const files = await staffCard.cardFiles('member-360.png', drawData, '/member-360').catch(() => null);
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (files) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder()
        .setURL('attachment://member-360.png')
        .setDescription(TEXT.title(drawData.name)),
    ));
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`## ${embed.title}\n<@${data.userId}>`),
    );
    for (const f of embed.fields || []) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**${f.name}**\n${f.value}`),
      );
    }
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(cardButtons(data.userId));
  const payload = {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files: files || [],
    allowedMentions: { parse: [] },
  };
  // The card lands by updating the (V2) picker post, so the stored
  // layout must keep the V2 style.
  return layouts.applyLayout('Member 360', payload, {
    editsInPlace: true,
    slots: { 'Member name': drawData.name, 'User ID': String(data.userId) },
  });
}

// The picker in the same style, so the pick's update can land the
// card in place: Discord sets the new style when a message is
// created, and an update can only carry it onto a post that
// already stands in the style.
function pickerPayload() {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(TEXT.pickPrompt));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId('m360:pick')
      .setPlaceholder(TEXT.pickPlaceholder)
      .setMaxValues(1),
  ));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    ephemeral: true,
  };
}

// ─── Interactions ───────────────────────────────────────────────────
function staffOk(interaction) {
  try { return isStaff(interaction); } catch { return false; }
}

async function refuse(interaction) {
  await interaction.reply({ content: TEXT.staffOnly, ephemeral: true }).catch(() => {});
}

// The picker: the notes flow's shape (openNotesPicker), own prefix.
async function openMember360Picker(interaction) {
  if (!staffOk(interaction)) return refuse(interaction);
  await interaction.reply(pickerPayload());
}

// The pick: the card replaces the picker in place (still ephemeral),
// as the notes flow's pick hands back its action step.
async function handleMember360Select(interaction) {
  if (!staffOk(interaction)) return refuse(interaction);
  const userId = String((interaction.values || [])[0] || '');
  if (!ID_RE.test(userId)) return;
  const guild = interaction.guild;
  let member = null;
  if (guild && guild.members) {
    member = guild.members.cache.get(userId)
      || await guild.members.fetch(userId).catch(() => null);
  }
  let name = member && member.user ? member.user.tag : null;
  if (!name && interaction.client && interaction.client.users) {
    const u = await interaction.client.users.fetch(userId).catch(() => null);
    name = u ? u.tag : null;
  }
  const data = buildCardData(userId, liveReaders(interaction.guildId || (guild && guild.id), member));
  for (const f of Object.values(data.fields)) {
    if (!f.ok) console.error(`[member-360] field "${f.label}" unavailable for ${userId}: ${f.error}`);
  }
  await interaction.update(await cardPayload(data, name || userId));
}

// The same interaction, seen by another module's handler with the
// fields that handler reads (customId / values) set to its own shape.
function asInteraction(interaction, overrides) {
  const props = {};
  for (const [k, v] of Object.entries(overrides)) props[k] = { value: v, writable: true, configurable: true };
  return Object.create(interaction, props);
}

// m360:open (Staff Controls), m360:notes:<id>, m360:mm:<id>.
async function handleMember360Button(interaction) {
  const [, action, userId] = String(interaction.customId || '').split(':');
  if (!staffOk(interaction)) return refuse(interaction);
  if (action === 'open') return openMember360Picker(interaction);
  if (!userId || !ID_RE.test(userId)) return;
  if (action === 'notes') {
    // The notes module's own View path, unchanged.
    const { handleNoteButton } = require('./notes');
    return handleNoteButton(asInteraction(interaction, { customId: `note:act:view:${userId}` }));
  }
  if (action === 'mm') {
    // The conversation engine's staff start door (the pick step of
    // the Start modmail flow), with this person already picked: it
    // answers with the confirm card naming them (Dec 26, 2026).
    const { handleStartSelect } = require('../conversations/conversations');
    return handleStartSelect(asInteraction(interaction, { customId: 'modmail:pick', values: [userId] }));
  }
}

module.exports = {
  TEXT,
  buildCardData,
  liveReaders,
  cardEmbed,
  cardButtons,
  cardPayload,
  pickerPayload,
  openMember360Picker,
  handleMember360Select,
  handleMember360Button,
  // For tests.
  durationWords,
  markForBadge,
};
