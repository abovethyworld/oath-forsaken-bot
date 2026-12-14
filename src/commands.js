// All slash commands: definitions + handlers.
// Setup commands need Administrator.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  SlashCommandBuilder,
} = require('discord.js');
const config = require('./config');
const { ZAMORAK_RED, isStaff } = require('./utils');
const tickets = require('./tickets');
const eventCalendar = require('./event-calendar');
const seniority = require('./seniority');
const ccChecklist = require('./cc-checklist');
const recruit = require('./recruit');
const permissions = require('./permissions');
const roster = require('./roster');
const teams = require('./teams');
const showoff = require('./showoff');
const pluginConnect = require('./plugin-connect');
const guide = require('./guide');
const staffControls = require('./staff-controls');
const modmail = require('./modmail');
const ownerControls = require('./owner-controls');
const notes = require('./notes');
const activity = require('./activity');
// /character is NOT registered (Dec 14, 2026, owner order: "remove
// character command its not ready"). src/character.js stays in place
// - its pet-ownership sync still runs from index.js and the shared
// character record/portraits are untouched - only the slash command,
// its Edit picker flow, and its button/select dispatch are off.
const { postOrEdit, postOrEditMany } = require('./panel-store');

const STYLE_MAP = {
  Primary: ButtonStyle.Primary,
  Secondary: ButtonStyle.Secondary,
  Success: ButtonStyle.Success,
  Danger: ButtonStyle.Danger,
};

// Discord allows max 5 buttons per row, 5 rows per message (25 buttons/message).
function chunkButtons(buttons) {
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) {
    const row = new ActionRowBuilder();
    for (const b of buttons.slice(i, i + 5)) {
      const btn = new ButtonBuilder()
        .setCustomId(`role:${b.roleId}`)
        .setLabel(b.label)
        .setStyle(STYLE_MAP[b.style] || ButtonStyle.Secondary);
      if (b.emoji) btn.setEmoji(b.emoji);
      row.addComponents(btn);
    }
    rows.push(row);
  }
  return rows;
}

function panelToEmbed(panel) {
  const embed = new EmbedBuilder()
    .setTitle(panel.title)
    .setDescription(panel.description || '')
    .setColor(panel.color ?? ZAMORAK_RED);
  if (panel.banner) embed.setImage(panel.banner);
  return embed;
}

function sectionsToDescription(intro, sections, footer) {
  const DIV = '\u26E7 \u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501 \u26E7';
  let desc = intro ? `${intro}\n\n` : '';
  for (const s of sections || []) {
    if (s.divider_before) desc += `${DIV}\n`;
    desc += `**${s.heading}**\n${s.body}\n\n`;
  }
  if (footer) desc += `*${footer}*`;
  return desc.trim();
}

async function postRolePanels(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: 'You do not have permission to use this command.', ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const channel = interaction.guild.channels.cache.get(config.channels.roles);
  if (!channel) {
    await interaction.editReply('Roles channel not found. Tell staff.');
    return;
  }
  const payloads = [];
  for (const panel of config.rolePanels) {
    const rows = chunkButtons(panel.buttons || []);
    // Split into multiple messages if a panel somehow exceeds 25 buttons.
    for (let i = 0; i < rows.length; i += 5) {
      const msgRows = rows.slice(i, i + 5);
      const payload = { components: msgRows };
      if (i === 0) payload.embeds = [panelToEmbed(panel)];
      payloads.push(payload);
    }
  }
  const posted = await postOrEditMany(channel, 'roles', payloads);
  await interaction.editReply(`Posted/refreshed ${posted} role panel message(s) in ${channel}.`);
}

async function postRules(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: 'You do not have permission to use this command.', ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const channel = interaction.guild.channels.cache.get(config.channels.rules);
  if (!channel) {
    await interaction.editReply('Rules channel not found. Tell staff.');
    return;
  }
  const r = config.rules;
  const embed = new EmbedBuilder()
    .setTitle(r.title)
    .setDescription(sectionsToDescription(r.intro, r.sections, r.footer))
    .setColor(r.color ?? ZAMORAK_RED);
  if (r.banner) embed.setImage(r.banner);
  await postOrEdit(channel, 'rules', { embeds: [embed] });
  await interaction.editReply(`Rules posted/refreshed in ${channel}.`);
}

