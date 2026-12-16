// Modmail (owner ruling, Dec 10, 2026): the standard modmail pattern
// (ModMail/modmailbot and friends), kept lean. A conversation is one
// thread per user under the Modmail channel
// (config.modmail.parentChannelId; it got its own channel on
// Dec 10, 2026 - before that the threads lived under Mod-And-Notes,
// which is where config.channels.modLog points - it is NOT the
// Mod-Log channel).
// Messages the user DMs to the bot land in their thread; messages
// the owner types in the thread are relayed to the user's DMs by the
// bot, so the conversation never touches the owner's personal
// account. Closing archives the thread and the full conversation is
// kept in a local transcript log (data/modmail-log.json).
//
// Staff-gated throughout (owner ruling, Dec 10, 2026): any clan
// staff member (config.roles.staff, via utils isStaff) can start a
// conversation from the staff side, reply in a thread, or close one.
// Threads are public threads under the Modmail channel, so all staff can
// see them by default. The Dec 10 ruling also made the ping on a
// user cold-DM owner-only (the clan owner alone,
// config.modmail.ownerUserId).
//
// SUPERSEDED in part (owner ruling, Dec 11, 2026: "Fix mod mail" /
// "Add them to doorman ping"): at thread creation every holder of
// the five staff roles is added as a thread member
// (ensureStaffInModmailThread), and the opening ping now pings the
// Doorman role (config.tickets.applyPingRoleId - the door-duty role
// the application flow already pings) alongside the owner, so the
// staff are actually notified. Doorman membership itself is the
// owner's to manage by hand; the bot never changes it. User
// replies relay with no per-reply ping (staff are thread members
// by then and get unreads; a ping per reply would spam).
//
// NO auto replies and no canned text, with ONE owner-approved
// exception (Dec 10, 2026): when a user opens a conversation by
// DMing the bot first, they get one short system-written opening
// embed (TEXT.openedDmBody, DRAFT) telling them they are in a
// modmail. Staff-opened conversations send no opening DM - the
// staff member's first real message is the first thing the user
// gets. Every other DM a user receives through this system is text
// a staff member typed in the thread (or in the start flow).
//
// Four upgrades (owner ruling, Dec 10, 2026): staff replies are
// mirrored into the thread as red embeds replacing the plain typed
// message (reference-bot style); closing posts a closing embed plus
// the full transcript to the real Mod-Log channel
// (config.modmail.logChannelId - NOT config.channels.modLog, which
// points at Mod-And-Notes); the header shows the user's standing
// and past modmail count.
//
// ANONYMOUS on the user side (owner ruling, Dec 10, 2026): outgoing
// DMs present only as the bot. relayToUser sends the typed text and
// nothing else - no staff name, no avatar, no "staff member X said"
// framing. Inside the staff thread, staff see who wrote what
// normally; only the relayed DM strips the individual identity.
// A line starting with // in a thread is an internal note and is
// never relayed.
//
// Staff-side panel wording is DRAFT (Dec 10, 2026), not yet ruled on
// by the owner; kept plain and short. The bot sends no wording of
// its own to users at all.
//
// Start flow rework (owner ruling, Dec 11, 2026: "way easier to
// use" + "pop ups like most commands do in this server" + "like
// the cards"): staff never type a name or an ID. The Start button
// answers with an ephemeral pop-up CARD - a house-style embed like
// the lookup/profile cards, with Discord's own member picker
// (UserSelectMenu) attached; the pick opens a modal holding ONLY
// the optional first message, and the confirmation answers as a
// card too. Every answer and error in the flow is an ephemeral
// pop-up in place - the flow itself posts nothing publicly (the
// thread it opens is the product). The /modmail command already
// takes Discord's user option (the slash-command member picker),
// so both doors are pick-first. The name/RSN text resolution
// survives only as an internal fallback (resolveStartTarget,
// reusing the notes / RSN Lookup matcher); no type-a-name form
// is a shipped door.
//
// Presentation rework (Dec 10, 2026, owner: "examine photos of how
// those bots work"): every relay is an EMBED, modelled on the
// established modmail bots (research notes in the rework job file).
// Staff -> user: blood-red embed, author is the server ("Oath
// Forsaken Staff" + guild icon, the reference bots' anonymous
// pattern), the staff member's typed words as the body. User ->
// thread: gold embed (classic ModMail's recipient colour), author
// is the user with their avatar. Thread open posts a trimmed
// header embed (member, standing, past modmail count).
// Direction reads at a glance from the colour alone.
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { atomicWrite, loadJsonSafe } = require('./store');
const { alertHealth } = require('./bot-health');
const { isStaff, deleteThreadNotification } = require('./utils');
const { resolveMemberQuery } = require('./notes');

const TAG = '[modmail]';
const STATE_FILE = path.join(__dirname, '..', 'data', 'modmail.json');
const LOG_FILE = path.join(__dirname, '..', 'data', 'modmail-log.json');
const NOTE_PREFIX = '//';

// Embed colours. Staff direction uses the house blood red (the WOM
// Sync panel colour); the user direction uses gold, classic
// ModMail's recipient colour. Both are DRAFT framing choices.
const STAFF_COLOR = 0xA31621;
const USER_COLOR = 0xD4A94F;
const SYSTEM_COLOR = 0x808080;

