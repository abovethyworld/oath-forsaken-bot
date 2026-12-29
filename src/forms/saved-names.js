// Saved Names lists (forms sweep Improvement 3, Dec 28, 2026):
// per member, the bot keeps the Party Hub names and Friends Chat
// names that member has set, the way it already keeps their
// linked RuneScape names. Setting one adds it to the member's
// list. The pick step offers the saved names as taps, plus an Add
// step (one short field, the same 32-character limit the forms
// carry today) for a new name, and a Clear tap where blank is
// allowed today. Built for the board's Default Party Hub, Default
// Friends Chat, Team Party Hub and Team Friends Chat forms.
//
// The record lives in data/saved-names.json, one home, read and
// written only through this module (the rsn-links discipline:
// load-mutate-save as one unit, the store loader's B20 policy on
// reads).
//
// DORMANT (Dec 28, 2026): no live form, button, or command wires
// into this step. The only door is the proof path in
// src/forms/router.js, which refuses everyone but the test
// account; every handler here checks the same door again.
const fs = require('fs');
const path = require('path');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const store = require('../store');
const { labelForTextInput } = require('../utils');

const TAG = '[forms:saved-names]';
const SAVED_FILE = path.join(__dirname, '..', '..', 'data', 'saved-names.json');
const NAME_LIMIT = 32; // the forms' own limit today
const LIST_CAP = 50; // stored per member per kind; the picker shows the newest 25
const MAX_OPTIONS = 25;

const KINDS = { hub: 'hubs', fc: 'fcs' };
const KIND_LABELS = { hub: 'Party Hub', fc: 'Friends Chat' };

// The test-account door, read lazily the way staff-link.js reads
// it (the conversations engine owns the one read of the canary ID).
let isTestAccountDoor = null;
function isTestAccount(userId) {
  if (!isTestAccountDoor) {
    try { isTestAccountDoor = require('../conversations/conversations').isTestAccount; } catch { isTestAccountDoor = () => false; }
  }
  return isTestAccountDoor(userId);
}

const REFUSAL = 'That step is not open yet.';
const FLOW_ENDED = 'That step has ended. Open it again to keep going.';

