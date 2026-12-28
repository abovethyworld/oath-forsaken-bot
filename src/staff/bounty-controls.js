// Bounty Controls panel: one standing message in a thread named
// "Bounty Controls" under the Bot-Commands-Staff channel
// (config.staffControls.parentChannelId, the Staff Controls home;
// refresh edits the same message in place, and a deleted message
// or thread is recreated there) holding the bounty jobs:
//
//  - Post a Contract: lane picker, then the sheet pool picker
//    (paged 25 to a page, Next Up first), then a confirm card.
//  - Repost a Contract: a picker over the bot's posted record,
//    then the same confirm card.
//  - Close or Expire One: a picker of the live contracts, a
//    confirm card, then the sweep's own expiry leg closes it.
//  - Reload the Pool: bounty-sync.syncBountyPool, the same door
//    the Staff Controls Reload Bounties button runs.
//  - What's Live: the live contracts with days left and claim
//    state, read from the bounty records.
//
// Every step is a picker or a button tap (the owner's ruling,
// Dec 28, 2026: "I hate forms"): no modal and no typed input
// anywhere in the flows, with ONE exception the owner ruled the
// same day: the proof target picker's Add a Target step carries
// one short field, because a target's name is words that cannot
// be picked. A target added there is written into the pool
// itself (bounty-sync's pool door, the store the sheet sync
// fills), so the contract posts with it and it is pickable from
// then on.
//
// This panel replaces the Owner Controls bounty modal (octl:bounty,
// retired Dec 28, 2026): the button there is a link here now, and
// the modal's code stands in the box (box/bounty-modal-20261228),
// never deleted. The bounty engine, the sheet pool's shape, the
// proof checks and the claims flow do not change; every action
// below runs through the engine's standing doors.
//
// State lives in data/bounty-controls-panel.json: the thread id,
// the panel message id and channel id (mirroring the thread id),
// and a header post id once headers come (no header picture in
// this pass, by the owner's ruling).
//
// The card style (Dec 24, 2026): the post stands as a Components
// V2 message. The drawn card picture sits in a red container;
// under a divider, the five buttons in the card's group order.
// When the card service is down, the fallback is the same words
// as container text, never an old-style embed.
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
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { atomicWrite } = require('../store');
const { ZAMORAK_RED, fetchChannelById, isStaff, safeFetchResult, deleteThreadNotification, fetchStoredThread, labelForTextInput, DAY_MS } = require('../utils');
const staffCard = require('./staff-card');

const TAG = '[bounty-controls]';
const THREAD_NAME = 'Bounty Controls';
const HOUSE_RED = 0xA31621; // the hub's frame red (Surface 1)
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'bounty-controls-panel.json');
const PAGE_SIZE = 25; // a Discord select holds 25 entries
// The engine's tier lengths (src/community/bounty.js
// DAYS_BY_THREAT): the confirm card starts Days at the picked
// contract's tier length, and Post It passes the card's value as
// the engine's daysOverride, so the two never disagree.
const DAYS_BY_THREAT = { Easy: 7, Medium: 14, Hard: 21, Extreme: 21 };
// The lane titles the winner takes (the engine's LANE_TITLES).
const LANE_TITLES = { PvM: 'Reaper of Chaos', Skilling: 'Artisan of Chaos' };
const PROOF_TYPES = [
  { value: 'none', label: 'None' },
  { value: 'drop', label: 'Drop' },
  { value: 'kc', label: 'KC' },
  { value: 'xp', label: 'XP' },
  { value: 'clog', label: 'Collection Log' },
];
const ADD_TARGET_VALUE = '__add';