const TEXT = {
  // DRAFT strings (Dec 10, 2026), not yet ruled on by the owner.
  // Staff-side surface only, except dmAuthor/dmFooter, which frame a
  // staff member's own typed words in the DM the user receives
  // (embed framing only - the words themselves are always staff's).
  panelTitle: '⛧ Modmail ⛧',
  panelBody: 'Message a member through the bot. They see the server, never who typed it.',
  panelHowTitle: 'How it works',
  panelHow: '⛧ Type in the thread and it goes to their DMs.\n\n⛧ Their replies come back to the same thread.\n\n⛧ Lines starting with // stay in the thread.',
  panelFooter: 'Messages are anonymous to the member.',
  startButton: 'Start modmail',
  closeButton: 'Close',
  modalTitle: 'Start modmail',
  pickBody: 'Pick a member below. You can add a first message, then the thread opens under Modmail.',
  pickPlaceholder: 'Pick a member',
  messageLabel: 'First message (optional)',
  // Internal fallback resolver wording (mirrors the notes system's
  // resolveOrReply text); no shipped door shows these today.
  noMatch: (query) => `No member matches "${query}". Try their Discord name, a linked RSN, or paste their Discord ID.`,
  ambiguous: (lines) => `That name matches more than one member. Run it again with the exact name, or paste their Discord ID:\n${lines}`,
  staffOnly: 'Only staff can use modmail.',
  badUser: 'That user ID does not match a member of this server.',
  dmFailed: 'Could not DM them. They may have DMs from server members turned off. Nothing was sent.',
  dmAuthor: 'Oath Forsaken Staff',
  // DRAFT (Dec 10, 2026): the ONE system-written user message, sent
  // only when the user opens the conversation by DMing the bot.
  // Awaiting the owner's wording approval.
  openedDmBody: 'You are now talking to Oath Forsaken staff.\nSend your messages here.\nStaff will see them and reply here.',
  // DRAFT (Dec 16, 2026, security hunt B-5): sent when a member's DM
  // could not be turned into a thread, so the message is never
  // dropped in silence again. Awaiting the owner's wording approval.
  openFailedDmBody: 'Your message didn\'t reach staff. Try again in a few minutes.',
  closedLogTitle: '⛧ Modmail closed ⛧',
  headerTitle: '⛧ Modmail ⛧',
  headerHint: 'Type here to message them by DM.\nLines starting with // stay in this thread.',
  openedPing: (ownerId, roleId, name) => (roleId
    ? `<@${ownerId}> <@&${roleId}> New modmail from ${name}.`
    : `<@${ownerId}> New modmail from ${name}.`),
  closed: (name) => `Closed the modmail with ${name}.`,
};

function ownerId() {
  return (config.modmail && config.modmail.ownerUserId) || null;
}

// The Doorman role: the door-duty ping role the application flow
// already uses (config.tickets.applyPingRoleId, read cross-section
// the same way recruit.js reads it). The owner manages its
// membership by hand; the bot only ever pings it.
function doormanRoleId() {
  return (config.tickets && config.tickets.applyPingRoleId) || null;
}

// Thread-add exclusion (owner ruling, Dec 11, 2026: "Remove nick
// from mod mail and tickets"): the user IDs in
// config.modmail.threadAddExcludedUserIds are never added to a
// modmail thread by the staff auto-add below, even while they hold
// a staff role. Both of Nick's accounts (itsnickss, nikolai) - he
// keeps the Chaos Machinist role; this governs only the thread
// adds, applied by user ID so it holds for both accounts.
const THREAD_ADD_EXCLUDED_USER_IDS = new Set(
  (config.modmail && Array.isArray(config.modmail.threadAddExcludedUserIds))
    ? config.modmail.threadAddExcludedUserIds.map(String)
    : [],
);

function parentChannelId() {
  return (config.modmail && config.modmail.parentChannelId)
    || (config.channels && config.channels.modLog)
    || null;
}

// The real Mod-Log channel, for closing transcripts. This is its
// own config key on purpose: config.channels.modLog points at
// Mod-And-Notes (the known trap) and must never be used here.
function modmailLogChannelId() {
  return (config.modmail && config.modmail.logChannelId) || null;
}

// Staff gate: utils isStaff against the member/interaction object.
// Wrapped so a partial object (DM context, tests) reads as not staff
// instead of throwing.
function canUse(interactionOrMember) {
  try {
    return isStaff(interactionOrMember);
  } catch {
    return false;
  }
}

// Pure helpers (tests drive these) ---------------------------------------

// A thread message relays only when it comes from a staff member,
// is not a bot post, and is not an internal // note.
function shouldRelayThreadMessage({ staff, isBot, content }) {
  if (isBot) return false;
  if (!staff) return false;
  if (typeof content === 'string' && content.trimStart().startsWith(NOTE_PREFIX)) return false;
  return true;
}

// The message text the user receives: exactly what the owner typed,
// plus any attachment URLs on their own lines.
function relayText(content, attachments) {
  const urls = (attachments || []).map((a) => a && a.url).filter(Boolean);
  const base = typeof content === 'string' ? content : '';
  return urls.length ? [base, ...urls].filter(Boolean).join('\n') : base;
}

function threadNameFor(username) {
  const clean = String(username || 'member').replace(/[^\w -]/g, '').trim() || 'member';
  return `Modmail - ${clean}`.slice(0, 100);
}

// ---- Embed builders (pure: tests drive these) ---------------------------
// One relay embed shape for both directions; the colour and author
// are what change. A first image attachment becomes the embed image
// (and its URL line is dropped from the body so it is not shown
// twice); other attachment URLs stay in the body as links.
function makeRelayEmbed({ color, authorName, authorIcon, footerText, text, attachments }) {
  const urls = (attachments || []).map((a) => a && a.url).filter(Boolean);
  const image = (attachments || []).find((a) => a && a.url
    && ((a.contentType && a.contentType.startsWith('image/')) || /\.(png|jpe?g|gif|webp)(\?|$)/i.test(a.url)));
  let body = relayText(text, attachments);
  if (image) body = body.split('\n').filter((l) => l.trim() !== image.url).join('\n').trim();
  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor({ name: String(authorName || 'Modmail'), iconURL: authorIcon || undefined })
    .setDescription(body || '(no text)')
    .setTimestamp(new Date());
  if (footerText) embed.setFooter({ text: footerText });
  if (image) embed.setImage(image.url);
  return embed;
}

