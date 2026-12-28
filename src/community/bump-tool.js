// Bump tool: the panel and reminders for the OSRS forum recruitment
// thread, living in the public Bump channel. The forum rule is one
// bump at least 2 hours after the last message in the thread.
//
// What it does:
// - A pinned panel shows the last bump and when the next one is due
//   (Discord timestamps, so they render live), the top bumpers
//   board, and an "I bumped" button.
// - When a bump comes due, one short reminder lands in the channel:
//   a ping to the Bumper role and "Bump time." with the "I bumped"
//   button. Only one reminder is ever live. Tapping "I bumped"
//   records the bump, deletes the reminder, updates the panel, and
//   answers with when the next bump is due.
// - The clock runs from the last logged bump. A reminder fires 2
//   hours after a logged bump, or at a 9am, 2pm or 8pm New York
//   slot when the last bump is already 2+ hours old (or none is
//   logged). A slot never fires while a reminder is live or inside
//   the 2 hours after a bump, so the same window never pings twice.
//   There is no quiet window: a due reminder fires at any hour.
//
// A slot only posts if the check runs within 30 minutes after it,
// so a bot restart late in the day never fires a stale bump into
// the next slot's window. State lives in data/bump-tool.json.
const fs = require('node:fs');
const path = require('node:path');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MessageFlags,
} = require('discord.js');
const { DateTime } = require('luxon');
const config = require('../config');
const { atomicWrite } = require('../store');
const { isStaff, needChannel } = require('../utils');
const { pinMessage } = require('../pin-door');
const layouts = require('../layouts');

const ZONE = 'America/New_York';
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'bump-tool.json');
const CATCH_UP_MINUTES = 30;
const BUMP_GAP_HOURS = 2;

function settings() {
  return config.bumpTool || {};
}

function loadState() {
  // Stage 5: the strict read through the backend — a missing store
  // is the first-run case; anything else that goes wrong throws, in
  // every mode, exactly as a bad file did.
  const db = require('../db');
  if (db.backendMode() === 'sqlite') {
    const res = db.readStore('bump-tool');
    let parsed = res.found ? res.value : {};
    while (typeof parsed === 'string') parsed = JSON.parse(parsed);
    return parsed && typeof parsed === 'object' ? parsed : {};
  }
  try {
    let parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    // Early builds re-encoded the file on every save; unwrap fully.
    while (typeof parsed === 'string') parsed = JSON.parse(parsed);
    if (db.backendMode() === 'verify') db.verifyRead('bump-tool', parsed);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw err;
  }
}

function saveState(state) {
  atomicWrite(STATE_FILE, state);
}

function bumpButton(disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('bump:done')
      .setLabel('I bumped')
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled),
  );
}

// ─── Public panel ─────────────────────────────────────────────────
// The panel lives in the public Bump channel, where members and
// Friends of the Clan can log bumps. The pinned panel re-renders
// when a bump is logged or when the ready window flips.
function topBumpers(state) {
  const counts = state.counts || {};
  return Object.entries(counts)
    .filter(([, n]) => Number.isFinite(n) && n > 0)
    .sort((a, b) => b[1] - a[1]);
}

function publicPanelEmbed(state) {
  const s = settings();
  const invite = s.inviteUrl || 'https://discord.gg/5mJmWEw2zJ';
  const lines = [
    '**\u{1F4CB} How bumping works**',
    'Our clan thread is in the Old School RuneScape Discord, in the ironman recruitment forum. Every post in that thread puts it back at the top of the list, where people looking for a clan will see it.',
    '',
    `\u0031\uFE0F\u20E3 Open the thread:\n${s.forumThreadUrl}`,
    `\u0032\uFE0F\u20E3 Check the last post is at least 2 hours old, then post our Discord invite link or a gif or emoji.\nInvite link: ${invite}`,
    '\u0033\uFE0F\u20E3 Come back here and press **I bumped** below. That logs your bump and starts the timer.',
    '',
    '**\u26A0\uFE0F The forum rules**',
    "\u2022 One bump every 2 hours, counted from the last message posted in the thread. Bumping early breaks the Old School RuneScape Discord's rules, and the mods can suspend the clan from the channel.",
    '',
    '\u26D4 Only press **I bumped** after a bump post. Pressing it without posting locks in a 2 hour wait, and the clan gets nothing from it.',
    '',
    '\u2500'.repeat(10),
    '',
  ];
  lines.push(...statusLines(state));
  return new EmbedBuilder()
    .setColor(0xA31621)
    .setTitle('\u{1F4E3} Bump')
    .setDescription(lines.join('\n'));
}

