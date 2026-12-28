// Staff Controls panel: one standing message in a thread named
// "Staff Controls" under the Bot-Commands-Staff channel
// (config.staffControls.parentChannelId; refresh edits the same
// message in place, and a deleted message or thread is recreated
// there) holding the one-tap staff jobs:
//
//  - Bounty pool sync: bounty-sync.syncBountyPool
//  - Link an RSN: opens the staff-link flow (stafflink:open, routed to
//    src/staff/staff-link.js; this module adds only the button)
//  - RSN Lookup (restored Dec 27, 2026 at the owner's word): a Link
//    button to the lookup thread (src/staff/rsn-lookup.js), the hub's
//    jump shape. The owner ruled Dec 26, 2026 that the lookup lives
//    in Staff Controls and off the hub; the button is the door, the
//    lookup itself stays in its own thread.
//  - Calendar sync: event-calendar.syncCalendar
//  - Notes: opens the staff-notes picker (src/staff/notes.js
//    openNotesPicker; this module adds only the button). The owner ruled
//    Dec 11, 2026: the notes button tool lives on Staff Controls
//    only — nothing in modmail.
//  - Comp roster + Force unlink (Dec 14, 2026 restructure): the
//    /comp-roster and /force-unlink slash commands were removed and
//    their handlers run from these buttons. /staff-help was removed
//    the same day; its command list folded into this panel's lines
//    (the Force unlink line above is its wording).
//  - Find a transcript (BOT-6, Dec 21, 2026): opens the transcript
//    finder (src/conversations/transcript-finder.js openFinderPicker; this module
//    adds only the button). Staff pick a member, see their past
//    Contact Staff conversations, and read one in this thread.
//
// Posting a bounty contract is NOT here: the button lived here for a
// day after the /bounty slash command was removed (Dec 10, 2026),
// then the owner moved it to the Owner Controls panel (Dec 11, 2026).
//
// The owner jobs (seniority, bot status, permissions, apply stats,
// repost panels) live on the Owner Controls panel (src/staff/owner-controls.js).
// There are no slash twins for these jobs: the buttons are the only door.
//
// The Calendar sync button is the one exception to the Dec 4, 2026
// freeze: the owner froze the Event Calendar panel that day and this
// panel touched nothing calendar-shaped under it, but on
// Dec 11, 2026 he ruled the calendar refresh is a staff command and
// moved the button here from Owner Controls. The freeze is
// superseded for this one button only; everything else it covers
// stands.
//
// State lives in data/staff-controls-panel.json: the thread id, the
// panel message id and channel id (mirroring the thread id), like
// the other standing panels.
//
// The new card style (Dec 24, 2026, Surface 2 of the card-style
// run): the post stands as a Components V2 message. The same card
// picture sits in a red container; under a divider, the same nine
// buttons. When the card service is down, the fallback is the same
// words as container text, never an old-style embed. A pre-style
// post cannot take the new style by edit (Discord sets the style
// at creation), so the first refresh after the conversion deletes
// the old post and the new post takes its place and its pin.
//
// Above the panel stands a header post of its own (the header
// set, Dec 26, 2026): the leaping minotaur from the owner's
// sheet in the house frame, shipped as
// assets/staff-controls/Staff-Controls-Header-v1.png and kept
// through the shared door in src/staff/panel-header.js —
// adopted untouched when it stands, posted from the shipped
// art when it is missing, pinned either way, its id carried in
// the panel record as headerPostId. When the header had to be
// posted, or stands below the panel, the panel re-posts under
// it carrying its own pin state, the reminders door's shape.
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
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { atomicWrite } = require('../store');
const { ZAMORAK_RED, fetchChannelById, isStaff, safeFetch, safeFetchResult, deleteThreadNotification, fetchStoredThread } = require('../utils');
const staffCard = require('./staff-card');
const panelHeader = require('./panel-header');
const layouts = require('../layouts');