async function postRanks(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: 'You do not have permission to use this command.', ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const channel = interaction.guild.channels.cache.get(config.channels.clanRanks || config.channels.rules);
  if (!channel) {
    await interaction.editReply('Rules channel not found. Tell staff.');
    return;
  }
  const r = config.rankInfo;
  const embed = new EmbedBuilder()
    .setTitle(r.title)
    .setDescription(sectionsToDescription(r.intro, r.sections, r.footer))
    .setColor(r.color ?? ZAMORAK_RED);
  if (r.banner) embed.setImage(r.banner);
  await postOrEdit(channel, 'ranks', { embeds: [embed] });
  await interaction.editReply(`Ranks info posted/refreshed in ${channel}.`);
}

// ─── /setup: the one panel-posting command ──────────────────────────
// The ten /setup-* commands collapsed into this one in the Dec 10,
// 2026 command cleanup. Three of the ten panels (CC Rank Checklist,
// Staff Controls, Owner Controls) are covered by the Owner Controls
// "Repost panels" button, so they are not choices here. The other
// seven dispatch to the same handlers the old commands ran, with
// their own gates and replies intact. The strikes panel was one of
// the seven until the strike system was removed Dec 11, 2026. The
// team panel was retired Dec 12, 2026 (the owner's ruling: Find-A-Team
// keeps only its header photo, no panel); teams.postTeamPanel stays
// in src/teams.js, dormant and undispatched.
const SETUP_PANELS = {
  applications: (interaction) => recruit.setupApplications(interaction),
  ranks: (interaction) => postRanks(interaction),
  roles: (interaction) => postRolePanels(interaction),
  rules: (interaction) => postRules(interaction),
  tickets: (interaction) => tickets.setupTickets(interaction),
};

async function setupDispatch(interaction) {
  const run = SETUP_PANELS[interaction.options.getString('panel')];
  if (!run) {
    await interaction.reply({ content: 'Unknown panel.', ephemeral: true });
    return;
  }
  await run(interaction);
}

// ─── /panel-text (staff) ────────────────────────────────────────────
const panelText = require('./panel-text').createPanelText();
const { compRosterCommand } = require('./comp-roster');