// The panel's live part: last bump, ready status and the top
// bumpers. Its own function so a stored layout (src/layouts) can
// carry it as the [Bump status] slot, word for word.
function statusLines(state) {
  const lines = [];
  if (state.lastBumpedAt) {
    const last = Math.floor(DateTime.fromISO(state.lastBumpedAt).toSeconds());
    const due = last + BUMP_GAP_HOURS * 3600;
    lines.push(`Last bump: <t:${last}:f>${state.lastBumpedBy ? ` by <@${state.lastBumpedBy}>` : ''}`);
    if (Math.floor(DateTime.now().toSeconds()) >= due) {
      lines.push('Status: \u{1F7E2} **Ready to bump**');
    } else {
      lines.push(`Status: \u231B Next bump ready at <t:${due}:t>`);
    }
  } else {
    lines.push('Status: \u{1F7E2} **Ready to bump**');
  }
  const top = topBumpers(state);
  if (top.length) {
    const medals = ['\u{1F947}', '\u{1F948}', '\u{1F949}'];
    lines.push('', '**\u{1F3C6} Top bumpers**');
    top.forEach(([uid, n], i) => {
      // Stored display name, not a mention: Discord clients sometimes
      // fail to resolve one member's mention inside an embed and show
      // the raw <@id> instead (FatalLegends, Dec 2 2026). The name is
      // saved at every bump, so it is current for anyone still bumping.
      const name = (state.names && state.names[uid]) || `<@${uid}>`;
      lines.push(`${medals[i] || `${i + 1}.`} ${name}${i === 0 ? ' \u2605' : ''} - ${n}`);
    });
  }
  return lines;
}

const HOUSE_RED = 0xA31621; // the card-style frame red (Surface 1)
// The panel's name in the layout store and Menu Forge.
const SURFACE = 'Bump';

// The panel in Discord's new card style (Surface 14): one house-red
// container carrying the Components V2 flag, no embeds, and never a
// content field beside the flag (Discord rejects that pairing live).
// publicPanelEmbed stays the words' single source; its title stands
// as the heading and its description as the text under it, word for
// word. The I bumped button stands inside the frame under a divider.
function publicPanelPayload(state) {
  const embed = publicPanelEmbed(state).toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent([`## ${embed.title}`, embed.description].join('\n\n')));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(bumpButton());
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { parse: [] },
  };
}

// What the standing panel posts: the owner's stored layout
// (src/layouts) when one stands and passes the payload check, else
// the built-in panel. The live status must ride in the layout as
// [Bump status], so an edit can never freeze it.
function standingPanelPayload(state) {
  return layouts.applyPanelLayout(SURFACE, publicPanelPayload(state), {
    slots: { 'Bump status': statusLines(state).join('\n') },
    required: ['Bump status'],
  });
}

// The render stamp keys on the new payload's shape (the embed JSON
// plus a style version), so the first refresh after the card-style
// deploy sees a changed stamp and runs the conversion below even
// when the panel's words have not moved.
function panelRenderStamp(state) {
  return `v2:${JSON.stringify(publicPanelEmbed(state).toJSON())}${layouts.sigPart(SURFACE)}`;
}

async function fetchPublicChannel(client) {
  const s = settings();
  if (!s.publicChannelId) return null;
  return needChannel(client, s.publicChannelId, 'bump-tool public channel');
}

