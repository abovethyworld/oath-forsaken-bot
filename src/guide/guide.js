// /help: one index menu, answered privately. The teaching lives in
// the website Bot Guide (one short page per topic); this menu lists
// every member command as a slash mention plus one plain sentence,
// and opens the setup card. (The staff twin, /staff-help, was
// removed Dec 14, 2026; its list lives on the Staff Controls
// panel.) Setup card content comes from
// the bundled src/guide/guide-content.json (the same file the website guide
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
const layouts = require('../layouts');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SectionBuilder,
  SeparatorBuilder,
  SlashCommandBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');
const { ZAMORAK_RED } = require('../utils');
const { scheduleEphemeralDelete } = require('../auto-delete');

const BUNDLED_FILE = path.join(__dirname, 'guide-content.json');
const OVERRIDES_FILE = path.join(__dirname, '..', '..', 'data', 'panel-text.json');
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
  // Stage 5: the overrides change stamp is the file mtime in json
  // mode and the store's database stamp otherwise, and the read
  // goes through the store, so officer overrides follow
  // STORE_BACKEND like every other store.
  const db = require('../db');
  const om = db.backendMode() === 'json' ? mtimeOf(OVERRIDES_FILE) : db.storeUpdatedAt('panel-text');
  if (CONTENT && bm === baseMtime && om === overridesMtime) return CONTENT;
  loadBase(bm);
  const overrides = (db.backendMode() === 'json'
    ? readJsonFile(OVERRIDES_FILE)
    : require('../store').loadJsonPlain(OVERRIDES_FILE, () => null)) || {};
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

// One plain sentence per command, grouped the way members think
// about them (Dec 21, 2026). These lines are member-facing copy:
// short, direct, no flavor, and they end with periods. /note is
// staff-only and stays off this menu. A test walks the registered
// commands against this list so a new member command cannot be
// missed here again.
const MEMBER_GROUPS = [
  ['Look up a player', [
    ['profile', 'Posts the profile card for you or another player.'],
    ['character', 'Posts the character card for you or another player, and opens the maker on your own.'],
    ['skills', 'Posts the skill levels card for you or another player.'],
    ['total', 'Posts the in-game skills tab card for you or another player.'],
    ['gains', 'Posts the XP and KC gained over the last day, week, month, or year.'],
    ['compare', 'Compares two players on one card.'],
  ]],
  ['Bosses and drops', [
    ['kc', 'Posts the kill count and collection log card for a boss.'],
    ['clog', 'Posts your collection log card, or one page of it.'],
    ['dry', 'Posts what you are dry on at a boss, and your luck.'],
  ]],
  ['The clan', [
    ['poll', 'Starts a poll for the clan to vote on.'],
    ['comp', 'Shows the running clan comp and where you place in it.'],
    ['leaderboard', 'Posts the clan leaderboards.'],
    ['activity', 'Pulls up your activity card: messages, voice time, clan chat.'],
  ]],
];

// The staff command list that /staff-help used to show lives on
// the Staff Controls panel now (Dec 14, 2026 restructure): its
// sentences were reused as that panel's lines, and /staff-help was
// removed. STAFF_GROUPS is gone with it.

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

// The menu in the new card style (Dec 25, 2026, Surface 9 of the
// card-style run): one red container holding the banner picture in
// the gallery slot when the card service answered, a Section with
// the title as the heading and the Bot Guide intro beside the clan
// logo, the three command groups as text under it, a divider, then
// the same button rows. The words come from menuEmbed, the single
// source, read back as JSON so the two forms can never drift. The
// reply is ephemeral, so it converts by payload: no standing post,
// no replacement pass.
const HOUSE_RED = 0xA31621;