async function panelTextCommand(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'This command is for staff.', ephemeral: true });
    return;
  }
  const sub = interaction.options.getSubcommand();
  if (sub === 'list') {
    const r = panelText.registry();
    const text = `**Panels**\n${r.panels.map((k) => `\`${k}\``).join(', ')}\n\n**Guide**\n${r.guide.map((k) => `\`${k}\``).join(', ')}`;
    await interaction.reply({ content: text.slice(0, 1990), ephemeral: true });
    return;
  }
  const key = interaction.options.getString('key', true).trim();
  const known = panelText.registry();
  if (!known.panels.includes(key) && !known.guide.includes(key)) {
    await interaction.reply({ content: panelText.validate(key, 'x'), ephemeral: true });
    return;
  }
  if (sub === 'get') {
    const cur = panelText.get(key, config);
    const tag = panelText.isOverridden(key) ? 'Changed text' : 'Original text';
    await interaction.reply({ content: `**${key}** (${tag})\n${cur}`.slice(0, 1990), ephemeral: true });
    return;
  }
  if (sub === 'clear') {
    const res = panelText.clear(key, config);
    await interaction.reply({ content: res.ok ? `Cleared. ${key} is back to the original text.` : res.message, ephemeral: true });
    return;
  }
  if (sub === 'set') {
    const modalId = `paneltext:${interaction.id}`;
    const input = new TextInputBuilder()
      .setCustomId('text')
      .setLabel('New text')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(panelText.MAX_LEN)
      .setValue(panelText.get(key, config).slice(0, panelText.MAX_LEN));
    const modal = new ModalBuilder()
      .setCustomId(modalId)
      .setTitle('Change text')
      .addComponents(new ActionRowBuilder().addComponents(input));
    await interaction.showModal(modal);
    const sub2 = await interaction
      .awaitModalSubmit({ time: 10 * 60 * 1000, filter: (i) => i.customId === modalId && i.user.id === interaction.user.id })
      .catch(() => null);
    if (!sub2) return;
    const res = panelText.set(key, sub2.fields.getTextInputValue('text'), config);
    const msg = res.ok
      ? (key.startsWith('guide.')
        ? 'Saved. The new wording shows on the next /help.'
        : 'Saved. Panels pick it up on their next post or re-post with the /setup commands.')
      : res.message;
    await sub2.reply({ content: msg, ephemeral: true });
  }
}

// ─── Bot status embed (Owner Controls button) ────────────────────────────────────────────
function ago(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function span(ms) {
  const m = Math.floor(ms / 60000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
}

async function reachable(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(3000) });
    return true;
  } catch {
    return false;
  }
}

// The bot status embed, used by the Owner Controls panel button.
async function buildBotStatusEmbed() {
  const fs = require('node:fs');
  const path = require('node:path');
  const now = Date.now();
  const version = require('../package.json').version;

  const jobs = require('./job-status').readStatus();
  const jobLines = Object.entries(jobs).map(([name, j]) => {
    const ok = j.lastOk ? new Date(j.lastOk).getTime() : 0;
    const fail = j.lastFail ? new Date(j.lastFail).getTime() : 0;
    if (fail > ok) return `${name}: FAILED ${ago(now - fail)}: ${j.lastError || 'unknown error'}`;
    return `${name}: ok ${ago(now - ok)}`;
  });

  const checks = await Promise.all([
    ['Card API', 'https://oathforsaken.cc/api/cards'],
    ['Wise Old Man', 'https://api.wiseoldman.net/v2'],
    ['RuneProfile', 'https://api.runeprofile.com/v1'],
  ].map(async ([label, url]) => `${label}: ${(await reachable(url)) ? 'reachable' : 'NOT reachable'}`));

  const dataLines = ['membership.json', 'bounties.json', 'job-status.json'].map((f) => {
    try {
      const st = fs.statSync(path.join(__dirname, '..', 'data', f));
      return `${f}: updated ${ago(now - st.mtimeMs)}`;
    } catch {
      return `${f}: no file yet`;
    }
  });

  const jobText = jobLines.length ? jobLines.join('\n') : 'Jobs have not run yet since boot.';
  const embed = new EmbedBuilder()
    .setColor(ZAMORAK_RED)
    .setTitle('Bot status')
    .addFields(
      { name: 'Running', value: `Up for ${span(process.uptime() * 1000)}\nVersion ${version}` },
      { name: 'Jobs', value: jobText.length > 1000 ? `${jobText.slice(0, 997)}...` : jobText },
      { name: 'Services', value: checks.join('\n') },
      { name: 'Data files', value: dataLines.join('\n') },
    );
  return embed;
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('setup')
      .setDescription('Post or refresh one of the server panels')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addStringOption((o) => o.setName('panel').setDescription('Which panel').setRequired(true)
        .addChoices(
          { name: 'Applications', value: 'applications' },
          { name: 'Clan ranks', value: 'ranks' },
          { name: 'Roles', value: 'roles' },
          { name: 'Rules', value: 'rules' },
          { name: 'Tickets', value: 'tickets' },
        )),
    run: setupDispatch,
  },
  {
    data: new SlashCommandBuilder()
      .setName('panel-text')
      .setDescription('Change panel and guide wording')
      .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
      .addSubcommand((c) => c.setName('list').setDescription('Show the texts you can change'))
      .addSubcommand((c) => c.setName('get').setDescription('Show the current text')
        .addStringOption((o) => o.setName('key').setDescription('Which text').setRequired(true)))
      .addSubcommand((c) => c.setName('set').setDescription('Change a text')
        .addStringOption((o) => o.setName('key').setDescription('Which text').setRequired(true)))
      .addSubcommand((c) => c.setName('clear').setDescription('Go back to the original text')
        .addStringOption((o) => o.setName('key').setDescription('Which text').setRequired(true))),
    run: panelTextCommand,
  },
  {
    data: new SlashCommandBuilder()
      .setName('comp-roster')
      .setDescription('Get the competition roster file')
      .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),
    run: compRosterCommand,
  },
  ...tickets.commands,
  ...eventCalendar.commands,
  ...seniority.commands,
  ...ccChecklist.commands,
  ...recruit.commands,
  ...teams.commands,
  ...showoff.commands,
  ...roster.commands,
  ...pluginConnect.commands,
  ...guide.commands,
  ...staffControls.commands,
  ...ownerControls.commands,
  ...modmail.commands,
  ...notes.commands,
  ...activity.commands,
];

async function handleCommand(interaction) {
  const cmd = commands.find((c) => c.data.name === interaction.commandName);
  if (!cmd) return;
  await cmd.run(interaction);
}

module.exports = { commands, handleCommand, buildBotStatusEmbed };