// The DM a user receives: anonymous by construction - the author is
// the server, and this builder never receives a staff identity.
function buildStaffDmEmbed({ guildName, guildIcon, text, attachments } = {}) {
  return makeRelayEmbed({
    color: STAFF_COLOR,
    authorName: TEXT.dmAuthor,
    authorIcon: guildIcon,
    footerText: guildName || undefined,
    text,
    attachments,
  });
}

// The same staff message as it appears inside the staff thread
// (first message sent from the panel/command): staff side keeps the
// author's identity, like the reference bots' named replies.
function buildStaffThreadEmbed({ staffName, staffAvatar, text, attachments } = {}) {
  return makeRelayEmbed({
    color: STAFF_COLOR,
    authorName: staffName,
    authorIcon: staffAvatar,
    footerText: 'Staff',
    text,
    attachments,
  });
}

// A user DM mirrored into the thread: gold, the user is the author.
function buildUserRelayEmbed({ user, text, attachments } = {}) {
  return makeRelayEmbed({
    color: USER_COLOR,
    authorName: user ? user.username : 'Member',
    authorIcon: user ? user.avatarUrl : undefined,
    footerText: user ? `User ID: ${user.id}` : undefined,
    text,
    attachments,
  });
}

const tsField = (ms) => (Number.isFinite(ms) && ms > 0 ? `<t:${Math.floor(ms / 1000)}:R>` : 'Unknown');

// Past modmail history for one user, from the transcript log: how
// many of their conversations have closed, and when the most recent
// one closed. Pure: tests drive this.
function modmailHistory(log, userId) {
  const entries = (log && Array.isArray(log[userId])) ? log[userId] : [];
  const closes = entries.filter((e) => e && e.from === 'system'
    && typeof e.text === 'string' && e.text.startsWith('Conversation closed'));
  return {
    count: closes.length,
    lastClosedAt: closes.length ? closes[closes.length - 1].at : null,
  };
}

