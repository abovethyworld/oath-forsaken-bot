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
//    (src/staff/website-controls.js, owner-gated there too)
// Calendar sync is NOT here anymore: the /calendar-sync command
// retired into a button here in the Dec 10, 2026 cleanup, then
// the owner moved the button to the Staff Controls panel on
// Dec 11, 2026 - the calendar refresh is a staff command.
//  - Bounty: opens a modal (octl:bounty) collecting the old /bounty
//    post inputs; the submit runs bounty.postBountyContract. The
//    /bounty slash command was removed Dec 10, 2026 and the button
//    sat on Staff Controls for a day; the owner moved it here
//    Dec 11, 2026 - posting contracts is an owner job.
//  - Repost panels: CC Rank Checklist, Staff Controls, Owner Controls,
//    plus the old /setup choices (Dec 14, 2026 restructure):
//    Applications and Tickets refresh in place; Roles, Rules and
//    Ranks are hand-built layouts and are only checked in place.
//  - Seniority hold + Panel text (Dec 14, 2026 restructure): the
//    /seniority-hold and /panel-text slash commands were removed;
//    both flows live here now, reusing the same store and wording.
//
// The shared job functions are NOT gated: the daily seniority loop and
// other non-interaction callers use them. The gate is on this module's
// button handlers and the webctl flow only.
//
// State lives in data/owner-controls-panel.json:
// { threadId, messageId, channelId } (channelId mirrors the thread id).
//
// The new card style (Dec 24, 2026, Surface 2 of the card-style
// run): the post stands as a Components V2 message. The same card
// picture sits in a red container; under a divider, the same ten
// buttons. When the card service is down, the fallback is the same
// words as container text, never an old-style embed. A pre-style
// post cannot take the new style by edit (Discord sets the style
// at creation), so the first refresh after the conversion deletes
// the old post and the new post takes its place and its pin.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { atomicWrite } = require('../store');
const { ZAMORAK_RED, fetchChannelById, isOwner, safeFetch, safeFetchResult, deleteThreadNotification, labelForTextInput, fetchStoredThread } = require('../utils');
const staffCard = require('./staff-card');

const layouts = require('../layouts');

const TAG = '[owner-controls]';
const THREAD_NAME = 'Owner Controls';
const HOUSE_RED = 0xA31621; // the hub's frame red (Surface 1)
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'owner-controls-panel.json');

