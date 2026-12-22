// Handles clicks on role-toggle buttons posted by /setup (panel: roles).
// Button custom IDs look like: "role:<roleId>" or "ticket:<action>"
const { handleTicketButton, handleMemberButton } = require('./tickets');
const { handleApplyButton } = require('./recruit');
const { handleCcButton } = require('./cc-checklist');
const { handleWomSyncButton } = require('./wom-sync-alerts');
const { handleRosterButton } = require('./roster');
const { handleSuggestButton } = require('./suggestions');
const { handleBountyButton } = require('./bounty');
const { handleTeamButton } = require('./teams');
const { handleCompareButton, handleCompareSwapButton, handleCompareAltButton, handleCompareMineButton, handleLeaderboardButton, handleLbSwapButton, handleLbBackButton, handleGainsButton, handleBridgeButton, handleRefreshButton, handleDryCatButton, handleDryViewButton, handleHubButton, handleHubBackButton, handleHubMineButton, handleProfileButton, handleLbProfileButton } = require('./showoff');
const { handleWipeButton } = require('./wipe');
const { handleHelpButton } = require('./guide');
const { handleStaffLinkButton } = require('./staff-link');
const { handleBumpButton } = require('./bump-tool');
const { handleWebsiteControlsButton } = require('./website-controls');
const { handleCleanupButton } = require('./leaver-cleanup');
const { handleRoleSyncButton } = require('./role-sync-panel');
const { handleStandingWatchButton } = require('./standing-watch');
const { handleStaffControlsButton } = require('./staff-controls');
const { handleOwnerControlsButton } = require('./owner-controls');
const { handleModmailButton } = require('./modmail');
const { handleConversationButton } = require('./conversations');
const { handleNoteButton } = require('./notes');
const { handleForceUnlinkButton } = require('./plugin-connect');
const { handleReminderButton } = require('./reminder-panel');
const { handleActivityButton } = require('./activity');
const { handleQuietRosterButton } = require('./quiet-roster');
const { handleNeedsAttentionButton } = require('./needs-attention');
const { handleStaffHubButton } = require('./staff-hub');
const { handleWrappedButton } = require('./wrapped-demo');
const { handleRecapButton } = require('./wrapped-recap');
const { handleMember360Button } = require('./member-360');
const { handleCompHubButton } = require('./comp-hub');
const { handleCharacterButton } = require('./character');
const config = require('./config');

function panelRoleIds() {
  const ids = new Set();
  for (const panel of config.rolePanels || []) {
    for (const b of panel.buttons || []) {
      if (b.roleId) ids.add(b.roleId);
    }
  }
  return ids;
}

