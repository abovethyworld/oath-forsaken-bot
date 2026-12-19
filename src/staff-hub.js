// Staff Hub card (the owner, Dec 19, 2026: "Build it", on the one-card
// merge idea). ONE staff card in Bot-Commands-Staff carrying the six
// Needs Attention queues, the Reminders detail (not applied, guests
// to check in with, gone quiet) and the WOM Sync cases, so staff stop
// hunting three panels. The three existing panels stay exactly as
// they are; this card posts alongside them and the owner rules the
// switch after seeing it live.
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
// allowedMentions { parse: [] }. Under the card sit pickers, not a
// wall of buttons (the owner, Dec 19, 2026: "The buttons are the issue"):
// a "Go to" picker for the queues, a "Mark contacted" picker naming
// the people, a WOM Sync picker for the cases, and Refresh as the
// one standing button. The pickers hand off to the panels' own
// handlers, so marking and settling act exactly as on the home
// panels.
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const path = require('path');
const config = require('./config');
const store = require('./store');
const { postOrEdit } = require('./panel-store');
const { isStaff } = require('./utils');
const { fetchCard } = require('./showoff');
const na = require('./needs-attention');
const reminderPanel = require('./reminder-panel');
const womSync = require('./wom-sync-alerts');

const TAG = '[staff-hub]';
const PANEL_KEY = 'staff-hub';
const PANEL_FILE = path.join(__dirname, '..', 'data', 'panel-messages.json');
const REMINDER_STATE_FILE = path.join(__dirname, '..', 'data', 'reminder-panel.json');
const REFRESH_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const ZAMORAK_RED = 0xA31621;

