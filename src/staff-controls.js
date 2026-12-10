// Staff Controls panel: one standing message in a thread named
// "Staff Controls" under the Bot-Commands-Staff channel
// (config.staffControls.parentChannelId; refresh edits the same
// message in place, and a deleted message or thread is recreated
// there) holding the one-tap staff jobs:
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
// State lives in data/staff-controls-panel.json: the thread id, the
// panel message id and channel id (mirroring the thread id), like
// the other standing panels.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { atomicWrite } = require('./store');
const { ZAMORAK_RED, isStaff, safeFetch, safeFetchResult } = require('./utils');

const TAG = '[staff-controls]';
const THREAD_NAME = 'Staff Controls';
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
      return {
        threadId: raw.threadId || null,
        messageId: raw.messageId || null,
        channelId: raw.channelId || null,
      };
    }
  } catch { /* first run or unreadable: start empty */ }
  return { threadId: null, messageId: null, channelId: null };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    threadId: state.threadId || null,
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
      btn('sctl:pool', TEXT.buttons.pool, ButtonStyle.Primary),
      btn('stafflink:open', TEXT.buttons.link, ButtonStyle.Danger),
    ),
  ];
}

// ---- Home ---------------------------------------------------------------
async function fetchChannel(guild, id) {
  const cached = guild.channels.cache.get(id);
  if (cached) return cached;
  try { return await guild.channels.fetch(id); } catch { return null; }
}

// Fetch the stored panel thread, telling a proven deletion
// (10003 Unknown Channel / 10008 Unknown Message) from a transient
// failure (fix pass): a blip must never fall through to the name
// search + create below - that is how a briefly unreachable or
// renamed panel thread got a duplicate.
async function fetchStoredThread(guild, id) {
  const cached = guild.channels.cache.get(id);
  if (cached) return { thread: cached };
  try {
    return { thread: await guild.channels.fetch(id) };
  } catch (err) {
    if (err && (err.code === 10003 || err.code === 10008)) return { gone: true };
    console.error(`${TAG} stored thread fetch failed:`, err.message);
    return { unknown: true };
  }
}

// Resolve the panel's thread: the stored one, else find a thread of
// the panel's name under Bot-Commands-Staff (active, then archived),
// else create a public thread there (the rsn-lookup pattern). Persists
// the thread id. Returns the thread, or null when no home is found.
async function resolveThread(guild, state, cfg = config) {
  if (state.threadId) {
    const res = await fetchStoredThread(guild, state.threadId);
    if (res.thread) return res.thread;
    if (res.unknown) return null; // transient: skip this refresh, create nothing
    // proven gone: fall through to the search / create below
  }
  const parentId = cfg.staffControls && cfg.staffControls.parentChannelId;
  const parent = parentId ? await fetchChannel(guild, parentId) : null;
  if (!parent || !parent.threads) {
    console.error(`${TAG} parent channel not found (config.staffControls.parentChannelId)`);
    return null;
  }
  let found = null;
  try {
    const active = await parent.threads.fetchActive();
    found = [...active.threads.values()].find((t) => t.name === THREAD_NAME) || null;
  } catch { /* fall through to archived */ }
  if (!found) {
    try {
      const archived = await parent.threads.fetchArchived({ limit: 100 });
      found = [...archived.threads.values()].find((t) => t.name === THREAD_NAME) || null;
    } catch { /* fall through to create */ }
  }
  if (!found) {
    found = await parent.threads.create({
      name: THREAD_NAME,
      autoArchiveDuration: 10080,
      type: ChannelType.PublicThread,
      reason: 'Staff Controls panel',
    });
  }
  state.threadId = found.id;
  state.messageId = null;
  saveState(state);
  return found;
}

// ---- Refresh ----------------------------------------------------------------
async function editOrPost(thread, state, payload) {
  if (state.messageId) {
    // Only a proven-gone message (10008) earns a fresh post
    // (Dec 9, 2026): a transient fetch error used to read as
    // "gone" and duplicate the panel into the thread.
    const { value: msg, gone } = await safeFetchResult(thread.messages.fetch(state.messageId), 'staff-controls refresh');
    if (msg) {
      await msg.edit(payload);
      return;
    }
    if (!gone) return; // transient: keep the recorded panel, post nothing
  }
  const msg = await thread.send(payload);
  const fresh = loadState();
  fresh.threadId = thread.id;
  fresh.messageId = msg.id;
  fresh.channelId = thread.id;
  saveState(fresh);
}

async function doRefresh(guild) {
  try {
    const state = loadState();
    const thread = await resolveThread(guild, state);
    if (!thread) return false;
    // State from the panel's old channel home names Bot-Commands-Staff
    // itself as the channel: its message id means nothing in the
    // thread, so the first refresh here posts fresh.
    if (state.channelId && state.channelId !== thread.id) state.messageId = null;
    const payload = {
      embeds: [buildEmbed()],
      components: buildButtons(),
      allowedMentions: { parse: [] },
    };
    if (thread.isThread && thread.isThread() && thread.archived) {
      await thread.setArchived(false);
    }
    await editOrPost(thread, state, payload);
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
  resolveThread,
  refresh,
  handleStaffControlsButton,
};
