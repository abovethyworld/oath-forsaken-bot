// Website controls: the Set standing flow behind the Owner Controls
// panel's button (webctl:open): member picker, then standing buttons
// that edit the recorded membership standing (the membership record).
// The record is what the website roster and the seniority sync read
// a member's standing from. There is no standing panel here any more.
//
// Rules baked in:
// - Owner only. The gate is the isOwner helper (config.roles.owner,
//   no Administrator bypass), checked on the button, the member
//   picker, and every standing button, so a forwarded component id
//   gains a non-owner nothing.
// - Approval writes the record on its own (see src/applications/recruit.js).
//   This flow is the hand fix: set a member or a guest, move a
//   member to Friend of the Clan (clears the record; the Friend
//   role itself is still staff's to move), or remove them from
//   the clan, which opens a cleanup case (src/leavers/leaver-cleanup.js).
//   Standing buttons never touch roles; standing and roles are
//   separate on purpose.
// - A completed swap propagates in the same action (Dec 11, 2026):
//   src/leavers/standing-reconcile.js closes the checklist work and WOM
//   Sync cases the new standing makes stale, and files the Remove
//   CC rank entry a still-ranked non-member leaves behind. The
//   Remove from clan path needs none of it - the cleanup case
//   machinery already reconciles everything it touches.
// - Every change posts one line to the mod-log and logs to the
//   journal. Failures log with the [website-controls] tag,
//   never swallowed.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../config');
const { isOwner } = require('../utils');
const store = require('../store');
const layouts = require('../layouts');

const TAG = '[website-controls]';
const OWNER_ONLY = 'Owner only.';

// The recorded standing for one member: 'member', 'guest', or
// null when there is no record. Exported for the smoke test.
function currentStanding(guildId, targetId) {
  const rec = store.getMembership(guildId)[targetId];
  return rec && typeof rec.standing === 'string' ? rec.standing : null;
}

// The picker step's reply: the member's current standing, stated
// plainly for all three states, with the three write buttons.
// Exported for the smoke test.
function standingPayload(guildId, targetId) {
  const standing = currentStanding(guildId, targetId);
  const line = standing === 'member'
    ? `<@${targetId}> is recorded as a member.`
    : standing === 'guest'
      ? `<@${targetId}> is recorded as a guest.`
      : standing === 'left'
        ? `<@${targetId}> left the clan. A cleanup case holds their record.`
        : `<@${targetId}> has no standing record.`;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`webctl:set:member:${targetId}`)
      .setLabel('Set As Member')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`webctl:set:guest:${targetId}`)
      .setLabel('Set As Guest')
      .setStyle(ButtonStyle.Danger),
  );
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`webctl:remove:${targetId}`)
      .setLabel('Remove From Clan')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`webctl:friend:${targetId}`)
      .setLabel('Move To Friend')
      .setStyle(ButtonStyle.Danger),
  );
  // [Standing] fills only for the two recorded standings the
  // template's sentence reads for ("recorded as a [Standing]").
  const slots = { 'User ID': String(targetId) };
  if (standing === 'member' || standing === 'guest') slots.Standing = standing;
  return layouts.applyLayout('Owner Controls — Set Standing Pick', { content: line, components: [row, row2] }, { slots });
}

// The person pick step (Owner Controls 'Set Standing').
function personPickPayload() {
  const row = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId('webctl:member')
      .setPlaceholder('Who are you setting?')
      .setMinValues(1)
      .setMaxValues(1),
  );
  return layouts.applyLayout('Owner Controls — Set Standing Person Pick',
    { content: 'Whose record are you changing?', components: [row], ephemeral: true });
}

// The real Mod-Log channel, for the Set standing audit lines. Its
// own config key on purpose: config.channels.modLog points at
// Mod-And-Notes (the known trap - notes.js reads it deliberately,
// note posts belong there) and must never be used here. Same
// precedent as config.pluginConnect.logChannelId. (Dec 16, 2026:
// these audit lines posted into the notes channel until the key
// split - the second half of the staff-log reroute.)
function modLogChannelId() {
  return (config.websiteControls && config.websiteControls.logChannelId) || null;
}

async function postModLog(interaction, line) {
  const log = interaction.guild?.channels.cache.get(modLogChannelId());
  if (log) {
    await log
      .send({ content: line })
      .catch((e) => console.error(`${TAG} mod-log post failed:`, e.message));
  } else {
    console.error(`${TAG} mod-log channel not found; the change still stands`);
  }
}