// Thumbnail sizes (Discord's component reference, Dec 17, 2026):
// Large Responsive 0, Large 1, Medium Responsive 2, Medium 3,
// Small 4. The responsive values shrink the picture on their own
// when the message has less room, such as on a phone, so the words
// beside the picture keep the room. The logo is a mark beside the
// title and the intro line, not the content, so it takes Medium
// Responsive. The installed discord.js (14.27.0) exposes no size
// setter and no size constant on ThumbnailBuilder, so the value
// rides the builder's data, which the builder's toJSON carries
// into the payload unchanged (pinned in test/help-v2-tests.js).
const THUMBNAIL_SIZE_MEDIUM_RESPONSIVE = 2;

function menuPayload(withBanner) {
  const embed = menuEmbed().toJSON();
  const parts = String(embed.description || '').split('\n\n');
  const intro = parts.shift() || '';
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (withBanner) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL('attachment://help.png'),
      ),
    );
  }
  container.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## ${embed.title}`),
        new TextDisplayBuilder().setContent(intro),
      )
      .setThumbnailAccessory(new ThumbnailBuilder({
        media: { url: LOGO_URL },
        size: THUMBNAIL_SIZE_MEDIUM_RESPONSIVE,
      })),
  );
  for (const part of parts) {
    if (part) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(part));
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(...menuButtons());
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
  };
}

function menuButtons() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Danger)
        .setCustomId('team:rsn')
        .setLabel('Link RSN')
        .setEmoji('🔗'),
      new ButtonBuilder()
        .setStyle(ButtonStyle.Secondary)
        .setCustomId('help:setup')
        .setLabel('🙋 View Setup Guide')
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('Bot Guide ↗')
        .setURL(guideUrl())
    ),
  ];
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
    if (line.startsWith('DropTracker is a separate RuneLite plugin')) {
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

// The menu's banner picture (Dec 21, 2026): drawn by the card
// service, posted above the tappable text list. Best effort only:
// /help must answer fast, so a slow or down card service just
// means no picture.
async function helpBannerFile() {
  try {
    const { fetchCard } = require('../cards/showoff');
    const { AttachmentBuilder } = require('discord.js');
    const slow = new Promise((resolve) => setTimeout(() => resolve(null), 3500));
    const buf = await Promise.race([fetchCard('/help-banner', {}), slow]);
    return buf ? [new AttachmentBuilder(buf, { name: 'help.png' })] : null;
  } catch {
    return null;
  }
}

// The whole /help reply, files included, through the layout store
// (the banner's attachment URL is only valid beside its file).
// [Command ID] is not filled: the template uses it for every
// command's own id.
function helpReplyPayload(files) {
  return layouts.applyLayout('/help Menu', {
    ...(files ? { files } : {}),
    ...menuPayload(!!files),
    ephemeral: true,
  }, { slots: files ? { Picture: 'attachment://help.png' } : {} });
}

async function helpCommand(interaction) {
  const files = await helpBannerFile();
  await interaction.reply(helpReplyPayload(files));
  scheduleEphemeralDelete(interaction);
}

// The setup card in the new card style (Dec 25, 2026, Surface 15 of
// the card-style run, named for this surface by Surface 9): one red
// container, the title as the heading, the guide words as text in
// their standing order (one text block per part, the parts the embed
// joined with blank lines), a divider, then the same buttons inside
// the frame. The words come from setupEmbed, the single source, read
// back as JSON so the two forms can never drift.
function setupPayload() {
  const embed = setupEmbed().toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${embed.title}`));
  for (const part of String(embed.description || '').split('\n\n')) {
    if (part) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(part));
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(setupButtons());
  return layouts.applyLayout('/help — Setup Card', {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
  });
}

async function handleHelpButton(interaction) {
  if (interaction.customId !== 'help:setup') return;
  await interaction.reply({
    ...setupPayload(),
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
];

module.exports = { commands, handleHelpButton, setCommandIds, menuEmbed, menuButtons, menuPayload, helpReplyPayload, setupEmbed, setupButtons, setupPayload, THUMBNAIL_SIZE_MEDIUM_RESPONSIVE, MEMBER_GROUPS };
