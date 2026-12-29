// The Name Picker step (forms sweep Improvement 1, Dec 28, 2026):
// one shared step for "pick a RuneScape name," built for every form
// that asks for a name today (the board: Find-A-Team Link RSN x2,
// Compare Change Players, the card hub's two Type a Name doors,
// Staff Controls Link an RSN). The step offers the names that can
// be listed as taps - the tapper's own linked names, the names
// linked to the person the step is for, and clan members' names -
// and carries an Add a Name step for a name in no list: one short
// field, the same 12-character limit and name checks the link
// paths run today, and on submit the name is filed into the link
// store through src/rsn-links.js, so it is a tap from then on. The
// one typed field lives inside the add step and nowhere else.
//
// DORMANT (Dec 28, 2026): no live form, button, or command wires
// into this step. The only door is the proof path in
// src/forms/router.js, which refuses everyone but the test
// account; every handler here checks the same door again.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { RSN_SHAPE, computeOwnerMap, normName } = require('../membership');
const {
  loadRsnLinks, rsnListOf, normRsnName, addRsn, linkRsnQuiet, verifiedOwnerOf,
} = require('../rsn-links');
const { getStats } = require('../cards/wom');
const { labelForTextInput } = require('../utils');

const TAG = '[forms:name-picker]';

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
// A select menu holds at most 25 options; the picker shows the
// first 25 names in priority order (the step's person first, then
// the tapper's own, then the clan's).
const MAX_OPTIONS = 25;

// ---- Sessions ---------------------------------------------------------------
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
    // The person the picked name belongs to. Defaults to the
    // tapper; the staff door passes the picked member instead.
    targetId: opts.targetId || ownerId,
    // 'self' files an added name with addRsn (the member's own
    // link path, active name moves, as the teams link does);
    // 'target' files with linkRsnQuiet (the staff link path, the
    // member's active name never moves).
    fileAs: opts.fileAs === 'target' ? 'target' : 'self',
    current: opts.current || null,
    prompt: opts.prompt || 'Pick a RuneScape name.',
    onDone: typeof opts.onDone === 'function' ? opts.onDone : null,
    statsFn: typeof opts.statsFn === 'function' ? opts.statsFn : null,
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

// ---- The name list ----------------------------------------------------------
// The pickable names, in priority order: the step's person's
// linked names first, then the tapper's own, then every name in
// the link store (the clan's). Deduped on the loose fold the link
// store compares with, first-seen spelling kept.
function collectNames({ links, userId, targetId }) {
  const out = [];
  const seen = new Set();
  const push = (rsn) => {
    if (typeof rsn !== 'string' || !rsn.trim()) return;
    const key = normRsnName(rsn);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(rsn.trim());
  };
  for (const item of rsnListOf(targetId, links)) push(item.rsn);
  if (targetId !== userId) for (const item of rsnListOf(userId, links)) push(item.rsn);
  for (const id of Object.keys(links || {})) {
    for (const item of rsnListOf(id, links)) push(item.rsn);
  }
  return out;
}

function pickerOptions(names, current) {
  const cur = current ? normRsnName(current) : null;
  return (names || []).slice(0, MAX_OPTIONS).map((rsn) => ({
    label: rsn.slice(0, 100),
    value: rsn,
    default: cur !== null && normRsnName(rsn) === cur,
  }));
}

// ---- Payload ----------------------------------------------------------------
function buildNamePickerPayload(session, links) {
  const names = collectNames({ links: links || loadRsnLinks(), userId: session.ownerId, targetId: session.targetId });
  const lines = [session.prompt];
  lines.push(session.current ? `Current: **${session.current}**` : 'No name picked yet.');
  const rows = [];
  if (names.length) {
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`fstep:np:pick:${session.id}`)
        .setPlaceholder('Pick a RuneScape name')
        .addOptions(pickerOptions(names, session.current)),
    ));
  } else {
    lines.push('No names are linked yet. Add the first one below.');
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`fstep:np:add:${session.id}`)
      .setLabel('Add a Name…')
      .setStyle(ButtonStyle.Secondary),
  ));
  return { content: lines.join('\n'), components: rows };
}

function buildAddNameModal(session) {
  const input = new TextInputBuilder()
    .setCustomId('rsn')
    .setLabel('RuneScape name')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(12);
  return new ModalBuilder()
    .setCustomId(`fstepnp:add:${session.id}`)
    .setTitle('Add a Name')
    .addLabelComponents(labelForTextInput(input));
}