// =====================================================================
// PANEL TEXT. Every string the panel and its replies show lives in
// this one block, so the wording can be swapped in a single edit.
// =====================================================================
const TEXT = {
  title: '⛧ Owner Controls ⛧',
  intro: 'One-tap owner jobs. Every reply is private.',
  // The rows in three groups (hub cards pass, Dec 27, 2026): the
  // card draws each group under its label and the button rows
  // under the card follow the same groups in the same order, one
  // row per group. The rows and their words are unchanged; lines
  // below is the same list, flat, in group order (the text
  // fallback reads it).
  groups: [
    {
      label: 'Members And Ranks',
      lines: [
        "**Set Standing** — Set a member's standing by hand: member, guest, Friend of the Clan, or removed.",
        '**Sync Seniority** — Assign clan rank roles from join dates.',
        "**Seniority Hold** — Puts a hold on a member's seniority rank, or releases it.",
        '**Quiet Roster** — Every Friend, Guest, and Member by how quiet they have been.',
      ],
    },
    {
      label: 'Checks',
      lines: [
        '**Bot Status** — Jobs, services, and data files at a glance.',
        "**Check Permissions** — Find channels new members can see but shouldn't.",
        '**Apply Stats** — Application decisions from the last 30 days.',
      ],
    },
    {
      label: 'Panels And Posts',
      lines: [
        '**Bounty** — Post and run clan bounties.',
        '**Panel Text** — Change the wording on a panel or a guide page.',
        '**Repost Panels** — Refresh the CC Rank Checklist, Staff Controls, this panel, Applications, and Tickets, and check the Roles, Rules, and Ranks panels are in place.',
      ],
    },
  ],
  buttons: {
    seniority: 'Sync Seniority',
    status: 'Bot Status',
    perms: 'Check Permissions',
    applystats: 'Apply Stats',
    standing: 'Set Standing',
    bounty: 'Bounty',
    quiet: 'Quiet Roster',
    hold: 'Seniority Hold',
    paneltext: 'Panel Text',
    panels: 'Repost Panels',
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
  panelKept: (name) => `• ${name}: live panel in place (hand-built layout kept)`,
  panelFailed: (name) => `• ${name}: FAILED, check the bot log`,
  holdPick: 'Pick the member to hold or release.',
  holdList: 'List Holds',
  holdNow: (name, held) => `${name} is ${held ? 'on hold' : 'not on hold'} right now.`,
  holdDo: 'Hold Rank',
  holdUndo: 'Release Hold',
  panelTextPick: 'Pick a group of texts.',
  panelTextKeyPick: 'Pick the text.',
  panelTextCurrent: (key, tag) => `**${key}** (${tag})`,
  panelTextChange: 'Change Text',
  panelTextClear: 'Clear Override',
  panelTextCleared: (key) => `Cleared. ${key} is back to the original text.`,
  panelTextSavedGuide: 'Saved. The new wording shows on the next /help.',
  panelTextSavedPanel: 'Saved. Panels that repost pick it up on their next post. Rules, Ranks and Roles are hand-built - those show it after a manual repost.',
};
TEXT.lines = TEXT.groups.flatMap((g) => g.lines);

// ---- State ------------------------------------------------------------
function loadState() {
  // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
  const raw = require('../store').loadJsonPlain(STATE_FILE, () => null);
  if (raw && typeof raw === 'object') {
    return {
      threadId: raw.threadId || null,
      messageId: raw.messageId || null,
      channelId: raw.channelId || null,
    };
  }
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
  // One button row per card group, in the card's order (hub cards
  // pass, Dec 27, 2026; before, the rows split three, five and two
  // and did not follow the card: Repost panels stood eighth on the
  // buttons and tenth on the card). Colour ruling (the owner, Dec
  // 27, 2026): every button here is grey; the one red button in the
  // set is Force unlink on Staff Controls. Every custom id and every
  // door is unchanged.
  return [
    new ActionRowBuilder().addComponents(
      btn('webctl:open', TEXT.buttons.standing, ButtonStyle.Secondary),
      btn('octl:seniority', TEXT.buttons.seniority, ButtonStyle.Secondary),
      btn('octl:hold', TEXT.buttons.hold, ButtonStyle.Secondary),
      btn('octl:quiet', TEXT.buttons.quiet, ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      btn('octl:status', TEXT.buttons.status, ButtonStyle.Secondary),
      btn('octl:perms', TEXT.buttons.perms, ButtonStyle.Secondary),
      btn('octl:applystats', TEXT.buttons.applystats, ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      btn('octl:bounty', TEXT.buttons.bounty, ButtonStyle.Secondary),
      btn('octl:paneltext', TEXT.buttons.paneltext, ButtonStyle.Secondary),
      btn('octl:panels', TEXT.buttons.panels, ButtonStyle.Secondary),
    ),
  ];
}

// ---- Home ---------------------------------------------------------------

// Resolve the panel's thread: the stored one, else find a thread of the
// panel's name under Owner-Notes (active, then archived), else create
// a public thread there (the rsn-lookup pattern). A public thread
// under Owner-Notes still inherits that channel's permission
// overwrites, so only the owner and the bot can see it. Persists the
// thread id. Returns { thread, created } or null when no home is found.
async function resolveThread(guild, state, cfg = config) {
  if (state.threadId) {
    const res = await fetchStoredThread(guild, state.threadId, TAG);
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

// The panel post in the new card style: one red container holding
// the card picture (or, when the card service is down, the panel's
// words as text), a divider, then the button rows. buildEmbed stays
// the words' single source; the fallback text is its title and
// description, word for word.
function buildPayload(files, rows) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (files) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL('attachment://owner-controls.png').setDescription('Owner Controls'),
    ));
  } else {
    const embed = buildEmbed().toJSON();
    container.addTextDisplayComponents(new TextDisplayBuilder()
      .setContent([`## ${embed.title}`, embed.description].join('\n\n')));
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(...rows);
  return {
    flags: MessageFlags.IsComponentsV2,
    files: files || [],
    components: [container],
    allowedMentions: { parse: [] },
  };
}

// ---- Refresh ----------------------------------------------------------------
// Edits the standing message in the thread in place; if it is gone,
// posts a fresh one there and stores its id. Returns true when a new
// message was posted.
async function editOrPost(thread, state, payload) {
  let pinNew = false;
  if (state.messageId) {
    // Only a proven-gone message (10008) earns a fresh post
    // (Dec 9, 2026): a transient fetch error used to read as
    // "gone" and duplicate the panel into the thread.
    const { value: msg, gone } = await safeFetchResult(thread.messages.fetch(state.messageId), 'owner-controls refresh');
    if (msg) {
      // Conversion (Dec 24, 2026): a pre-style post cannot take the
      // new card style by edit, so the first refresh that finds one
      // deletes it and the fresh post below takes its place and its
      // pin. A message whose flags cannot be read is left to the
      // plain edit path. A failed delete posts nothing: the next
      // refresh retries rather than duplicating the panel.
      if (msg.flags && typeof msg.flags.has === 'function'
        && !msg.flags.has(MessageFlags.IsComponentsV2)) {
        pinNew = !!msg.pinned;
        try {
          await msg.delete();
        } catch (err) {
          console.error(`${TAG} old post delete failed:`, err.message);
          return false;
        }
      } else {
        await msg.edit(payload);
        return false;
      }
    } else if (!gone) return false; // transient: keep the recorded panel, post nothing
  }
  const msg = await thread.send(payload);
  const fresh = loadState();
  fresh.threadId = thread.id;
  fresh.messageId = msg.id;
  fresh.channelId = thread.id;
  saveState(fresh);
  if (pinNew && typeof msg.pin === 'function') {
    await msg.pin().catch((err) => console.error(`${TAG} pin failed:`, err.message));
  }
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
    const components = buildButtons();
    // The card form (Dec 19, 2026): the same job list as a
    // picture, the buttons under it unchanged.
    const files = await staffCard.cardFiles('owner-controls.png', staffCard.controlsCard({
      title: 'Owner Controls',
      verdict: TEXT.intro,
      sectionTitle: 'Owner Controls',
      lines: TEXT.lines,
      groups: TEXT.groups,
    }));
    // The owner's stored layout (src/layouts) posts in place of the
    // built-in frame when one stands and passes the payload check.
    const posted = await editOrPost(thread, state, layouts.applyPanelLayout('Owner Controls', buildPayload(files, components)));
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
    return labelForTextInput(b);
  };
  return new ModalBuilder()
    .setCustomId('octl:bounty')
    .setTitle('Post bounty contract')
    .addLabelComponents(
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
    const { buildBotStatusPayload } = require('../commands');
    await interaction.editReply(await buildBotStatusPayload());
    return;
  }

  if (action === 'seniority') {
    await interaction.deferReply({ ephemeral: true });
    const { syncSeniority } = require('../ranks/seniority');
    await syncSeniority(interaction.client, {});
    // THE FOLD: the answer carries the Role Sync status, rendered by
    // role-sync-panel's own code against current state (page 0).
    // Card style (Surface 14): the answer stands in the new style —
    // the sync line rides as the frame's first text (a content field
    // cannot stand beside the V2 flag), the Role Sync words and its
    // Fix buttons inside the frame. When the role-sync read fails,
    // the answer stays the plain sync line, as before.
    const roleSync = require('../ranks/role-sync-panel');
    let payload = { content: TEXT.seniorityDone };
    try {
      const state = await roleSync.currentState(guild);
      payload = roleSync.buildPayload(state, undefined, TEXT.seniorityDone);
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
    const { buildApplyStatsPayload } = require('../applications/recruit');
    const payload = buildApplyStatsPayload(interaction.guildId, 30);
    if (!payload) {
      await interaction.reply({ content: TEXT.applyStatsEmpty, ephemeral: true });
    } else {
      await interaction.reply({ ...payload, ephemeral: true });
    }
    return;
  }

  if (action === 'bounty') {
    await interaction.showModal(buildBountyModal());
    return;
  }

  if (action === 'quiet') {
    // Quiet roster (src/staff/quiet-roster.js): owner-gated here like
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
      ['CC Rank Checklist', () => require('../cc-checklist').refreshChecklist(guild)],
      ['Staff Controls', () => require('./staff-controls').refresh(guild)],
      ['Owner Controls', () => refresh(guild)],
      // The old /setup choices (Dec 14, 2026 restructure): the
      // applications and tickets panels refresh in place; the
      // roles, rules and ranks panels are hand-built layouts the
      // old /setup generators no longer match, so they are checked
      // in place, never overwritten.
      ['Applications', () => require('../applications/recruit').repostApplicationPanel(guild)],
      ['Tickets', () => require('../conversations/tickets').repostTicketPanel(guild)],
    ];
    const lines = [];
    for (const [name, fn] of jobs) {
      let ok = false;
      try { ok = await fn(); } catch { ok = false; }
      lines.push(ok === false ? TEXT.panelFailed(name) : TEXT.panelOk(name));
    }
    const kept = [
      ['Roles', config.channels && config.channels.roles, '⛧ PvM Roles ⛧'],
      ['Rules', config.channels && config.channels.rules, 'Clan rules'],
      ['Ranks', config.channels && config.channels.clanRanks, '⛧ Clan Chat Ranks ⛧'],
    ];
    for (const [name, channelId, title] of kept) {
      let ok = false;
      try { ok = await panelPresent(guild, channelId, title); } catch { ok = false; }
      lines.push(ok ? TEXT.panelKept(name) : TEXT.panelFailed(name));
    }
    await interaction.editReply(TEXT.panelsDone(lines));
    return;
  }

  if (action === 'hold') {
    const sub = interaction.customId.split(':')[2];
    if (sub === 'list') {
      const { holdsText } = require('../ranks/seniority');
      await interaction.reply({ content: await holdsText(guild), ephemeral: true, allowedMentions: { parse: [] } });
      return;
    }
    if (sub === 'set') {
      const parts = interaction.customId.split(':');
      const userId = parts[3];
      const hold = parts[4] === '1';
      const seniority = require('../ranks/seniority');
      seniority.setHold(interaction.guildId, userId, hold);
      let tag = userId;
      try { tag = (await interaction.client.users.fetch(userId)).tag; } catch { /* id fallback */ }
      await interaction.reply({ content: seniority.holdResultText(tag, hold), ephemeral: true });
      return;
    }
    await interaction.reply(holdPickPayload());
    return;
  }

  if (action === 'paneltext') {
    const sub = interaction.customId.split(':')[2];
    const panelText = require('../guide/panel-text').createPanelText();
    if (sub === 'set') {
      const key = interaction.customId.split(':').slice(3).join(':');
      const input = new TextInputBuilder()
        .setCustomId('text')
        .setLabel('New text')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(panelText.MAX_LEN)
        .setValue(panelText.get(key, config).slice(0, panelText.MAX_LEN));
      const modal = new ModalBuilder()
        .setCustomId(`paneltext:set:${key}`)
        .setTitle('Change text')
        .addLabelComponents(labelForTextInput(input));
      await interaction.showModal(modal);
      return;
    }
    if (sub === 'clear') {
      const key = interaction.customId.split(':').slice(3).join(':');
      const res = panelText.clear(key, config);
      await interaction.reply({ content: res.ok ? TEXT.panelTextCleared(key) : res.message, ephemeral: true });
      return;
    }
    await interaction.reply(panelTextGroupPayload(panelTextGroups(panelText)));
  }
}

// ─── The tap screens' payloads ────────────────────────────────────
// Each goes out through the layout store (src/layouts) under its
// Menu Forge surface name; with no stored layout the built payload
// is returned unchanged. Menus keep their live options either way.
function holdPickPayload() {
  return layouts.applyLayout('Owner Controls — Seniority Hold Member Pick', {
    content: TEXT.holdPick,
    components: [
      new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder().setCustomId('octl:hold:member').setPlaceholder('Pick a member').setMaxValues(1),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('octl:hold:list').setLabel(TEXT.holdList).setStyle(ButtonStyle.Secondary),
      ),
    ],
    ephemeral: true,
  });
}

