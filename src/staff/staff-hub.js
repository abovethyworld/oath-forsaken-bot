// Staff Hub card (Dec 19, 2026: "Build it", on the one-card
// merge idea). ONE staff card in Bot-Commands-Staff carrying the six
// Needs Attention queues as a summary only: how many are waiting in
// each queue and which one has waited longest. The detail lives in
// the queue threads, never on this card (Dec 20, 2026: "This
// should be just needs attention.").
//
// The v4 treatment (from the Dec 19, 2026 mock the owner approved):
// a verdict line at the top ("3 things need a person today"), a
// START HERE banner naming the single longest wait, wait chips
// coloured by urgency (blue today, amber days, red two weeks or
// more) with a plain legend, counts neutral, empty queues shrunk to
// one calm line, oldest first in every queue, mascot off, names
// shown once, no raw IDs.
//
// A WINDOW ONLY, like Needs Attention: this module reads the stores
// and row builders the owning modules already keep and writes none
// of them. Its only write is its own panel record (panel-store key
// 'staff-hub'). It sends no pings: every payload carries
// allowedMentions { parse: [] }. The hub is a DASHBOARD ONLY
// (Dec 19, 2026: "Maybe it's a dashboard and then you go
// into the different threads to control them"): the card shows,
// it does not control. Under it sit only the jump links into the
// queue threads, where the working controls already live, plus
// Refresh. Marking, clearing and closing happen inside the
// Reminders and WOM Sync threads, as they did before the hub.
//
// The new card style (Dec 24, 2026: "Try the menu on the hub
// first", then "Don't hold me back, we should be improving"): the
// post stands as a Components V2 message. The same card picture
// sits in a red container; under it, the four everyday queue links
// (Applications, CC Checklist, Reminders, Gone Quiet) stay out
// front and the two less-used ones (WOM Sync, Modmail) sit behind
// one More queues button that opens the rest of the list to the
// tapper alone. Refresh is unchanged. A pre-style post cannot take
// the new style by edit (Discord sets the style at creation), so
// the first refresh after the conversion deletes the old post and
// the panel record lands on the new one, pinned as before. When
// the card service is down, the fallback is the same words as
// container text, never an old-style embed: a styled post cannot
// be edited back to an embed either.
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const path = require('path');
const config = require('../config');
const store = require('../store');
const { postOrEdit } = require('../panel-store');
const { isStaff, DAY_MS } = require('../utils');
const { fetchCard } = require('../cards/showoff');
const na = require('./needs-attention');

const TAG = '[staff-hub]';
const PANEL_KEY = 'staff-hub';
const PANEL_FILE = path.join(__dirname, '..', '..', 'data', 'panel-messages.json');
const REFRESH_MS = 30 * 60 * 1000;
const ZAMORAK_RED = 0xA31621;

const TEXT = {
  title: 'Staff Hub',
  footer: 'Refreshes every 30 minutes, or tap Refresh.',
  refresh: 'Refresh',
  more: 'More queues',
  moreIntro: 'The rest of the queues.',
  moreFailed: 'Could not open the list right now. Try again in a bit.',
  staffOnly: 'That button is for staff only.',
  refreshed: 'Staff Hub is up to date.',
  refreshFailed: 'Could not refresh the card right now. Try again in a bit.',
  allClear: 'All clear. Nothing needs a person today.',
  countsMissing: 'Some counts are unavailable right now.',
  verdict: (n) => (n === 1 ? '1 thing needs a person today.' : `${n} things need a person today.`),
};

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// Urgency tone for a wait: blue under a day, amber under two weeks,
// red at two weeks or more (the v4 legend).
function toneForAge(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs < 0) return 'none';
  if (ageMs < DAY_MS) return 'today';
  if (ageMs < 14 * DAY_MS) return 'days';
  return 'overdue';
}

