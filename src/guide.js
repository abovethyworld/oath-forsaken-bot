// /help: one index menu, answered privately. The teaching lives in
// the website Bot Guide (one short page per topic); this menu lists
// every member command as a slash mention plus one plain sentence,
// and opens the setup card. /staff-help is the same shape for staff
// commands, gated on Moderate Members. Setup card content comes from
// the bundled src/guide-content.json (the same file the website guide
// is built from, so the words can never drift apart). That bundled
// file is the single source of truth: officer edits made with
// /panel-text are stored as sparse per-page overrides in
// data/panel-text.json and merged over the bundled pages here. A
// data/guide-content.json file is a legacy shadow from the old
// whole-copy mechanism and is never read; the boot config check
// flags it when it diverges from the bundled guide.
const fs = require('fs');
const path = require('path');
const { mergeGuideOverrides } = require('./panel-text');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const { ZAMORAK_RED } = require('./utils');
const { scheduleEphemeralDelete } = require('./auto-delete');

const BUNDLED_FILE = path.join(__dirname, 'guide-content.json');
const OVERRIDES_FILE = path.join(__dirname, '..', 'data', 'panel-text.json');
const LOGO_URL = 'https://oathforsaken.cc/assets/server-icon-helm.gif';

let CONTENT = null;
let BASE = null;
let baseMtime = -1;
let overridesMtime = -1;

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function mtimeOf(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

function loadBase(bm) {
  if (BASE && bm === baseMtime) return;
  BASE = readJsonFile(BUNDLED_FILE);
  if (!BASE) {
    try { BASE = require('./guide-content.json'); } catch { BASE = null; }
  }
  baseMtime = bm;
}

function loadContent() {
  const bm = mtimeOf(BUNDLED_FILE);
  const om = mtimeOf(OVERRIDES_FILE);
  if (CONTENT && bm === baseMtime && om === overridesMtime) return CONTENT;
  loadBase(bm);
  const overrides = readJsonFile(OVERRIDES_FILE) || {};
  overridesMtime = om;
  CONTENT = BASE
    ? mergeGuideOverrides(BASE, overrides)
    : { intro: '', siteUrl: 'https://oathforsaken.cc/guide', pages: [] };
  const active = Object.keys(overrides).filter((k) => k.startsWith('guide.'));
  console.log(`Guide content loaded from the bundled guide: ${(CONTENT.pages || []).length} pages`);
  if (active.length) {
    console.log(`Guide: officer overrides active (data/panel-text.json): ${active.join(', ')}`);
  }
  return CONTENT;
}
loadContent();

function pageBySlug(slug) {
  return (loadContent().pages || []).find((p) => p.slug === slug) || null;
}

function guideUrl(slug) {
  const base = loadContent().siteUrl || 'https://oathforsaken.cc/guide';
  return slug ? `${base}/${slug}/` : `${base}/`;
}

// Slash mention pills (</name:id>) need the registered command ids.
// index.js hands them over after registration; until then (and in
// tests) a name renders as plain code text instead of a pill.
let commandIds = new Map();

function setCommandIds(map) {
  if (map && typeof map.get === 'function') commandIds = map;
}

function mention(name) {
  const id = commandIds.get(name);
  return id ? `</${name}:${id}>` : `\`/${name}\``;
}

// One plain sentence per command. These lines are member-facing
// copy: short, direct, no flavor, and they end with periods.
const MEMBER_GROUPS = [
  ['Your account', [
    ['unlink', 'Remove an RSN from your linked names.'],
  ]],
  ['Cards', [
    ['kc', 'Posts the kill count and collection log card for a boss.'],
    ['clog', 'Posts your collection log card, or one page of it.'],
    ['dry', 'Posts what you are dry on at a boss, and your luck.'],
    ['skills', 'Posts the skill levels card for you or another player.'],
    ['total', 'Posts the in-game skills tab card for you or another player.'],
    ['gains', 'Posts the XP and KC gained over the last day, week, month, or year.'],
    ['profile', 'Posts the profile card for you or another player.'],
    ['pb', 'Posts the personal best card for you or another player.'],
    ['leaderboard', 'Posts the clan leaderboards.'],
    ['compare', 'Compares two players on one card.'],
  ]],
  ['Clan', [
    ['help', 'Opens this help menu.'],
  ]],
];

const STAFF_GROUPS = [
  ['Mod notes', [
    ['note', 'Adds, shows or removes private staff notes about a member. Notes are never sent to the member.'],
  ]],
  ['Members', [
    ['seniority-hold', "Puts a hold on a member's seniority rank, or releases it."],
    ['force-unlink', 'Clears an RSN link for a member.'],
  ]],
  ['Events', [
    ['roster', 'Posts a signup roster for an event.'],
  ]],
  ['Server setup', [
    ['setup', 'Posts or refreshes one of the server panels: applications, ranks, roles, rules, team panel or tickets.'],
  ]],
];

function commandListParts(groups) {
  const parts = [];
  for (const [heading, lines] of groups) {
    parts.push(`**${heading}**`);
    for (const [name, sentence] of lines) parts.push(`${mention(name)} - ${sentence}`);
    parts.push('');
  }
  parts.pop();
  return parts;
}

function menuEmbed() {
  const parts = [
    `Guides for everything are in the [Bot Guide](${guideUrl()}).`,
    '',
    ...commandListParts(MEMBER_GROUPS),
  ];
  return new EmbedBuilder()
    .setTitle('Help Menu')
    .setColor(ZAMORAK_RED)
    .setThumbnail(LOGO_URL)
    .setDescription(parts.join('\n'));
}

function menuButtons() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('Bot Guide ↗')
        .setURL(guideUrl())
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Secondary)
        .setCustomId('help:setup')
        .setLabel('🙋 View Setup Guide')
    ),
  ];
}