// =====================================================================
// PANEL TEXT. Every string the panel and its replies show lives in
// this one block, so the wording can be swapped in a single edit.
// =====================================================================
const TEXT = {
  title: '⛧ Bounty Controls ⛧',
  // The rows in two groups (the ruled draft, Dec 28, 2026): the
  // card draws each group under its label and the button rows
  // under the card follow the same groups in the same order, one
  // row per group. lines below is the same list, flat, in group
  // order (the text fallback reads it).
  groups: [
    {
      label: 'Contracts',
      lines: [
        'Post a Contract - Pick a contract from the pool and post it to the Bounty Board.',
        'Repost a Contract - Pick a contract the clan has run before and post it again.',
        'Close or Expire One - Pick a live contract and close it now, ahead of its time.',
      ],
    },
    {
      label: 'The Pool',
      lines: [
        'Reload the Pool - Pulls the latest contracts from the bounty sheet. Run it after you edit the sheet.',
        "What's Live - Lists the contracts on the board now, with their days left and claim state.",
      ],
    },
  ],
  buttons: {
    post: 'Post a Contract',
    repost: 'Repost a Contract',
    close: 'Close or Expire One',
    reload: 'Reload the Pool',
    live: "What's Live",
  },
  staffOnly: 'That button is for staff only.',
  flowEnded: 'That flow has ended. Start again from the Bounty Controls panel.',
  cancelled: 'Cancelled. Nothing was posted.',
  kept: 'Kept. Nothing was closed.',
  pickLane: 'Pick a lane. The pool picker shows that lane\'s contracts.',
  lanePvM: 'PvM',
  laneSkilling: 'Skilling',
  pickContract: (lane) => `Pick a contract from the ${lane} lane.`,
  nextUpLabel: 'Next Up',
  nextUpDesc: (lane) => `Post a fresh contract from the ${lane} lane`,
  pickPosted: 'Pick a contract the clan has run before.',
  nonePosted: 'No contracts have been posted yet.',
  droppedFromPool: (name) => `${name} is no longer in the pool, so it cannot be posted.`,
  laneEmpty: (lane) => `The ${lane} lane holds no contracts right now.`,
  reloadDone: (count) => `Bounty pool synced from the sheet: ${count} contracts.`,
  reloadFailed: (err) => `Bounty pool sync failed: ${err || 'unknown error'}. The current pool is unchanged.`,
  noneLive: 'No contracts are live right now.',
  liveHead: '**Live contracts:**',
  liveLine: (r) => `**${r.bounty.target}** (${r.lane}) - ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'} left, ${r.winners} winner${r.winners === 1 ? '' : 's'} so far. Claims: ${r.claims.open} open, ${r.claims.proved} proved, ${r.claims.closed} closed.`,
  pickClose: 'Pick the live contract to close.',
  closeHead: 'Close This Contract?',
  closeBody: (r) => [
    `**${r.bounty.target}** (${r.lane}) - ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'} left, ${r.claims.open} open claim${r.claims.open === 1 ? '' : 's'}.`,
    'Closing ends the contract now: the board post closes, its open claims flip to expired, and the closing post lands on the board, the same as when its time runs out.',
  ].join('\n\n'),
  closeIt: 'Close It Now',
  keepIt: 'Keep It',
  closed: (name) => `Closed: ${name}. The board post is closed and its open claims are expired.`,
  closeGone: 'That contract is not live anymore. Nothing was closed.',
  confirmHead: 'Post This Contract?',
  retireLine: (lane, other) => `Posting retires the ${lane} lane's live contract first. The ${other} lane runs on.`,
  proofNone: 'None - staff judge the screenshot.',
  postIt: 'Post It',
  cancel: 'Cancel',
  daysLabel: (days) => `${days} Day${days === 1 ? '' : 's'}`,
  amountLabel: (n) => `Amount ${n}`,
  addTargetOption: 'Add a Target…',
  addTargetModalTitle: 'Add a Proof Target',
  addTargetField: 'Target name',
  targetAdded: (target) => `Added to the pool: ${target}. It is picked below and stays pickable for this contract from now on.`,
  targetHeld: (target) => `The pool already holds ${target} for this contract. It is picked below.`,
  targetBad: 'That target could not be added. Nothing was posted.',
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

// The Staff Hub's Bounty Controls jump and the Owner Controls
// Bounty button read their destination through this door (the
// Staff Controls panelPostUrl shape): the panel post itself once
// its ids are stored, the thread until then, the parent channel
// as the last fallback.
function panelPostUrl(guildId) {
  const gid = guildId || config.guildId;
  const state = loadState();
  if (state.threadId) {
    return state.messageId
      ? `https://discord.com/channels/${gid}/${state.threadId}/${state.messageId}`
      : `https://discord.com/channels/${gid}/${state.threadId}`;
  }
  const parentId = config.staffControls && config.staffControls.parentChannelId;
  return parentId
    ? `https://discord.com/channels/${gid}/${parentId}`
    : `https://discord.com/channels/${gid}`;
}

// ---- Rendering ----------------------------------------------------------
function buildEmbed() {
  return new EmbedBuilder()
    .setTitle(TEXT.title)
    .setColor(ZAMORAK_RED)
    .setDescription(TEXT.lines.join('\n\n'));
}

function buildButtons() {
  const btn = (id, label) => new ButtonBuilder()
    .setCustomId(id).setLabel(label).setStyle(ButtonStyle.Secondary);
  // One button row per card group, in the card's order (the ruled
  // draft). Colour ruling (the owner, Dec 27, 2026): every button
  // is grey; red stands only on Force Unlink and the modmail
  // Close button, so Close or Expire One is grey too and its
  // confirm card is the guard.
  return [
    new ActionRowBuilder().addComponents(
      btn('bctl:post', TEXT.buttons.post),
      btn('bctl:repost', TEXT.buttons.repost),
      btn('bctl:close', TEXT.buttons.close),
    ),
    new ActionRowBuilder().addComponents(
      btn('bctl:reload', TEXT.buttons.reload),
      btn('bctl:live', TEXT.buttons.live),
    ),
  ];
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
      new MediaGalleryItemBuilder().setURL('attachment://bounty-controls.png').setDescription('Bounty Controls'),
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

// ---- Home ---------------------------------------------------------------

// Resolve the panel's thread: the stored one, else find a thread of
// the panel's name under Bot-Commands-Staff (active, then archived),
// else create a public thread there (the Staff Controls pattern).
// Persists the thread id. Returns the thread, or null when no home
// is found.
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
      reason: 'Bounty Controls panel',
    });
    await deleteThreadNotification(parent, found);
  }
  state.threadId = found.id;
  state.messageId = null;
  saveState(state);
  return found;
}