// Re-render the public panel only when what it shows has changed,
// so the 10-minute tick stays silent unless the status flipped.
// mayRecreate is false only for the refresh ensurePublicPanel runs
// right after IT posted a panel, so a fetch that still cannot see
// the brand-new message can never loop post-delete-post.
async function refreshPublicPanel(client, state, mayRecreate = true) {
  if (!state.publicPanelMessageId) return;
  const channel = await fetchPublicChannel(client);
  if (!channel) return;
  const render = panelRenderStamp(state);
  if (state.lastPublicRender === render) return;
  let fetchErr = null;
  const msg = await channel.messages.fetch(state.publicPanelMessageId).catch((e) => { fetchErr = e; return null; });
  if (!msg) {
    // A hand-deleted panel is re-created (fix pass): the stored id
    // used to point at a ghost forever, so the panel never came
    // back. A transient fetch error changes nothing.
    if (mayRecreate && fetchErr && fetchErr.code === 10008) {
      const fresh = loadState();
      fresh.publicPanelMessageId = null;
      fresh.lastPublicRender = null;
      saveState(fresh);
      await ensurePublicPanel(client, fresh);
    }
    return;
  }
  // Conversion (Surface 14): a pre-style panel post is replaced once,
  // never edited into the style: the converted post goes up, takes
  // the pin, the record points at it, and only then is the old post
  // deleted. A converted post edits in place as before.
  const isV2 = Boolean(msg.flags && typeof msg.flags.has === 'function'
    ? msg.flags.has(MessageFlags.IsComponentsV2)
    : (msg.flags && msg.flags.bitfield & MessageFlags.IsComponentsV2));
  if (!isV2) {
    const fresh = loadState();
    const panel = await channel.send(standingPanelPayload(fresh)).catch((e) => {
      console.error('[bump-tool] Panel conversion post failed:', e.message);
      return null;
    });
    if (!panel) return;
    if (msg.pinned) await pinMessage(client, panel, { key: 'bump-tool', label: 'the Bump tool panel' });
    const after = loadState();
    after.publicPanelMessageId = panel.id;
    after.lastPublicRender = panelRenderStamp(after);
    saveState(after);
    await msg.delete().catch(() => {});
    return;
  }
  const edited = await msg.edit(standingPanelPayload(state))
    .catch((e) => { console.error('[bump-tool] Panel edit failed:', e.message); return null; });
  // Only a confirmed edit earns the rendered stamp: a swallowed
  // edit failure used to be recorded as rendered, so the panel
  // stayed wrong until the underlying status flipped again.
  if (!edited) return;
  const fresh = loadState();
  fresh.lastPublicRender = render;
  saveState(fresh);
}

// First run in the public channel: pin the bump text and the panel.
// Adopts messages already there if the state file was lost.
async function ensurePublicPanel(client, state) {
  const channel = await fetchPublicChannel(client);
  if (!channel) return;
  let current = state;
  if (!current.publicPanelMessageId) {
    const recent = await channel.messages.fetch({ limit: 10 }).catch(() => null);
    if (recent) {
      let adoptedId = null;
      for (const msg of recent.values()) {
        if (!msg.author.bot) continue;
        const inComponents = Array.isArray(msg.components)
          && JSON.stringify(msg.components).includes('How bumping works');
        if (!adoptedId && (msg.content.startsWith('**Bump**') || msg.embeds.some((e) => e.title === 'Bump') || inComponents)) {
          adoptedId = msg.id;
        }
      }
      if (adoptedId) {
        // Reload before saving (fix pass): the fetch awaited, and
        // state written meanwhile (a logged bump) must survive.
        current = loadState();
        current.publicPanelMessageId = adoptedId;
        saveState(current);
      }
    }
  }
  let posted = false;
  if (!current.publicPanelMessageId) {
    const panel = await channel.send(standingPanelPayload(current));
    await pinMessage(client, panel, { key: 'bump-tool', label: 'the Bump tool panel' });
    current = loadState();
    current.publicPanelMessageId = panel.id;
    current.lastPublicRender = panelRenderStamp(current);
    saveState(current);
    posted = true;
    console.log('Bump tool: public panel posted and pinned.');
  }
  // When this call just posted the panel, the trailing refresh must
  // not re-create (a fetch that cannot see the brand-new message
  // yet would loop); when it posted nothing, the refresh is the
  // normal one and a ghost id is re-created through it.
  await refreshPublicPanel(client, loadState(), !posted);
}



