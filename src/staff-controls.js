// Staff Controls panel: one standing message in the Bot-Commands-Staff
// channel (config.staffControls.threadId holds that channel id; refresh
// edits the same message in place) holding the one-tap staff jobs:
//
//  - Bounty pool sync: bounty-sync.syncBountyPool
//  - Link an RSN: opens the staff-link flow (stafflink:open, routed to
//    src/staff-link.js; this module adds only the button)
//
// The owner jobs (seniority, bot status, permissions, apply stats,
// repost panels) live on the Owner Controls panel (src/owner-controls.js).
// There are no slash twins for these jobs: the buttons are the only door.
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
  intro: 'One-tap staff jobs. These buttons run the jobs and answer only to you.',
  lines: [
    '**Bounty pool sync** - Re-read the bounty sheet into the pool.',
    '**Link an RSN** - Link a RuneScape name to a member\'s Discord for them. Their active RSN does not change.',
  ],
  footer: 'Staff only. Every answer is private to the person who tapped.',
  buttons: {
    pool: 'Bounty pool sync',
    link: 'Link an RSN',
  },
  staffOnly: 'That button is for staff only.',
  poolDone: 'Bounty pool synced from the sheet.',
  poolFailed: (err) => `Bounty pool sync failed: ${err || 'unknown error'}. The current pool is unchanged.`,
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
      btn('sctl:pool', TEXT.buttons.pool, ButtonStyle.Primary),
      btn('stafflink:open', TEXT.buttons.link, ButtonStyle.Danger),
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
// bounty-sync is required lazily inside the handler: commands.js
// aggregates this module, so a top-level require could close a cycle.
async function handleStaffControlsButton(interaction) {
  const [, action] = interaction.customId.split(':');
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }

  if (action === 'pool') {
    await interaction.deferReply({ ephemeral: true });
    const { syncBountyPool } = require('./bounty-sync');
    const res = await syncBountyPool(interaction.client);
    await interaction.editReply(res && res.ok ? TEXT.poolDone : TEXT.poolFailed(res && res.error));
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