function holdActionPayload(target, held) {
  return layouts.applyLayout('Owner Controls — Seniority Hold Action', {
    content: TEXT.holdNow(target.tag, held),
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`octl:hold:set:${target.id}:1`).setLabel(TEXT.holdDo).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`octl:hold:set:${target.id}:0`).setLabel(TEXT.holdUndo).setStyle(ButtonStyle.Secondary),
    )],
    ephemeral: true,
  }, {
    slots: { 'Member name': String(target.tag), 'Hold state': held ? 'on hold' : 'not on hold', 'Member ID': String(target.id) },
  });
}

function panelTextGroupPayload(groups) {
  return layouts.applyLayout('Owner Controls — Panel Text Group Pick', {
    content: TEXT.panelTextPick,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('octl:paneltext:group')
        .setPlaceholder('Pick a group')
        .addOptions(groups.map((g) => ({ label: g.label, value: g.id }))),
    )],
    ephemeral: true,
  });
}

// [Text key] in the template stands in the menu's options, which
// are always the live keys of the group.
function panelTextKeyPayload(group) {
  return layouts.applyLayout('Owner Controls — Panel Text Key Pick', {
    content: TEXT.panelTextKeyPick,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('octl:paneltext:key')
        .setPlaceholder('Pick the text')
        .addOptions(group.keys.slice(0, 25).map((k) => ({ label: k.slice(0, 100), value: k }))),
    )],
    ephemeral: true,
  });
}

