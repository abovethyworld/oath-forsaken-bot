// All slash commands: definitions + handlers.
// Setup commands need Administrator.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const config = require('./config');
const { ZAMORAK_RED, isStaff } = require('./utils');
const tickets = require('./conversations/tickets');
const eventCalendar = require('./community/event-calendar');
const seniority = require('./ranks/seniority');
const ccChecklist = require('./cc-checklist');
const recruit = require('./applications/recruit');
const permissions = require('./staff/permissions');
const roster = require('./community/roster');
const teams = require('./teams');
const showoff = require('./cards/showoff');
const pluginConnect = require('./website/plugin-connect');
const guide = require('./guide/guide');
const staffControls = require('./staff/staff-controls');
const bountyControls = require('./staff/bounty-controls');
const modmail = require('./conversations/modmail');
const ownerControls = require('./staff/owner-controls');
const notes = require('./staff/notes');
const activity = require('./cards/activity');
const commandUsage = require('./command-usage');
const compHub = require('./competitions/comp-hub');
const polls = require('./community/polls');
const character = require('./character/character');
// /character returned on the Dec 19, 2026 ruling ("the maker is
// ready, launch it"), reversing the Dec 14, 2026 removal. The module,
// the shared character record, the portraits, and the pet-ownership
// sync stayed in place the whole time.


const STYLE_MAP = {
  Primary: ButtonStyle.Primary,
  Secondary: ButtonStyle.Secondary,
  Success: ButtonStyle.Success,
  Danger: ButtonStyle.Danger,
};

// The /setup panel generators (postRolePanels / postRules /
// postRanks), the /setup dispatch, and the /panel-text slash
// handler were removed in the Dec 14, 2026 restructure. The
// generators' output no longer matched the hand-built live
// panels (verified against the live channels that day), so the
// Owner Controls Repost panels flow refreshes Applications and
// Tickets in place and checks Roles, Rules and Ranks in place
// instead of overwriting them. Panel text editing lives in the
// Owner Controls Panel text flow (src/staff/owner-controls.js), over
// the same src/guide/panel-text.js store the slash command used.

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
  // Command use (Dec 15, 2026, I1): the usage counters from
  // src/command-usage.js, top 10 - so a dead command is visible
  // here before the next cleanup round.
  const usage = commandUsage.snapshot().slice(0, 10);
  const usageText = usage.length
    ? usage.map((u) => `/${u.name}: ${u.count}`).join('\n')
    : 'No commands counted yet.';
  const embed = new EmbedBuilder()
    .setColor(ZAMORAK_RED)
    .setTitle('Bot status')
    .addFields(
      { name: 'Running', value: `Up for ${span(process.uptime() * 1000)}\nVersion ${version}` },
      { name: 'Jobs', value: jobText.length > 1000 ? `${jobText.slice(0, 997)}...` : jobText },
      { name: 'Services', value: checks.join('\n') },
      { name: 'Data files', value: dataLines.join('\n') },
      { name: 'Command use', value: usageText },
    );
  return embed;
}

// The Bot status answer in the new card style (Surface 15 of the
// card-style run): one house-red container, the title as the heading,
// and the five field blocks as labelled text, word for word. The
// words come from buildBotStatusEmbed, the single source, read back
// as JSON so the two forms can never drift.
async function buildBotStatusPayload() {
  const {
    ContainerBuilder, TextDisplayBuilder, MessageFlags,
  } = require('discord.js');
  const embed = (await buildBotStatusEmbed()).toJSON();
  const container = new ContainerBuilder().setAccentColor(0xA31621);
  const blocks = [`## ${embed.title}`];
  for (const f of embed.fields || []) blocks.push(`**${f.name}**\n${f.value}`);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(blocks.join('\n\n').slice(0, 4000)));
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
  };
}

// The Dec 14, 2026 restructure (owner order): exactly twelve
// slash commands remain - the ten showoff card commands, /help and
// /activity. /setup, /panel-text and /comp-roster were removed
// here; their work lives on the Owner Controls Repost panels flow,
// the Owner Controls Panel text flow, and the Staff Controls Comp
// roster button. The other removed commands' modules export empty
// command lists (modmail, seniority-hold, unlink,
// force-unlink, roster, staff-help) with their doors noted in each
// module. /note returned Dec 19, 2026 (owner order: "needs a
// command and be easier to use"), rebuilt on the person picker
// over the same notes store as the Staff Controls Notes button.
const commands = [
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
  ...bountyControls.commands,
  ...ownerControls.commands,
  ...modmail.commands,
  ...notes.commands,
  ...activity.commands,
  // /comp (Dec 19, 2026, betterment scan item 4): the live comp card,
  // read-only (src/competitions/comp-hub.js). The thirteenth command.
  ...compHub.commands,
  // /character (returned Dec 21, 2026 on the Dec 19, 2026 ruling):
  // the character card and maker. The fourteenth command.
  ...character.commands,
  // /poll (rebuilt Dec 30, 2026 at the owner's order, with the
  // Suggest button and the drawn card): the fifteenth command.
  // The first /poll was removed Dec 10, 2026; the rebuild keeps
  // its staff-approval shape (src/community/polls.js).
  ...polls.commands,
];

async function handleCommand(interaction) {
  const cmd = commands.find((c) => c.data.name === interaction.commandName);
  if (!cmd) return;
  // Usage counting (Dec 15, 2026, I1): every invocation counts,
  // even one the handler later refuses or errors on - the point is
  // knowing what people actually reach for.
  commandUsage.record(interaction.commandName);
  await cmd.run(interaction);
}

module.exports = { commands, handleCommand, buildBotStatusEmbed, buildBotStatusPayload };