async function handleWebsiteControlsButton(interaction) {
  const [, action, choice, targetId] = interaction.customId.split(':');
  if (action === 'open') {
    if (!isOwner(interaction)) {
      await interaction.reply({ content: OWNER_ONLY, ephemeral: true });
      return;
    }
    await interaction.reply(personPickPayload());
    return;
  }
  // Remove from clan / Move to Friend carry the target in the
  // third segment instead of a standing choice.
  if (action === 'remove' || action === 'friend') {
    const target = choice;
    if (!target) return;
    if (!isOwner(interaction)) {
      await interaction.reply({ content: OWNER_ONLY, ephemeral: true });
      return;
    }
    if (action === 'friend') return handleFriendMove(interaction, target);
    return handleRemove(interaction, target);
  }
  if (action !== 'set' || !targetId || !['member', 'guest'].includes(choice)) return;
  if (!isOwner(interaction)) {
    await interaction.reply({ content: OWNER_ONLY, ephemeral: true });
    return;
  }
  // An open cleanup case owns the standing (Dec 9, 2026): setting
  // member/guest here would resurrect a 'left' record over the
  // case, the same refusal Move to Friend already gives.
  if (require('../leavers/leaver-cleanup').getCase(targetId)) {
    await interaction.reply({
      content: `<@${targetId}> has an open cleanup case. Restore it from the case post first, then set their standing.`,
      ephemeral: true,
    });
    return;
  }
  const guildId = interaction.guildId;
  try {
    store.setMembershipStanding(guildId, targetId, choice, 'panel');
  } catch (err) {
    console.error(`${TAG} standing write failed:`, err.message);
    await interaction.reply({ content: 'The record could not be saved. Nothing changed.', ephemeral: true });
    return;
  }
  // Standing changed: the comp roster follows membership through
  // the standing.changed announcement the reconcile below emits
  // (Dec 23, 2026, fix-all round 2 - no direct call here).
  // And the dependent systems reconcile in the same action
  // (src/leavers/standing-reconcile.js): checklist work and WOM Sync cases
  // the new standing makes stale are closed, not left for a sweep.
  const reconcile = require('../leavers/standing-reconcile');
  const summary = await reconcile.reconcileStandingSwap(interaction.client, interaction.guild, targetId, choice);
  const note = reconcile.summaryLine(summary);
  console.log(`${TAG} ${interaction.user.tag} (${interaction.user.id}) set standing for ${targetId} to ${choice}${note ? ` (${note})` : ''}`);
  await postModLog(interaction, `Website controls: <@${interaction.user.id}> set the standing for <@${targetId}> to ${choice}.${note ? ` ${note}` : ''}`);
  await interaction.reply({ content: `Standing for <@${targetId}> is now ${choice}.`, ephemeral: true });
}

// Move to Friend: the record clears, exactly as the old Clear
// record button did - the website then shows them as a Friend of
// the Clan while they hold the Friend role (published from roles
// by src/website/friends.js). Deliberately NOT the cleanup case: a Friend
// keeps their link and their plugin code, and no departure is
// recorded. Their checklist state does NOT carry over any more
// (Dec 11, 2026): the reconcile below closes their grant entries
// and files the Remove CC rank entry if they still hold a rank,
// like any other swap away from member.
async function handleFriendMove(interaction, targetId) {
  const guildId = interaction.guildId;
  if (!currentStanding(guildId, targetId)) {
    await interaction.reply({ content: `There is no record for <@${targetId}>. Nothing changed.`, ephemeral: true });
    return;
  }
  if (require('../leavers/leaver-cleanup').getCase(targetId)) {
    await interaction.reply({
      content: `<@${targetId}> has an open cleanup case. Restore it from the case post first, then move them.`,
      ephemeral: true,
    });
    return;
  }
  try {
    store.clearMembershipStanding(guildId, targetId);
  } catch (err) {
    console.error(`${TAG} standing write failed:`, err.message);
    await interaction.reply({ content: 'The record could not be saved. Nothing changed.', ephemeral: true });
    return;
  }
  // The comp roster refresh rides the standing.changed
  // announcement the reconcile below emits (Dec 23, 2026).
  const reconcile = require('../leavers/standing-reconcile');
  const summary = await reconcile.reconcileStandingSwap(interaction.client, interaction.guild, targetId, 'friend');
  const note = reconcile.summaryLine(summary);
  console.log(`${TAG} ${interaction.user.tag} (${interaction.user.id}) moved ${targetId} to Friend of the Clan (record cleared)${note ? ` (${note})` : ''}`);
  await postModLog(interaction, `Website controls: <@${interaction.user.id}> moved <@${targetId}> to Friend of the Clan (record cleared).${note ? ` ${note}` : ''}`);
  await interaction.reply({
    content: `The record for <@${targetId}> was cleared. They show as a Friend of the Clan while they hold the Friend role.`,
    ephemeral: true,
  });
}

// Remove from clan: opens a cleanup case (src/leavers/leaver-cleanup.js),
// which runs the reversible removal steps and holds the undo.
async function handleRemove(interaction, targetId) {
  const cleanup = require('../leavers/leaver-cleanup');
  if (cleanup.getCase(targetId)) {
    await interaction.reply({ content: `A cleanup case is already open for <@${targetId}>.`, ephemeral: true });
    return;
  }
  if (!currentStanding(interaction.guildId, targetId)) {
    await interaction.reply({ content: `There is no record for <@${targetId}>. Nothing to remove.`, ephemeral: true });
    return;
  }
  const opened = await cleanup.onPanelRemove(interaction.client, interaction.guild, targetId, interaction.user.id);
  if (!opened) {
    await interaction.reply({ content: `The cleanup case for <@${targetId}> could not be opened. Nothing changed.`, ephemeral: true });
    return;
  }
  console.log(`${TAG} ${interaction.user.tag} (${interaction.user.id}) removed ${targetId} from the clan (cleanup case)`);
  await postModLog(interaction, `Website controls: <@${interaction.user.id}> removed <@${targetId}> from the clan (cleanup case opened).`);
  await interaction.reply({
    content: `Cleanup case opened for <@${targetId}>. Record marked left, link parked, and a Remove CC rank entry is on the checklist.`,
    ephemeral: true,
  });
}

async function handleWebsiteControlsSelect(interaction) {
  if (!isOwner(interaction)) {
    await interaction.reply({ content: OWNER_ONLY, ephemeral: true });
    return;
  }
  const targetId = interaction.values && interaction.values[0];
  if (!targetId) return;
  await interaction.reply({ ...standingPayload(interaction.guildId, targetId), ephemeral: true });
}

module.exports = {
  currentStanding,
  standingPayload,
  personPickPayload,
  handleWebsiteControlsButton,
  handleWebsiteControlsSelect,
  modLogChannelId,
  postModLog,
};