// A hand-built panel (Roles / Rules / Ranks) counts as in place
// when the bot's panel message with that embed title is in its
// home channel.
async function panelPresent(guild, channelId, title) {
  if (!channelId || !guild) return false;
  try {
    const channel = guild.channels.cache.get(channelId)
      || await guild.channels.fetch(channelId).catch(() => null);
    if (!channel) return false;
    const { findPanelMessage } = require('../panel-store');
    return !!(await findPanelMessage(channel, guild.client.user.id, title));
  } catch { return false; }
}

// ─── Seniority hold: member pick ──────────────────────────────────
async function handleHoldSelect(interaction) {
  if (!isOwner(interaction)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true });
    return;
  }
  const target = interaction.users && interaction.users.first();
  if (!target) return;
  const { isHeld } = require('../ranks/seniority');
  const held = isHeld(interaction.guildId, target.id);
  await interaction.reply(holdActionPayload(target, held));
}

// ─── Panel text: group + key picks ────────────────────────────────
// The registry is bigger than one select menu (25 options max), so
// the picker goes group first, then the key inside the group.
function panelTextGroups(panelText) {
  const { panels, guide } = panelText.registry();
  const rulesPage = panels.filter((k) => k === 'rules.title' || k === 'rules.intro' || k === 'rules.footer'
    || /^rules\.sections\.(0|[1-9]|10)\./.test(k));
  const rulesRest = panels.filter((k) => k.startsWith('rules.') && !rulesPage.includes(k));
  return [
    { id: 'rules-a', label: 'Rules — page and sections 1–11', keys: rulesPage },
    { id: 'rules-b', label: 'Rules — sections 12 and up', keys: rulesRest },
    { id: 'rankinfo', label: 'Clan ranks panel', keys: panels.filter((k) => k.startsWith('rankInfo.')) },
    { id: 'tickets', label: 'Tickets panel', keys: panels.filter((k) => k.startsWith('tickets.')) },
    { id: 'guide', label: 'Guide pages', keys: guide },
  ].filter((g) => g.keys.length);
}

