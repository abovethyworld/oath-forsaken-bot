// Staff Controls panel: one standing embed in its own
// Bot-Commands-Staff thread holding the one-tap staff jobs that
// otherwise need slash commands. Every button runs the same code
// as its slash command twin and answers with an ephemeral reply,
// so the panel adds no new write path of its own:
//
//  - Sync seniority: seniority.syncSeniority (same as /sync-seniority)
//  - Bot status: the /bot-status embed (commands.buildBotStatusEmbed)
//  - Check permissions: permissions.syncDrift (same as /check-permissions)
//  - Apply stats: recruit.buildApplyStatsEmbed (same as /apply-stats, 30 days)
//  - Bounty pool sync: bounty-sync.syncBountyPool (same as /bounty pool-sync)
//  - Repost panels: the standing refresh of the other staff panels
//    (Role Sync, CC Rank Checklist, Website Controls, Link an RSN)
//    plus this one.
//
// No calendar button: the owner froze the Event Calendar panel on
// Dec 4, 2026, so nothing here touches it.
//
// State lives in data/staff-controls-panel.json: just the panel
// message id and channel id, like the other standing panels.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { atomicWrite } = require('./store');
const { ZAMORAK_RED, isStaff, safeFetch } = require('./utils');

const TAG = '[staff-controls]';
const STATE_FILE = path.join(__dirname, '..', 'data', 'staff-controls-panel.json');

// =====================================================================
// PANEL TEXT. Every string the panel and its replies show lives in
// this one block, so the wording can be swapped in a single edit.
// =====================================================================
const TEXT = {
  title: '⛧ Staff Controls ⛧',
  intro: 'One-tap staff jobs. The slash commands still work; these buttons run the same jobs and answer only to you.',
  lines: [
    '**Sync seniority** - Assign rank roles from join dates.',
    '**Bot status** - Jobs, services and data files.',
    '**Check permissions** - Look for channels new members can see that they should not.',
    '**Apply stats** - Application decisions for the last 30 days.',
    '**Bounty pool sync** - Re-read the bounty sheet into the pool.',
    '**Repost panels** - Refresh the staff panels: Role Sync, CC Rank Checklist, Website Controls, Link an RSN, and this one.',
  ],
  footer: 'Staff only. Every answer is private to the person who tapped.',
  buttons: {
    seniority: 'Sync seniority',
    status: 'Bot status',
    perms: 'Check permissions',
    applystats: 'Apply stats',
    pool: 'Bounty pool sync',
    panels: 'Repost panels',
  },
  staffOnly: 'That button is for staff only.',
  seniorityDone: 'Seniority ranks synced.',
  permsFailed: 'Could not run the check. Try again.',
  permsClear: 'All clear. New members can only see the expected channels.',
  permsDrift: (names) => `**Drift found:** ${names.length} channel(s) visible to new members that should not be:\n${names.map((n) => `• #${n}`).join('\n')}`,
  applyStatsEmpty: 'No application decisions in the last 30 days.',
  poolDone: 'Bounty pool synced from the sheet.',
  poolFailed: (err) => `Bounty pool sync failed: ${err || 'unknown error'}. The current pool is unchanged.`,
  panelsDone: (lines) => `Panel reposts:\n${lines.join('\n')}`,
  panelOk: (name) => `• ${name}: refreshed`,
  panelFailed: (name) => `• ${name}: FAILED, check the bot log`,
};

// ---- State ------------------------------------------------------------
function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      return { messageId: raw.messageId || null, channelId: raw.channelId || null };
    }
  } catch { /* first run or unreadable: start empty */ }
  return { messageId: null, channelId: null };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, { messageId: state.messageId || null, channelId: state.channelId || null });
}

// ---- Rendering ----------------------------------------------------------
function buildEmbed() {
  return new EmbedBuilder()
    .setTitle(TEXT.title)
    .setColor(ZAMORAK_RED)
    .setDescription([TEXT.intro, '', ...TEXT.lines].join('\n'))
    .setFooter({ text: TEXT.footer });
}

function buildButtons() {
  const btn = (id, label, style) => new ButtonBuilder()
    .setCustomId(id).setLabel(label).setStyle(style);
  return [
    new ActionRowBuilder().addComponents(
      btn('sctl:seniority', TEXT.buttons.seniority, ButtonStyle.Primary),
      btn('sctl:status', TEXT.buttons.status, ButtonStyle.Primary),
      btn('sctl:perms', TEXT.buttons.perms, ButtonStyle.Primary),
    ),
    new ActionRowBuilder().addComponents(
      btn('sctl:applystats', TEXT.buttons.applystats, ButtonStyle.Primary),
      btn('sctl:pool', TEXT.buttons.pool, ButtonStyle.Primary),
      btn('sctl:panels', TEXT.buttons.panels, ButtonStyle.Secondary),
    ),
  ];
}

// ---- Home ---------------------------------------------------------------
function panelHome(guild, cfg = config) {
  const id = cfg.staffControls && cfg.staffControls.threadId;
  if (!id) return null;
  return guild.channels.cache.get(id) || null;
}

