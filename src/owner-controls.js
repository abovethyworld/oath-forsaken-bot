// Owner Controls panel: one standing message in a thread named
// "Owner Controls" under the Owner-Notes channel
// (config.ownerControls.parentChannelId; the thread inherits
// Owner-Notes' owner-only access, refresh edits the same message in
// place, and a deleted message or thread is recreated there) holding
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
// Calendar sync is NOT here anymore: the /calendar-sync command
// retired into a button here in the Dec 10, 2026 cleanup, then
// the owner moved the button to the Staff Controls panel on
// Dec 11, 2026 - the calendar refresh is a staff command.
//  - Bounty: opens a modal (octl:bounty) collecting the old /bounty
//    post inputs; the submit runs bounty.postBountyContract. The
//    /bounty slash command was removed Dec 10, 2026 and the button
//    sat on Staff Controls for a day; the owner moved it here
//    Dec 11, 2026 - posting contracts is an owner job.
//  - Repost panels: CC Rank Checklist, Staff Controls, Owner Controls
//
// The shared job functions are NOT gated: the daily seniority loop and
// other non-interaction callers use them. The gate is on this module's
// button handlers and the webctl flow only.
//
// State lives in data/owner-controls-panel.json:
// { threadId, messageId, channelId } (channelId mirrors the thread id).
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { atomicWrite } = require('./store');
const { ZAMORAK_RED, fetchChannelById, isOwner, safeFetch, safeFetchResult, deleteThreadNotification } = require('./utils');

const TAG = '[owner-controls]';
const THREAD_NAME = 'Owner Controls';
const STATE_FILE = path.join(__dirname, '..', 'data', 'owner-controls-panel.json');

// =====================================================================
// PANEL TEXT. Every string the panel and its replies show lives in
// this one block, so the wording can be swapped in a single edit.
// =====================================================================
const TEXT = {
  title: '⛧ Owner Controls ⛧',
  intro: 'One-tap owner jobs. Every reply is private.',
  lines: [
    '**Sync seniority** — Assign clan rank roles from join dates.',
    '**Bot status** — Jobs, services, and data files at a glance.',
    "**Check permissions** — Find channels new members can see but shouldn't.",
    '**Apply stats** — Application decisions from the last 30 days.',
    "**Set standing** — Set a member's standing by hand: member, guest, Friend of the Clan, or removed.",
    '**Bounty** — Post and run clan bounties.',
    '**Quiet roster** — Every Friend, Guest, and Member by how quiet they have been.',
    '**Repost panels** — Refresh the CC Rank Checklist, Staff Controls, and this panel.',
  ],
  buttons: {
    seniority: 'Sync seniority',
    status: 'Bot status',
    perms: 'Check permissions',
    applystats: 'Apply stats',
    standing: 'Set standing',
    bounty: 'Bounty',
    quiet: 'Quiet roster',
    panels: 'Repost panels',
  },
  ownerOnly: 'Owner only.',
  bountyBadDays: 'Days must be a whole number from 1 to 90, or left blank. Nothing was posted.',
  bountyBadAmount: 'Proof amount must be a whole number of 1 or more, or left blank. Nothing was posted.',
  bountyBadProofType: (v) => `Proof type "${v}" is not one of: drop, kc, xp, clog. Nothing was posted.`,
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
    .setDescription([TEXT.intro, ...TEXT.lines].join('\n\n'));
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
      btn('octl:bounty', TEXT.buttons.bounty, ButtonStyle.Primary),
      btn('octl:quiet', TEXT.buttons.quiet, ButtonStyle.Primary),
      btn('octl:panels', TEXT.buttons.panels, ButtonStyle.Secondary),
    ),
  ];
}

// ---- Home ---------------------------------------------------------------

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

// Resolve the panel's thread: the stored one, else find a thread of the
// panel's name under Owner-Notes (active, then archived), else create
// a public thread there (the rsn-lookup pattern). A public thread
// under Owner-Notes still inherits that channel's permission
// overwrites, so only the owner and the bot can see it. Persists the
// thread id. Returns { thread, created } or null when no home is found.
async function resolveThread(guild, state, cfg = config) {
  if (state.threadId) {
    const res = await fetchStoredThread(guild, state.threadId);
    if (res.thread) return { thread: res.thread, created: false };
    if (res.unknown) return null; // transient: skip this refresh, create nothing
    // proven gone: fall through to the search / create below
  }
  const parentId = cfg.ownerControls && cfg.ownerControls.parentChannelId;
  const parent = parentId ? await fetchChannelById(guild, parentId) : null;
  if (!parent || !parent.threads) {
    console.error(`${TAG} parent channel not found (config.ownerControls.parentChannelId)`);
    return null;
  }
  let found = null;
  let created = false;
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
      reason: 'Owner Controls panel',
    });
    await deleteThreadNotification(parent, found);
    created = true;
  }
  state.threadId = found.id;
  state.messageId = null;
  saveState(state);
  return { thread: found, created };
}

