// Role sync status: the state and render code behind the role watcher
// (src/staff/role-watch.js). It no longer owns a standing panel; the Owner
// Controls Sync seniority answer (src/staff/owner-controls.js) shows it
// privately, built from currentState() + buildEmbed + buildButtons.
//
// Two parts:
//  - Open flags: the cases a person has to decide (a recorded
//    member holding no member role, a member role held with no
//    record, and a record that says left under a held access
//    role). 'friend' rows are legacy: the watcher clears that
//    record itself now, and an old row clears on its own once
//    roles and record agree again, the person is settled, or
//    they leave the server.
//  - Done by the bot: the last 10 things the watcher did itself
//    (promotions, record repairs, moves to guest, moves to
//    Friend), dropped after 7 days.
//
// Each flag carries a Fix button that replies with the Website
// controls standing reply for that person, so the panel adds no
// write path of its own. Every write still goes through the
// existing Website controls handlers.
//
// State lives in data/role-watch.json (version 2): the old panel
// message ids (inert), the open flags and the recent actions. A version 1
// file ({ sent: {...} }) migrates on first load.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const store = require('../store');
const { atomicWrite } = require('../store');
const { ZAMORAK_RED, isStaff } = require('../utils');
const { loadSettled, isUserSettled } = require('../wom-sync/sync-settled');

const TAG = '[role-sync-panel]';
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'role-watch.json');
const PER_PAGE = 5;
const MAX_RECENT = 10;
const RECENT_MAX_AGE_S = 7 * 24 * 60 * 60;
const FLAG_ACTIONS = ['demotion', 'norecord', 'friend', 'left'];

// =====================================================================
// PANEL TEXT. Approved by the owner on Nov 26, 2026. Every string the
// panel shows lives in this one block, so the wording can be swapped
// in a single edit. Mentions render inside the embed and never ping;
// every send and edit also disables mention parsing.
// =====================================================================
const TEXT = {
  title: '⛧ Role Sync ⛧',
  flagsHeading: 'Needs a staff call',
  flag: {
    demotion: (n, id, since) => `**${n}.** <@${id}>: member on record, no member role. <t:${since}:R>`,
    norecord: (n, id, since) => `**${n}.** <@${id}>: member role, no record. <t:${since}:R>`,
    friend: (n, id, since) => `**${n}.** <@${id}>: standing record, but holds Friend of the Clan instead of a member/guest role. <t:${since}:R>`,
    left: (n, id, since) => `**${n}.** <@${id}>: record says left, still holds a member/guest role. <t:${since}:R>`,
  },
  flagsEmpty: 'Nothing needs a staff call.',
  recentHeading: 'Done by the bot',
  recent: {
    promote: (id, at) => `<@${id}> set to member. Checklist entry added. <t:${at}:R>`,
    repair: (id, at) => `<@${id}> record fixed to member. Checklist entry added. <t:${at}:R>`,
    demote: (id, at, rankRemoved) => `<@${id}> set to guest.${rankRemoved ? ' Rank role removed.' : ''} <t:${at}:R>`,
    friend: (id, at) => `<@${id}> moved to Friend of the Clan. Record cleared. <t:${at}:R>`,
  },
  recentEmpty: 'Nothing in the last 7 days.',
  allClear: 'All caught up. Roles and records match.',
  footer: 'Fix opens their record. A row clears once roles and record agree.',
  fixButton: (n) => `Fix ${n}`,
  fixGone: 'That one is already sorted.',
  staffOnly: 'That button is for staff only.',
};

const nowS = () => Math.floor(Date.now() / 1000);

// ---- State ------------------------------------------------------------
function emptyState() {
  return { version: 2, messageId: null, channelId: null, page: 0, open: {}, recent: [] };
}

// Trim recent: drop anything older than 7 days, keep the newest 10.
function trimRecent(recent, now = nowS()) {
  return recent
    .filter((r) => r && typeof r.at === 'number' && now - r.at <= RECENT_MAX_AGE_S)
    .slice(0, MAX_RECENT);
}

