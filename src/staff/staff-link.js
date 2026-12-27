// Staff RSN link: the Link an RSN button on the Staff Controls panel
// (stafflink:open) opens a flow that lets staff link a RuneScape name
// to a member's Discord for them. It is the repair path for a member who cannot
// or will not use Link RSN themselves (ruled Nov 6, 2026).
//
// Rules baked in:
// - Staff only. The gate is the isStaff helper (config.tickets.
//   staffRoleIds), checked on the button, the
//   member picker, and the modal, so a forwarded component id
//   gains a non-staff member nothing.
// - The write is always linkRsnQuiet: the name is appended and the
//   member's active name never moves. addRsn is never used here.
// - Wise Old Man must confirm the name exists before anything is
//   written. A name WOM cannot reach is refused, never linked
//   unchecked (the application flow's unchecked path is for
//   applications, not for a staff write).
// - A successful link posts one line to the mod-log and logs to
//   the journal. Refusals and failures log with the [staff-link]
//   tag, never swallowed.
const {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../config');
const { isStaff, labelForTextInput } = require('../utils');
const { linkRsnQuiet, verifiedOwnerOf } = require('../rsn-links');
const { computeOwnerMap, entryRsns, loadLinks, normName, RSN_SHAPE } = require('../membership');
const { getStats } = require('../cards/wom');

// The test-account door, read lazily the way needs-attention.js
// reads it (the conversations engine owns the one read of the
// canary ID). A link onto the test account still logs; the log
// post just pings nobody (Dec 26, 2026).
let isTestAccountDoor = null;
function isTestAccount(userId) {
  if (!isTestAccountDoor) {
    try { isTestAccountDoor = require('../conversations/conversations').isTestAccount; } catch { isTestAccountDoor = () => false; }
  }
  return isTestAccountDoor(userId);
}

const TAG = '[staff-link]';

// The checks, in the ruled order. Pure apart from the two injected
// lookups, so the smoke test can drive it with fixtures. statsFn
// mirrors the application flow's lookup (getStats: a stats object,
// { notFound: true }, or null when Wise Old Man cannot be reached).
async function checkStaffLink({ targetId, rawRsn, links, statsFn = getStats, verifiedOwnerFn = verifiedOwnerOf }) {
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
  const alreadyMine = entryRsns((links || {})[targetId]).some((r) => normName(r) === normName(rsn));
  if (alreadyMine) {
    return { ok: false, code: 'already', message: 'That name is already linked to them. Nothing changed.' };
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
  return { ok: true, rsn: stats.displayName || stats.username || rsn };
}

async function handleStaffLinkButton(interaction) {
  const [, action] = interaction.customId.split(':');
  if (action !== 'open') return;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'That button is for staff only.', ephemeral: true });
    return;
  }
  const row = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId('stafflink:member')
      .setPlaceholder('Pick the member')
      .setMinValues(1)
      .setMaxValues(1),
  );
  await interaction.reply({ content: 'Who is the name for?', components: [row], ephemeral: true });
}

async function handleStaffLinkSelect(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'That picker is for staff only.', ephemeral: true });
    return;
  }
  const targetId = interaction.values && interaction.values[0];
  if (!targetId) return;
  const input = new TextInputBuilder()
    .setCustomId('rsn')
    .setLabel('RuneScape name')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(12);
  const modal = new ModalBuilder()
    .setCustomId(`stafflink:rsn:${targetId}`)
    .setTitle('Link an RSN')
    .addLabelComponents(labelForTextInput(input));
  await interaction.showModal(modal);
}

async function handleStaffLinkModal(interaction) {
  const targetId = interaction.customId.split(':')[2];
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'That form is for staff only.', ephemeral: true });
    return;
  }
  if (!targetId) {
    console.error(`${TAG} modal submit carried no target id`);
    await interaction.reply({ content: 'Something went wrong.', ephemeral: true });
    return;
  }
  // The Wise Old Man lookup can take a moment; defer before it so
  // the submit does not die on Discord's 3-second window.
  await interaction.deferReply({ ephemeral: true });
  // Target still here? (Dec 9, 2026): the pick happened minutes
  // ago; the target may have left since, and linking a name for a
  // departed member would un-park it behind their cleanup case.
  try {
    const { presenceOf } = require('../actionable');
    const present = await presenceOf(interaction.guild, targetId);
    if (present === false) {
      await interaction.editReply(`<@${targetId}> is not in the server anymore, so nothing was linked.`);
      return;
    }
    const rec = (require('../store').getMembership(interaction.guildId) || {})[targetId];
    if (rec && rec.standing === 'left') {
      await interaction.editReply(`<@${targetId}>'s record says they have left, so nothing was linked. Restore them first if they are back.`);
      return;
    }
  } catch (e) {
    console.error(`${TAG} target presence check failed:`, e.message);
  }
  const rawRsn = interaction.fields.getTextInputValue('rsn');
  const check = await checkStaffLink({ targetId, rawRsn, links: loadLinks() });
  if (!check.ok) {
    if (check.code !== 'already') {
      console.error(`${TAG} refused (${check.code}): staff ${interaction.user.id}, target ${targetId}, name "${rawRsn}"`);
    }
    await interaction.editReply(check.message);
    return;
  }
  let added;
  try {
    added = linkRsnQuiet(targetId, check.rsn);
  } catch (err) {
    console.error(`${TAG} link write failed:`, err.message);
    await interaction.editReply('The link could not be saved. Nothing changed.');
    return;
  }
  if (!added) {
    // The name landed between the check and the write (a duplicate
    // submit, or the member linked it themselves in between).
    await interaction.editReply('That name is already linked to them. Nothing changed.');
    return;
  }
  console.log(`${TAG} ${interaction.user.tag} (${interaction.user.id}) linked ${check.rsn} to ${targetId}`);
  const log = interaction.guild.channels.cache.get(config.channels.joinsLeaves);
  if (log) {
    await log
      .send({
        content: `Staff link: <@${interaction.user.id}> linked **${check.rsn}** to <@${targetId}>.`,
        allowedMentions: isTestAccount(targetId) ? { parse: [] } : { users: [interaction.user.id, targetId] },
      })
      .catch((e) => console.error(`${TAG} mod-log post failed:`, e.message));
  } else {
    console.error(`${TAG} mod-log channel not found; the link still stands`);
  }
  await interaction.editReply(`Linked **${check.rsn}** to <@${targetId}>. Their active name was not changed.`);
}

module.exports = {
  checkStaffLink,
  handleStaffLinkButton,
  handleStaffLinkSelect,
  handleStaffLinkModal,
};