// ---- The add-step checks ------------------------------------------------------
// The same checks the two link paths run today, in one place:
// the name shape (membership's RSN_SHAPE), the verified-owner
// refusal, the already-linked-to-another refusal, then Wise Old
// Man must confirm the name exists. Pure apart from the injected
// lookups, so the tests drive it with fixtures.
async function checkAddName({ rawRsn, targetId, links, statsFn = getStats, verifiedOwnerFn = verifiedOwnerOf }) {
  const rsn = String(rawRsn || '').replace(/\s+/g, ' ').trim();
  if (!RSN_SHAPE.test(rsn)) {
    return { ok: false, code: 'shape', message: 'That name does not fit the shape of a RuneScape name. Check it and try again.' };
  }
  const verifiedOwner = verifiedOwnerFn(rsn);
  if (verifiedOwner && verifiedOwner !== targetId) {
    return { ok: false, code: 'verified', message: 'That name is verified to another member. It cannot be linked here.' };
  }
  const owner = computeOwnerMap(links || {}).get(normName(rsn));
  if (owner && owner !== targetId) {
    return { ok: false, code: 'owned', message: 'That name is already linked to another member.' };
  }
  const already = rsnListOf(targetId, links || {}).some((item) => normRsnName(item.rsn) === normRsnName(rsn));
  if (already) {
    const held = rsnListOf(targetId, links || {}).find((item) => normRsnName(item.rsn) === normRsnName(rsn));
    return { ok: true, rsn: held.rsn, already: true };
  }
  let stats = null;
  try {
    stats = await statsFn(rsn);
  } catch {
    stats = null;
  }
  if (stats && stats.notFound) {
    return { ok: false, code: 'missing', message: 'Wise Old Man has no record of that name. Check the spelling and try again.' };
  }
  if (!stats) {
    return { ok: false, code: 'unreachable', message: 'Wise Old Man did not answer, so nothing was linked. Try again in a bit.' };
  }
  return { ok: true, rsn: stats.displayName || stats.username || rsn, already: false };
}

// ---- Handlers -----------------------------------------------------------------
async function refuse(interaction) {
  await interaction.reply({ content: REFUSAL, ephemeral: true }).catch(() => {});
}

async function openNamePicker(interaction, opts = {}) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const session = newSession(interaction.user.id, opts);
  await interaction.reply({ ...buildNamePickerPayload(session), ephemeral: true });
  return session;
}

async function handleNamePickerButton(interaction) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const sid = interaction.customId.split(':')[3];
  const session = sessionFor(interaction, sid);
  if (!session) {
    await interaction.reply({ content: FLOW_ENDED, ephemeral: true }).catch(() => {});
    return;
  }
  await interaction.showModal(buildAddNameModal(session));
}

async function handleNamePickerSelect(interaction) {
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
    content: `${session.prompt}\nPicked: **${value}**`,
    components: [],
  }).catch(() => {});
}

async function handleNamePickerModal(interaction) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const sid = interaction.customId.split(':')[2];
  const session = sessionFor(interaction, sid);
  if (!session) {
    await interaction.reply({ content: FLOW_ENDED, ephemeral: true }).catch(() => {});
    return;
  }
  // The Wise Old Man lookup can take a moment; defer before it so
  // the submit does not die on Discord's 3-second window (the
  // staff-link modal's shape).
  await interaction.deferReply({ ephemeral: true });
  const rawRsn = interaction.fields.getTextInputValue('rsn');
  const check = await checkAddName({
    rawRsn,
    targetId: session.targetId,
    links: loadRsnLinks(),
    statsFn: session.statsFn || getStats,
  });
  if (!check.ok) {
    console.error(`${TAG} refused (${check.code}): user ${interaction.user.id}, target ${session.targetId}, name "${rawRsn}"`);
    await interaction.editReply(check.message).catch(() => {});
    return;
  }
  if (!check.already) {
    try {
      if (session.fileAs === 'target') linkRsnQuiet(session.targetId, check.rsn);
      else addRsn(session.targetId, check.rsn);
    } catch (err) {
      console.error(`${TAG} link write failed:`, err.message);
      await interaction.editReply('The link could not be saved. Nothing changed.').catch(() => {});
      return;
    }
  }
  session.current = check.rsn;
  finish(session, check.rsn);
  // The rebuilt picker rides the answer, so the added name stands
  // in the list as a tap from now on.
  const payload = buildNamePickerPayload({ ...session, current: check.rsn });
  const headline = check.already
    ? `**${check.rsn}** was already linked. It is in the list below.`
    : `Added **${check.rsn}**. It is a tap from now on, in the list below.`;
  await interaction.editReply({
    content: `${headline}\n${payload.content}`,
    components: payload.components,
  }).catch(() => {});
}

module.exports = {
  collectNames,
  pickerOptions,
  checkAddName,
  buildNamePickerPayload,
  buildAddNameModal,
  openNamePicker,
  handleNamePickerButton,
  handleNamePickerSelect,
  handleNamePickerModal,
  _sessions: sessions,
};