// ---- Model ---------------------------------------------------------------
// Everything the card shows, computed once per refresh from the
// Needs Attention queue rows. Pure, so tests can drive it with
// fixtures. Summary only: one entry per queue with its count and
// oldest wait; the per-person detail stays in the queue threads.
function buildModel({ queueRows, now }) {
  const candidates = []; // { age, text, chip } for the START HERE banner
  let total = 0;
  let anyWaiting = false;

  const queueEntries = [];
  for (const row of queueRows || []) {
    if (!row.available) {
      queueEntries.push({ name: row.name, countText: 'count unavailable' });
      continue;
    }
    total += row.count || 0;
    if (!row.count) {
      queueEntries.push({ name: row.name, countText: 'nothing waiting', calm: true });
      continue;
    }
    anyWaiting = true;
    queueEntries.push({
      name: row.name,
      countText: row.count === 1 ? '1 waiting' : `${row.count} waiting`,
      facts: row.oldestLabel ? `Oldest: ${row.oldestLabel}` : null,
      chip: row.waited ? { text: `waiting ${row.waited}`, tone: toneForAge(now - row.oldestAt) } : null,
    });
    if (Number.isFinite(row.oldestAt) && row.waited) {
      const label = row.oldestLabel;
      let text;
      if (label && row.key === 'applications') text = `${label} has an application waiting. Longest wait on the card.`;
      else if (label && row.key === 'checklist') text = `${label} is waiting on the CC Rank Checklist. Longest wait on the card.`;
      else if (label && row.key === 'gonequiet') text = `${label} has gone quiet. Longest wait on the card.`;
      else if (row.key === 'modmail') text = label
        ? `${label} has waited in Modmail. Longest wait on the card.`
        : `A Modmail conversation has waited ${row.waited}. Longest wait on the card.`;
      else if (label) text = `${label}. Longest wait on the card.`;
      else text = `${row.name} has waited ${row.waited}. Longest wait on the card.`;
      candidates.push({ age: now - row.oldestAt, text, chip: row.waited });
    }
  }

  candidates.sort((a, b) => b.age - a.age);
  const startHere = anyWaiting && candidates.length
    ? { text: candidates[0].text, chip: candidates[0].chip }
    : null;
  return {
    // A queue that could not be read is not an empty one: never "all
    // clear" over a missing count (Dec 21, 2026).
    verdict: total > 0
      ? TEXT.verdict(total)
      : (queueRows || []).some((row) => !row.available) ? TEXT.countsMissing : TEXT.allClear,
    startHere,
    sections: [
      { title: 'Needs Attention', groups: [{ label: null, entries: queueEntries }] },
    ],
    queueRows: queueRows || [],
  };
}

// ---- Buttons ---------------------------------------------------------------
// Under the card: the queue jump links and Refresh, split by the
// overflow menu (Dec 24, 2026). The everyday queues stay out
// front; the less-used ones sit behind the More queues button,
// which opens the rest of the list to the tapper alone. Every
// link lands where its button lands today. Nothing else
// (dashboard only, see the header).
const FRONT_KEYS = ['applications', 'checklist', 'reminders', 'gonequiet'];
const MENU_KEYS = ['wom', 'modmail'];

function linkButtonFor(row, guildId) {
  return new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel(row.button)
    .setURL(row.url || `https://discord.com/channels/${guildId}`);
}

// The two rows that stand on the post: the front links, then the
// menu button beside Refresh.
function buttonRowsFor(model, guildId) {
  const rows = model.queueRows || [];
  const front = rows.filter((row) => FRONT_KEYS.includes(row.key));
  const frontRow = new ActionRowBuilder()
    .addComponents(...front.map((row) => linkButtonFor(row, guildId)));
  const moreBtn = new ButtonBuilder()
    .setCustomId('hub:more').setLabel(TEXT.more).setStyle(ButtonStyle.Secondary);
  const refreshBtn = new ButtonBuilder()
    .setCustomId('hub:refresh').setLabel(TEXT.refresh).setStyle(ButtonStyle.Primary);
  const controlRow = new ActionRowBuilder().addComponents(moreBtn, refreshBtn);
  return [frontRow, controlRow];
}

// The list the More queues button opens: the remaining queue
// links, one row, same destinations.
function menuComponentsFor(model, guildId) {
  const rows = (model.queueRows || []).filter((row) => MENU_KEYS.includes(row.key));
  return [new ActionRowBuilder().addComponents(...rows.map((row) => linkButtonFor(row, guildId)))];
}

// The container both payloads share: the red frame, the lead
// parts (the card picture, or the fallback words), a rule, then
// the button rows.
function containerFor(model, guildId, lead) {
  const container = new ContainerBuilder().setAccentColor(ZAMORAK_RED);
  for (const part of lead) {
    if (part instanceof MediaGalleryBuilder) container.addMediaGalleryComponents(part);
    else if (part instanceof TextDisplayBuilder) container.addTextDisplayComponents(part);
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(...buttonRowsFor(model, guildId));
  return container;
}

// ---- Payloads --------------------------------------------------------------

function cardPayload(model, now) {
  const stamp = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(now));
  return {
    title: TEXT.title,
    verdict: model.verdict,
    startHere: model.startHere,
    sections: model.sections,
    footer: TEXT.footer,
    refreshedText: `Last refreshed ${stamp} ET`,
  };
}