const TAG = '[staff-controls]';
const THREAD_NAME = 'Staff Controls';
const HOUSE_RED = 0xA31621; // the hub's frame red (Surface 1)
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'staff-controls-panel.json');
// The RSN Lookup module's own state file (src/staff/rsn-lookup.js):
// read here through the store's plain snapshot read, the same read
// this module's own state uses. This panel only looks; the file
// belongs to the lookup module and is never written from here.
const LOOKUP_STATE_FILE = path.join(__dirname, '..', '..', 'data', 'rsn-lookup.json');
const HEADER_ART_FILE = path.join(__dirname, '..', '..', 'assets', 'staff-controls', 'Staff-Controls-Header-v1.png');
const HEADER_ART_NAME = 'Staff-Controls-Header-v1.png';

// =====================================================================
// PANEL TEXT. Every string the panel and its replies show lives in
// this one block, so the wording can be swapped in a single edit.
// =====================================================================
const TEXT = {
  title: '⛧ Staff Controls ⛧',
  // The rows in three groups (hub cards pass, Dec 27, 2026): the
  // card draws each group under its label and the button rows
  // under the card follow the same groups in the same order, one
  // row per group. The rows and their words are unchanged; lines
  // below is the same list, flat, in group order (the text
  // fallback reads it).
  groups: [
    {
      label: 'Members',
      lines: [
        'Member 360 - One private card with everything on a member: standing, RSNs, rank, notes, modmails, status and activity.',
        'Notes - Add or read staff notes on a member.',
        'Find A Transcript - Look up a member\'s past Contact Staff conversations and read one here.',
      ],
    },
    {
      label: 'RSNs',
      lines: [
        'RSN Lookup - Opens the lookup thread: type a name or an RSN there and the bot answers whose it is.',
        'Link An RSN - Links a RuneScape name to a member\'s Discord. Their active RSN stays the same.',
        'Force Unlink - Clears an RSN link for a member.',
      ],
    },
    {
      label: 'Syncs',
      lines: [
        'Reload Bounties - Pulls the latest contracts from the bounty sheet. Run it after you edit the sheet.',
        'Calendar Sync - Re-reads the clan Google Calendar and refreshes the Event Calendar post.',
        'Comp Roster - Rebuilds the competition roster and sends the current files.',
      ],
    },
  ],
  buttons: {
    pool: 'Reload Bounties',
    link: 'Link An RSN',
    lookup: 'RSN Lookup',
    calendar: 'Calendar Sync',
    notes: 'Notes',
    comproster: 'Comp Roster',
    forceunlink: 'Force Unlink',
    member360: 'Member 360',
    transcripts: 'Find A Transcript',
  },
  staffOnly: 'That button is for staff only.',
  poolDone: 'Bounty pool synced from the sheet.',
  calendarDone: 'Calendar synced.',
  poolFailed: (err) => `Bounty pool sync failed: ${err || 'unknown error'}. The current pool is unchanged.`,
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
      headerPostId: raw.headerPostId || null,
    };
  }
  return { threadId: null, messageId: null, channelId: null, headerPostId: null };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    threadId: state.threadId || null,
    messageId: state.messageId || null,
    channelId: state.channelId || null,
    headerPostId: state.headerPostId || null,
  });
}

// The Staff Hub's Staff Controls jump reads its destination
// through this door (the Mod and Notes dashboardPostUrl shape):
// the panel post itself once its ids are stored, the thread
// until then, the parent channel as the last fallback.
function panelPostUrl(guildId) {
  const state = loadState();
  if (state.threadId) {
    return state.messageId
      ? `https://discord.com/channels/${guildId}/${state.threadId}/${state.messageId}`
      : `https://discord.com/channels/${guildId}/${state.threadId}`;
  }
  const parentId = config.staffControls && config.staffControls.parentChannelId;
  return parentId
    ? `https://discord.com/channels/${guildId}/${parentId}`
    : `https://discord.com/channels/${guildId}`;
}

// ---- Rendering ----------------------------------------------------------
function buildEmbed() {
  return new EmbedBuilder()
    .setTitle(TEXT.title)
    .setColor(ZAMORAK_RED)
    .setDescription(TEXT.lines.join('\n\n'));
}