// A missing or corrupt file reads as an empty panel rather than
// throwing. A v1 file ({ sent }) converts: demotion and norecord
// keys become open flags (timestamps to seconds), demote keys drop,
// messageId stays null so the first refresh posts the panel.
function loadState() {
  // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
  const raw = store.loadJsonPlain(STATE_FILE, () => null);
  if (raw && typeof raw === 'object') {
      if (raw.version === 2) {
        return {
          version: 2,
          messageId: raw.messageId || null,
          channelId: raw.channelId || null,
          page: Number.isInteger(raw.page) && raw.page > 0 ? raw.page : 0,
          open: raw.open && typeof raw.open === 'object' ? { ...raw.open } : {},
          recent: Array.isArray(raw.recent) ? raw.recent.slice() : [],
        };
      }
      if (raw.sent && typeof raw.sent === 'object') {
        const state = emptyState();
        for (const [key, stamp] of Object.entries(raw.sent)) {
          const idx = key.indexOf(':');
          const action = key.slice(0, idx);
          const userId = key.slice(idx + 1);
          if (!FLAG_ACTIONS.includes(action) || !userId) continue;
          const n = Number(stamp);
          const since = Number.isFinite(n) && n > 0
            ? (n > 1e11 ? Math.floor(n / 1000) : Math.floor(n))
            : nowS();
          state.open[key] = { action, userId, since };
        }
        return state;
      }
  }
  return emptyState();
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    version: 2,
    messageId: state.messageId || null,
    channelId: state.channelId || null,
    page: state.page || 0,
    open: state.open,
    recent: trimRecent(state.recent),
  });
}

// Record something the bot did. Newest first, trimmed on write.
function recordAction(action, userId, { rankRemoved = false, at = nowS() } = {}) {
  const state = loadState();
  state.recent.unshift({ action, userId, at, rankRemoved: !!rankRemoved });
  saveState(state);
  return true;
}

// Open a flag. Returns false when that flag is already open.
function openFlag(action, userId, since = nowS()) {
  if (!FLAG_ACTIONS.includes(action)) return false;
  const key = `${action}:${userId}`;
  const state = loadState();
  if (state.open[key]) return false;
  state.open[key] = { action, userId, since };
  saveState(state);
  return true;
}

// Remove one named flag for a person. The standing watcher
// (src/leavers/standing-watch.js) uses this when its Bot Health entry
// supersedes the panel's passive norecord / friend row for the
// same case. Returns true when the flag was open.
function clearFlag(action, userId) {
  if (!FLAG_ACTIONS.includes(action)) return false;
  const key = `${action}:${userId}`;
  const state = loadState();
  if (!state.open[key]) return false;
  delete state.open[key];
  saveState(state);
  return true;
}

// Remove one flag (either kind) for a person. Returns true when
// anything was removed.
function clearFlagsFor(userId) {
  const state = loadState();
  let changed = false;
  for (const action of FLAG_ACTIONS) {
    const key = `${action}:${userId}`;
    if (state.open[key]) { delete state.open[key]; changed = true; }
  }
  if (changed) saveState(state);
  return changed;
}

// Drop flags whose key is not in the current set (the sweep's
// view). Returns true when anything changed.
function pruneOpen(currentKeys) {
  const state = loadState();
  let changed = false;
  for (const key of Object.keys(state.open)) {
    if (!currentKeys.has(key)) { delete state.open[key]; changed = true; }
  }
  if (changed) saveState(state);
  return changed;
}

function sortedFlags(state) {
  return Object.values(state.open).sort((a, b) => (a.since - b.since) || String(a.userId).localeCompare(String(b.userId)));
}

function clampPage(page, count) {
  const totalPages = Math.max(1, Math.ceil(count / PER_PAGE));
  return Math.min(Math.max(0, page || 0), totalPages - 1);
}

// ---- Rendering ----------------------------------------------------------
function buildEmbed(state, now = nowS()) {
  const flags = sortedFlags(state);
  const recent = trimRecent(state.recent, now);
  const embed = new EmbedBuilder().setTitle(TEXT.title).setColor(ZAMORAK_RED);

  if (!flags.length && !recent.length) {
    embed.setDescription(TEXT.allClear);
    embed.setFooter({ text: TEXT.footer });
    return embed;
  }

  const page = clampPage(state.page, flags.length);
  const start = page * PER_PAGE;
  const flagLines = flags.slice(start, start + PER_PAGE)
    .map((f, i) => TEXT.flag[f.action](start + i + 1, f.userId, f.since));
  const recentLines = recent.map((r) => (TEXT.recent[r.action]
    ? TEXT.recent[r.action](r.userId, r.at, r.rankRemoved) : null)).filter(Boolean);

  const desc = [
    `**${TEXT.flagsHeading}**`,
    flagLines.length ? flagLines.join('\n') : TEXT.flagsEmpty,
    '',
    `**${TEXT.recentHeading}**`,
    recentLines.length ? recentLines.join('\n') : TEXT.recentEmpty,
  ].join('\n');
  embed.setDescription(desc);
  embed.setFooter({ text: TEXT.footer });
  return embed;
}

const HOUSE_RED = 0xA31621; // the card-style frame red (Surface 1)