async function handlePanelTextSelect(interaction) {
  if (!isOwner(interaction)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true });
    return;
  }
  const panelText = require('../guide/panel-text').createPanelText();
  if (interaction.customId === 'octl:paneltext:group') {
    const group = panelTextGroups(panelText).find((g) => g.id === interaction.values[0]);
    if (!group) return;
    await interaction.reply(panelTextKeyPayload(group));
    return;
  }
  if (interaction.customId === 'octl:paneltext:key') {
    const key = interaction.values[0];
    const tag = panelText.isOverridden(key) ? 'Changed text' : 'Original text';
    const cur = panelText.get(key, config);
    await interaction.reply({
      content: `${TEXT.panelTextCurrent(key, tag)}\n${cur}`.slice(0, 1900),
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`octl:paneltext:set:${key}`).setLabel(TEXT.panelTextChange).setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`octl:paneltext:clear:${key}`).setLabel(TEXT.panelTextClear).setStyle(ButtonStyle.Secondary),
      )],
      ephemeral: true,
    });
  }
}

// ─── Panel text: modal submit ─────────────────────────────────────
async function handlePanelTextModal(interaction) {
  if (!interaction.customId.startsWith('paneltext:set:')) return;
  if (!isOwner(interaction)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true });
    return;
  }
  const key = interaction.customId.slice('paneltext:set:'.length);
  const panelText = require('../guide/panel-text').createPanelText();
  const res = panelText.set(key, interaction.fields.getTextInputValue('text'), config);
  const msg = res.ok
    ? (key.startsWith('guide.') ? TEXT.panelTextSavedGuide : TEXT.panelTextSavedPanel)
    : res.message;
  await interaction.reply({ content: msg, ephemeral: true });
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

  const { postBountyContract } = require('../community/bounty');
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
  buildPayload,
  buildBountyModal,
  resolveThread,
  refresh,
  refreshDetailed,
  handleOwnerControlsButton,
  handleOwnerControlsModal,
  handleHoldSelect,
  handlePanelTextSelect,
  handlePanelTextModal,
  panelTextGroups,
  panelPresent,
  holdPickPayload,
  holdActionPayload,
  panelTextGroupPayload,
  panelTextKeyPayload,
};