// The full transcript of one conversation as a markdown document
// (the VEH-style close attachment). Entries are the user's log
// lines from openedAt onward. Pure: tests drive this.
function buildTranscript({ username, userId, entries, openedAt, closedAt, closedBy } = {}) {
  const lines = [
    `# Modmail transcript - ${username || userId}`,
    '',
    `User ID: ${userId}`,
    `Opened: ${openedAt ? new Date(openedAt).toISOString() : 'Unknown'}`,
    `Closed: ${closedAt ? new Date(closedAt).toISOString() : 'Unknown'}`,
    `Closed by: ${closedBy || 'Staff'}`,
    '',
    '---',
    '',
  ];
  for (const e of entries || []) {
    const when = e && Number.isFinite(e.at) ? new Date(e.at).toISOString() : '';
    const who = e && e.from === 'staff' ? 'Staff' : e && e.from === 'user' ? (username || 'User') : 'System';
    lines.push(`**[${when}] ${who}:** ${e ? String(e.text || '') : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}

// The opening DM a user gets when THEY open the conversation by
// DMing the bot (the one approved system-written user message).
// Author is the server, like every user-side modmail embed.
function buildOpenedDmEmbed({ guildName, guildIcon } = {}) {
  return new EmbedBuilder()
    .setColor(STAFF_COLOR)
    .setAuthor({ name: guildName || 'Oath Forsaken', iconURL: guildIcon || undefined })
    .setDescription(TEXT.openedDmBody)
    .setFooter({ text: guildName || 'Oath Forsaken' })
    .setTimestamp(new Date());
}

// The closing embed posted to Mod-Log with the transcript attached.
function buildClosingLogEmbed({ username, userId, openedAt, closedAt, closedBy } = {}) {
  return new EmbedBuilder()
    .setColor(STAFF_COLOR)
    .setTitle(TEXT.closedLogTitle)
    .setDescription('Full transcript attached.')
    .addFields(
      { name: 'Member', value: userId ? `<@${userId}>` : 'Unknown', inline: true },
      { name: 'User ID', value: userId || 'Unknown', inline: true },
      { name: 'Closed by', value: closedBy || 'Staff', inline: true },
      { name: 'Opened', value: tsField(openedAt), inline: true },
      { name: 'Closed', value: tsField(closedAt), inline: true },
      { name: '\u200b', value: '\u200b', inline: true },
    );
}

// The thread-open header: who this conversation is with, at a
// glance. Trimmed to the essentials (owner ruling, Dec 11, 2026):
// the member, their standing, and the past modmail count - no
// user ID, dates, or role list. Pure: callers pass plain shapes.
function buildHeaderEmbed({ user, standing, history } = {}) {
  const embed = new EmbedBuilder()
    .setColor(USER_COLOR)
    .setTitle(TEXT.headerTitle)
    .setAuthor({ name: user ? user.username : 'Member', iconURL: (user && user.avatarUrl) || undefined })
    .setDescription(TEXT.headerHint)
    .addFields(
      { name: 'Member', value: user ? `<@${user.id}>` : 'Unknown', inline: true },
      {
        name: 'Standing',
        value: standing && standing.standing
          ? `${standing.standing}${Number.isFinite(Number(standing.at)) && Number(standing.at) > 0 ? ` since <t:${Math.floor(Number(standing.at) / 1000)}:D>` : ''}`
          : 'No record',
        inline: true,
      },
      {
        name: 'Past modmails',
        value: history && history.count > 0 ? `${history.count}` : 'None',
        inline: true,
      },
    )
    .setTimestamp(new Date());
  if (user && user.avatarUrl) embed.setThumbnail(user.avatarUrl);
  return embed;
}

function buildCloseEmbed(name) {
  return new EmbedBuilder()
    .setColor(SYSTEM_COLOR)
    .setDescription(TEXT.closed(name))
    .setTimestamp(new Date());
}

// ---- State --------------------------------------------------------------
function loadState() {
  // B20 policy (Dec 16, 2026, security hunt B-6): a corrupt state
  // file is quarantined and Bot Health told, never read as empty -
  // the next saveState would have wiped every open conversation.
  const raw = loadJsonSafe(STATE_FILE, () => null, (v) => v && typeof v === 'object');
  if (raw) {
    return {
      panelMessageId: raw.panelMessageId || null,
      conversations: raw.conversations && typeof raw.conversations === 'object' ? raw.conversations : {},
    };
  }
  return { panelMessageId: null, conversations: {} };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    panelMessageId: state.panelMessageId || null,
    conversations: state.conversations || {},
  });
}

// Serializes conversation state changes (same pattern as bounty's
// mutateBounty): one mutation runs to completion before the next
// starts. Two DMs from the same person landing inside one open's
// thread creation used to race - both saw "no conversation", both
// created a thread, and the second save overwrote the first,
// orphaning a thread whose staff replies then failed the lookup
// and vanished (Dec 12, 2026, audit must-fix). Closes and panel-id
// writes ride the same queue since Dec 15, 2026 (deep review B11):
// an open that loaded state, awaited thread creation, and saved
// whole could overwrite a close that landed inside the window,
// resurrecting the closed conversation or losing panelMessageId.
let openQueue = Promise.resolve();
function mutateModmail(fn) {
  const run = openQueue.then(() => fn());
  openQueue = run.catch(() => {});
  return run;
}

function loadLog() {
  // Same B20 policy as loadState: a corrupt transcript file is
  // quarantined, not read as empty and overwritten by logLine.
  const raw = loadJsonSafe(LOG_FILE, () => null, (v) => v && typeof v === 'object' && !Array.isArray(v));
  return raw || {};
}

// Append one line to the user's transcript. Best-effort: a failed log
// write must never break the relay itself.
function logLine(userId, from, text) {
  try {
    const log = loadLog();
    if (!Array.isArray(log[userId])) log[userId] = [];
    log[userId].push({ at: Date.now(), from, text: String(text || '') });
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    atomicWrite(LOG_FILE, log);
  } catch (err) {
    console.error(`${TAG} transcript write failed:`, err.message);
  }
}

function conversationForThread(state, threadId) {
  for (const [userId, conv] of Object.entries(state.conversations || {})) {
    if (conv && conv.threadId === threadId) return { userId, conv };
  }
  return null;
}

// ---- Internal member resolution (fallback only) ---------------------------
// The shipped start doors are Discord's own pickers (the panel's
// user select menu, the command's user option) - nobody types a
// name. This resolver survives for any future surface that can only
// offer text: it is the notes system's resolveMemberQuery over the
// same inputs (the RSN Lookup matcher across Discord names +
// linked RSNs, a direct name pass for unlinked members, and a
// pasted Discord ID taken as-is). Returns the notes shape:
// { status: 'id'|'one'|'many'|'none', userId?, candidates }.
const LINKS_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');

function loadLinks() {
  const d = loadJsonSafe(LINKS_FILE, () => ({}));
  return d && typeof d === 'object' ? d : {};
}

// The membersById shape findMatches/resolveMemberQuery read, built
// from the guild member cache (same shape as the notes system's).
function membersByIdOf(guild) {
  const out = {};
  const cache = guild && guild.members && guild.members.cache;
  if (cache && typeof cache.forEach === 'function') {
    cache.forEach((m) => {
      out[m.id] = { username: m.user ? m.user.username : '', displayName: m.displayName || '' };
    });
  }
  return out;
}

function resolveStartTarget(guild, query, injected = {}) {
  const links = injected.links !== undefined ? injected.links : loadLinks();
  const membersById = injected.membersById !== undefined ? injected.membersById : membersByIdOf(guild);
  return resolveMemberQuery(query, links, membersById);
}

// Candidate lines for the fallback's ambiguous answer (display
// name, active RSN when linked, and the ID to paste for an exact
// retry) - same rendering as the notes system's candidate list.
function candidateLines(candidates) {
  return (candidates || []).slice(0, 5).map((c) => {
    const rsn = c.activeRsn ? ` (RSN: ${c.activeRsn})` : '';
    return `• ${c.displayName || c.userId}${rsn} — \`${c.userId}\``;
  }).join('\n');
}

// ---- Conversation plumbing ----------------------------------------------
async function findParent(client) {
  const id = parentChannelId();
  if (!id) return null;
  try { return await client.channels.fetch(id); } catch { return null; }
}

// Add every current holder of the five staff roles
// (config.roles.staff) to a freshly created modmail thread, so the
// opening ping actually reaches them and the thread shows in their
// unreads (owner ruling, Dec 11, 2026). Same shape as the ticket
// fix's ensureStaffInTicketThread: role member caches first, one
// full member fetch as fallback, thread members read first so
// nobody is added twice, and every failure is caught per holder -
// a failed add never breaks the open.
async function ensureStaffInModmailThread(guild, thread) {
  try {
    if (!guild || !thread || !thread.members
      || typeof thread.members.add !== 'function'
      || typeof thread.members.fetch !== 'function') return;
    const staffRoleIds = (config.roles && Array.isArray(config.roles.staff)) ? config.roles.staff : [];
    if (!staffRoleIds.length) return;
    const holderIds = new Set();
    let cacheComplete = true;
    for (const roleId of staffRoleIds) {
      const role = guild.roles && guild.roles.cache && typeof guild.roles.cache.get === 'function'
        ? guild.roles.cache.get(roleId)
        : null;
      if (role && role.members && typeof role.members.keys === 'function') {
        for (const id of role.members.keys()) holderIds.add(String(id));
      } else {
        cacheComplete = false;
      }
    }
    if (!cacheComplete && guild.members && typeof guild.members.fetch === 'function') {
      const all = await guild.members.fetch().catch(() => null);
      if (all && typeof all.forEach === 'function') {
        all.forEach((m, key) => {
          if (m && m.roles && m.roles.cache && typeof m.roles.cache.has === 'function'
            && staffRoleIds.some((r) => m.roles.cache.has(r))) {
            holderIds.add(String(m.id || key));
          }
        });
      }
    }
    // Excluded accounts are never added, staff role or not (owner
    // ruling, Dec 11, 2026 - see THREAD_ADD_EXCLUDED_USER_IDS).
    for (const id of THREAD_ADD_EXCLUDED_USER_IDS) holderIds.delete(id);
    if (!holderIds.size) return;
    // Who is already in the thread. If that cannot be read, skip the
    // adds rather than guess - the conversation still opens either way.
    const fetched = await thread.members.fetch().catch((e) => {
      console.error(`${TAG} staff thread member fetch failed:`, e.message);
      return null;
    });
    if (!fetched || typeof fetched.forEach !== 'function') return;
    const inThread = new Set();
    fetched.forEach((tm, key) => { inThread.add(String((tm && tm.id) || key)); });
    for (const id of holderIds) {
      if (inThread.has(id)) continue;
      await thread.members.add(id).catch((e) => console.error(`${TAG} staff thread add failed for ${id}:`, e.message));
    }
  } catch (err) {
    console.error(`${TAG} staff thread ensure failed:`, err.message);
  }
}

