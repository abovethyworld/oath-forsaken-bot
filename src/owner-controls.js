// Owner Controls panel: one standing message in the Owner-Notes
// channel (config.ownerControls.channelId; refresh edits the same
// message in place, and a deleted message is reposted there) holding
// the one-tap owner jobs. The buttons
// are the only door to these jobs (their slash commands are gone), so
// every handler checks isOwner FIRST, before any deferReply and before
// the job runs. Refusal is one ephemeral reply: `Owner only.`
//
//  - Sync seniority: seniority.syncSeniority, then the answer carries the
//    Role Sync status (role-sync-panel's own render) and its Fix buttons
//  - Bot status: commands.buildBotStatusEmbed
//  - Check permissions: permissions.syncDrift
//  - Apply stats: recruit.buildApplyStatsEmbed (30 days)
//  - Set standing: webctl:open, routed to the Website Controls flow
//    (src/website-controls.js, owner-gated there too)
//  - Repost panels: CC Rank Checklist, Staff Controls, Owner Controls
//
// The shared job functions are NOT gated: the daily seniority loop and
// other non-interaction callers use them. The gate is on this module's
// button handlers and the webctl flow only.
//
// State lives in data/owner-controls-panel.json:
// { messageId, channelId }.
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
const { ZAMORAK_RED, isOwner, safeFetch } = require('./utils');

const TAG = '[owner-controls]';
const STATE_FILE = path.join(__dirname, '..', 'data', 'owner-controls-panel.json');

// =====================================================================
// PANEL TEXT. Every string the panel and its replies show lives in
// this one block, so the wording can be swapped in a single edit.
// =====================================================================
const TEXT = {
  title: '⛧ Owner Controls ⛧',
  intro: 'One-tap owner jobs. These buttons run the jobs and answer only to you.',
  lines: [
    '**Sync seniority** - Assign rank roles from join dates.',
    '**Bot status** - Jobs, services and data files.',
    '**Check permissions** - Look for channels new members can see that they should not.',
    '**Apply stats** - Application decisions for the last 30 days.',
    "**Set standing** - Fix a member's recorded standing by hand: member, guest, Friend of the Clan, or remove them.",
    '**Repost panels** - Refresh the panels: CC Rank Checklist, Staff Controls, Owner Controls, and this one.',
  ],
  footer: 'Owner only. Every answer is private.',
  buttons: {
    seniority: 'Sync seniority',
    status: 'Bot status',
    perms: 'Check permissions',
    applystats: 'Apply stats',
    standing: 'Set standing',
    panels: 'Repost panels',
  },
  ownerOnly: 'Owner only.',
  seniorityDone: 'Seniority ranks synced.',
  permsFailed: 'Could not run the check. Try again.',
  permsClear: 'All clear. New members can only see the expected channels.',
  permsDrift: (names) => `**Drift found:** ${names.length} channel(s) visible to new members that should not be:\n${names.map((n) => `• #${n}`).join('\n')}`,
  applyStatsEmpty: 'No application decisions in the last 30 days.',
  panelsDone: (lines) => `Panel reposts:\n${lines.join('\n')}`,
  panelOk: (name) => `• ${name}: refreshed`,
  panelFailed: (name) => `• ${name}: FAILED, check the bot log`,
};

// ---- State ------------------------------------------------------------
function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      return {
        messageId: raw.messageId || null,
        channelId: raw.channelId || null,
      };
    }
  } catch { /* first run or unreadable: start empty */ }
  return { messageId: null, channelId: null };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    messageId: state.messageId || null,
    channelId: state.channelId || null,
  });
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
      btn('octl:seniority', TEXT.buttons.seniority, ButtonStyle.Primary),
      btn('octl:status', TEXT.buttons.status, ButtonStyle.Primary),
      btn('octl:perms', TEXT.buttons.perms, ButtonStyle.Primary),
    ),
    new ActionRowBuilder().addComponents(
      btn('octl:applystats', TEXT.buttons.applystats, ButtonStyle.Primary),
      btn('webctl:open', TEXT.buttons.standing, ButtonStyle.Primary),
      btn('octl:panels', TEXT.buttons.panels, ButtonStyle.Secondary),
    ),
  ];
}