// ---- Refresh ----------------------------------------------------------------
async function editOrPost(thread, state, payload) {
  let pinNew = false;
  if (state.messageId) {
    // Only a proven-gone message (10008) earns a fresh post
    // (Dec 9, 2026): a transient fetch error used to read as
    // "gone" and duplicate the panel into the thread.
    const { value: msg, gone } = await safeFetchResult(thread.messages.fetch(state.messageId), 'bounty-controls refresh');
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
          return;
        }
      } else {
        await msg.edit(payload);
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
    // State from a channel home names the channel itself: its
    // message id means nothing in the thread, so the first refresh
    // here posts fresh.
    if (state.channelId && state.channelId !== thread.id) state.messageId = null;
    const components = buildButtons();
    // The card form: the draft card (Dec 28, 2026), drawn through
    // the same staff-card door the other hub cards use.
    const files = await staffCard.cardFiles('bounty-controls.png', staffCard.controlsCard({
      title: 'Bounty Controls',
      verdict: '',
      sectionTitle: 'Bounty Controls',
      lines: TEXT.lines,
      groups: TEXT.groups,
    }));
    const payload = buildPayload(files, components);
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
// refresh and a hub refresh cannot both post the panel twice.
let chain = Promise.resolve();
function refresh(guild) {
  const run = chain.then(() => doRefresh(guild));
  chain = run.catch(() => false);
  return run.catch(() => false);
}

// ---- Flow state -------------------------------------------------------------
// One flow per staff member, held in memory: the pickers and the
// confirm card's steppers read and rewrite it at every tap. A bot
// restart mid-flow ends it, and the next tap answers with the
// flow-ended line instead of acting on a half-built card.
const sessions = new Map();

function newSession(userId, mode) {
  const s = {
    mode,
    lane: null,
    page: 0,
    name: null,
    days: null,
    proofType: null,
    proofTarget: null,
    proofAmount: null,
    closeId: null,
  };
  sessions.set(userId, s);
  return s;
}

// ---- Pure builders (the pickers and cards, no Discord writes) ---------------

function laneOf(entry) {
  return entry && entry.lane === 'Skilling' ? 'Skilling' : 'PvM';
}

function rewardFor(lane) {
  return LANE_TITLES[lane] || LANE_TITLES.PvM;
}

// The post picker's options for one lane: Next Up first (the
// engine's fresh draw), then the lane's contracts in pool order,
// each reading "Name: Target (Tier)" with the lane and winner
// count in the description line (the ruled draft).
function postPickerOptions(lane, contracts) {
  const inLane = (contracts || []).filter((c) => laneOf(c) === lane);
  const options = [{
    label: TEXT.nextUpLabel,
    description: TEXT.nextUpDesc(lane).slice(0, 100),
    value: 'next',
  }];
  for (const c of inLane) {
    const winners = c.winners > 1 ? c.winners : 1;
    options.push({
      label: `${c.name}: ${c.content} (${c.tier})`.slice(0, 100),
      description: `${laneOf(c)} lane · ${winners} winner${winners === 1 ? '' : 's'}`.slice(0, 100),
      value: c.name,
    });
  }
  return options;
}

// The repost picker's options: the posted record, newest first,
// each entry naming when the contract last ran.
function repostPickerOptions(poolPosted) {
  return Object.entries(poolPosted || {})
    .map(([name, at]) => ({ name, at: Number(at) || 0 }))
    .sort((a, b) => b.at - a.at)
    .map((e) => ({
      label: repostLabel(e),
      value: e.name,
    }));
}

function repostLabel(e) {
  const when = e.at
    ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(e.at))
    : 'date unknown';
  return `${e.name}: last ran ${when}`.slice(0, 100);
}