// Open (or reuse) the per-user thread under the Modmail channel. One open
// conversation per user, like every established modmail bot. Opens are
// serialized through mutateModmail (above): the check-then-create below
// is only race-free because no second open can interleave with it.
async function openConversation(client, user, openedBy) {
  return mutateModmail(() => openConversationInner(client, user, openedBy));
}

async function openConversationInner(client, user, openedBy) {
  const state = loadState();
  const existing = state.conversations[user.id];
  if (existing && existing.threadId) {
    let thread = null;
    let fetchErr = null;
    try { thread = await client.channels.fetch(existing.threadId); } catch (err) { fetchErr = err; }
    if (thread) {
      if (thread.archived) { try { await thread.setArchived(false); } catch { /* ignore */ } }
      return { thread, state, fresh: false };
    }
    if (fetchErr && fetchErr.code !== 10003) {
      // Transient Discord error, not a proven-gone thread: keep the
      // recorded conversation and open nothing. Dropping the record
      // here would create a second thread for the same person and
      // orphan the real one (Dec 12, 2026).
      console.error(`${TAG} existing thread fetch failed for ${user.id} (transient), conversation kept:`, fetchErr.message);
      // openFailed: the caller's message was NOT delivered; the DM
      // handler surfaces that instead of dropping it (B-5).
      return { thread: null, state, fresh: false, openFailed: true };
    }
    delete state.conversations[user.id];
  }
  const parent = await findParent(client);
  if (!parent || !parent.threads) return { thread: null, state, fresh: false, openFailed: true };
  let thread = null;
  try {
    thread = await parent.threads.create({
      name: threadNameFor(user.username),
      autoArchiveDuration: 10080,
      type: ChannelType.PublicThread,
      reason: 'Modmail conversation',
    });
  } catch (err) {
    // A failed create used to propagate to the message handler's
    // catch-all and the member's DM vanished with only a console
    // line (Dec 16, 2026, security hunt B-5). Report it as an open
    // failure so the caller can tell the member and alert staff.
    console.error(`${TAG} thread create failed for ${user.id}:`, err.message);
    return { thread: null, state, fresh: false, openFailed: true };
  }
  await deleteThreadNotification(parent, thread);
  // Staff are thread members from the moment the thread exists, so
  // the opening ping below lands and later replies show as unreads
  // (owner ruling, Dec 11, 2026). Best-effort: the ensure swallows
  // its own errors and never blocks the open.
  try {
    const guild = client.guilds && client.guilds.cache
      ? client.guilds.cache.get(config.guildId)
      : null;
    await ensureStaffInModmailThread(guild, thread);
  } catch { /* the open proceeds either way */ }
  state.conversations[user.id] = { threadId: thread.id, openedAt: Date.now(), openedBy };
  saveState(state);
  // Thread-open header embed: member, standing, past modmail
  // count. The standing lookup is best-effort: the header still
  // posts with whatever could be found.
  let standing = null;
  try {
    const guild = client.guilds.cache.get(config.guildId);
    if (guild) {
      try {
        const { getMembership } = require('./store');
        standing = (getMembership(guild.id) || {})[user.id] || null;
      } catch { /* standing is a nice-to-have on the header */ }
    }
  } catch { /* header posts without the extras */ }
  const headerEmbed = buildHeaderEmbed({
    user: {
      id: user.id,
      username: user.username,
      avatarUrl: typeof user.displayAvatarURL === 'function' ? user.displayAvatarURL() : undefined,
    },
    standing,
    history: modmailHistory(loadLog(), user.id),
  });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`modmail:close:${user.id}`).setLabel(TEXT.closeButton).setStyle(ButtonStyle.Danger),
  );
  await thread.send({ embeds: [headerEmbed], components: [row], allowedMentions: { parse: [] } });
  if (openedBy === 'user') {
    const owner = ownerId();
    if (owner) {
      // Owner user ping + Doorman role ping in the same message
      // (owner ruling, Dec 11, 2026, superseding the Dec 10
      // owner-only ping). The staff holders were added as thread
      // members above, so the role ping notifies for real.
      const roleId = doormanRoleId();
      await thread.send({
        content: TEXT.openedPing(owner, roleId, user.username),
        allowedMentions: roleId
          ? { users: [owner], roles: [roleId] }
          : { users: [owner] },
      }).catch(() => {});
    }
    // The one approved system-written user message: tell the user
    // they are in a modmail. Best-effort - a closed DM must not
    // break the thread side. Staff-opened conversations skip this.
    try {
      const guild = client.guilds.cache.get(config.guildId);
      await user.send({
        embeds: [buildOpenedDmEmbed({
          guildName: guild ? guild.name : undefined,
          guildIcon: guild && typeof guild.iconURL === 'function' ? guild.iconURL() : undefined,
        })],
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      console.error(`${TAG} opening DM failed for ${user.id}:`, err.message);
    }
  }
  logLine(user.id, 'system', `Conversation opened (by ${openedBy}).`);
  return { thread, state, fresh: true };
}

// The DM always goes out as the anonymous staff embed; the typed
// text is the body, word for word. Attachments ride along as files
// as well as in the embed, like a normal DM.
async function relayToUser(client, userId, text, { guild, attachments } = {}) {
  const user = await client.users.fetch(userId);
  const embed = buildStaffDmEmbed({
    guildName: guild ? guild.name : undefined,
    guildIcon: guild && typeof guild.iconURL === 'function' ? guild.iconURL() : undefined,
    text,
    attachments,
  });
  const files = (attachments || []).map((a) => a && a.url).filter(Boolean);
  await user.send({ embeds: [embed], files, allowedMentions: { parse: [] } });
}

// Post the closing embed + full transcript to the real Mod-Log
// channel. Best-effort by design: a Mod-Log failure is logged and
// the close still completes.
async function postCloseToModLog(client, { userId, username, openedAt, closedAt, closedBy }) {
  const channelId = modmailLogChannelId();
  if (!channelId) return false;
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel) return false;
    const entries = (loadLog()[userId] || []).filter(
      (e) => e && (!openedAt || !Number.isFinite(e.at) || e.at >= openedAt - 5000),
    );
    const transcript = buildTranscript({
      username, userId, entries, openedAt, closedAt, closedBy,
    });
    const safeName = String(username || userId).replace(/[^\w-]+/g, '_');
    const file = new AttachmentBuilder(Buffer.from(transcript, 'utf8'), {
      name: `modmail-${safeName}-${new Date(closedAt).toISOString().slice(0, 10)}.md`,
    });
    await channel.send({
      embeds: [buildClosingLogEmbed({ username, userId, openedAt, closedAt, closedBy })],
      files: [file],
      allowedMentions: { parse: [] },
    });
    return true;
  } catch (err) {
    console.error(`${TAG} Mod-Log close post failed for ${userId}:`, err.message);
    return false;
  }
}