// The Role Sync render in Discord's new card style (Surface 14):
// one house-red container carrying the Components V2 flag, no
// embeds, and never a content field beside the flag. buildEmbed
// stays the words' single source; the payload carries its title as
// the heading and its description as the text under it, word for
// word, its footer as a small line at the foot, a divider, then the
// Fix buttons inside the frame. leadLine, when given, stands as the
// frame's first text (the Owner Controls answer's sync line rides
// there, since a content field cannot stand beside the flag).
// Mentions render inside the text and never ping (parse: []), as
// the panel's own rule has always stated.
function buildPayload(state, now = nowS(), leadLine = null) {
  const j = buildEmbed(state, now).toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (leadLine) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(leadLine));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent([`## ${j.title}`, j.description].join('\n\n')));
  if (j.footer && j.footer.text) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${j.footer.text}`));
  }
  const rows = buildButtons(state);
  if (rows.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...rows);
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { parse: [] },
  };
}

function buildButtons(state) {
  const flags = sortedFlags(state);
  if (!flags.length) return [];
  // Page 0 only: the Owner Controls answer has no paging.
  const start = 0;
  const fixRow = new ActionRowBuilder();
  flags.slice(start, start + PER_PAGE).forEach((f, i) => {
    fixRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`rsync:fix:${f.userId}`)
        .setLabel(TEXT.fixButton(start + i + 1))
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🔧'),
    );
  });
  return [fixRow];
}

// ---- Flag re-check ----------------------------------------------------------
// Which open flags no longer hold? Resolved (roles and record agree),
// settled, or the person left the server. A fetch error other than
// Unknown Member keeps the flag (fails closed, like the sweep).
async function staleFlagKeys(guild, state) {
  const { classify, roleIdsOf } = require('../staff/role-watch');
  const keys = Object.keys(state.open);
  if (!keys.length) return [];
  const membership = store.getMembership(guild.id) || {};
  const settled = loadSettled();
  const stale = [];
  for (const key of keys) {
    const flag = state.open[key];
    if (isUserSettled(settled, flag.userId)) { stale.push(key); continue; }
    let member = guild.members && guild.members.cache && guild.members.cache.get(flag.userId);
    if (!member) {
      try {
        member = await guild.members.fetch(flag.userId);
      } catch (err) {
        if (err && (err.code === 10007 || err.code === 10013)) stale.push(key);
        else console.error(`${TAG} member fetch failed for a flag, keeping it:`, err && err.message);
        continue;
      }
    }
    if (!member) { stale.push(key); continue; }
    const rec = membership[flag.userId];
    const action = classify({
      standing: rec ? rec.standing : null,
      roleIds: roleIdsOf(member),
      isBot: !!(member.user && member.user.bot),
    });
    if (action !== flag.action) stale.push(key);
  }
  return stale;
}

// ---- Current state for the Owner Controls answer ---------------------------
// Re-check flags against now (resolved, settled, or the person left),
// drop what no longer holds, trim recent, and render page 0. There is
// no standing panel any more, so this is read on demand: the Sync
// seniority answer in src/staff/owner-controls.js.
async function currentState(guild) {
  const stale = await staleFlagKeys(guild, loadState());
  const state = loadState();
  let changed = false;
  for (const key of stale) {
    if (state.open[key]) { delete state.open[key]; changed = true; }
  }
  const trimmed = trimRecent(state.recent);
  if (trimmed.length !== state.recent.length) { state.recent = trimmed; changed = true; }
  if (state.page) { state.page = 0; changed = true; }
  if (changed) saveState(state);
  return state;
}

// ---- Buttons ----------------------------------------------------------------
async function handleRoleSyncButton(interaction) {
  const [, action, userId] = interaction.customId.split(':');
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  if (action === 'fix') {
    if (!userId) return;
    const state = loadState();
    const live = FLAG_ACTIONS.some((a) => state.open[`${a}:${userId}`]);
    if (!live) {
      await interaction.reply({ content: TEXT.fixGone, ephemeral: true });
      return;
    }
    const { standingPayload } = require('../staff/website-controls');
    await interaction.reply({ ...standingPayload(interaction.guildId, userId), ephemeral: true });
    return;
  }
}

module.exports = {
  TEXT,
  PER_PAGE,
  MAX_RECENT,
  loadState,
  saveState,
  trimRecent,
  recordAction,
  openFlag,
  clearFlag,
  clearFlagsFor,
  pruneOpen,
  buildEmbed,
  buildPayload,
  buildButtons,
  currentState,
  handleRoleSyncButton,
};