function staffHelpEmbed() {
  return new EmbedBuilder()
    .setTitle('Staff Help')
    .setColor(ZAMORAK_RED)
    .setThumbnail(LOGO_URL)
    .setDescription(commandListParts(STAFF_GROUPS).join('\n'));
}

// The DropTracker block on the setup card: the setup page's own
// lines, trimmed to card space (install, Use API, claim, and the
// Wise Old Man roster gate as one line). Every line is taken from
// guide-content.json verbatim or cut at a sentence boundary, so
// the card and the page can never drift apart.
function droptrackerParts() {
  const page = pageBySlug('setup-droptracker');
  if (!page) return [];
  const parts = [];
  for (const line of page.short || []) {
    if (line.startsWith('DropTracker is a separate RuneLite plugin.')) {
      parts.push(line);
    } else if (line === 'Install the plugin:' || line === 'Claim your name:') {
      parts.push(line);
    } else if (/^\d+\.\s/.test(line)) {
      // Card space: the Use API step keeps its instruction and
      // drops the warning sentences; the page carries those.
      if (line.includes('turn on Use API.')) {
        parts.push(line.slice(0, line.indexOf('Use API.') + 'Use API.'.length));
      } else {
        parts.push(line);
      }
    }
  }
  const fix = (page.fullExtra || []).find((l) => l.includes('Drops post only for names'));
  if (fix) {
    const from = fix.indexOf('Drops post only');
    const end = fix.indexOf('.', from);
    if (from >= 0 && end > from) parts.push(fix.slice(from, end + 1));
  }
  return parts;
}

function setupEmbed() {
  const start = pageBySlug('getting-started');
  const safety = pageBySlug('safety');
  const parts = start ? [...(start.short || [])] : [];
  parts.push(...droptrackerParts());
  const scamLine = safety
    ? (safety.short || []).find((l) => l.includes('Jagex login'))
    : null;
  if (scamLine) parts.push(scamLine);
  return new EmbedBuilder()
    .setTitle('⛧ Getting started with Oath Forsaken ⛧')
    .setColor(ZAMORAK_RED)
    .setDescription(parts.join('\n\n'));
}

function setupButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Secondary)
      .setCustomId('team:rsn')
      .setLabel('Link your RSN'),
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('Bot Guide')
      .setURL(guideUrl()),
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('Safety')
      .setURL(guideUrl('safety')),
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('Set up DropTracker')
      .setURL(guideUrl('setup-droptracker'))
  );
}

async function helpCommand(interaction) {
  await interaction.reply({
    embeds: [menuEmbed()],
    components: menuButtons(),
    ephemeral: true,
  });
  scheduleEphemeralDelete(interaction);
}

async function staffHelpCommand(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) {
    await interaction.reply({ content: 'You do not have permission to use this command.', ephemeral: true });
    return;
  }
  await interaction.reply({
    embeds: [staffHelpEmbed()],
    ephemeral: true,
  });
  scheduleEphemeralDelete(interaction);
}

async function handleHelpButton(interaction) {
  if (interaction.customId !== 'help:setup') return;
  await interaction.reply({
    embeds: [setupEmbed()],
    components: [setupButtons()],
    ephemeral: true,
  });
  scheduleEphemeralDelete(interaction);
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('help')
      .setDescription('Bot guide, answered privately'),
    run: helpCommand,
  },
  {
    data: new SlashCommandBuilder()
      .setName('staff-help')
      .setDescription('Staff commands, answered privately')
      .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),
    run: staffHelpCommand,
  },
];

module.exports = { commands, handleHelpButton, setCommandIds };