const TEXT = {
  title: 'Staff Hub',
  footer: 'Refreshes every 30 minutes, or tap Refresh.',
  refresh: 'Refresh',
  gotoPlaceholder: 'Go to a queue…',
  contactPlaceholder: 'Mark contacted…',
  womPlaceholder: 'WOM Sync cases…',
  clearAllOption: 'Clear all cases',
  staffOnly: 'That button is for staff only.',
  refreshed: 'Staff Hub is up to date.',
  refreshFailed: 'Could not refresh the card right now. Try again in a bit.',
  allClear: 'All clear. Nothing needs a person today.',
  verdict: (n) => (n === 1 ? '1 thing needs a person today.' : `${n} things need a person today.`),
  womAllClear: 'Nothing open. Discord and the Wise Old Man group match.',
  remindersCalm: 'Nothing waiting on reminders.',
  remindersDown: 'Reminders could not be counted just now.',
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

// The Reminders panel counts a guest or applicant's wait in whole
// days ("day 14"): day 1 is today, days 2-13 are getting old, day 14
// is two weeks.
function toneForStage(stage) {
  const s = Math.max(1, Math.floor(Number(stage) || 1));
  if (s <= 1) return 'today';
  if (s < 14) return 'days';
  return 'overdue';
}

function isoDay(ms) {
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

function longDay(ms) {
  const day = isoDay(ms);
  return day ? reminderPanel.fmtDayLong(day) : null;
}

// "Name [RSN]" from a reminder row, shown once. (The panel's whoOf
// builds its embed form with a raw mention; the card standard is
// names once and no raw ids, so the card formats its own.)
function who(row) {
  // Live rows sometimes arrive with the name ALREADY carrying the
  // bracketed RSN ("Gamma [Bud Curzon]"); strip that off first so the
  // RSN is never shown twice (seen live on the hub card Dec 19, 2026).
  let name = String(row.name || '').trim();
  const rsn = String(row.rsn || '').trim();
  if (rsn) {
    const suffix = ` [${rsn}]`;
    while (name.endsWith(suffix)) name = name.slice(0, name.length - suffix.length).trim();
  }
  if (!name) name = rsn || 'Someone';
  return rsn && rsn.toLowerCase() !== name.toLowerCase() ? `${name} [${rsn}]` : name;
}

function readContacted(files = {}) {
  const file = files.reminderState || REMINDER_STATE_FILE;
  const state = store.loadJsonSafe(file, () => ({}), (v) => isObj(v));
  return isObj(state && state.contacted) ? state.contacted : {};
}

function contactedNote(contacted, kind, userId) {
  const rec = contacted[`${kind}:${userId}`];
  if (!rec || !Number.isFinite(rec.at)) return null;
  const day = longDay(rec.at);
  return day ? `contacted ${day}` : null;
}

// The WOM panel's case line ("Wolf (Rolitin). Remove from the group
// by hand.") split into the person's name (brackets, per the staff
// readability standard) and the action that settles it.
function caseParts(line) {
  const text = String(line || '');
  const cut = text.indexOf('. ');
  const head = cut > 0 ? text.slice(0, cut) : text;
  const rest = cut > 0 ? text.slice(cut + 2) : null;
  return { name: head.replace(/\(/g, '[').replace(/\)/g, ']'), action: rest };
}

// ---- Model ---------------------------------------------------------------
// Everything the card shows, computed once per refresh from the
// owning modules' own data. Pure apart from the store reads the
// caller injects, so tests can drive it with fixtures.
function buildModel({ queueRows, reminderRows, contacted, womState, now }) {
  const candidates = []; // { age, label } for the START HERE banner
  let total = 0;
  let anyWaiting = false;
  let remDetail = 0; // detail counts, used only if a queue read failed
  let quietDetail = 0;
  let womDetail = 0;

  // Section 1: the six queues, Needs Attention's own rows.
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
    // Banner candidates from the queues that have no detail section
    // of their own on this card (the Reminders, Gone Quiet and WOM
    // queues are covered by their detail candidates below).
    if (Number.isFinite(row.oldestAt) && row.waited
      && row.key !== 'reminders' && row.key !== 'gonequiet' && row.key !== 'wom') {
      const label = row.oldestLabel;
      let text;
      if (row.key === 'applications') text = `${label} has an application waiting. Longest wait on the card.`;
      else if (row.key === 'checklist') text = `${label} is waiting on the CC Rank Checklist. Longest wait on the card.`;
      else if (row.key === 'modmail') text = label
        ? `${label} has waited in Modmail. Longest wait on the card.`
        : `A Modmail conversation has waited ${row.waited}. Longest wait on the card.`;
      else text = `${label || row.name} has waited ${row.waited}. Longest wait on the card.`;
      candidates.push({ age: now - row.oldestAt, text, chip: row.waited });
    }
  }

  // Section 2: the Reminders detail, the panel's own rows.
  let remindersSection;
  if (!reminderRows) {
    remindersSection = { title: 'Reminders', calm: TEXT.remindersDown };
  } else {
    const naEntries = (reminderRows.notApplied || []).map((r) => {
      const bits = [];
      const joined = longDay(r.since);
      if (joined) bits.push(`Joined ${joined}`);
      const note = contactedNote(contacted, 'na', r.userId);
      if (note) bits.push(note);
      candidates.push({
        age: Number.isFinite(r.since) ? now - r.since : (Math.max(1, r.stage || 1) - 1) * DAY_MS,
        text: `${who(r)} still has not applied. Longest wait on the card.`,
        chip: Number.isFinite(r.since) ? na.fmtWaited(now - r.since) : `day ${Math.max(1, r.stage || 1)}`,
      });
      return {
        name: who(r),
        facts: bits.length ? bits.join(', ') : null,
        chip: { text: `day ${Math.max(1, r.stage || 1)}`, tone: toneForStage(r.stage) },
      };
    });
    const guestEntries = (reminderRows.guests || []).map((r) => {
      const bits = [];
      const since = longDay(r.since);
      if (since) bits.push(`Guest since ${since}`);
      const note = contactedNote(contacted, 'guest', r.userId);
      if (note) bits.push(note);
      candidates.push({
        age: Number.isFinite(r.since) ? now - r.since : (Math.max(1, r.stage || 1) - 1) * DAY_MS,
        text: `${who(r)} is on guest day ${Math.max(1, r.stage || 1)}. Longest wait on the card.`,
        chip: Number.isFinite(r.since) ? na.fmtWaited(now - r.since) : `day ${Math.max(1, r.stage || 1)}`,
      });
      return {
        name: who(r),
        facts: bits.length ? bits.join(', ') : null,
        chip: { text: `day ${Math.max(1, r.stage || 1)}`, tone: toneForStage(r.stage) },
      };
    });
    const quietEntries = (reminderRows.goneQuiet || [])
      .filter((r) => r && r.mark > 0)
      .slice()
      .sort((a, b) => (b.days || 0) - (a.days || 0))
      .map((r) => {
        const bits = [];
        if (r.standing) bits.push(r.standing);
        bits.push(r.lastActive ? `last active ${reminderPanel.fmtDayLong(r.lastActive)}` : 'never active');
        candidates.push({
          age: (r.days || 0) * DAY_MS,
          text: `${who(r)} has gone quiet. Longest wait on the card.`,
          chip: r.days === 1 ? '1 day' : `${r.days} days`,
        });
        return {
          name: who(r),
          facts: bits.join(', '),
          chip: { text: `${r.days} days quiet`, tone: toneForAge((r.days || 0) * DAY_MS) },
        };
      });
    remDetail = naEntries.length + guestEntries.length;
    quietDetail = quietEntries.length;
    if (remDetail || quietDetail) anyWaiting = true;
    const groups = [];
    if (naEntries.length) groups.push({ label: 'Not applied yet', entries: naEntries });
    if (guestEntries.length) groups.push({ label: 'Guests to check in with', entries: guestEntries });
    if (quietEntries.length) groups.push({ label: 'Gone quiet', entries: quietEntries });
    remindersSection = groups.length
      ? { title: 'Reminders', groups }
      : { title: 'Reminders', calm: TEXT.remindersCalm };
  }

  // Section 3: the WOM Sync cases, the panel's own state and order.
  const cases = womSync.orderCases((womState && womState.cases) || []);
  womDetail = cases.length;
  if (womDetail) anyWaiting = true;
  const sent = isObj(womState && womState.sent) ? womState.sent : {};
  let womSection;
  if (!cases.length) {
    womSection = { title: 'WOM Sync', calm: TEXT.womAllClear };
  } else {
    const headingOf = new Map(womSync.HEADINGS || []);
    const byKind = new Map();
    for (const c of cases) {
      const parts = caseParts(c.line);
      const at = Number(sent[c.key]);
      const age = Number.isFinite(at) ? now - at : null;
      const entry = {
        name: parts.name,
        facts: parts.action,
        chip: age !== null && age >= 0
          ? { text: `waiting ${na.fmtWaited(age)}`, tone: toneForAge(age) }
          : null,
      };
      if (age !== null && age >= 0) {
        candidates.push({
          age,
          text: `${parts.name} is waiting in WOM Sync. Longest wait on the card.`,
          chip: na.fmtWaited(age),
        });
      }
      const label = headingOf.get(c.kind) || 'Cases';
      if (!byKind.has(label)) byKind.set(label, []);
      byKind.get(label).push(entry);
    }
    womSection = {
      title: 'WOM Sync',
      groups: [...byKind.entries()].map(([label, entries]) => ({ label, entries })),
    };
  }

  // If a queue's own count failed, its detail section (loaded from
  // the same source by a different path) still knows the number:
  // count from the detail so the verdict never under-reports.
  const byKey = {};
  for (const row of queueRows || []) byKey[row.key] = row;
  if (byKey.reminders && !byKey.reminders.available) total += remDetail;
  if (byKey.gonequiet && !byKey.gonequiet.available) total += quietDetail;
  if (byKey.wom && !byKey.wom.available) total += womDetail;

  candidates.sort((a, b) => b.age - a.age);
  const startHere = anyWaiting && candidates.length
    ? { text: candidates[0].text, chip: candidates[0].chip }
    : null;
  return {
    verdict: total === 0 && !candidates.length ? TEXT.allClear : TEXT.verdict(Math.max(total, 0)),
    startHere,
    sections: [
      { title: 'Needs Attention', groups: [{ label: null, entries: queueEntries }] },
      remindersSection,
      womSection,
    ],
    cases,
    queueRows: queueRows || [],
  };
}

// ---- Buttons ---------------------------------------------------------------
// The jump links and Refresh ride on top; the panels' own action
// buttons follow (Mark contacted, capped at one row of five so the
// card keeps its four-row budget; the rest stay on the Reminders
// panel one tap away. WOM case buttons: one per case for the first
// four, plus Clear All).
// ---- Pickers (the owner, Dec 19, 2026: the button wall goes) -------------------
//
// One "Go to" picker for the six queues, one "Mark contacted" picker
// naming the people, one WOM Sync picker for the cases, and Refresh
// as the only standing button. A picker row holds one menu; the
// menus carry keys, never raw ids a person would read.

function gotoOptions(rows) {
  return (rows || []).map((row) => ({
    label: row.name,
    value: row.key,
    description: !row.available
      ? 'count unavailable'
      : (row.count ? `${row.count} waiting` : 'nothing waiting'),
  }));
}

function contactOptions(people) {
  return (people || []).slice(0, 25).map((p) => ({
    label: p.name,
    value: `${p.kind}:${p.userId}`,
    description: p.kind === 'na' ? 'Not applied yet' : `Guest day ${p.stage}`,
  }));
}

function womOptions(cases) {
  const opts = (cases || []).slice(0, 24).map((c, i) => {
    const parts = caseParts(c.line || c.text || '');
    const desc = parts.action ? `${parts.name}: ${parts.action}` : parts.name;
    return {
      label: `Case ${i + 1} done`,
      value: `done:${womSync.caseId(c.key)}`,
      description: desc.slice(0, 100),
    };
  });
  if (opts.length) opts.push({ label: TEXT.clearAllOption, value: 'clearall' });
  return opts;
}

function componentsFor(model, guildId) {
  const components = [];
  const goto = gotoOptions(model.queueRows);
  if (goto.length) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('staffhub:goto')
        .setPlaceholder(TEXT.gotoPlaceholder)
        .addOptions(goto)));
  }
  const contact = contactOptions(model.contactPeople);
  if (contact.length) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('staffhub:contact')
        .setPlaceholder(TEXT.contactPlaceholder)
        .addOptions(contact)));
  }
  const wom = womOptions(model.cases);
  if (wom.length) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('staffhub:wom')
        .setPlaceholder(TEXT.womPlaceholder)
        .addOptions(wom)));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('hub:refresh').setLabel(TEXT.refresh).setStyle(ButtonStyle.Primary)));
  return components;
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
  return {
    embeds: [],
    files: [new AttachmentBuilder(png, { name: 'staff-hub.png' })],
    components: componentsFor(model, guildId),
    allowedMentions: { parse: [] },
  };
}