// Shared close path (the Close button today): clear the open
// conversation, write the close line, and post the transcript to
// Mod-Log. Returns null when there was no open conversation. The
// state mutation itself runs inside mutateModmail (Dec 15, 2026,
// B11) so it can never be overwritten by an in-flight open's save;
// the slow follow-up work (transcript post) stays outside the
// queue so it never blocks other mutations.
async function closeConversation(client, userId, closedBy) {
  const removed = await mutateModmail(async () => {
    const state = loadState();
    const conv = state.conversations[userId];
    if (!conv) return null;
    const openedAt = conv.openedAt || null;
    delete state.conversations[userId];
    saveState(state);
    return { openedAt };
  });
  if (!removed) return null;
  const openedAt = removed.openedAt;
  logLine(userId, 'system', 'Conversation closed by staff.');
  let username = userId;
  try { username = (await client.users.fetch(userId)).username; } catch { /* keep the id */ }
  const closedAt = Date.now();
  await postCloseToModLog(client, {
    userId, username, openedAt, closedAt, closedBy: closedBy || 'Staff',
  });
  return { username, openedAt, closedAt };
}

// Replace a staff member's plain typed thread message with the red
// staff embed (reference-bot style). Delete first: if the delete
// fails, the original stays and NO mirror is posted, so a message
// is never doubled. Returns 'replaced' or 'kept'.
async function replaceWithStaffEmbed(message) {
  try {
    await message.delete();
  } catch (err) {
    console.error(`${TAG} staff message delete failed, keeping original:`, err.message);
    return 'kept';
  }
  const attachments = [...(message.attachments ? message.attachments.values() : [])];
  await message.channel.send({
    embeds: [buildStaffThreadEmbed({
      staffName: message.author.username,
      staffAvatar: typeof message.author.displayAvatarURL === 'function'
        ? message.author.displayAvatarURL() : undefined,
      text: message.content,
      attachments,
    })],
    allowedMentions: { parse: [] },
  });
  return 'replaced';
}

// ---- Panel ----------------------------------------------------------------
// The CC Rank Checklist / Reminders shape: ONE description, no
// fields - the body, a bold How-it-works heading, then the points
// as blank-line-separated ⛧ lines. The colour stays the house
// blood red: it is the modmail identity colour and matches the
// member-side DM embeds.
function panelPayload() {
  const embed = new EmbedBuilder()
    .setColor(STAFF_COLOR)
    .setTitle(TEXT.panelTitle)
    .setDescription(`${TEXT.panelBody}\n\n**${TEXT.panelHowTitle}**\n${TEXT.panelHow}`)
    .setFooter({ text: TEXT.panelFooter });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('modmail:start').setLabel(TEXT.startButton).setStyle(ButtonStyle.Primary),
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

// Boot entry: post the start panel in the Modmail channel; when it already
// exists, EDIT it so a presentation change actually lands on the
// live panel instead of only on a future repost.
async function ensureModmailPanel(client) {
  const parent = await findParent(client);
  if (!parent) return false;
  const state = loadState();
  if (state.panelMessageId) {
    try {
      const existing = await parent.messages.fetch(state.panelMessageId);
      await existing.edit(panelPayload());
      return true;
    } catch (err) {
      // Only a 10008 (Unknown Message) proves the panel is gone. A
      // transient error keeps the stored id and posts nothing -
      // treating it as gone duplicated the panel (Dec 12, 2026,
      // the panel class fix).
      if (!err || err.code !== 10008) {
        console.error(`${TAG} panel fetch failed (transient), stored id kept:`, err && err.message);
        return false;
      }
    }
  }
  const msg = await parent.send(panelPayload());
  // Persist the new panel id through the mutation queue with a
  // fresh load (Dec 15, 2026, B11): saving the copy loaded at the
  // top could overwrite a conversation opened or closed meanwhile,
  // and losing this id is what made a later boot post a duplicate
  // panel.
  await mutateModmail(async () => {
    const fresh = loadState();
    fresh.panelMessageId = msg.id;
    saveState(fresh);
  });
  return true;
}

// ---- Interactions -----------------------------------------------------------
// The Start button's answer: an ephemeral pop-up card in the house
// card style (the lookup/profile card shape) with Discord's own
// member picker attached. Pure payload builder: tests drive it.
function pickerPayload() {
  const embed = new EmbedBuilder()
    .setColor(STAFF_COLOR)
    .setTitle(TEXT.panelTitle)
    .setDescription(TEXT.pickBody)
    .setFooter({ text: TEXT.panelFooter });
  const row = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId('modmail:pick')
      .setPlaceholder(TEXT.pickPlaceholder)
      .setMinValues(1)
      .setMaxValues(1),
  );
  return { embeds: [embed], components: [row], ephemeral: true, allowedMentions: { parse: [] } };
}