// One page of a paged picker: PAGE_SIZE options per page, the
// page clamped into range.
function pickerPage(options, page) {
  const pages = Math.max(1, Math.ceil(options.length / PAGE_SIZE));
  const p = Math.min(Math.max(0, page || 0), pages - 1);
  return {
    page: p,
    pages,
    options: options.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE),
  };
}

// The paged picker message (post and repost share it): the select
// plus, when the list runs past one page, the Prev / Next pair.
function pickerPayload({ content, selectId, placeholder, options, page }) {
  const view = pickerPage(options, page);
  const rows = [new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(selectId)
      .setPlaceholder(placeholder)
      .addOptions(view.options),
  )];
  if (view.pages > 1) {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('bctl:postpage:prev').setLabel('Prev')
        .setStyle(ButtonStyle.Secondary).setDisabled(view.page === 0),
      new ButtonBuilder().setCustomId('bctl:postpage:next').setLabel('Next')
        .setStyle(ButtonStyle.Secondary).setDisabled(view.page >= view.pages - 1),
    ));
  }
  return { content, components: rows };
}

// The confirm card's starting values for a picked pool entry:
// Days at the tier's own length, no proof override (the engine's
// standing state: the board carries no proof line and staff judge
// the screenshot).
function confirmSessionFor(entry, mode) {
  return {
    mode,
    lane: laneOf(entry),
    page: 0,
    name: entry.name,
    days: DAYS_BY_THREAT[entry.tier] || 14,
    proofType: null,
    proofTarget: null,
    proofAmount: null,
    closeId: null,
  };
}

// The engine takes a proof type and a target together or neither;
// the card holds that rule by pairing them at every step: a type
// with no target takes the contract's own name, and clearing the
// type clears the target and the amount.
function withProofType(session, entry, value) {
  const s = { ...session };
  if (!value || value === 'none') {
    s.proofType = null;
    s.proofTarget = null;
    s.proofAmount = null;
    return s;
  }
  s.proofType = value;
  if (!s.proofTarget) s.proofTarget = entry.name;
  if (!s.proofAmount) s.proofAmount = 1;
  return s;
}

const clampDays = (n) => Math.min(90, Math.max(1, Math.round(Number(n) || 1)));
const clampAmount = (n) => Math.max(1, Math.round(Number(n) || 1));

// The values Post It hands the engine. Days always rides as the
// override: the card started it at the tier's own length, so the
// engine's own math lands on the same number.
function postParams(session) {
  // The engine's rule, held here as well: a proof is a type and
  // a target together, or it is no proof at all - a half-set
  // proof never reaches the posting door.
  const proof = session.proofType && session.proofTarget
    ? { proofType: session.proofType, proofTarget: session.proofTarget, proofAmount: session.proofAmount || 1 }
    : { proofType: null, proofTarget: null, proofAmount: null };
  return { query: session.name, daysOverride: clampDays(session.days), ...proof };
}

function proofLine(session) {
  if (!session.proofType) return TEXT.proofNone;
  const type = (PROOF_TYPES.find((t) => t.value === session.proofType) || {}).label || session.proofType;
  return `${type} - ${session.proofTarget} x ${session.proofAmount || 1}`;
}