// Fallback when the card service is down: a plain embed carrying the
// verdict, the banner and the queue lines, so the surface never
// breaks. The detail sections live on their own panels meanwhile.
function renderEmbed(model, { now, guildId }) {
  const lines = [model.verdict];
  if (model.startHere) lines.push('', `**Start here:** ${model.startHere.text} (${model.startHere.chip})`);
  lines.push('');
  for (const row of model.queueRows || []) lines.push(na.plainLineFor(row));
  lines.push('', `Last refreshed <t:${Math.floor(now / 1000)}:R>`);
  const embed = new EmbedBuilder()
    .setTitle(TEXT.title)
    .setColor(ZAMORAK_RED)
    .setDescription(lines.join('\n'))
    .setFooter({ text: TEXT.footer });
  return {
    embeds: [embed],
    attachments: [],
    components: componentsFor(model, guildId),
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

async function loadReminderRows(client, loader) {
  try {
    const fn = typeof loader === 'function' ? loader : reminderPanel.loadRows;
    const loaded = await fn(client);
    return loaded && isObj(loaded.rows) ? loaded.rows : null;
  } catch (err) {
    console.error(`${TAG} reminder rows failed:`, err.message);
    return null;
  }
}

async function doRefresh(client, { files = na.FILES, now = Date.now(), loadRows = null, fetchCard: get = null, contacted = null } = {}) {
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
    const stores = na.readStores(files);
    const reminderRows = await loadReminderRows(client, loadRows);
    stores.reminderRows = reminderRows;
    const queueRows = na.computeCounts(stores, { guildId: guild.id, now, nameFor: nameLookup(client, guild) });
    const model = buildModel({
      queueRows,
      reminderRows,
      contacted: contacted || readContacted(),
      womState: womSync.loadState(),
      now,
    });
    model.contactPeople = reminderRows ? [
      ...reminderRows.notApplied.map((r) => ({ kind: 'na', userId: r.userId, name: who(r), stage: r.stage })),
      ...reminderRows.guests.map((r) => ({ kind: 'guest', userId: r.userId, name: who(r), stage: r.stage })),
    ] : [];
    let payload;
    try {
      payload = await renderCard(model, { now, guildId: guild.id, fetchCard: get });
    } catch (err) {
      console.error(`${TAG} card render failed, embed shown instead:`, err.message);
      payload = renderEmbed(model, { now, guildId: guild.id });
    }
    const before = recordedMessageId(channel.id);
    const msg = await postOrEdit(channel, PANEL_KEY, payload);
    if (!msg) return false;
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

async function handleStaffHubButton(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const ok = await refresh(interaction.client);
  await interaction.editReply(ok ? TEXT.refreshed : TEXT.refreshFailed);
}

// A picker choice hands off to the owning panel's own button handler
// under that button's id, so the action (and its own gate) is exactly
// the one on the home panel. The shim carries only the fields those
// handlers read, answered by the picker interaction itself.
function asButtonInteraction(interaction, customId) {
  const pass = (name) => (...args) => interaction[name](...args);
  return {
    customId,
    user: interaction.user,
    member: interaction.member,
    client: interaction.client,
    guild: interaction.guild,
    channel: interaction.channel,
    reply: pass('reply'),
    deferReply: pass('deferReply'),
    editReply: pass('editReply'),
    followUp: pass('followUp'),
    update: pass('update'),
    deferUpdate: pass('deferUpdate'),
  };
}

async function handleStaffHubSelect(interaction, opts = {}) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const value = (interaction.values && interaction.values[0]) || '';
  if (interaction.customId === 'staffhub:goto') {
    let rows = opts.queueRows || null;
    if (!rows) {
      const guild = interaction.guild
        || (interaction.client && interaction.client.guilds.cache.get(config.guildId));
      if (!guild) {
        await interaction.reply({ content: TEXT.refreshFailed, ephemeral: true });
        return;
      }
      const stores = na.readStores(na.FILES);
      stores.reminderRows = await loadReminderRows(interaction.client, opts.loadRows || null);
      rows = na.computeCounts(stores, { guildId: guild.id, now: Date.now(), nameFor: nameLookup(interaction.client, guild) });
    }
    const row = rows.find((r) => r.key === value);
    if (!row || !row.url) {
      await interaction.reply({ content: TEXT.refreshFailed, ephemeral: true });
      return;
    }
    await interaction.reply({ content: `**${row.name}**\n${row.url}`, ephemeral: true });
    return;
  }
  if (interaction.customId === 'staffhub:contact') {
    const [kind, userId] = value.split(':');
    if ((kind !== 'na' && kind !== 'guest') || !/^\d+$/.test(userId || '')) return;
    await reminderPanel.handleReminderButton(
      asButtonInteraction(interaction, reminderPanel.contactButtonId(kind, userId)));
    return;
  }
  if (interaction.customId === 'staffhub:wom') {
    if (value === 'clearall') {
      await womSync.handleWomSyncButton(asButtonInteraction(interaction, 'womsync:clearall'));
    } else if (value.startsWith('done:')) {
      await womSync.handleWomSyncButton(
        asButtonInteraction(interaction, `womsync:done:${value.slice(5)}`));
    }
  }
}

module.exports = {
  PANEL_KEY,
  REFRESH_MS,
  TEXT,
  toneForAge,
  toneForStage,
  caseParts,
  buildModel,
  gotoOptions,
  contactOptions,
  womOptions,
  componentsFor,
  cardPayload,
  renderCard,
  renderEmbed,
  refresh,
  handleStaffHubButton,
  handleStaffHubSelect,
};