// The start confirmation, as a card on both doors (panel flow and
// /modmail): who the modmail is with and where the thread lives.
// failed = the thread could not be opened at all.
function buildStartedCard({ username, threadId, failed } = {}) {
  const embed = new EmbedBuilder()
    .setColor(STAFF_COLOR)
    .setTitle(TEXT.panelTitle)
    .setTimestamp(new Date());
  if (failed) {
    embed.setDescription(`Could not open the modmail thread for ${username}.`);
  } else if (threadId) {
    embed.setDescription(`Modmail started with **${username}**: <#${threadId}>`);
  } else {
    embed.setDescription(`Modmail started with **${username}**. Reply in the thread under Modmail.`);
  }
  return embed;
}

async function handleModmailButton(interaction) {
  const [, action, userId] = interaction.customId.split(':');
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  if (action === 'start') {
    // Person first, typing optional: the picker pop-up comes up in
    // place; the first-message modal follows the pick.
    await interaction.reply(pickerPayload());
    return;
  }
  if (action === 'close' && userId) {
    const closed = await closeConversation(
      interaction.client, userId, interaction.user.username,
    );
    if (!closed) {
      await interaction.reply({ content: TEXT.closed('that member'), ephemeral: true });
      return;
    }
    const name = closed.username;
    await interaction.reply({ content: TEXT.closed(name) });
    const thread = interaction.channel;
    if (thread && thread.isThread()) {
      await thread.send({ embeds: [buildCloseEmbed(name)], allowedMentions: { parse: [] } }).catch(() => {});
      await thread.setArchived(true, 'Modmail closed').catch(() => {});
    }
  }
}

// The picker pop-up's answer: the member is already chosen, so the
// only typing left is the optional first message - a modal holding
// just that one field, the picked ID riding in its customId.
async function handleModmailSelect(interaction) {
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const targetId = interaction.values && interaction.values[0];
  if (!targetId) return;
  const msgInput = new TextInputBuilder()
    .setCustomId('message')
    .setLabel(TEXT.messageLabel)
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(1900);
  const modal = new ModalBuilder()
    .setCustomId(`modmail:start:${targetId}`)
    .setTitle(TEXT.modalTitle)
    .addComponents(new ActionRowBuilder().addComponents(msgInput));
  await interaction.showModal(modal);
}