// ---- Home ---------------------------------------------------------------
// The panel's home is the Owner-Notes channel itself: a plain text
// channel, owner + bot only. Cache first, API fetch as fallback.
async function panelHome(guild, cfg = config) {
  const id = cfg.ownerControls && cfg.ownerControls.channelId;
  if (!id) return null;
  const cached = guild.channels.cache.get(id);
  if (cached) return cached;
  try { return await guild.channels.fetch(id); } catch { return null; }
}

// ---- Refresh ----------------------------------------------------------------
// Edits the standing message in place; if it is gone (deleted, or the
// stored state still points at the panel's old thread home), posts a
// fresh one in Owner-Notes and stores its id. Returns true when a new
// message was posted.
async function editOrPost(channel, state, payload) {
  if (state.messageId) {
    const msg = await safeFetch(channel.messages.fetch(state.messageId), 'owner-controls refresh');
    if (msg) {
      await msg.edit(payload);
      return false;
    }
  }
  const msg = await channel.send(payload);
  const fresh = loadState();
  fresh.messageId = msg.id;
  fresh.channelId = channel.id;
  saveState(fresh);
  return true;
}

async function doRefresh(guild) {
  try {
    const channel = await panelHome(guild);
    if (!channel) {
      console.error(`${TAG} panel home not found (config.ownerControls.channelId)`);
      return { ok: false, created: false };
    }
    const state = loadState();
    // State from the panel's old thread home names that thread as the
    // channel: its message id means nothing in Owner-Notes, so the
    // first refresh here posts fresh instead of hunting for it.
    if (state.channelId && state.channelId !== channel.id) state.messageId = null;
    const created = await editOrPost(channel, state, {
      embeds: [buildEmbed()],
      components: buildButtons(),
      allowedMentions: { parse: [] },
    });
    return { ok: true, created };
  } catch (err) {
    console.error(`${TAG} refresh failed:`, err.message);
    return { ok: false, created: false };
  }
}

// Refreshes run one at a time on a module-level chain, so a boot
// refresh and a Repost panels tap cannot both post the panel twice.
let chain = Promise.resolve();
function refreshDetailed(guild) {
  const run = chain.then(() => doRefresh(guild));
  chain = run.catch(() => ({ ok: false, created: false }));
  return run.catch(() => ({ ok: false, created: false }));
}
async function refresh(guild) {
  return (await refreshDetailed(guild)).ok;
}

// ---- Buttons ----------------------------------------------------------------
// Sibling modules are required lazily inside the handlers: commands.js
// aggregates this module, so a top-level require of it (or of the
// panels this one refreshes) would close a require cycle.
async function handleOwnerControlsButton(interaction) {
  const [, action] = interaction.customId.split(':');
  if (!isOwner(interaction)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true });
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
    // THE FOLD: the answer carries the Role Sync status, rendered by
    // role-sync-panel's own code against current state (page 0).
    const roleSync = require('./role-sync-panel');
    const payload = { content: TEXT.seniorityDone };
    try {
      const state = await roleSync.currentState(guild);
      payload.embeds = [roleSync.buildEmbed(state)];
      const rows = roleSync.buildButtons(state);
      if (rows.length) payload.components = rows;
    } catch (err) {
      console.error(`${TAG} role sync status failed:`, err.message);
    }
    await interaction.editReply(payload);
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

  if (action === 'panels') {
    await interaction.deferReply({ ephemeral: true });
    const jobs = [
      ['CC Rank Checklist', () => require('./cc-checklist').refreshChecklist(guild)],
      ['Staff Controls', () => require('./staff-controls').refresh(guild)],
      ['Owner Controls', () => refresh(guild)],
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
// /setup-owner-controls posts the panel. It is a panel setup command, not
// a covered job, so it stays. Owner-gated like the panel it posts.
async function setupCommand(interaction) {
  if (!isOwner(interaction)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const { ok, created } = await refreshDetailed(interaction.guild);
  let answer = ok
    ? 'Owner controls panel posted/refreshed.'
    : 'The Owner-Notes channel was not found. The panel was not posted.';
  if (ok && created) answer += ' The panel was not in Owner-Notes, so it was posted.';
  await interaction.editReply(answer);
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('setup-owner-controls')
      .setDescription('Post the owner controls panel in Owner-Notes (Admin only)')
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
  refreshDetailed,
  handleOwnerControlsButton,
};