async function renderCard(model, { now, guildId, fetchCard: get }) {
  const fn = typeof get === 'function' ? get : fetchCard;
  const png = await fn('/staff-hub', cardPayload(model, now));
  if (!png || !png.length) throw new Error('card service returned no image');
  const gallery = new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL('attachment://staff-hub.png').setDescription(TEXT.title),
  );
  return {
    flags: MessageFlags.IsComponentsV2,
    files: [new AttachmentBuilder(png, { name: 'staff-hub.png' })],
    components: [containerFor(model, guildId, [gallery])],
    allowedMentions: { parse: [] },
  };
}

// Fallback when the card service is down: the same words as
// container text (the verdict, the banner and the queue lines), so
// the surface never breaks and never leaves the new style.
function renderFallback(model, { now, guildId }) {
  const head = [`## ${TEXT.title}`, model.verdict];
  if (model.startHere) head.push(`**Start here:** ${model.startHere.text} (${model.startHere.chip})`);
  const lines = [...head, ''];
  for (const row of model.queueRows || []) {
    const { name, status } = na.plainLineFor(row);
    lines.push(`**${name}:** ${status}`);
  }
  lines.push('', `Last refreshed <t:${Math.floor(now / 1000)}:R>`, TEXT.footer);
  const text = new TextDisplayBuilder().setContent(lines.join('\n'));
  return {
    flags: MessageFlags.IsComponentsV2,
    files: [],
    components: [containerFor(model, guildId, [text])],
    allowedMentions: { parse: [] },
  };
}

// ---- Refresh ---------------------------------------------------------------

function nameLookup(client, guild) {
  return (id) => {
    const m = guild && guild.members && guild.members.cache && guild.members.cache.get(id);
    if (m) return m.displayName || (m.user && m.user.username) || null;
    const u = client && client.users && client.users.cache && client.users.cache.get(id);
    return u ? u.globalName || u.username || null : null;
  };
}

function recordedMessageId(channelId) {
  const all = store.loadJsonSafe(PANEL_FILE, () => ({}), (v) => isObj(v));
  const rec = all && all[PANEL_KEY];
  return rec && rec.channelId === channelId ? rec.messageId || null : null;
}

// Change-driven refresh (Dec 24, 2026): the stores whose writes
// can move a hub number or label. A write to any of them, through
// the store's one write door, pokes the debounced refresh below -
// the same pattern the Reminders panel's membership listener uses,
// widened to every feeding store through store's store-change
// door. Gone Quiet stages and quiet marks also move with time;
// no write fires then, so the 30-minute job stays as the backstop,
// the same shape as the panel's hourly sweep.
const HUB_FEED_STORES = new Set([
  'applications', 'application-stats', 'membership',
  'cc-checklist', 'wom-sync-alerts', 'modmail', 'conversations',
  'reminder-panel', 'join-dates', 'rsn-links', 'activity',
]);

// The last queue rows this process rendered. A change-driven
// refresh (the poke below, which passes guarded) whose computed
// rows match them makes no Discord edit: a burst of writes that
// moves nothing (a link merge, an activity tick) never churns the
// post. Every other refresh - the Refresh button, the 30-minute
// job, the boot step - renders as it always did, so the card's
// refreshed stamp keeps its cadence.
let lastRenderedSig = null;

// The one read behind both the post and the More queues list:
// every queue's count, oldest wait and jump link, computed the
// Needs Attention way from the live stores.
async function computeQueueRows(client, { files = na.FILES, now = Date.now(), loadRows = null } = {}) {
  const guild = client && client.guilds && client.guilds.cache.get(config.guildId);
  if (!guild) return null;
  const stores = na.readStores(files);
  stores.reminderRows = await na.loadReminderRows(client, loadRows);
  return na.computeCounts(stores, { guildId: guild.id, now, nameFor: nameLookup(client, guild) });
}