// The RSN Lookup jump target: the lookup thread itself when the
// lookup module has recorded one, else the hub channel the thread
// lives under (config.rsnLookup.parentChannelId, the same config
// the lookup module reads). Link buttons carry a URL only: no
// handler, nothing posted, no ping (the hub's jump shape).
function lookupUrl(guildId) {
  const gid = guildId || config.guildId;
  if (!gid) return null;
  const raw = require('../store').loadJsonPlain(LOOKUP_STATE_FILE, () => null);
  const threadId = raw && typeof raw === 'object' ? raw.threadId : null;
  const target = threadId || (config.rsnLookup || {}).parentChannelId;
  if (!target) return null;
  return `https://discord.com/channels/${gid}/${target}`;
}

function buildButtons(guildId) {
  const btn = (id, label, style) => new ButtonBuilder()
    .setCustomId(id).setLabel(label).setStyle(style);
  const lookupBtn = new ButtonBuilder()
    .setStyle(ButtonStyle.Link).setLabel(TEXT.buttons.lookup)
    .setURL(lookupUrl(guildId) || `https://discord.com/channels/${guildId || config.guildId}`);
  // One button row per card group, in the card's order (hub cards
  // pass, Dec 27, 2026). Colour ruling (the owner, Dec 27, 2026):
  // every button is grey, and red stands only on Force unlink, the
  // one destructive job. RSN Lookup stays a link button. Every
  // custom id and every door is unchanged.
  return [
    new ActionRowBuilder().addComponents(
      btn('m360:open', TEXT.buttons.member360, ButtonStyle.Secondary),
      btn('sctl:notes', TEXT.buttons.notes, ButtonStyle.Secondary),
      btn('sctl:transcripts', TEXT.buttons.transcripts, ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      lookupBtn,
      btn('stafflink:open', TEXT.buttons.link, ButtonStyle.Secondary),
      btn('sctl:forceunlink', TEXT.buttons.forceunlink, ButtonStyle.Danger),
    ),
    new ActionRowBuilder().addComponents(
      btn('sctl:pool', TEXT.buttons.pool, ButtonStyle.Secondary),
      btn('sctl:calendar', TEXT.buttons.calendar, ButtonStyle.Secondary),
      btn('sctl:comproster', TEXT.buttons.comproster, ButtonStyle.Secondary),
    ),
  ];
}

// ---- Home ---------------------------------------------------------------

// Resolve the panel's thread: the stored one, else find a thread of
// the panel's name under Bot-Commands-Staff (active, then archived),
// else create a public thread there (the rsn-lookup pattern). Persists
// the thread id. Returns the thread, or null when no home is found.
async function resolveThread(guild, state, cfg = config) {
  if (state.threadId) {
    const res = await fetchStoredThread(guild, state.threadId, TAG);
    if (res.thread) return res.thread;
    if (res.unknown) return null; // transient: skip this refresh, create nothing
    // proven gone: fall through to the search / create below
  }
  const parentId = cfg.staffControls && cfg.staffControls.parentChannelId;
  const parent = parentId ? await fetchChannelById(guild, parentId) : null;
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
    await deleteThreadNotification(parent, found);
  }
  state.threadId = found.id;
  state.messageId = null;
  saveState(state);
  return found;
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
      new MediaGalleryItemBuilder().setURL('attachment://staff-controls.png').setDescription('Staff Controls'),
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
async function editOrPost(thread, state, payload, header) {
  let pinNew = false;
  if (state.messageId) {
    // Only a proven-gone message (10008) earns a fresh post
    // (Dec 9, 2026): a transient fetch error used to read as
    // "gone" and duplicate the panel into the thread.
    const { value: msg, gone } = await safeFetchResult(thread.messages.fetch(state.messageId), 'staff-controls refresh');
    if (msg) {
      // Conversion (Dec 24, 2026): a pre-style post cannot take the
      // new card style by edit, so the first refresh that finds one
      // deletes it and the fresh post below takes its place and its
      // pin. A message whose flags cannot be read is left to the
      // plain edit path. A failed delete posts nothing: the next
      // refresh retries rather than duplicating the panel.
      const preStyle = msg.flags && typeof msg.flags.has === 'function'
        && !msg.flags.has(MessageFlags.IsComponentsV2);
      // The header ordering rule (the shared door's shape): a
      // header posted this pass lands below the standing panel,
      // and a standing header newer than the panel post sits
      // below it too — either way the panel re-posts under the
      // header, carrying its own pin state the way the reminders
      // door carries it.
      const outOfOrder = header ? panelHeader.headerBelowPanel(header.msg, msg) : false;
      if (!preStyle && !(header && header.posted) && !outOfOrder) {
        await msg.edit(payload);
        return;
      }
      pinNew = !!msg.pinned;
      try {
        await msg.delete();
      } catch (err) {
        console.error(`${TAG} old post delete failed:`, err.message);
        return;
      }
    } else if (!gone) return; // transient: keep the recorded panel, post nothing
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
    // The header post is ensured before the panel pass (the
    // settled panels' order, through the shared door in
    // src/staff/panel-header.js): adopted untouched when it
    // stands, posted from the shipped art when it is missing,
    // pinned either way. A transient header fetch ends the pass
    // with nothing posted, so a rough pass never stacks a
    // duplicate of either post.
    const header = await panelHeader.ensurePanelHeader({
      channel: thread,
      botId: guild && guild.client && guild.client.user && guild.client.user.id,
      tag: 'staff-controls',
      artFile: HEADER_ART_FILE,
      artName: HEADER_ART_NAME,
      headerPostId: state.headerPostId || null,
      panelPostId: state.messageId || null,
      recordHeaderPostId: (id) => { const f = loadState(); f.headerPostId = id; saveState(f); },
    });
    if (header.unknown) return false;
    const components = buildButtons(guild && guild.id);
    // The card form (Dec 19, 2026): the same tool list as a
    // picture, the buttons under it unchanged.
    const files = await staffCard.cardFiles('staff-controls.png', staffCard.controlsCard({
      title: 'Staff Controls',
      verdict: 'The jobs staff run most, one tap each.',
      sectionTitle: 'Staff Controls',
      lines: TEXT.lines,
      groups: TEXT.groups,
    }));
    // The owner's stored layout (src/layouts) posts in place of the
    // built-in frame when one stands and passes the payload check.
    const payload = layouts.applyPanelLayout('Staff Controls', buildPayload(files, components));
    if (thread.isThread && thread.isThread() && thread.archived) {
      await thread.setArchived(false);
    }
    await editOrPost(thread, state, payload, header);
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
// bounty-sync, event-calendar and notes are required lazily inside
// the handler: commands.js aggregates this module, so a top-level
// require could close a cycle.
async function handleStaffControlsButton(interaction) {
  const [, action] = interaction.customId.split(':');
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }

  if (action === 'pool') {
    await interaction.deferReply({ ephemeral: true });
    const { syncBountyPool } = require('../community/bounty-sync');
    const res = await syncBountyPool(interaction.client);
    await interaction.editReply(res && res.ok ? TEXT.poolDone : TEXT.poolFailed(res && res.error));
  }

  if (action === 'calendar') {
    await interaction.deferReply({ ephemeral: true });
    const { syncCalendar } = require('../community/event-calendar');
    await syncCalendar(interaction.client);
    await interaction.editReply(TEXT.calendarDone);
  }

  if (action === 'notes') {
    const { openNotesPicker } = require('./notes');
    await openNotesPicker(interaction);
  }

  if (action === 'comproster') {
    // The /comp-roster slash command was removed in the Dec 14,
    // 2026 restructure; this button runs its handler unchanged
    // (it gates on staff itself and defers its own reply).
    const { compRosterCommand } = require('../competitions/comp-roster');
    await compRosterCommand(interaction);
  }

  if (action === 'forceunlink') {
    // The /force-unlink slash command was removed in the same
    // restructure; the flow keeps its own Administrator gate.
    const { openForceUnlink } = require('../website/plugin-connect');
    await openForceUnlink(interaction);
  }

  if (action === 'transcripts') {
    const { openFinderPicker } = require('../conversations/transcript-finder');
    await openFinderPicker(interaction);
  }
}

// ---- Command ----------------------------------------------------------------
// No slash commands: /setup-staff-controls was retired in the
// Dec 10, 2026 command cleanup - the Owner Controls Repost panels
// button refreshes this panel, so the setup command had no job left.
const commands = [];

module.exports = {
  commands,
  TEXT,
  loadState,
  saveState,
  panelPostUrl,
  buildEmbed,
  buildButtons,
  lookupUrl,
  buildPayload,
  resolveThread,
  refresh,
  handleStaffControlsButton,
};