// The confirm card: the pool's own values for the picked contract
// up top, the stepper and picker rows below, in the house frame.
function buildConfirmPayload(session, entry) {
  const lane = laneOf(entry);
  const lines = [
    `## ${TEXT.confirmHead}`,
    `**Name:** ${entry.name}`,
    `**Target:** ${entry.content}`,
    `**Tier:** ${entry.tier}`,
    `**Lane:** ${lane}`,
    `**Reward:** ${rewardFor(lane)}`,
    `**Winners:** ${entry.winners > 1 ? entry.winners : 1}`,
    `**Proof:** ${proofLine(session)}`,
    '',
    TEXT.retireLine(lane, lane === 'PvM' ? 'Skilling' : 'PvM'),
  ];
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));
  container.addSeparatorComponents(new SeparatorBuilder());

  // A stepper row: the wide step down, the single step down, the
  // current value on a disabled button, then the steps back up.
  const stepper = (downWide, downOne, upOne, upWide, display) => new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(downWide[0]).setLabel(downWide[1]).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(downOne[0]).setLabel(downOne[1]).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('bctl:noop').setLabel(display).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(upOne[0]).setLabel(upOne[1]).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(upWide[0]).setLabel(upWide[1]).setStyle(ButtonStyle.Secondary),
  );

  container.addActionRowComponents(stepper(
    ['bctl:daysdown7', '-7 Days'], ['bctl:daysdown', '-1 Day'],
    ['bctl:daysup', '+1 Day'], ['bctl:daysup7', '+7 Days'],
    TEXT.daysLabel(session.days),
  ));

  const proofSelect = new StringSelectMenuBuilder()
    .setCustomId('bctl:proof')
    .setPlaceholder('Proof Type')
    .addOptions(PROOF_TYPES.map((t) => ({
      label: t.label, value: t.value, default: (session.proofType || 'none') === t.value,
    })));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(proofSelect));

  if (session.proofType) {
    const bountySync = require('../community/bounty-sync');
    const targets = bountySync.poolProofTargets(entry);
    const targetSelect = new StringSelectMenuBuilder()
      .setCustomId('bctl:prooftarget')
      .setPlaceholder('Proof Target')
      .addOptions([
        ...targets.map((t) => ({ label: t.slice(0, 100), value: t.slice(0, 100), default: session.proofTarget === t })),
        { label: TEXT.addTargetOption, value: ADD_TARGET_VALUE },
      ]);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(targetSelect));
    container.addActionRowComponents(stepper(
      ['bctl:amountdown10', '-10'], ['bctl:amountdown', '-1'],
      ['bctl:amountup', '+1'], ['bctl:amountup10', '+10'],
      TEXT.amountLabel(session.proofAmount || 1),
    ));
  }

  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('bctl:confirm').setLabel(TEXT.postIt).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('bctl:cancel').setLabel(TEXT.cancel).setStyle(ButtonStyle.Secondary),
  ));
  return {
    // The legacy fields are cleared on purpose: these V2 payloads
    // land by interaction.update on the pickers above them, which
    // are classic messages carrying content. Discord rejects a
    // V2-flagged edit whose message still holds legacy content
    // (50035 MESSAGE_CANNOT_USE_LEGACY_FIELDS_WITH_COMPONENTS_V2)
    // unless the edit clears content and embeds itself; an omitted
    // content field leaves the picker's text standing and the pick
    // dies. Every V2 payload this module builds carries the clear.
    content: '',
    embeds: [],
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

// A one-line note in the house frame: the shape a finished or
// cancelled flow leaves behind on its ephemeral message.
function notePayload(text) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  return {
    // Legacy fields cleared: see buildConfirmPayload.
    content: '',
    embeds: [],
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

// ---- Live reads ---------------------------------------------------------------

// Claim counts for one bounty, from the claims record: pending is
// open, granted is proved, everything else (rejected, expired,
// superseded) is closed.
function claimCountsFor(state, bountyId) {
  const counts = { open: 0, proved: 0, closed: 0 };
  for (const c of Object.values((state && state.claims) || {})) {
    if (!c || c.bountyId !== bountyId) continue;
    if (c.status === 'pending') counts.open += 1;
    else if (c.status === 'granted') counts.proved += 1;
    else counts.closed += 1;
  }
  return counts;
}

// The live contracts as rows: active and not yet at their expiry
// (the engine's own read, bountyExpiresAt), with days left and
// claim state counted. Pure over the state record.
function liveRows(state, now = Date.now()) {
  const { _internals } = require('../community/bounty');
  const rows = [];
  for (const [id, b] of Object.entries((state && state.bounties) || {})) {
    if (!b || !b.active) continue;
    const expiresAt = _internals.bountyExpiresAt(b);
    if (expiresAt <= now) continue;
    rows.push({
      id,
      bounty: b,
      lane: b.lane === 'Skilling' ? 'Skilling' : 'PvM',
      daysLeft: Math.max(0, Math.ceil((expiresAt - now) / DAY_MS)),
      winners: (b.winnerIds || []).length,
      claims: claimCountsFor(state, id),
    });
  }
  return rows;
}

// The close confirm card: the contract named, with its days left
// and open claims, and what closing does.
function buildCloseConfirmPayload(row) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent([`## ${TEXT.closeHead}`, TEXT.closeBody(row)].join('\n\n')));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('bctl:closeconfirm').setLabel(TEXT.closeIt).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('bctl:closecancel').setLabel(TEXT.keepIt).setStyle(ButtonStyle.Secondary),
  ));
  return {
    // Legacy fields cleared: see buildConfirmPayload. The close
    // picker above this card is a classic message with content,
    // so this update hits the same Discord rule.
    content: '',
    embeds: [],
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

// The Add a Target form: the one typed field in the whole surface
// (the owner's ruling, Dec 28, 2026: a target's name is words that
// cannot be picked, which is the standing ground for a field).
function buildAddTargetModal() {
  const input = new TextInputBuilder()
    .setCustomId('target')
    .setLabel(TEXT.addTargetField)
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100)
    .setPlaceholder('The drop, boss or log name the proof must show');
  return new ModalBuilder()
    .setCustomId('bctl:addtarget')
    .setTitle(TEXT.addTargetModalTitle)
    .addLabelComponents(labelForTextInput(input));
}