// ---- Refresh ----------------------------------------------------------------
// Edits the standing message in the thread in place; if it is gone,
// posts a fresh one there and stores its id. Returns true when a new
// message was posted.
async function editOrPost(thread, state, payload) {
  if (state.messageId) {
    // Only a proven-gone message (10008) earns a fresh post
    // (Dec 9, 2026): a transient fetch error used to read as
    // "gone" and duplicate the panel into the thread.
    const { value: msg, gone } = await safeFetchResult(thread.messages.fetch(state.messageId), 'owner-controls refresh');
    if (msg) {
      await msg.edit(payload);
      return false;
    }
    if (!gone) return false; // transient: keep the recorded panel, post nothing
  }
  const msg = await thread.send(payload);
  const fresh = loadState();
  fresh.threadId = thread.id;
  fresh.messageId = msg.id;
  fresh.channelId = thread.id;
  saveState(fresh);
  return true;
}

async function doRefresh(guild) {
  try {
    const state = loadState();
    const home = await resolveThread(guild, state);
    if (!home) return { ok: false, created: false };
    const { thread, created: threadCreated } = home;
    // State from the panel's old channel home names Owner-Notes itself
    // as the channel: its message id means nothing in the thread, so
    // the first refresh here posts fresh instead of hunting for it.
    if (state.channelId && state.channelId !== thread.id) state.messageId = null;
    if (thread.isThread && thread.isThread() && thread.archived) {
      await thread.setArchived(false);
    }
    const posted = await editOrPost(thread, state, {
      embeds: [buildEmbed()],
      components: buildButtons(),
      allowedMentions: { parse: [] },
    });
    return { ok: true, created: threadCreated || posted };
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
function buildBountyModal() {
  const input = (id, label, required, maxLength, placeholder) => {
    const b = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(TextInputStyle.Short)
      .setRequired(required)
      .setMaxLength(maxLength);
    if (placeholder) b.setPlaceholder(placeholder);
    return new ActionRowBuilder().addComponents(b);
  };
  return new ModalBuilder()
    .setCustomId('octl:bounty')
    .setTitle('Post bounty contract')
    .addComponents(
      input('contract', 'Contract', true, 100, 'Pool contract name, or next:PvM / next:Skilling'),
      input('days', 'Days override (optional)', false, 3),
      input('proof_type', 'Proof type (optional): drop, kc, xp, clog', false, 10),
      input('proof_target', 'Proof target (optional)', false, 100),
      input('proof_amount', 'Proof amount (optional)', false, 10),
    );
}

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

  if (action === 'bounty') {
    await interaction.showModal(buildBountyModal());
    return;
  }

  if (action === 'quiet') {
    // Quiet roster (src/quiet-roster.js): owner-gated here like
    // every other job, and again inside postQuietRoster. The panel
    // button joined TEXT/buttons on the owner's go (Dec 12, 2026),
    // after he ruled on the rendered proofs.
    const { postQuietRoster } = require('./quiet-roster');
    await postQuietRoster(interaction);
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

// ---- Bounty modal submit ------------------------------------------------------
// The modal carries the old /bounty post inputs as plain text; parse
// and validate them here (a bad value is an ephemeral error naming
// the problem, nothing posts), then run the same posting logic the
// slash command ran - bounty.postBountyContract. Owner-gated exactly
// like the panel's buttons.
const PROOF_TYPES = ['drop', 'kc', 'xp', 'clog'];
async function handleOwnerControlsModal(interaction) {
  if (interaction.customId !== 'octl:bounty') return;
  if (!isOwner(interaction)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true });
    return;
  }
  const get = (id) => interaction.fields.getTextInputValue(id).trim();
  const query = get('contract');
  const daysRaw = get('days');
  const proofTypeRaw = get('proof_type');
  const proofTarget = get('proof_target') || null;
  const amountRaw = get('proof_amount');

  let daysOverride = null;
  if (daysRaw) {
    if (!/^\d+$/.test(daysRaw) || Number(daysRaw) < 1 || Number(daysRaw) > 90) {
      await interaction.reply({ content: TEXT.bountyBadDays, ephemeral: true });
      return;
    }
    daysOverride = Number(daysRaw);
  }
  let proofType = null;
  if (proofTypeRaw) {
    const v = proofTypeRaw.toLowerCase();
    if (!PROOF_TYPES.includes(v)) {
      await interaction.reply({ content: TEXT.bountyBadProofType(proofTypeRaw), ephemeral: true });
      return;
    }
    proofType = v;
  }
  let proofAmount = null;
  if (amountRaw) {
    if (!/^\d+$/.test(amountRaw) || Number(amountRaw) < 1) {
      await interaction.reply({ content: TEXT.bountyBadAmount, ephemeral: true });
      return;
    }
    proofAmount = Number(amountRaw);
  }

  const { postBountyContract } = require('./bounty');
  await postBountyContract(interaction, { query, daysOverride, proofType, proofTarget, proofAmount });
}

// ---- Command ----------------------------------------------------------------
// No slash commands: /setup-owner-controls was retired in the
// Dec 10, 2026 command cleanup - this panel's own Repost panels
// button refreshes it, so the setup command had no job left.
const commands = [];

module.exports = {
  commands,
  TEXT,
  loadState,
  saveState,
  buildEmbed,
  buildButtons,
  buildBountyModal,
  resolveThread,
  refresh,
  refreshDetailed,
  handleOwnerControlsButton,
  handleOwnerControlsModal,
};