async function doRefresh(client, { files = na.FILES, now = Date.now(), loadRows = null, fetchCard: get = null, guarded = false } = {}) {
  try {
    const guild = client && client.guilds && client.guilds.cache.get(config.guildId);
    if (!guild) return false;
    const channelId = na.homeChannelId();
    if (!channelId) {
      console.error(`${TAG} no panel home (config.staffControls.parentChannelId missing, or it is Staff-Chat)`);
      return false;
    }
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || typeof channel.send !== 'function' || channel.id !== channelId) return false;
    const queueRows = await computeQueueRows(client, { files, now, loadRows });
    if (!queueRows) return false;
    const sig = JSON.stringify(queueRows);
    if (guarded && lastRenderedSig !== null && sig === lastRenderedSig) return true;
    const model = buildModel({ queueRows, now });

    let payload;
    try {
      payload = await renderCard(model, { now, guildId: guild.id, fetchCard: get });
    } catch (err) {
      console.error(`${TAG} card render failed, text shown instead:`, err.message);
      payload = renderFallback(model, { now, guildId: guild.id });
    }
    const before = recordedMessageId(channel.id);
    // Conversion (Dec 24, 2026): a post from before the new card
    // style cannot take the style by edit, so the first refresh
    // that finds one deletes it and postOrEdit lands the record on
    // the new post below (pinned by the step after, as any new
    // post is). A message whose flags cannot be read is left to
    // the plain edit path.
    if (before) {
      const existing = await channel.messages.fetch(before).catch(() => null);
      if (existing && existing.flags && typeof existing.flags.has === 'function'
        && !existing.flags.has(MessageFlags.IsComponentsV2)) {
        await existing.delete().catch((err) => console.error(`${TAG} old post delete failed:`, err.message));
      }
    }
    const msg = await postOrEdit(channel, PANEL_KEY, payload);
    if (!msg) return false;
    lastRenderedSig = sig;
    if (msg.id !== before && typeof msg.pin === 'function') {
      await msg.pin().catch((err) => console.error(`${TAG} pin failed:`, err.message));
    }
    return true;
  } catch (err) {
    console.error(`${TAG} refresh failed:`, err.message);
    return false;
  }
}

let chain = Promise.resolve();
function refresh(client, opts) {
  const run = chain.then(() => doRefresh(client, opts));
  chain = run.catch(() => false);
  return run.catch(() => false);
}

// The armed refresh, mirroring the Reminders panel's
// armPanelRefresh: index.js arms it once at startup with the
// live client; every write to a feeding store then pokes a
// 1.5s-debounced refresh, so a burst of writes lands as one
// re-render and a handled name leaves the hub's counts in the
// same short order the panel proved.
const REFRESH_DEBOUNCE_MS = 1500;
let armedClient = null;
let refreshTimer = null;
function pokeHubRefresh() {
  if (!armedClient) return;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refresh(armedClient, { guarded: true }).catch(() => {});
  }, REFRESH_DEBOUNCE_MS);
  if (typeof refreshTimer.unref === 'function') refreshTimer.unref();
}
function armHubRefresh(client) {
  if (!client || armedClient === client) return;
  armedClient = client;
  store.addStoreChangeListener((name) => {
    if (HUB_FEED_STORES.has(name)) pokeHubRefresh();
  });
}

// The More queues button: the rest of the list, shown to the
// tapper alone, each queue with its waiting line beside its jump
// link so a staffer can see whether the jump is worth it before
// tapping through.
async function handleStaffHubOverflow(interaction, deps = {}) {
  const guild = interaction.client && interaction.client.guilds
    && interaction.client.guilds.cache.get(config.guildId);
  const queueRows = guild ? await computeQueueRows(interaction.client, deps).catch(() => null) : null;
  if (!queueRows) {
    await interaction.reply({ content: TEXT.moreFailed, ephemeral: true });
    return;
  }
  const model = buildModel({ queueRows, now: Date.now() });
  const lines = [TEXT.moreIntro, ''];
  for (const row of queueRows.filter((r) => MENU_KEYS.includes(r.key))) {
    const { name, status } = na.plainLineFor(row);
    lines.push(`**${name}:** ${status}`);
  }
  await interaction.reply({
    content: lines.join('\n'),
    components: menuComponentsFor(model, guild.id),
    ephemeral: true,
    allowedMentions: { parse: [] },
  });
}

async function handleStaffHubButton(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  if (interaction.customId === 'hub:more') return handleStaffHubOverflow(interaction);
  await interaction.deferReply({ ephemeral: true });
  const ok = await refresh(interaction.client);
  await interaction.editReply(ok ? TEXT.refreshed : TEXT.refreshFailed);
}

module.exports = {
  PANEL_KEY,
  REFRESH_MS,
  TEXT,
  FRONT_KEYS,
  MENU_KEYS,
  toneForAge,
  buildModel,
  buttonRowsFor,
  menuComponentsFor,
  containerFor,
  cardPayload,
  renderCard,
  renderFallback,
  refresh,
  handleStaffHubButton,
  handleStaffHubOverflow,
  armHubRefresh,
  pokeHubRefresh,
  HUB_FEED_STORES,
};