// ---- Flow helpers -------------------------------------------------------------

function poolContracts() {
  const bountySync = require('../community/bounty-sync');
  const pool = bountySync.readCurrentPool();
  return pool.contracts || [];
}

function poolEntry(name) {
  return poolContracts().find((c) => c.name === name) || null;
}

async function replyFlowEnded(interaction) {
  sessions.delete(interaction.user.id);
  await interaction.reply({ content: TEXT.flowEnded, ephemeral: true }).catch(() => {});
}

// The picker message for the session's current step (post lane
// page or repost page), rebuilt at every page turn.
function pickerMessage(session) {
  if (session.mode === 'repost') {
    const bounty = require('../community/bounty');
    const state = bounty._internals.loadState();
    return pickerPayload({
      content: TEXT.pickPosted,
      selectId: 'bctl:repostpick',
      placeholder: 'Pick a contract',
      options: repostPickerOptions(state.poolPosted),
      page: session.page,
    });
  }
  return pickerPayload({
    content: TEXT.pickContract(session.lane),
    selectId: 'bctl:postpick',
    placeholder: 'Pick a contract',
    options: postPickerOptions(session.lane, poolContracts()),
    page: session.page,
  });
}

// ---- Buttons ------------------------------------------------------------------
// The bounty engine and sync are required lazily inside the
// handlers: commands.js aggregates this module, so a top-level
// require could close a cycle.
async function handleBountyControlsButton(interaction) {
  const parts = interaction.customId.split(':');
  const action = parts[1];
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.user.id;

  if (action === 'post') {
    newSession(userId, 'post');
    await interaction.reply({
      content: TEXT.pickLane,
      components: [new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('bctl:postlane')
          .setPlaceholder('Pick a lane')
          .addOptions([
            { label: TEXT.lanePvM, value: 'PvM' },
            { label: TEXT.laneSkilling, value: 'Skilling' },
          ]),
      )],
      ephemeral: true,
    });
    return;
  }

  if (action === 'repost') {
    const bounty = require('../community/bounty');
    const state = bounty._internals.loadState();
    if (!repostPickerOptions(state.poolPosted).length) {
      await interaction.reply({ content: TEXT.nonePosted, ephemeral: true });
      return;
    }
    const s = newSession(userId, 'repost');
    await interaction.reply({ ...pickerMessage(s), ephemeral: true });
    return;
  }

  if (action === 'close') {
    const bounty = require('../community/bounty');
    const rows = liveRows(bounty._internals.loadState());
    if (!rows.length) {
      await interaction.reply({ content: TEXT.noneLive, ephemeral: true });
      return;
    }
    newSession(userId, 'close');
    await interaction.reply({
      content: TEXT.pickClose,
      components: [new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('bctl:closepick')
          .setPlaceholder('Pick a contract')
          .addOptions(rows.map((r) => ({
            label: `${r.bounty.target} (${r.lane})`.slice(0, 100),
            description: `${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'} left · ${r.claims.open} open claim${r.claims.open === 1 ? '' : 's'}`.slice(0, 100),
            value: r.id,
          }))),
      )],
      ephemeral: true,
    });
    return;
  }

  if (action === 'reload') {
    await interaction.deferReply({ ephemeral: true });
    const { syncBountyPool } = require('../community/bounty-sync');
    const res = await syncBountyPool(interaction.client);
    await interaction.editReply(res && res.ok ? TEXT.reloadDone(res.count) : TEXT.reloadFailed(res && res.error));
    return;
  }

  if (action === 'live') {
    const bounty = require('../community/bounty');
    const rows = liveRows(bounty._internals.loadState());
    if (!rows.length) {
      await interaction.reply({ content: TEXT.noneLive, ephemeral: true });
      return;
    }
    await interaction.reply({
      content: [TEXT.liveHead, ...rows.map((r) => TEXT.liveLine(r))].join('\n'),
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    return;
  }

  // Everything below belongs to a running flow.
  const session = sessions.get(userId);
  if (!session) {
    await replyFlowEnded(interaction);
    return;
  }

  if (action === 'postpage') {
    session.page += parts[2] === 'next' ? 1 : -1;
    if (session.page < 0) session.page = 0;
    await interaction.update(pickerMessage(session));
    return;
  }

  if (action === 'cancel') {
    sessions.delete(userId);
    await interaction.update(notePayload(TEXT.cancelled));
    return;
  }

  if (action === 'closecancel') {
    sessions.delete(userId);
    await interaction.update(notePayload(TEXT.kept));
    return;
  }

  if (action === 'closeconfirm') {
    const bounty = require('../community/bounty');
    const id = session.closeId;
    sessions.delete(userId);
    // The name is read before the close: after it, the contract
    // is no longer live to be looked up.
    const before = bounty._internals.loadState();
    const rec = id && before.bounties ? before.bounties[id] : null;
    const name = rec ? rec.target : 'That contract';
    // The thin trigger: stamp the record's expiry to now, then
    // the sweep's own expiry leg does every part of the close.
    const closed = id ? await bounty.expireBountyNow(interaction.client, id) : false;
    await interaction.update(notePayload(closed ? TEXT.closed(name) : TEXT.closeGone));
    return;
  }

  // The confirm card's steppers and Post It read the picked entry.
  const entry = session.name ? poolEntry(session.name) : null;
  if (!entry) {
    await replyFlowEnded(interaction);
    return;
  }

  if (action === 'daysdown') session.days = clampDays(session.days - 1);
  else if (action === 'daysup') session.days = clampDays(session.days + 1);
  else if (action === 'daysdown7') session.days = clampDays(session.days - 7);
  else if (action === 'daysup7') session.days = clampDays(session.days + 7);
  else if (action === 'amountdown') session.proofAmount = clampAmount((session.proofAmount || 1) - 1);
  else if (action === 'amountup') session.proofAmount = clampAmount((session.proofAmount || 1) + 1);
  else if (action === 'amountdown10') session.proofAmount = clampAmount((session.proofAmount || 1) - 10);
  else if (action === 'amountup10') session.proofAmount = clampAmount((session.proofAmount || 1) + 10);
  else if (action === 'confirm') {
    const params = postParams(session);
    sessions.delete(userId);
    const bounty = require('../community/bounty');
    await bounty.postBountyContract(interaction, params);
    return;
  } else {
    return;
  }
  await interaction.update(buildConfirmPayload(session, entry));
}

// ---- Selects ------------------------------------------------------------------
async function handleBountyControlsSelect(interaction) {
  const action = interaction.customId.split(':')[1];
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.user.id;
  const session = sessions.get(userId);
  if (!session) {
    await replyFlowEnded(interaction);
    return;
  }
  const value = interaction.values && interaction.values[0];

  if (action === 'postlane') {
    session.lane = value === 'Skilling' ? 'Skilling' : 'PvM';
    session.page = 0;
    const contracts = poolContracts().filter((c) => laneOf(c) === session.lane);
    if (!contracts.length) {
      sessions.delete(userId);
      await interaction.update({ content: TEXT.laneEmpty(session.lane), components: [] });
      return;
    }
    await interaction.update(pickerMessage(session));
    return;
  }

  if (action === 'postpick' || action === 'repostpick') {
    let entry = null;
    if (action === 'postpick' && value === 'next') {
      // Next Up: the engine's own draw, made at pick time so the
      // confirm card shows the very contract Post It will post.
      const bounty = require('../community/bounty');
      const drawn = bounty.nextContract(session.lane, bounty._internals.loadState());
      if (!drawn) {
        sessions.delete(userId);
        await interaction.update({ content: TEXT.laneEmpty(session.lane), components: [] });
        return;
      }
      entry = drawn;
    } else {
      entry = poolEntry(value);
      if (!entry) {
        sessions.delete(userId);
        await interaction.update({ content: TEXT.droppedFromPool(value), components: [] });
        return;
      }
    }
    const fresh = confirmSessionFor(entry, session.mode);
    sessions.set(userId, fresh);
    await interaction.update(buildConfirmPayload(fresh, entry));
    return;
  }

  if (action === 'closepick') {
    const bounty = require('../community/bounty');
    const rows = liveRows(bounty._internals.loadState());
    const row = rows.find((r) => r.id === value);
    if (!row) {
      sessions.delete(userId);
      await interaction.update({ content: TEXT.closeGone, components: [] });
      return;
    }
    session.closeId = value;
    await interaction.update(buildCloseConfirmPayload(row));
    return;
  }

  // The confirm card's pickers read the picked entry.
  const entry = session.name ? poolEntry(session.name) : null;
  if (!entry) {
    await replyFlowEnded(interaction);
    return;
  }

  if (action === 'proof') {
    const next = withProofType(session, entry, value);
    Object.assign(session, next);
    await interaction.update(buildConfirmPayload(session, entry));
    return;
  }

  if (action === 'prooftarget') {
    if (value === ADD_TARGET_VALUE) {
      await interaction.showModal(buildAddTargetModal());
      return;
    }
    session.proofTarget = value;
    await interaction.update(buildConfirmPayload(session, entry));
    return;
  }
}

// ---- The Add a Target submit ----------------------------------------------------
// The surface's one typed field. The added target is written into
// the pool itself through bounty-sync's pool door (the store the
// sheet sync fills), the session picks it, and the confirm card
// comes back as a fresh answer carrying it.
async function handleBountyControlsModal(interaction) {
  if (interaction.customId !== 'bctl:addtarget') return;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.user.id;
  const session = sessions.get(userId);
  const entry = session && session.name ? poolEntry(session.name) : null;
  if (!session || !entry) {
    await replyFlowEnded(interaction);
    return;
  }
  const target = interaction.fields.getTextInputValue('target').trim();
  const bountySync = require('../community/bounty-sync');
  const res = bountySync.addPoolProofTarget(entry.name, target);
  if (!res.ok) {
    await interaction.reply({ content: TEXT.targetBad, ephemeral: true });
    return;
  }
  session.proofTarget = res.target;
  if (!session.proofAmount) session.proofAmount = 1;
  await interaction.reply({
    content: res.added ? TEXT.targetAdded(res.target) : TEXT.targetHeld(res.target),
    ...buildConfirmPayload(session, poolEntry(entry.name) || entry),
    ephemeral: true,
  });
}

// ---- Command ----------------------------------------------------------------
// No slash commands: the panel is the only door, like Staff Controls.
const commands = [];

module.exports = {
  commands,
  TEXT,
  loadState,
  saveState,
  panelPostUrl,
  buildEmbed,
  buildButtons,
  buildPayload,
  resolveThread,
  refresh,
  handleBountyControlsButton,
  handleBountyControlsSelect,
  handleBountyControlsModal,
  buildAddTargetModal,
  // Pure pieces, exported for the tests.
  postPickerOptions,
  repostPickerOptions,
  repostLabel,
  pickerPage,
  pickerPayload,
  confirmSessionFor,
  withProofType,
  clampDays,
  clampAmount,
  postParams,
  buildConfirmPayload,
  buildCloseConfirmPayload,
  liveRows,
  claimCountsFor,
  sessions,
};