// B7: the client default only resolves user mentions, so the reminder
// must name the role (or the fallback user) in its own allowedMentions.
// Card style (Surface 14): the reminder stands in the new style too.
// The ping line rides as the frame's first text (the Surface 12
// shape: a content field cannot stand beside the V2 flag), the bump
// words under it, a divider, then the I bumped button inside the
// frame. The words and the mentions are exactly as before.
function reminderPayload(pingRoleId, pingId) {
  const ping = pingRoleId ? `<@&${pingRoleId}>` : pingId ? `<@${pingId}>` : '';
  const allowedMentions = pingRoleId
    ? { roles: [pingRoleId] }
    : pingId ? { users: [pingId] } : { parse: [] };
  const s = settings();
  const invite = s.inviteUrl || 'https://discord.gg/5mJmWEw2zJ';
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (ping) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(ping));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent(`\u{1F4E3} **Bump time.** Open the clan thread and check the last post is at least 2 hours old. Then post our invite link or a gif or emoji, and press **I bumped** here.\nThread: ${s.forumThreadUrl}\nInvite link: ${invite}`));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(bumpButton());
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions,
  };
}

// Post the one live reminder in the Bump channel and remember it,
// so no second reminder goes out for the same window and the bump
// tap can delete it.
async function postReminder(client, state) {
  const channel = await fetchPublicChannel(client);
  if (!channel) return false;
  const pingRoleId = settings().pingRoleId;
  const pingId = process.env.BUMP_TOOL_PING_USER_ID;
  const msg = await channel.send(reminderPayload(pingRoleId, pingId));
  // Reload before saving (fix pass): the send awaited, and the
  // caller's snapshot is older than the file by now - a bump logged
  // in between must not be overwritten by it (the lost update).
  const fresh = loadState();
  fresh.reminderMessageId = msg.id;
  saveState(fresh);
  return true;
}

// Delete the live reminder, if there is one. Used when a bump is
// logged from the panel while a reminder is still sitting there.
async function deleteReminder(client, state) {
  const id = state.reminderMessageId;
  if (!id) return;
  const channel = await fetchPublicChannel(client);
  if (channel) {
    const msg = await channel.messages.fetch(id).catch(() => null);
    if (msg) await msg.delete().catch(() => {});
  }
  // Reload before saving, same lost-update reason as postReminder:
  // clear the id on the fresh state, and only if it is still the
  // reminder this call deleted.
  const fresh = loadState();
  if (fresh.reminderMessageId === id) {
    fresh.reminderMessageId = null;
    saveState(fresh);
  }
}

// First run: post and pin the public panel if it is missing.
async function ensureBumpTool(client) {
  await ensurePublicPanel(client, loadState());
}

// Called on an interval. Posts at most one reminder per call, and
// never while one is already live.
async function checkBumpTool(client) {
  await refreshPublicPanel(client, loadState())
    .catch((e) => { console.error('[bump-tool] Panel refresh failed:', e.message); });
  const s = settings();
  if (!s.publicChannelId || !Array.isArray(s.times)) return;
  const now = DateTime.now().setZone(ZONE);
  const state = loadState();
  if (state.reminderMessageId) {
    // B9: a hand-deleted reminder must not block the tool forever.
    const channel = await fetchPublicChannel(client);
    if (!channel) return;
    let gone = false;
    try {
      await channel.messages.fetch(state.reminderMessageId);
    } catch (err) {
      if (err && err.code === 10008) gone = true;
      else throw err;
    }
    if (!gone) return;
    state.reminderMessageId = null;
    saveState(state);
    console.log('Bump tool: stored reminder was deleted; cleared it and continuing.');
  }

  const lastBump = state.lastBumpedAt ? DateTime.fromISO(state.lastBumpedAt).setZone(ZONE) : null;
  const dueAt = lastBump ? lastBump.plus({ hours: BUMP_GAP_HOURS }) : null;

  // Due ping: 2 hours after a logged bump.
  if (lastBump && state.duePingFor !== state.lastBumpedAt && now >= dueAt) {
    if (await postReminder(client, state)) {
      const fresh = loadState();
      fresh.duePingFor = fresh.lastBumpedAt;
      saveState(fresh);
      console.log('Bump tool: posted the 2-hour due reminder.');
    }
    return;
  }

  // Slot post: only when the last bump is already 2+ hours old (or
  // none is logged), so a slot landing inside a fresh bump's window
  // or right after a due reminder never pings a second time.
  for (const time of s.times) {
    const slot = DateTime.fromISO(`${now.toISODate()}T${time}`, { zone: ZONE });
    const slotKey = `${now.toISODate()} ${time}`;
    if (state.lastPostedSlot === slotKey) continue;
    const lateMinutes = now.diff(slot, 'minutes').minutes;
    if (lateMinutes < 0 || lateMinutes > CATCH_UP_MINUTES) continue;
    if (dueAt && dueAt > slot) continue;
    if (await postReminder(client, state)) {
      const fresh = loadState();
      fresh.lastPostedSlot = slotKey;
      // A slot reminder after a logged bump covers that bump's due ping.
      if (fresh.lastBumpedAt) fresh.duePingFor = fresh.lastBumpedAt;
      saveState(fresh);
      console.log(`Bump tool: posted the ${time} slot reminder.`);
    }
    return;
  }
}

