// The Number Stepper step (forms sweep Improvement 2, Dec 28,
// 2026): one shared step for "set a number," built from buttons.
// The current number shows on the step, taps step it up and down
// by 1 and by 10, the step carries a lowest and highest value set
// by the surface using it, and a Clear tap stands where the form
// today allows a blank. No typing anywhere in the step. Built for
// the board's Default World, Team World, CoX Raiders Custom Count
// and CoX Scaler Alts Custom Count forms.
//
// DORMANT (Dec 28, 2026): no live form, button, or command wires
// into this step. The only door is the proof path in
// src/forms/router.js, which refuses everyone but the test
// account; every handler here checks the same door again.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');

const TAG = '[forms:number-stepper]';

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

const DELTAS = { up10: 10, up1: 1, down1: -1, down10: -10 };

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// One step of the value. Bounds clamp, never wrap: a tap at the
// top stays at the top. From blank (null), an up tap lands on the
// lowest value and a down tap on the highest, so the first tap
// always lands inside the range. Clear returns blank, and only
// where the surface allows a blank.
function stepValue(value, action, { min, max, allowClear }) {
  if (action === 'clear') return allowClear ? null : value;
  const delta = DELTAS[action];
  if (delta == null) return value;
  const base = value == null ? (delta > 0 ? min - delta : max - delta) : value;
  return clamp(base + delta, min, max);
}

// ---- Sessions ---------------------------------------------------------------
// One open step per session id, held in memory like the Bounty
// Controls flows: a bot restart ends the step, and the next tap
// answers with the flow-ended line.
const sessions = new Map();
let sessionSeq = 0;

function newSession(ownerId, opts) {
  sessionSeq += 1;
  const id = `${Date.now().toString(36)}${sessionSeq.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const min = Number.isFinite(opts.min) ? Math.trunc(opts.min) : 0;
  const max = Number.isFinite(opts.max) ? Math.trunc(opts.max) : min;
  const s = {
    id,
    ownerId,
    label: opts.label || 'Number',
    min,
    max: Math.max(min, max),
    allowClear: Boolean(opts.allowClear),
    value: opts.value == null ? null : clamp(Math.trunc(opts.value), min, Math.max(min, max)),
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

// ---- Payload ------------------------------------------------------------------
function buildStepperPayload(session) {
  const { value, min, max, allowClear } = session;
  const shown = value == null ? 'Not set' : String(value);
  const stepBtn = (action, label, disabled) => new ButtonBuilder()
    .setCustomId(`fstep:ns:${action}:${session.id}`)
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(Boolean(disabled));
  const rows = [new ActionRowBuilder().addComponents(
    stepBtn('down10', '-10', value != null && value <= min),
    stepBtn('down1', '-1', value != null && value <= min),
    stepBtn('up1', '+1', value != null && value >= max),
    stepBtn('up10', '+10', value != null && value >= max),
  )];
  const tail = [];
  if (allowClear) tail.push(stepBtn('clear', 'Clear', value == null));
  tail.push(new ButtonBuilder()
    .setCustomId(`fstep:ns:done:${session.id}`)
    .setLabel('Done')
    .setStyle(ButtonStyle.Primary)
    .setDisabled(value == null && !allowClear));
  rows.push(new ActionRowBuilder().addComponents(tail));
  return {
    content: `${session.label}: **${shown}**`,
    components: rows,
  };
}

// ---- Handlers -----------------------------------------------------------------
async function refuse(interaction) {
  await interaction.reply({ content: REFUSAL, ephemeral: true }).catch(() => {});
}

async function openStepper(interaction, opts = {}) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const session = newSession(interaction.user.id, opts);
  await interaction.reply({ ...buildStepperPayload(session), ephemeral: true });
  return session;
}

async function handleStepperButton(interaction) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const parts = interaction.customId.split(':');
  const action = parts[2];
  const session = sessionFor(interaction, parts[3]);
  if (!session) {
    await interaction.reply({ content: FLOW_ENDED, ephemeral: true }).catch(() => {});
    return;
  }
  if (action === 'done') {
    finish(session, session.value);
    await interaction.update({
      content: `${session.label}: **${session.value == null ? 'Not set' : session.value}** — set.`,
      components: [],
    }).catch(() => {});
    return;
  }
  session.value = stepValue(session.value, action, session);
  await interaction.update(buildStepperPayload(session)).catch(() => {});
}

module.exports = {
  stepValue,
  buildStepperPayload,
  openStepper,
  handleStepperButton,
  _sessions: sessions,
};