// ---- The record ---------------------------------------------------------------
function validShape(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function loadSavedNames() {
  const raw = store.loadJsonSafe(SAVED_FILE, () => ({}), validShape);
  return raw && typeof raw === 'object' ? raw : {};
}

function saveSavedNames(all) {
  fs.mkdirSync(path.dirname(SAVED_FILE), { recursive: true });
  store.atomicWrite(SAVED_FILE, all);
}

function cleanName(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

// One member's list for one kind, cleaned: strings only, trimmed,
// deduped on the lowercase fold, oldest first.
function listOf(all, userId, kind) {
  const key = KINDS[kind];
  if (!key) return [];
  const entry = all && all[userId] && typeof all[userId] === 'object' ? all[userId] : {};
  const raw = Array.isArray(entry[key]) ? entry[key] : [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const name = cleanName(item);
    if (!name) continue;
    const fold = name.toLowerCase();
    if (seen.has(fold)) continue;
    seen.add(fold);
    out.push(name);
  }
  return out;
}

function savedNamesOf(userId, kind) {
  return listOf(loadSavedNames(), userId, kind);
}

// Serialized mutations, the rsn-links discipline: the whole
// read-modify-write runs as one unit against a single load.
function mutateSavedNames(fn) {
  const all = loadSavedNames();
  const result = fn(all);
  saveSavedNames(all);
  return result;
}

// Add one name to a member's list. A name already held (any
// casing) is a no-op that names the held spelling. Past the cap
// the oldest name drops, so a list can never outgrow the store.
function addSavedName(userId, kind, rawName) {
  const key = KINDS[kind];
  if (!key) return { ok: false, code: 'kind', message: 'That kind of name is not one the step keeps.' };
  const name = cleanName(rawName);
  if (!name) return { ok: false, code: 'blank', message: 'The name cannot be blank.' };
  if (name.length > NAME_LIMIT) {
    return { ok: false, code: 'long', message: `That name is over the ${NAME_LIMIT}-character limit.` };
  }
  return mutateSavedNames((all) => {
    const entry = all[userId] && typeof all[userId] === 'object' ? all[userId] : {};
    const list = listOf(all, userId, kind);
    const held = list.find((n) => n.toLowerCase() === name.toLowerCase());
    if (held) {
      all[userId] = { hubs: listOf(all, userId, 'hub'), fcs: listOf(all, userId, 'fc'), [key]: list };
      return { ok: true, name: held, added: false };
    }
    list.push(name);
    while (list.length > LIST_CAP) list.shift();
    entry[key] = list;
    if (!Array.isArray(entry.hubs)) entry.hubs = listOf(all, userId, 'hub');
    if (!Array.isArray(entry.fcs)) entry.fcs = listOf(all, userId, 'fc');
    all[userId] = entry;
    return { ok: true, name, added: true };
  });
}

// Remove one name from a member's list. A member whose two lists
// both stand empty leaves the record entirely, so proof runs and
// tidy-ups leave nothing behind.
function removeSavedName(userId, kind, rawName) {
  const key = KINDS[kind];
  if (!key) return false;
  const fold = cleanName(rawName).toLowerCase();
  if (!fold) return false;
  return mutateSavedNames((all) => {
    const list = listOf(all, userId, kind);
    const next = list.filter((n) => n.toLowerCase() !== fold);
    if (next.length === list.length) return false;
    const entry = { hubs: listOf(all, userId, 'hub'), fcs: listOf(all, userId, 'fc') };
    entry[key] = next;
    if (!entry.hubs.length && !entry.fcs.length) delete all[userId];
    else all[userId] = entry;
    return true;
  });
}

// ---- Sessions -------------------------------------------------------------------
// One open step per session id, held in memory like the Bounty
// Controls flows: a bot restart ends the step, and the next tap
// answers with the flow-ended line.
const sessions = new Map();
let sessionSeq = 0;

function newSession(ownerId, opts) {
  sessionSeq += 1;
  const id = `${Date.now().toString(36)}${sessionSeq.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const s = {
    id,
    ownerId,
    kind: KINDS[opts.kind] ? opts.kind : 'hub',
    current: opts.current || null,
    allowClear: opts.allowClear !== false,
    onDone: typeof opts.onDone === 'function' ? opts.onDone : null,
    result: undefined,
    done: false,
  };
  sessions.set(id, s);
  return s;
}

function sessionFor(interaction, sid) {
  const s = sessions.get(sid);
  if (!s) return null;
  if (s.ownerId !== interaction.user.id) return null;
  return s;
}

function finish(session, value) {
  if (session.done) return;
  session.done = true;
  session.result = value;
  sessions.delete(session.id);
  if (session.onDone) {
    try { session.onDone(value); } catch (err) { console.error(`${TAG} onDone failed:`, err.message); }
  }
}

// ---- Payload ----------------------------------------------------------------------
function buildSavedNamesPayload(session) {
  const label = KIND_LABELS[session.kind];
  const names = savedNamesOf(session.ownerId, session.kind);
  const lines = [`Pick a ${label} name.`];
  lines.push(session.current ? `Current: **${session.current}**` : 'None set.');
  const rows = [];
  if (names.length) {
    const recent = names.slice(-MAX_OPTIONS);
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`fstep:sn:pick:${session.id}`)
        .setPlaceholder(`Pick a ${label} name`)
        .addOptions(recent.map((name) => ({
          label: name.slice(0, 100),
          value: name,
          default: session.current === name,
        }))),
    ));
  } else {
    lines.push('No saved names yet. Add the first one below.');
  }
  const buttons = [new ButtonBuilder()
    .setCustomId(`fstep:sn:add:${session.id}`)
    .setLabel('Add a Name…')
    .setStyle(ButtonStyle.Secondary)];
  if (session.allowClear) {
    buttons.push(new ButtonBuilder()
      .setCustomId(`fstep:sn:clear:${session.id}`)
      .setLabel('Clear')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!session.current));
  }
  rows.push(new ActionRowBuilder().addComponents(buttons));
  return { content: lines.join('\n'), components: rows };
}

function buildAddSavedNameModal(session) {
  const label = KIND_LABELS[session.kind];
  const input = new TextInputBuilder()
    .setCustomId('name')
    .setLabel(`${label} name`)
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(NAME_LIMIT);
  return new ModalBuilder()
    .setCustomId(`fstepsn:add:${session.id}`)
    .setTitle(`Add a ${label} Name`)
    .addLabelComponents(labelForTextInput(input));
}

// ---- Handlers -----------------------------------------------------------------------
async function refuse(interaction) {
  await interaction.reply({ content: REFUSAL, ephemeral: true }).catch(() => {});
}

async function openSavedNames(interaction, opts = {}) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const session = newSession(interaction.user.id, opts);
  await interaction.reply({ ...buildSavedNamesPayload(session), ephemeral: true });
  return session;
}

async function handleSavedNamesButton(interaction) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const parts = interaction.customId.split(':');
  const action = parts[2];
  const session = sessionFor(interaction, parts[3]);
  if (!session) {
    await interaction.reply({ content: FLOW_ENDED, ephemeral: true }).catch(() => {});
    return;
  }
  if (action === 'add') {
    await interaction.showModal(buildAddSavedNameModal(session));
    return;
  }
  if (action === 'clear') {
    finish(session, null);
    await interaction.update({
      content: `${KIND_LABELS[session.kind]} name cleared.`,
      components: [],
    }).catch(() => {});
  }
}

async function handleSavedNamesSelect(interaction) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const sid = interaction.customId.split(':')[3];
  const session = sessionFor(interaction, sid);
  if (!session) {
    await interaction.reply({ content: FLOW_ENDED, ephemeral: true }).catch(() => {});
    return;
  }
  const value = interaction.values && interaction.values[0];
  if (!value) return;
  session.current = value;
  finish(session, value);
  await interaction.update({
    content: `${KIND_LABELS[session.kind]} name: **${value}**`,
    components: [],
  }).catch(() => {});
}

async function handleSavedNamesModal(interaction) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const sid = interaction.customId.split(':')[2];
  const session = sessionFor(interaction, sid);
  if (!session) {
    await interaction.reply({ content: FLOW_ENDED, ephemeral: true }).catch(() => {});
    return;
  }
  const raw = interaction.fields.getTextInputValue('name');
  const res = addSavedName(session.ownerId, session.kind, raw);
  if (!res.ok) {
    await interaction.reply({ content: res.message, ephemeral: true }).catch(() => {});
    return;
  }
  session.current = res.name;
  finish(session, res.name);
  // The rebuilt picker rides the answer, so the added name stands
  // in the list as a tap from now on.
  const payload = buildSavedNamesPayload(session);
  const headline = res.added
    ? `Added **${res.name}**. It is a tap from now on, in the list below.`
    : `**${res.name}** was already saved. It is in the list below.`;
  await interaction.reply({
    content: `${headline}\n${payload.content}`,
    components: payload.components,
    ephemeral: true,
  }).catch(() => {});
}

module.exports = {
  SAVED_FILE,
  KINDS,
  KIND_LABELS,
  NAME_LIMIT,
  loadSavedNames,
  savedNamesOf,
  addSavedName,
  removeSavedName,
  buildSavedNamesPayload,
  buildAddSavedNameModal,
  openSavedNames,
  handleSavedNamesButton,
  handleSavedNamesSelect,
  handleSavedNamesModal,
  _sessions: sessions,
};