// "I bumped" - records the bump, deletes the reminder (the tapped
// one, or the live one when the tap came from the panel), refreshes
// the panel, and tells the tapper when the next bump is due.
const BUMP_DEDUPE_MS = 10 * 60 * 1000;

async function handleBumpButton(interaction) {
  const s = settings();
  const pingUserId = process.env.BUMP_TOOL_PING_USER_ID;
  const inPublic = Boolean(s.publicChannelId) && interaction.channelId === s.publicChannelId;
  if (inPublic) {
    const roleIds = [config.roles.member, config.roles.friend].filter(Boolean);
    const hasRole = Boolean(interaction.member && interaction.member.roles
      && interaction.member.roles.cache.some((r) => roleIds.includes(r.id)));
    if (!isStaff(interaction) && !hasRole) {
      await interaction.reply({ content: 'Only members and Friends of the Clan can log a bump.', ephemeral: true }).catch(() => {});
      return;
    }
  } else if (!isStaff(interaction) && !(pingUserId && interaction.user.id === pingUserId)) {
    await interaction.reply({ content: 'Only staff can log a bump.', ephemeral: true }).catch(() => {});
    return;
  }
  const state = loadState();
  // B6: a tap within 10 minutes of the last logged bump (any bumper) is not
  // counted and does not reset the clock.
  if (state.lastBumpedAt) {
    const lastMs = DateTime.fromISO(state.lastBumpedAt).toMillis();
    if (Number.isFinite(lastMs) && Date.now() - lastMs < BUMP_DEDUPE_MS) {
      await interaction.reply({ content: `That bump is already logged <t:${Math.floor(lastMs / 1000)}:R>.`, ephemeral: true }).catch(() => {});
      return;
    }
  }
  state.lastBumpedAt = DateTime.now().setZone(ZONE).toISO();
  state.lastBumpedBy = interaction.user.id;
  state.counts = state.counts || {};
  state.counts[interaction.user.id] = (state.counts[interaction.user.id] || 0) + 1;
  state.names = state.names || {};
  const display = (interaction.member && interaction.member.displayName) || interaction.user.username;
  if (display) state.names[interaction.user.id] = display;
  saveState(state);
  const due = Math.floor(DateTime.fromISO(state.lastBumpedAt).toSeconds()) + BUMP_GAP_HOURS * 3600;
  const tappedId = interaction.message?.id;
  if (tappedId && tappedId === state.reminderMessageId) {
    // Reminder tap: the tapped message is the reminder itself.
    state.reminderMessageId = null;
    saveState(state);
    await interaction.message.delete().catch(() => {});
  } else {
    // Panel tap (or a leftover reminder from an older build): clear
    // the live reminder if one is sitting there.
    await deleteReminder(interaction.client, loadState()).catch(() => {});
  }
  await refreshPublicPanel(interaction.client, loadState())
    .catch((e) => { console.error('[bump-tool] Panel refresh after bump failed:', e.message); });
  await interaction.reply({ content: `Logged. Next bump ready <t:${due}:R>.`, ephemeral: true });
}

module.exports = { reminderPayload, ensureBumpTool, checkBumpTool, handleBumpButton, publicPanelEmbed, publicPanelPayload, standingPanelPayload, statusLines, topBumpers };