async function handleModmailModal(interaction) {
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.customId.split(':')[2];
  const firstMessage = interaction.fields.getTextInputValue('message');
  if (!userId) {
    console.error(`${TAG} start modal submit carried no target id`);
    await interaction.reply({ content: 'Something went wrong. Try again.', ephemeral: true });
    return;
  }
  let member = null;
  try { member = await interaction.guild.members.fetch(userId); } catch { member = null; }
  if (!member) {
    await interaction.reply({ content: TEXT.badUser, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  // The first message is optional: with none, the thread just opens
  // and staff type in it - nothing is sent to the user yet.
  const hasFirstMessage = !!(firstMessage && firstMessage.trim());
  if (hasFirstMessage) {
    try {
      await relayToUser(interaction.client, userId, firstMessage, { guild: interaction.guild });
    } catch {
      await interaction.editReply({ content: TEXT.dmFailed });
      return;
    }
  }
  const { thread } = await openConversation(interaction.client, member.user, 'staff');
  if (hasFirstMessage) {
    logLine(userId, 'staff', firstMessage);
    if (thread) {
      await thread.send({
        embeds: [buildStaffThreadEmbed({
          staffName: interaction.user.username,
          staffAvatar: interaction.user.displayAvatarURL(),
          text: firstMessage,
        })],
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
  }
  await interaction.editReply({
    embeds: [buildStartedCard({ username: member.user.username, threadId: thread ? thread.id : null, failed: !thread })],
  });
}

// ---- Message relay ------------------------------------------------------------
// One entry for every MessageCreate: DMs to the bot open/relay into
// the user's thread; owner posts inside an open modmail thread relay
// out to the user's DMs. Everything else is ignored.
async function handleModmailMessage(message) {
  try {
    if (message.author.bot) return;
    // User DM to the bot: mirrored into the thread as a gold embed
    // with the user as author, like the reference bots.
    if (message.channel.type === ChannelType.DM) {
      if (ownerId() && message.author.id === ownerId()) return; // the owner DMs people directly, not via the bot
      // Dec 16, 2026 (full audit): a DM starting with the text-command
      // prefix is a card command, not a modmail - the showoff router
      // answers those. Without this filter, !kc in a DM ALSO opened a
      // staff thread and pinged Doorman + the owner.
      const rawText = String(message.content || '').trimStart();
      if (rawText.startsWith('!') || rawText.startsWith('/!')) return;
      const attachments = [...message.attachments.values()];
      const text = relayText(message.content, attachments);
      if (!text) return;
      const { thread, openFailed } = await openConversation(message.client, message.author, 'user');
      if (!thread) {
        // B-5 (Dec 16, 2026): never drop a member's DM in silence.
        // Tell them it did not reach staff, note it in the
        // transcript, and alert Bot Health (alertHealth throttles
        // per key, so an outage cannot spam the channel).
        if (openFailed) {
          await message.author.send({ content: TEXT.openFailedDmBody }).catch(() => {});
          logLine(message.author.id, 'system', 'Modmail thread could not be opened; this message was not delivered and the member was sent the failure notice.');
          await alertHealth(message.client, 'modmail-open-failed', `Modmail: a member's DM could not be opened into a thread (user ${message.author.id}). The message was not delivered; the member was sent the failure notice.`).catch(() => {});
        }
        return;
      }
      const embed = buildUserRelayEmbed({
        user: {
          id: message.author.id,
          username: message.author.username,
          avatarUrl: message.author.displayAvatarURL(),
        },
        text: message.content,
        attachments,
      });
      const files = attachments.map((a) => a.url).filter(Boolean);
      await thread.send({ embeds: [embed], files, allowedMentions: { parse: [] } });
      logLine(message.author.id, 'user', text);
      return;
    }
    // Staff typing inside a modmail thread: relayed to the user as
    // the anonymous red staff embed.
    if (!message.channel.isThread || !message.channel.isThread()) return;
    if (message.channel.parentId !== parentChannelId()) return;
    const state = loadState();
    const found = conversationForThread(state, message.channel.id);
    if (!found) {
      // A staff message in a thread no open conversation points at
      // (an orphaned duplicate, or a closed conversation): it relays
      // nowhere. Say so IN the thread instead of dropping it
      // silently - the staffer can copy their words into the live
      // thread (Dec 12, 2026, audit must-fix).
      const orphanText = relayText(message.content, [...message.attachments.values()]);
      if (orphanText && canUse(message.member)) {
        console.error(`${TAG} relay dropped: no conversation recorded for thread ${message.channel.id}`);
        await message.channel.send({
          content: '⚠️ This thread is not the recorded modmail thread for anyone — the message above was **not** sent to the member. If this is a duplicate thread, copy your message into the live one.',
          allowedMentions: { parse: [] },
        }).catch((e) => console.error(`${TAG} orphan notice failed:`, e.message));
      }
      return;
    }
    const attachments = [...message.attachments.values()];
    const text = relayText(message.content, attachments);
    if (!text) return;
    if (!shouldRelayThreadMessage({ staff: canUse(message.member), isBot: false, content: message.content })) return;
    await relayToUser(message.client, found.userId, message.content, {
      guild: message.guild,
      attachments,
    });
    logLine(found.userId, 'staff', text);
    // Reference-bot style: the plain typed message is replaced in
    // the thread by the red staff embed (real staff identity on
    // this side; the DM side stays anonymous). A failed delete
    // keeps the original and skips the mirror - never doubled.
    await replaceWithStaffEmbed(message).catch((err) => {
      console.error(`${TAG} staff mirror failed:`, err.message);
    });
  } catch (err) {
    console.error(`${TAG} relay failed:`, err.message);
  }
}

// ---- Slash command --------------------------------------------------------
// /modmail <user> [message]: the staff-side start the owner pictured.
// Creates (or reuses) the user's thread under the Modmail channel; when a
// first message is given it is relayed to the user word for word,
// otherwise the thread just opens and staff type in it.
async function modmailCommand(interaction) {
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const target = interaction.options.getUser('user');
  const firstMessage = interaction.options.getString('message');
  let member = null;
  try { member = await interaction.guild.members.fetch(target.id); } catch { member = null; }
  if (!member) {
    await interaction.reply({ content: TEXT.badUser, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  if (firstMessage) {
    try {
      await relayToUser(interaction.client, target.id, firstMessage, { guild: interaction.guild });
    } catch {
      await interaction.editReply({ content: TEXT.dmFailed });
      return;
    }
  }
  const { thread } = await openConversation(interaction.client, target, 'staff');
  if (firstMessage) {
    logLine(target.id, 'staff', firstMessage);
    if (thread) {
      await thread.send({
        embeds: [buildStaffThreadEmbed({
          staffName: interaction.user.username,
          staffAvatar: interaction.user.displayAvatarURL(),
          text: firstMessage,
        })],
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
  }
  await interaction.editReply({
    embeds: [buildStartedCard({
      username: target.username,
      threadId: thread ? thread.id : null,
      failed: !thread,
    })],
  });
}

// No slash commands: /modmail was removed in the Dec 14, 2026
// restructure (owner order); the Modmail panel's Start modmail
// picker is the only door. modmailCommand stays for the tests and
// shares its card with the picker flow.
const commands = [];

module.exports = {
  TEXT,
  STAFF_COLOR,
  USER_COLOR,
  NOTE_PREFIX,
  canUse,
  commands,
  shouldRelayThreadMessage,
  relayText,
  threadNameFor,
  conversationForThread,
  modmailLogChannelId,
  modmailHistory,
  buildTranscript,
  buildOpenedDmEmbed,
  buildClosingLogEmbed,
  buildStaffDmEmbed,
  buildStaffThreadEmbed,
  buildUserRelayEmbed,
  buildHeaderEmbed,
  buildCloseEmbed,
  replaceWithStaffEmbed,
  closeConversation,
  doormanRoleId,
  THREAD_ADD_EXCLUDED_USER_IDS,
  ensureStaffInModmailThread,
  ensureModmailPanel,
  panelPayload,
  pickerPayload,
  buildStartedCard,
  resolveStartTarget,
  candidateLines,
  handleModmailButton,
  handleModmailSelect,
  handleModmailModal,
  handleModmailMessage,
  openConversation,
  modmailCommand,
};