async function routeButton(interaction) {
  const [kind, roleId] = interaction.customId.split(':');
  if (kind === 'help') return handleHelpButton(interaction);
  if (kind === 'bump') return handleBumpButton(interaction);
  if (kind === 'ticket') return handleTicketButton(interaction);
  // Become a Member picker (member:kind:*, member:pick:*) and its RSN
  // confirm (member:confirm, member:wrongname).
  if (kind === 'member') return handleMemberButton(interaction);
  if (kind === 'stafflink') return handleStaffLinkButton(interaction);
  if (kind === 'webctl') return handleWebsiteControlsButton(interaction);
  if (kind === 'cleanup') return handleCleanupButton(interaction);
  if (kind === 'rsync') return handleRoleSyncButton(interaction);
  if (kind === 'swatch') return handleStandingWatchButton(interaction);
  if (kind === 'sctl') return handleStaffControlsButton(interaction);
  if (kind === 'octl') return handleOwnerControlsButton(interaction);
  if (kind === 'modmail') return handleModmailButton(interaction);
  // Conversation thread header (src/conversations.js): Close and Notes,
  // both keyed to the thread (conv:close:<threadId>, conv:notes:<threadId>).
  if (kind === 'conv') return handleConversationButton(interaction);
  if (kind === 'note') return handleNoteButton(interaction);
  if (kind === 'forceunlink') return handleForceUnlinkButton(interaction);
  if (kind === 'remind') return handleReminderButton(interaction);
  if (kind === 'act') return handleActivityButton(interaction);
  if (kind === 'quiet') return handleQuietRosterButton(interaction);
  if (kind === 'char') return handleCharacterButton(interaction);
  if (kind === 'compweek') return require('./comp-week').handleCompWeekButton(interaction);
  if (kind === 'needs') return handleNeedsAttentionButton(interaction);
  // Only hub:refresh belongs to the Staff Hub. Every other hub:* button
  // is a /profile card button and falls through to handleHubButton
  // below; claiming the whole kind here broke the profile card's
  // buttons for members (Dec 21, 2026 inventory, item 1).
  if (kind === 'hub' && roleId === 'refresh') return handleStaffHubButton(interaction);
  if (kind === 'wrapped') return handleWrappedButton(interaction);
  // Comp recap deck (recap:prev|next|mine|guess|receipts|winnercard).
  if (kind === 'recap') return handleRecapButton(interaction);
  // Member 360: the Staff Controls button (m360:open) and the card's
  // View notes / Start modmail buttons (m360:notes:<id>, m360:mm:<id>).
  if (kind === 'm360') return handleMember360Button(interaction);
  // /comp card's Refresh (comphub:refresh:<callerId>): re-reads and
  // edits the card in place; anyone may tap it.
  if (kind === 'comphub') return handleCompHubButton(interaction);
  if (kind === 'apply') return handleApplyButton(interaction);
  if (kind === 'cc') return handleCcButton(interaction);
  if (kind === 'womsync') return handleWomSyncButton(interaction);
  if (kind === 'roster') return handleRosterButton(interaction);
  if (kind === 'suggest') return handleSuggestButton(interaction);
  if (kind === 'bounty') return handleBountyButton(interaction);
  if (kind === 'team') return handleTeamButton(interaction);
  if (kind === 'cmp') return handleCompareButton(interaction);
  if (kind === 'wipe') return handleWipeButton(interaction);
  if (kind === 'cmpswap') return handleCompareSwapButton(interaction);
  if (kind === 'cmpalt') return handleCompareAltButton(interaction);
  if (kind === 'cmpmine') return handleCompareMineButton(interaction);
  if (kind === 'lbtab' || kind === 'lbg' || kind === 'lbpage' || kind === 'lbvar') return handleLeaderboardButton(interaction);
  if (kind === 'lbswap') return handleLbSwapButton(interaction);
  if (kind === 'lbback') return handleLbBackButton(interaction);
  if (kind === 'gains') return handleGainsButton(interaction);
  if (kind === 'bridge') return handleBridgeButton(interaction);
  if (kind === 'refresh') return handleRefreshButton(interaction);
  if (kind === 'drycat') return handleDryCatButton(interaction);
  if (kind === 'dryview') return handleDryViewButton(interaction);
  if (kind === 'hub') return handleHubButton(interaction);
  if (kind === 'hubback') return handleHubBackButton(interaction);
  if (kind === 'hubmine') return handleHubMineButton(interaction);
  if (kind === 'prof') return handleProfileButton(interaction);
  if (kind === 'lbprof') return handleLbProfileButton(interaction);
  if (kind !== 'role') return;

  if (!panelRoleIds().has(roleId)) {
    await interaction.reply({ content: 'That button is not part of the role panels.', ephemeral: true });
    return;
  }

  const role = interaction.guild.roles.cache.get(roleId);
  if (!role) {
    await interaction.reply({ content: 'That role no longer exists. Tell staff.', ephemeral: true });
    return;
  }

  const member = interaction.member;
  const botMember = interaction.guild.members.me;

  // #1 gotcha with role bots: the bot's own role must sit ABOVE every role it hands out.
  if (botMember && role.position >= botMember.roles.highest.position) {
    await interaction.reply({
      content: `I can't assign **${role.name}**. Tell staff.`,
      ephemeral: true,
    });
    return;
  }

  if (member.roles.cache.has(roleId)) {
    await member.roles.remove(roleId);
    await interaction.reply({ content: `Removed **${role.name}**.`, ephemeral: true });
  } else {
    await member.roles.add(roleId);
    await interaction.reply({ content: `Added **${role.name}**.`, ephemeral: true });
  }
}

module.exports = { routeButton };