// ---- Refresh ----------------------------------------------------------------
async function editOrPost(channel, state, payload) {
  if (state.messageId) {
    const msg = await safeFetch(channel.messages.fetch(state.messageId), 'staff-controls refresh');
    if (msg) {
      await msg.edit(payload);
      return;
    }
  }
  const msg = await channel.send(payload);
  const fresh = loadState();
  fresh.messageId = msg.id;
  fresh.channelId = channel.id;
  saveState(fresh);
}

async function doRefresh(guild) {
  const channel = panelHome(guild);
  if (!channel) {
    console.error(`${TAG} panel home not found (config.staffControls.threadId)`);
    return false;
  }
  try {
    const state = loadState();
    if (state.channelId && state.channelId !== channel.id) state.messageId = null;
    const payload = {
      embeds: [buildEmbed()],
      components: buildButtons(),
      allowedMentions: { parse: [] },
    };
    if (channel.isThread && channel.isThread() && channel.archived) {
      await channel.setArchived(false);
    }
    await editOrPost(channel, state, payload);
    return true;
  } catch (err) {
    console.error(`${TAG} refresh failed:`, err.message);
    return false;
  }
}

// Refreshes run one at a time on a module-level chain, so a boot
// refresh and a Repost panels tap cannot both post the panel twice.
let chain = Promise.resolve();
function refresh(guild) {
  const run = chain.then(() => doRefresh(guild));
  chain = run.catch(() => false);
  return run.catch(() => false);
}

// ---- Buttons ----------------------------------------------------------------
// Sibling modules are required lazily inside the handlers: commands.js
// aggregates this module, so a top-level require of it (or of the
// panels this one refreshes) would close a require cycle.
async function handleStaffControlsButton(interaction) {
  const [, action] = interaction.customId.split(':');
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const guild = interaction.guild;

  if (action === 'status') {
    await interaction.deferReply({ ephemeral: true });
    const { buildBotStatusEmbed } = require('./commands');
    await interaction.editReply({ embeds: [await buildBotStatusEmbed()] });
    return;
  }

  if (action === 'seniority') {
    await interaction.deferReply({ ephemeral: true });
    const { syncSeniority } = require('./seniority');
    await syncSeniority(interaction.client, {});
    await interaction.editReply(TEXT.seniorityDone);
    return;
  }

  if (action === 'perms') {
    await interaction.deferReply({ ephemeral: true });
    const { syncDrift } = require('./permissions');
    const drifted = await syncDrift(interaction.client, { silent: true });
    if (drifted === null) await interaction.editReply(TEXT.permsFailed);
    else if (drifted.length === 0) await interaction.editReply(TEXT.permsClear);
    else await interaction.editReply(TEXT.permsDrift(drifted));
    return;
  }

  if (action === 'applystats') {
    const { buildApplyStatsEmbed } = require('./recruit');
    const embed = buildApplyStatsEmbed(interaction.guildId, 30);
    if (!embed) {
      await interaction.reply({ content: TEXT.applyStatsEmpty, ephemeral: true });
    } else {
      await interaction.reply({ embeds: [embed], ephemeral: true });
    }
    return;
  }

  if (action === 'pool') {
    await interaction.deferReply({ ephemeral: true });
    const { syncBountyPool } = require('./bounty-sync');
    const res = await syncBountyPool(interaction.client);
    await interaction.editReply(res && res.ok ? TEXT.poolDone : TEXT.poolFailed(res && res.error));
    return;
  }

  if (action === 'panels') {
    await interaction.deferReply({ ephemeral: true });
    const jobs = [
      ['Role Sync', () => require('./role-sync-panel').refresh(guild)],
      ['CC Rank Checklist', () => require('./cc-checklist').refreshChecklist(guild)],
      ['Website Controls', () => require('./website-controls').refreshWebsiteControlsPanel(guild)],
      ['Link an RSN', () => require('./staff-link').refreshStaffLinkPanel(guild)],
      ['Staff Controls', () => refresh(guild)],
    ];
    const lines = [];
    for (const [name, fn] of jobs) {
      let ok = false;
      try { ok = await fn(); } catch { ok = false; }
      lines.push(ok === false ? TEXT.panelFailed(name) : TEXT.panelOk(name));
    }
    await interaction.editReply(TEXT.panelsDone(lines));
  }
}

// ---- Command ----------------------------------------------------------------
async function setupCommand(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'That command is for staff only.', ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const posted = await refresh(interaction.guild);
  await interaction.editReply(
    posted ? 'Staff controls panel posted/refreshed.' : 'The panel thread was not found. The panel was not posted.',
  );
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('setup-staff-controls')
      .setDescription('Post the staff controls panel in its thread (Admin only)')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
    run: setupCommand,
  },
];

module.exports = {
  commands,
  TEXT,
  loadState,
  saveState,
  buildEmbed,
  buildButtons,
  panelHome,
  refresh,
  handleStaffControlsButton,
};
