// CUTOVER NOTE (merge session 2, Dec 20, 2026): every NEW
// conversation now opens on the one conversation engine
// (src/conversations/conversations.js), threads under Contact Staff. This module
// keeps working for the conversations already recorded in
// data/modmail.json when the merge shipped - they relay and close
// here until they close (the owner's ruling, Dec 19, 2026: "threads open
// at the switch finish on the system that opened them"). The router
// (conversations.handleMessage) only hands this module a DM from a
// member with an old record, or a message inside a Modmail-channel
// thread. The embed builders below are shared with the engine (one
// copy), and the staff thread-add now lives in the engine (one copy).
//
// Modmail (owner ruling, Dec 10, 2026): the standard modmail pattern
// (ModMail/modmailbot and friends), kept lean. A conversation is one
// thread per user under the Modmail channel
// (config.modmail.parentChannelId; it got its own channel on
// Dec 10, 2026 - before that the threads lived under Mod-And-Notes,
// which is where config.channels.modLog points - it is NOT the
// Mod-Log channel).
// Messages the user DMs to the bot land in their thread; messages
// staff type in the thread are relayed to the user's DMs by the
// bot, so the conversation never touches a staff member's personal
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
// embed (TEXT.openedDmBody, the owner's signed wording, Dec 19, 2026)
// telling them they are in a modmail. Staff-opened conversations send no opening DM - the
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
// (UserSelectMenu) attached. The pick used to open a modal holding
// the optional first message; at the owner's word (Dec 26, 2026)
// the form is gone and the pick answers with a confirm card naming
// the member instead, and the confirm opens the thread (the live
// door is the conversation engine's start door in
// conversations.js). Every answer and error in the flow is an
// ephemeral pop-up in place - the flow itself posts nothing
// publicly (the thread it opens is the product). The panel picker
// is the only start door. The removed /modmail slash handler and the name/RSN
// text resolver were archived on Dec 19, 2026 (modmail pass
// session 2, class 17) in src/modmail-archive.js - kept for the
// record per the archive-don't-delete rule, wired to nothing.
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
  ContainerBuilder,
  EmbedBuilder,
  FileBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  MessageReferenceType,
  SectionBuilder,
  SeparatorBuilder,
  SlashCommandBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  UserSelectMenuBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { atomicWrite, loadJsonSafe, loadJsonPlain, storeExists, addStoreChangeListener } = require('../store');
const { alertHealth } = require('../bot-health');
const { isStaff, deleteThreadNotification, clampDesc, DAY_MS, messageHasPicture, isCardStyle } = require('../utils');
// The one thread-add copy and the signed member-facing wording live
// in the conversation engine (merge session 2, Dec 20, 2026).
const conversations = require('./conversations');
// The shared header door (Dec 27, 2026: this panel's own copies of
// the pin and header helpers folded onto the one home).
const panelHeader = require('../staff/panel-header');
const layouts = require('../layouts');

const TAG = '[modmail]';
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'modmail.json');
const LOG_FILE = path.join(__dirname, '..', '..', 'data', 'modmail-log.json');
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
  startButton: 'Start Modmail',
  openButton: 'Open Modmails',
  waitingNone: 'No Conversations Waiting.',
  waitingUnavailable: 'The Waiting Count Is Unavailable Right Now.',
  // The dashboard rebuild (Dec 26, 2026): counts at the top, the
  // waiting list under them, in the Mod-And-Notes dashboard's
  // shape. The counts name exactly what the records prove.
  dashWaitingNow: (n) => `Waiting Now: **${n}**`,
  dashOpenedWeek: (n) => `Opened In The Last 7 Days: **${n}**`,
  dashClosedWeek: (n) => `Closed In The Last 7 Days: **${n}**`,
  dashWaitingTitle: 'Waiting',
  dashWaitingLine: (name, lane, waited) => (lane
    ? `${name} · ${lane} · Waiting ${waited}`
    : `${name} · Waiting ${waited}`),
  // The panel split (Dec 26, 2026, the owner's order "Build both
  // panels that way"): the panel leads with the waiting count as
  // the big number and the week's counts shrink to one small line
  // at the bottom. The small line's short form (the picture's foot
  // has room for one line); the text render keeps the full count
  // lines in the same small line.
  dashHeroLine: (n) => `# ${n} Waiting Now`,
  dashWeekShort: (opened, closed) => `Opened This Week: ${opened} · Closed This Week: ${closed}`,
  dashMoreWaiting: (n) => `+${n} More Waiting`,
  cardOpenedWeek: 'Opened This Week',
  cardClosedWeek: 'Closed This Week',
  staffStarted: 'Staff-Started',
  closeButton: 'Close',
  modalTitle: 'Start modmail',
  pickBody: 'Pick a member below. You confirm the pick, then the thread opens under Modmail.',
  pickPlaceholder: 'Pick a member',
  messageLabel: 'First message (optional)',
  // The confirm step that replaced the first-message form at the
  // owner's word (Dec 26, 2026): the pick ends in this question,
  // naming the person, and the confirm opens the thread.
  startConfirm: (name) => `Are you sure you want to message **${name}**? The modmail thread opens, and you type in it. Nothing is sent to them until you do.`,
  startConfirmYes: 'Yes, Message Them',
  startCancelled: 'Cancelled. No modmail was opened.',
  staffOnly: 'Only staff can use modmail.',
  // Staff pick members with Discord's picker and never type an ID
  // (the typed-ID door is gone), so this names what actually
  // happened: the picked member could not be fetched (Dec 19,
  // 2026, modmail pass session 2, class 19).
  badUser: 'That member could not be found. They may have just left the server.',
  // Staff-side thread notices for the failure paths (Dec 19, 2026,
  // modmail pass session 2): a relay that fails must say so where
  // staff can see it, never just vanish.
  dmNotDelivered: '⚠️ That message was **not** delivered to the member. Their DMs may be closed, or the send failed. It is not in their inbox.',
  notRelayable: '⚠️ That message type (sticker, forward, or poll) cannot be relayed on its own. Type the words out and they will go through.',
  closedNone: (name) => `There is no open modmail with ${name} to close.`,
  dmFailed: 'Could not DM them. They may have DMs from server members turned off. Nothing was sent.',
  dmAuthor: 'Oath Forsaken Staff',
  // The ONE system-written user message, sent only when the user
  // opens the conversation by DMing the bot. The owner's signed wording
  // (Dec 19, 2026), held once in the conversation engine.
  openedDmBody: conversations.SIGNED.openedDm,
  // Sent when a member's DM could not be delivered, so the message
  // is never dropped in silence (security hunt B-5, Dec 16, 2026).
  // The owner's signed wording (Dec 19, 2026), held once in the engine.
  openFailedDmBody: conversations.SIGNED.failureNotice,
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

// Thread-add exclusion (owner ruling, Dec 11, 2026): the user IDs
// in MODMAIL_THREAD_ADD_EXCLUDED_USER_IDS (env, surfaced as
// config.modmail.threadAddExcludedUserIds) are never added to a
// modmail thread by the staff auto-add below, even while they hold
// a staff role. The excluded person keeps their staff standing;
// this governs only the thread adds, applied by user ID so
// it holds for both of their accounts.
// One list, held in the conversation engine (merge session 2): this
// is the same Set object, not a second read of the config.
const THREAD_ADD_EXCLUDED_USER_IDS = conversations.THREAD_ADD_EXCLUDED_USER_IDS;

function parentChannelId() {
  // ONLY the modmail key. This used to fall back to
  // config.channels.modLog (Mod-And-Notes) - the known trap the
  // header warns about: if the modmail key were ever dropped or
  // renamed, threads, the relay filter, and the panel would all
  // quietly move to Mod-And-Notes. Fail closed instead (Dec 19,
  // 2026, modmail pass session 2, class 18): no key, no parent,
  // opens fail with the member notice and the panel does not post.
  return (config.modmail && config.modmail.parentChannelId) || null;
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

// The message text the user receives: exactly what the staff
// member typed, plus any attachment URLs on their own lines.
function relayText(content, attachments) {
  const urls = (attachments || []).map((a) => a && a.url).filter(Boolean);
  const base = typeof content === 'string' ? content : '';
  return urls.length ? [base, ...urls].filter(Boolean).join('\n') : base;
}

// Staff type emoji the way Discord's own box teaches them: a
// :name: shortcode. In a DM that text stays literal - the member
// saw the plain words ":catblep:" instead of the emoji (owner
// report, Dec 27, 2026) - because nothing on the relay ever
// swapped the shortcode for the guild's real emoji markup. The
// swap happens here, at the send points only: a :name: whose name
// matches a guild emoji becomes that emoji's markup (<:name:id>,
// <a:name:id> when animated); a name the guild does not hold
// stays exactly as typed, and markup already written out passes
// through untouched. The transcript log keeps the typed words;
// only what is sent is resolved. Pure: tests drive this.
function resolveEmojiShortcodes(text, emojis) {
  if (typeof text !== 'string' || !text) return text;
  const byName = new Map();
  for (const e of emojis || []) {
    if (e && e.name && e.id) byName.set(String(e.name), e);
  }
  if (!byName.size) return text;
  // Split out markup already written in full so its inner
  // :name: is never mistaken for a fresh shortcode.
  return text.split(/(<a?:[A-Za-z0-9_]+:\d+>)/g).map((part, i) => {
    if (i % 2 === 1) return part;
    return part.replace(/:([A-Za-z0-9_]{2,32}):/g, (whole, name) => {
      const e = byName.get(name);
      return e ? `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` : whole;
    });
  }).join('');
}

// The same swap, reading the emoji set off a guild object (its
// cache is the guild's standing set). No guild, no swap.
function resolveGuildEmojis(text, guild) {
  try {
    const cache = guild && guild.emojis && guild.emojis.cache;
    if (!cache || !cache.size) return text;
    return resolveEmojiShortcodes(text, [...cache.values()]);
  } catch { return text; }
}

// Text for a message whose own content relays as empty: a forwarded
// message (its words live in the message snapshot, not in content),
// a sticker, or a poll. Returns '' when the message carries nothing
// relayable at all. (Dec 19, 2026, modmail pass session 2, class
// 5: these used to be dropped in silence by the empty-text return.)
function relayFallbackText(message) {
  try {
    const snaps = message && message.messageSnapshots;
    const first = snaps && typeof snaps.first === 'function' ? snaps.first() : null;
    if (first) {
      const urls = [...(first.attachments ? (typeof first.attachments.values === 'function' ? first.attachments.values() : first.attachments) : [])]
        .map((a) => a && a.url).filter(Boolean);
      const base = typeof first.content === 'string' ? first.content : '';
      const joined = [base, ...urls].filter(Boolean).join('\n');
      if (joined) return joined;
    }
    const stickers = message && message.stickers;
    const sticker = stickers && typeof stickers.first === 'function' ? stickers.first() : null;
    if (sticker && sticker.name) return `[Sticker: ${sticker.name}]`;
    const poll = message && message.poll;
    const question = poll && poll.question && typeof poll.question.text === 'string' ? poll.question.text : '';
    if (question) return `[Poll: ${question}]`;
  } catch { /* fall through to empty */ }
  return '';
}

// ---- Forwarded messages ------------------------------------------------
// A forwarded message carries a snapshot of the original: the
// library rebuilds the original as a Message on the snapshot
// (reference ids filled in), and Message#forward posts a true
// forward of it into another channel. Until Dec 25, 2026 a member
// who forwarded a message into the conversation hit the flattened
// fallback at best and a dead end at worst; the relay now carries
// the forward itself, and only a failed forward falls back to the
// flattened words, so the message is never lost either way.
function forwardSourceOf(message) {
  try {
    if (!message || !message.reference || message.reference.type !== MessageReferenceType.Forward) return null;
    const snaps = message.messageSnapshots;
    const first = snaps && typeof snaps.first === 'function' ? snaps.first() : null;
    return first || null;
  } catch { return null; }
}

// Post the forwarded original into the thread as a native forward.
// Returns true when the forward landed; false when there is no
// forward to carry or Discord refused it (the caller then relays
// the flattened words instead). A native forward carries no card
// wrapper and no mentions of its own: Discord sets that shape, and
// the relay's own posts keep the card style and the no-ping rule.
async function relayForwardToThread(message, thread) {
  const source = forwardSourceOf(message);
  if (!source || typeof source.forward !== 'function' || !thread) return false;
  try {
    await source.forward(thread);
    return true;
  } catch (err) {
    console.error(`${TAG} forward relay failed, flattened relay used:`, err.message);
    return false;
  }
}

// Whether a message carries anything at all (sticker, forward,
// poll, embed) even when no text can be relayed from it - the line
// between "nothing to relay" and "something arrived that could not
// be delivered", which must never be silent.
function messageHasContent(message) {
  if (!message) return false;
  if (message.stickers && message.stickers.size) return true;
  if (message.messageSnapshots && message.messageSnapshots.size) return true;
  if (message.poll) return true;
  if (message.embeds && message.embeds.length) return true;
  return false;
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
    .setTimestamp(new Date());
  // No "(no text)" placeholder (Dec 19, 2026, modmail pass
  // session 2, class 12): when the picture carries the message the
  // description is simply left off. The placeholder stays only as
  // the last resort for a message with neither words nor an image,
  // which current callers never produce.
  // Clamped (merge session 2, inventory: long messages always
  // failed): a message near Discord's 4,000-character cap plus its
  // attachment links went over the embed description limit, and the
  // identical retry failed identically.
  if (body) embed.setDescription(clampDesc(body));
  else if (!image) embed.setDescription('(no text)');
  if (footerText) embed.setFooter({ text: footerText });
  if (image) embed.setImage(image.url);
  return embed;
}

// The DM a user receives. Anonymous by default: the author is the
// shared staff name and the card carries no picture (owner ruling,
// Dec 26, 2026: member-side cards carry no picture). A caller
// passes a staff identity only when the conversation's own
// reply-as setting names the replier (the engine's dmAuthorFor):
// then the author is the replier's own name, bare, with no
// shared-name framing after it, and the author icon is the
// replier's own profile picture, which the card builder stands
// in the corner picture slot (owner ruling, Dec 26, 2026: a
// named reply should look like the staff member talking, their
// little profile picture on the message, and the shared staff
// name comes off when it is them). The corner slot is the one
// the server icon was removed from the same day; the anonymous
// card still carries no picture. The card's foot carries the
// time alone: the author line already names who is speaking,
// so the server name does not ride a second time in the footer
// (owner ruling, Dec 27, 2026).
function buildStaffDmEmbed({ text, attachments, authorName, authorIcon } = {}) {
  return makeRelayEmbed({
    color: STAFF_COLOR,
    authorName: authorName || TEXT.dmAuthor,
    authorIcon: authorIcon || undefined,
    text,
    attachments,
  });
}

// The same staff message as it appears inside the staff thread
// (first message sent from the panel flow): staff side keeps the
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

// Live reader for callers outside this module (Member 360 card):
// the same history the thread header shows, read through this
// module's own log loader so there is one reader of the log file.
function modmailHistoryFor(userId) {
  return modmailHistory(loadLog(), userId);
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
    `Closed by: ${closerName(closedBy)}`,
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
// Author is the server, like every user-side modmail embed, and
// carries no icon, so the card shows no corner picture (owner
// ruling, Dec 26, 2026). No footer: the foot carries the time
// alone, the author line already names the server (owner
// ruling, Dec 27, 2026).
function buildOpenedDmEmbed({ guildName } = {}) {
  return new EmbedBuilder()
    .setColor(STAFF_COLOR)
    .setAuthor({ name: guildName || 'Oath Forsaken' })
    .setDescription(TEXT.openedDmBody)
    .setTimestamp(new Date());
}

// A closer's name as plain text. The embed builder refuses anything
// that is not a string, so a caller that handed over a user object
// lost the whole Mod-Log post ("Received one or more errors", Dec 21,
// 2026).
function closerName(v) {
  const name = v && typeof v === 'object' ? (v.username || v.tag || v.id) : v;
  return String(name || 'Staff').slice(0, 1024);
}

// The closing embed posted to Mod-Log with the transcript attached.
function buildClosingLogEmbed({ username, userId, openedAt, closedAt, closedBy } = {}) {
  return new EmbedBuilder()
    .setColor(STAFF_COLOR)
    .setTitle(TEXT.closedLogTitle)
    .setDescription('Full transcript attached.')
    .addFields(
      { name: 'Member', value: userId ? `<@${userId}>` : 'Unknown', inline: true },
      { name: 'User ID', value: userId ? String(userId) : 'Unknown', inline: true },
      { name: 'Closed by', value: closerName(closedBy), inline: true },
      { name: 'Opened', value: tsField(openedAt), inline: true },
      { name: 'Closed', value: tsField(closedAt), inline: true },
      { name: '\u200b', value: '\u200b', inline: true },
    );
}

// The thread-open header: who this conversation is with, at a
// glance. Trimmed to the essentials (owner ruling, Dec 11, 2026):
// the member, their standing, and the past modmail count - no
// user ID, dates, or role list. Pure: callers pass plain shapes.
function buildHeaderEmbed({ user, standing, history, standingFailed, showLastClose = false } = {}) {
  const embed = new EmbedBuilder()
    .setColor(USER_COLOR)
    .setTitle(TEXT.headerTitle)
    .setAuthor({ name: user ? user.username : 'Member', iconURL: (user && user.avatarUrl) || undefined })
    .setDescription(TEXT.headerHint)
    .addFields(
      { name: 'Member', value: user ? `<@${user.id}>` : 'Unknown', inline: true },
      {
        // A failed lookup must not read as "no record" (Dec 19,
        // 2026, modmail pass session 2, class 13): the membership
        // read throws on a corrupt file, and staff were shown a
        // stranger's header for a full member.
        name: 'Standing',
        value: standingFailed
          ? 'Lookup failed'
          : standing && standing.standing
            ? `${standing.standing}${Number.isFinite(Number(standing.at)) && Number(standing.at) > 0 ? ` since <t:${Math.floor(Number(standing.at) / 1000)}:D>` : ''}`
            : 'No record',
        inline: true,
      },
      {
        // Same distinction for the history (class 14): a
        // quarantined transcript log reads as unavailable, never
        // as a false "None". Callers pass history: null when the
        // log could not be read.
        name: 'Past modmails',
        value: history === null
          ? 'Log unavailable'
          : history && history.count > 0
            ? `${history.count}${showLastClose && Number.isFinite(history.lastClosedAt) && history.lastClosedAt > 0 ? `, last closed <t:${Math.floor(history.lastClosedAt / 1000)}:D>` : ''}`
            : 'None',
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

// ---- Card style (Components V2, Surface 12, Dec 25, 2026) ----------------
// Every embed builder above stays the single source of its words.
// embedToCardPayload turns a builder's JSON into the new-style
// payload: one house-red container, the title (or the author name)
// as the heading, the description as text, the fields as labelled
// lines, a first image in the gallery slot, the footer and the
// timestamp as a small line at the foot, and any rows the caller
// hands over inside the frame under a divider. Where the embed
// carries a picture beside its words (the author's icon, or the
// thumbnail), the picture stands as the Section thumbnail at
// Medium Responsive (2 in Discord's size table: Large Responsive
// 0, Large 1, Medium Responsive 2, Medium 3, Small 4): at medium
// it reads clearly beside the words on a wide screen, and the
// responsive value shrinks it on its own when the message has
// less room, such as on a phone, so the words keep the room. The
// installed discord.js (14.27.0) exposes no size setter on
// ThumbnailBuilder, so the value rides the builder's data, the
// pass-through surfaces 9 and 10 proved by Discord's read-back.
const HOUSE_RED = STAFF_COLOR;
const THUMBNAIL_SIZE_MEDIUM_RESPONSIVE = 2;

// One text block holds at most 4,000 characters in the new style;
// a relay body clamped to the old embed limit can run past it, so
// a long part stands as consecutive blocks of at most 4,000.
function textBlocks(text) {
  const s = String(text);
  const out = [];
  for (let i = 0; i < s.length; i += 4000) out.push(s.slice(i, i + 4000));
  return out.length ? out : [''];
}

function embedJson(embedOrJson) {
  return embedOrJson && typeof embedOrJson.toJSON === 'function'
    ? embedOrJson.toJSON()
    : (embedOrJson || {});
}

function cardHeadTexts(json, authorWithTitle) {
  const headTexts = [];
  if (json.title) headTexts.push(`## ${json.title}`);
  if (json.author && json.author.name && (!json.title || authorWithTitle)) {
    headTexts.push(`**${json.author.name}**`);
  }
  return headTexts;
}

// The body exactly as the card shows it ('' when it shows none).
// The new style caps a whole message at 4,000 text characters: a
// body clamped to the old embed limit (4,096) is cut to fit the
// frame, heading, fields, and foot included, and marked with the
// same ellipsis the embed clamp used.
function cardDescription(json, { authorWithTitle = false, leadText = null } = {}) {
  if (!json.description) return '';
  let desc = String(json.description);
  let fixedLen = cardHeadTexts(json, authorWithTitle).join('').length + 16 + (leadText ? String(leadText).length : 0);
  for (const f of json.fields || []) fixedLen += String((f && f.name) || '').length + String((f && f.value) || '').length + 5;
  if (json.footer && json.footer.text) fixedLen += String(json.footer.text).length + 24;
  const room = 4000 - fixedLen;
  if (desc.length > room) desc = room > 1 ? `${desc.slice(0, room - 1)}…` : '';
  return desc;
}

function embedToCardPayload(embedOrJson, { rows = [], authorWithTitle = false, leadText = null } = {}) {
  const json = embedJson(embedOrJson);
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  const headTexts = cardHeadTexts(json, authorWithTitle);
  const desc = cardDescription(json, { authorWithTitle, leadText });
  if (desc) headTexts.push(desc);
  // A lead line (a ping line, a signed first line) rides as the
  // frame's first text: the new style forbids a message content
  // field beside the flag, so nothing in this lane pairs one with
  // a card payload.
  if (leadText) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(String(leadText)));
  }
  const thumbUrl = (json.thumbnail && json.thumbnail.url)
    || (json.author && json.author.icon_url) || null;
  if (thumbUrl && headTexts.length) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(...headTexts.flatMap((t) => textBlocks(t).map((b) => new TextDisplayBuilder().setContent(b))))
        .setThumbnailAccessory(new ThumbnailBuilder({
          media: { url: thumbUrl },
          size: THUMBNAIL_SIZE_MEDIUM_RESPONSIVE,
        })),
    );
  } else {
    for (const t of headTexts) {
      for (const b of textBlocks(t)) {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(b));
      }
    }
  }
  if (json.image && json.image.url) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(json.image.url)),
    );
  }
  for (const field of json.fields || []) {
    const name = String((field && field.name) || '').replace(/\u200b/g, '').trim();
    const value = String((field && field.value) || '').replace(/\u200b/g, '').trim();
    if (!name && !value) continue; // the classic blank spacer field
    for (const b of textBlocks(`**${field.name}**\n${field.value}`)) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(b));
    }
  }
  if (rows.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...rows);
  }
  const foot = [];
  if (json.footer && json.footer.text) foot.push(String(json.footer.text));
  if (json.timestamp) {
    const ms = Date.parse(json.timestamp);
    if (Number.isFinite(ms)) foot.push(`<t:${Math.floor(ms / 1000)}:R>`);
  }
  if (foot.length) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${foot.join(' • ')}`));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

// The mirrors and the lane's other posts, in the new style. Each
// reads its words back from the embed builder of the same name.
//
// Stored layouts (src/layouts): each card below goes out through
// the layout store under its Menu Forge surface name. With no
// stored layout the built card is returned unchanged; with one,
// its [Slot] markers are filled from the same values the built
// card shows (cardSlots reads them back off the embed, so the two
// cannot drift).
const LAYOUT = {
  openedDm: 'Modmail — Opening DM',
  closedDm: 'Modmail — Closing DM',
  header: 'Modmail — Thread Header',
  kindCard: 'Modmail — Kind Card',
  toStaff: 'Modmail — Message Mirror to Staff',
  toMember: 'Modmail — Message Mirror to Member',
  staffThread: 'Modmail — Staff Thread Mirror',
  closePost: 'Modmail — Close Post',
  closingLog: 'Modmail — Mod-Log Closing Post',
  transcriptPost: 'Modmail — Mod-Log Transcript Post',
  picker: 'Modmail — Person Picker',
  started: 'Modmail — Started Card',
  startConfirm: 'Modmail — Start Modmail Confirm Card',
};

// The unix seconds the card's foot shows (<t:..:R>), or undefined.
function embedUnix(json) {
  const ms = Date.parse(json && json.timestamp);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}
const msUnix = (ms) => (Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : undefined);

// Only the slots that carry a value: an unknown one stays as
// written in the layout and is logged once by the store.
function liveSlots(slots) {
  const out = {};
  for (const [k, v] of Object.entries(slots)) if (v !== undefined && v !== null) out[k] = v;
  return out;
}

// The slots every relay-style card shares: who speaks, the words
// exactly as the card shows them, the corner (or gallery) picture
// and the time on the foot.
function relaySlots(json, opts, nameSlot) {
  return {
    [nameSlot]: json.author && json.author.name,
    Message: cardDescription(json, opts),
    Picture: (json.thumbnail && json.thumbnail.url) || (json.author && json.author.icon_url) || undefined,
    Date: embedUnix(json),
  };
}

function buildUserRelayPayload(args = {}) {
  const embed = buildUserRelayEmbed(args);
  const json = embed.toJSON();
  return layouts.applyLayout(LAYOUT.toStaff, embedToCardPayload(embed), {
    slots: liveSlots({ ...relaySlots(json, {}, 'Member name'), 'User ID': args.user ? String(args.user.id) : undefined }),
  });
}
function staffThreadCard(embed, extra = {}) {
  const json = embedJson(embed);
  return layouts.applyLayout(LAYOUT.staffThread, { ...embedToCardPayload(embed), ...extra }, {
    slots: liveSlots(relaySlots(json, {}, 'Staff name')),
  });
}
function buildStaffThreadPayload(args = {}) {
  return staffThreadCard(buildStaffThreadEmbed(args));
}
function buildStaffDmPayload(args = {}, opts = {}) {
  const embed = buildStaffDmEmbed(args);
  const built = embedToCardPayload(embed, opts);
  // The layout pictures the plain reply: a first reply carrying
  // the signed lead line keeps the built card, so the line is
  // never lost.
  if (opts.leadText) return built;
  const json = embed.toJSON();
  return layouts.applyLayout(LAYOUT.toMember, built, {
    slots: liveSlots({
      Message: cardDescription(json, opts),
      Picture: json.image ? json.image.url : undefined,
      Date: embedUnix(json),
    }),
  });
}
// The header row's thread id, read off its Close button.
function headerThreadId(rows) {
  for (const row of rows || []) {
    const data = row && typeof row.toJSON === 'function' ? row.toJSON() : row;
    for (const c of (data && data.components) || []) {
      const m = /^conv:close:(.+)$/.exec(String(c.custom_id || ''));
      if (m) return m[1];
    }
  }
  return undefined;
}
function headerReplyAsLabel(rows) {
  for (const row of rows || []) {
    const data = row && typeof row.toJSON === 'function' ? row.toJSON() : row;
    for (const c of (data && data.components) || []) {
      if (/^conv:replyas:/.test(String(c.custom_id || ''))) return c.label;
    }
  }
  return null;
}
function buildHeaderPayload(args = {}, rows = []) {
  const embed = buildHeaderEmbed(args);
  const built = embedToCardPayload(embed, { rows, authorWithTitle: true });
  // The layout pictures the anonymous setting (its Replying As
  // button reads Staff): a named setting keeps the built header,
  // so the button never shows the wrong setting.
  const replyAs = headerReplyAsLabel(rows);
  if (replyAs && replyAs !== 'Replying As: Staff') return built;
  const json = embed.toJSON();
  const { user, standing, history, standingFailed } = args;
  return layouts.applyLayout(LAYOUT.header, built, {
    // Re-sent and edited in place on a Replying As change.
    editsInPlace: true,
    slots: liveSlots({
      'Member name': json.author && json.author.name,
      Picture: (json.thumbnail && json.thumbnail.url) || undefined,
      'User ID': user ? String(user.id) : undefined,
      Standing: standingFailed ? 'Lookup failed' : (standing && standing.standing ? String(standing.standing) : 'No record'),
      // The standing's own date and the last close's date fill under
      // their own names, on the same conditions the embed prints
      // them; [Date] is the footer's own time.
      'Standing since': standing && Number.isFinite(Number(standing.at)) && Number(standing.at) > 0
        ? Math.floor(Number(standing.at) / 1000) : undefined,
      Count: history === null ? 'Log unavailable' : (history && history.count > 0 ? history.count : 'None'),
      'Last closed date': args.showLastClose && history && Number.isFinite(history.lastClosedAt) && history.lastClosedAt > 0
        ? Math.floor(history.lastClosedAt / 1000) : undefined,
      'Thread ID': headerThreadId(rows),
      Date: embedUnix(json),
    }),
  });
}
function buildClosePayload(name) {
  const embed = buildCloseEmbed(name);
  return layouts.applyLayout(LAYOUT.closePost, embedToCardPayload(embed), {
    slots: liveSlots({ 'Member name': name, Date: embedUnix(embed.toJSON()) }),
  });
}
function closingLogSlots({ userId, openedAt, closedAt, closedBy } = {}) {
  return liveSlots({
    'User ID': userId ? String(userId) : undefined,
    'Staff name': closerName(closedBy),
    'Opened date': msUnix(openedAt),
    Date: msUnix(closedAt),
  });
}
function buildClosingLogPayload(args = {}) {
  return layouts.applyLayout(LAYOUT.closingLog, embedToCardPayload(buildClosingLogEmbed(args)), {
    slots: closingLogSlots(args),
  });
}
function buildOpenedDmPayload(args = {}) {
  const embed = buildOpenedDmEmbed(args);
  return layouts.applyLayout(LAYOUT.openedDm, embedToCardPayload(embed), {
    slots: liveSlots({ Date: embedUnix(embed.toJSON()) }),
  });
}
function buildStartedCardPayload(args = {}, opts = {}) {
  const embed = buildStartedCard(args);
  const built = embedToCardPayload(embed, opts);
  // The layout pictures the plain success: a failed open, a mirror
  // note or a lead line keeps the built card, so staff are never
  // told a modmail started when it did not.
  if (args.failed || !args.threadId || args.mirror || opts.leadText) return built;
  return layouts.applyLayout(LAYOUT.started, built, {
    // It replaces the confirm card in place.
    editsInPlace: true,
    slots: liveSlots({ 'Member name': args.username, 'Thread ID': String(args.threadId), Date: embedUnix(embed.toJSON()) }),
  });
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

// Read-only snapshot of the legacy modmail store for queue
// consumers (the Staff Hub counts): a plain read that never
// quarantines or rewrites the file, unlike loadState(). Null
// when the file is missing or unreadable, so the consumer shows
// the queue unavailable.
function loadStateSnapshot() {
  // Stage 5: through the store's plain snapshot read, so it
  // follows STORE_BACKEND; in json mode it is the same plain read.
  const raw = loadJsonPlain(STATE_FILE, () => null);
  return raw && typeof raw === 'object' ? raw : null;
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

// Marker key written into a transcript log that was started fresh
// after the old one was quarantined (modmail repair pass, Dec 19,
// 2026, class 14 follow-up). The quarantine RENAMES the corrupt
// file aside, so "a corrupt file is in place" stops being true the
// moment the first logLine writes a fresh log - and the header fell
// back to a false "None". The marker rides inside the fresh log, so
// the "history incomplete" signal survives the rename and every
// later write. Never a user ID (those are numeric snowflakes).
const LOG_QUARANTINED_KEY = '_quarantinedAt';

function loadLog() {
  // Same B20 policy as loadState: a corrupt transcript file is
  // quarantined, not read as empty and overwritten by logLine.
  // Stage 5: existence goes through the store, so in sqlite mode a
  // log that lives only in the database still counts as existing.
  const existed = storeExists(LOG_FILE);
  const raw = loadJsonSafe(LOG_FILE, () => null, (v) => v && typeof v === 'object' && !Array.isArray(v));
  if (raw) return raw;
  // The file existed but could not be read: loadJsonSafe has just
  // quarantined it. The fresh log starts with the marker, so the
  // next save carries it forward.
  if (existed) return { [LOG_QUARANTINED_KEY]: Date.now() };
  return {};
}

// Whether the transcript log can actually be read right now: no
// file yet is fine (no history), but a file that exists and does
// not parse means the log was quarantined as corrupt - callers
// must say "unavailable", never a false "no history" (Dec 19,
// 2026, modmail pass session 2, class 14). A fresh log started
// after a quarantine carries LOG_QUARANTINED_KEY and stays
// "unavailable" too: its history is incomplete (repair pass,
// Dec 19, 2026). A healthy log never has the marker.
function logAvailable() {
  // Stage 5: existence and the read go through the store, so they
  // follow STORE_BACKEND like the log itself.
  if (!storeExists(LOG_FILE)) return true;
  const raw = loadJsonPlain(LOG_FILE, () => null);
  if (!(raw && typeof raw === 'object' && !Array.isArray(raw))) return false;
  return !raw[LOG_QUARANTINED_KEY];
}

// Append one line to the user's transcript. Best-effort: a failed log
// write must never break the relay itself.
// SERIALIZATION WARNING (Dec 19, 2026, modmail pass session 2):
// this load -> push -> write is safe only because every step is
// synchronous - no other mutation can interleave in Node's single
// thread. Adding an await anywhere between the loadLog() and the
// atomicWrite() below silently breaks that and loses lines; route
// through mutateModmail instead if this ever needs to go async.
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

// The old-store record for one member, or null (the router and the
// engine's one-per-member check read this; nothing writes through it).
function openRecordFor(userId) {
  const conv = loadState().conversations[String(userId)];
  return conv && typeof conv === 'object' ? conv : null;
}

function conversationForThread(state, threadId) {
  for (const [userId, conv] of Object.entries(state.conversations || {})) {
    if (conv && conv.threadId === threadId) return { userId, conv };
  }
  return null;
}

// The name/RSN text resolver that used to sit here was archived
// on Dec 19, 2026 (modmail pass session 2, class 17) - see
// src/modmail-archive.js. No live caller remained.

// ---- Conversation plumbing ----------------------------------------------
async function findParent(client) {
  const id = parentChannelId();
  if (!id) return null;
  try { return await client.channels.fetch(id); } catch { return null; }
}

// Add every current holder of the staff roles to a freshly created
// modmail thread (owner ruling, Dec 11, 2026). Since merge session 2
// (Dec 20, 2026) this is the conversation engine's one copy
// (conversations.ensureStaffInThread); tickets.js and this module
// used to keep two hand-copied versions.
async function ensureStaffInModmailThread(guild, thread) {
  return conversations.ensureStaffInThread(guild, thread);
}

// Open (or reuse) the per-user thread under the Modmail channel. One open
// conversation per user, like every established modmail bot. Opens are
// serialized through mutateModmail (above): the check-then-create below
// is only race-free because no second open can interleave with it.
// opts.reuseOnly (merge session 2, Dec 20, 2026): set when the
// conversation engine's router hands this module a cutover DM. The
// old system then only REUSES its recorded thread; it never opens a
// new one (every new open belongs to the engine, and the old open
// path pings Doorman). A record proven dead is dropped as before and
// the result says handBack, so the router gives the message to the
// engine instead.
async function openConversation(client, user, openedBy, opts = {}) {
  return mutateModmail(() => openConversationInner(client, user, openedBy, opts));
}

async function openConversationInner(client, user, openedBy, opts = {}) {
  const state = loadState();
  const existing = state.conversations[user.id];
  if (opts.reuseOnly && !(existing && existing.threadId)) return { thread: null, state, fresh: false, handBack: true };
  if (existing && existing.threadId) {
    let thread = null;
    let fetchErr = null;
    try { thread = await client.channels.fetch(existing.threadId); } catch (err) { fetchErr = err; }
    if (thread) {
      if (thread.archived) {
        try {
          await thread.setArchived(false);
        } catch (err) {
          // A thread that cannot be unarchived cannot be posted
          // to either (locked, or the bot lost Manage Threads):
          // keeping the conversation and relaying into it dropped
          // every later DM in silence (Dec 19, 2026, modmail pass
          // session 2, class 3). Fail the open instead - the
          // caller runs the failure notice.
          console.error(`${TAG} existing thread unarchive failed for ${user.id}:`, err.message);
          return { thread: null, state, fresh: false, openFailed: true };
        }
      }
      return { thread, state, fresh: false };
    }
    // Permanent fetch errors: 10003 Unknown Channel (the thread is
    // gone), 50001 Missing Access and 50013 Missing Permissions
    // (the bot can never read it again). All three prove the
    // recorded thread is unusable, so the record drops and a fresh
    // open is attempted below - the same treatment 10003 always
    // had (class 3: a permanent error used to be read as transient
    // forever, and the member could never reach staff).
    const PERMANENT_FETCH_CODES = new Set([10003, 50001, 50013]);
    if (fetchErr && !PERMANENT_FETCH_CODES.has(fetchErr.code)) {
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
    if (opts.reuseOnly) {
      try { saveState(state); } catch (err) { console.error(`${TAG} dead record drop failed for ${user.id}:`, err.message); }
      return { thread: null, state, fresh: false, handBack: true };
    }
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
  try {
    saveState(state);
  } catch (err) {
    // The thread exists but could not be recorded: an unrecorded
    // thread is an orphan whose replies fail the lookup, and the
    // caller's message would vanish into the handler's catch-all
    // (Dec 19, 2026, modmail pass session 2, class 4). Archive
    // the orphan so it does not sit looking live, and fail the
    // open so the caller runs the failure notice.
    console.error(`${TAG} state save failed after thread create for ${user.id}:`, err.message);
    try { await thread.setArchived(true, 'Modmail open failed'); } catch { /* best-effort cleanup */ }
    return { thread: null, state, fresh: false, openFailed: true };
  }
  // Thread-open header embed: member, standing, past modmail
  // count. The standing lookup is best-effort: the header still
  // posts with whatever could be found - but a FAILED lookup is
  // marked as failed, never shown as "no record" (class 13).
  let standing = null;
  let standingFailed = false;
  try {
    const guild = client.guilds.cache.get(config.guildId);
    if (guild) {
      try {
        const { getMembership } = require('../store');
        standing = (getMembership(guild.id) || {})[user.id] || null;
      } catch (err) {
        standingFailed = true;
        console.error(`${TAG} standing lookup failed for ${user.id}:`, err.message);
        await alertHealth(client, `modmail-standing-failed:${user.id}`, `Modmail: the standing lookup failed for user ${user.id} (${err.message}). The thread header says "Lookup failed" instead of a standing.`).catch(() => {});
      }
    }
  } catch { /* header posts without the extras */ }
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`modmail:close:${user.id}`).setLabel(TEXT.closeButton).setStyle(ButtonStyle.Danger),
  );
  const headerPayload = buildHeaderPayload({
    user: {
      id: user.id,
      username: user.username,
      avatarUrl: typeof user.displayAvatarURL === 'function' ? user.displayAvatarURL() : undefined,
    },
    standing,
    standingFailed,
    history: logAvailable() ? modmailHistory(loadLog(), user.id) : null,
  }, [row]);
  try {
    await thread.send({ ...headerPayload, allowedMentions: { parse: [] } });
  } catch (err) {
    // A failed header must not kill the open (class 4): the
    // conversation is recorded, and the ping + opening DM below
    // still run - before this, a header throw lost all three and
    // the member's first message with them.
    console.error(`${TAG} header post failed for ${user.id}:`, err.message);
    await alertHealth(client, `modmail-header-failed:${user.id}`, `Modmail: the header post failed in the new thread for user ${user.id} (${err.message}). The conversation is open, but the header carries the only Close button, so it CANNOT be closed from the thread until it is archived by hand.`).catch(() => {});
  }
  if (openedBy === 'user') {
    const owner = ownerId();
    // A test account's open on this lane pings nobody either
    // (Dec 26, 2026): the exclusion is the engine's one door, the
    // same one this file's counts read. The conversation still
    // opens and the opening DM below still goes to the member.
    if (owner && !conversations.isTestAccount(user.id)) {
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
      }).catch(async (err) => {
        // A failed opening ping used to vanish into an empty
        // catch (Dec 19, 2026, modmail pass session 2, class 8):
        // the thread existed but nobody was notified. Log it and
        // alert Bot Health - the thread itself stays open.
        console.error(`${TAG} opening ping failed for ${user.id}:`, err.message);
        await alertHealth(client, `modmail-ping-failed:${user.id}`, `Modmail: the opening ping for user ${user.id} failed to post (${err.message}). The thread is open but staff may not have been notified.`).catch(() => {});
      });
    }
    // The one approved system-written user message: tell the user
    // they are in a modmail. Best-effort - a closed DM must not
    // break the thread side. Staff-opened conversations skip this.
    try {
      const guild = client.guilds.cache.get(config.guildId);
      await user.send({
        ...buildOpenedDmPayload({
          guildName: guild ? guild.name : undefined,
        }),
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
async function relayToUser(client, userId, text, { attachments } = {}) {
  const user = await client.users.fetch(userId);
  const guild = client.guilds && client.guilds.cache
    ? client.guilds.cache.get(config.guildId) : null;
  const payload = buildStaffDmPayload({
    text: resolveGuildEmojis(text, guild),
    attachments,
  });
  const files = (attachments || []).map((a) => a && a.url).filter(Boolean);
  await user.send({ ...payload, files, allowedMentions: { parse: [] } });
}

// The one Mod-Log transcript send, shared with the conversation
// engine. A failed first send is tried once more with a plain line in
// place of the embed, so a problem with the embed can never cost the
// transcript (Dec 21, 2026). Throws when both sends fail.
// The card is a Components V2 container, and Discord drops a
// top-level file the card never references (Dec 26, 2026: the
// Mod-Log close post said "Full transcript attached." and carried
// no file, on every close since the card conversion). The file
// therefore also rides inside the card as a File component
// pointing at the upload, the same attachment:// pattern the
// picture cards use for their galleries, so the one post carries
// the card and the transcript together.
// openedAt / closedAt / closedBy fill the stored Transcript Post layout's
// slots (src/layouts); the built card does not need them.
async function sendTranscript(channel, { buildPayload, buildFile, username, userId, openedAt, closedAt, closedBy }) {
  let file = null;
  const theFile = () => { if (!file) file = buildFile(); return file; };
  try {
    const payload = buildPayload();
    const upload = theFile();
    const container = payload && Array.isArray(payload.components) ? payload.components[0] : null;
    if (container && typeof container.addFileComponents === 'function' && upload && upload.name) {
      container.addFileComponents(new FileBuilder().setURL(`attachment://${upload.name}`));
    } else if (container && container.type === 17 && Array.isArray(container.components) && upload && upload.name
      && !container.components.some((c) => c && c.type === 13)) {
      // A stored Closing Post layout comes back as plain JSON: the
      // file still rides inside the card, or Discord drops it.
      container.components.push({ type: 13, file: { url: `attachment://${upload.name}` } });
    }
    const out = layouts.applyLayout(LAYOUT.transcriptPost, { ...payload, files: [upload], allowedMentions: { parse: [] } }, {
      slots: { ...closingLogSlots({ userId, openedAt, closedAt, closedBy }), ...(upload && upload.name ? { 'Transcript file': upload.name } : {}) },
    });
    await channel.send(out);
  } catch (err) {
    console.error(`${TAG} transcript post failed for ${userId}, trying once more without the embed:`, err.message);
    await channel.send({
      content: `${TEXT.closedLogTitle}\n${username} (${userId}). Full transcript attached.`,
      files: [theFile()],
      allowedMentions: { parse: [] },
    });
  }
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
    await sendTranscript(channel, {
      username,
      userId,
      openedAt,
      closedAt,
      closedBy,
      buildPayload: () => buildClosingLogPayload({ username, userId, openedAt, closedAt, closedBy }),
      buildFile: () => new AttachmentBuilder(Buffer.from(transcript, 'utf8'), {
        name: `modmail-${safeName}-${new Date(closedAt).toISOString().slice(0, 10)}.md`,
      }),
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
// The last "Conversation opened" line in a user's transcript -
// the fallback open time for a record that lost its openedAt
// (legacy or hand-edited state). Without it the close record said
// "Opened: Unknown" and the transcript swept in the member's
// whole history (Dec 19, 2026, modmail pass session 2, class 15).
function lastOpenedAtFromLog(userId) {
  const entries = loadLog()[userId] || [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e && e.from === 'system' && typeof e.text === 'string'
      && e.text.startsWith('Conversation opened') && Number.isFinite(e.at)) {
      return e.at;
    }
  }
  return null;
}

async function closeConversation(client, userId, closedBy, threadId = null) {
  const removed = await mutateModmail(async () => {
    const state = loadState();
    const conv = state.conversations[userId];
    if (!conv) return null;
    // Keyed to the THREAD when the caller knows it (merge session 2,
    // inventory: an old Close button closed the member's newer
    // conversation): a button pressed in a thread that is not the
    // recorded one closes nothing.
    if (threadId && conv.threadId && String(conv.threadId) !== String(threadId)) return null;
    const openedAt = conv.openedAt || null;
    delete state.conversations[userId];
    saveState(state);
    return { openedAt };
  });
  if (!removed) return null;
  let openedAt = removed.openedAt;
  logLine(userId, 'system', 'Conversation closed by staff.');
  if (!openedAt) openedAt = lastOpenedAtFromLog(userId);
  let username = userId;
  try { username = (await client.users.fetch(userId)).username; } catch { /* keep the id */ }
  const closedAt = Date.now();
  const logPosted = await postCloseToModLog(client, {
    userId, username, openedAt, closedAt, closedBy: closedBy || 'Staff',
  });
  // Bot Health is told, as the engine tells it: the closer's reply is
  // easy to miss, and nothing posts the transcript later (Dec 21, 2026).
  if (!logPosted) {
    await alertHealth(client, `modmail-log-failed:${userId}`, `Modmail: the conversation with user ${userId} closed, but its transcript could not be posted to Mod-Log. The words are still in the bot's own transcript log.`).catch(() => {});
  }
  // logPosted rides back so the closer can be told when the
  // transcript did not reach Mod-Log (class 11) - the close still
  // completes either way.
  return { username, openedAt, closedAt, logPosted };
}

// Replace a staff member's plain typed thread message with the red
// staff embed (reference-bot style). Delete first: if the delete
// fails, the original stays and NO mirror is posted, so a message
// is never doubled. Returns 'replaced' or 'kept'.
// Attachments are downloaded BEFORE the delete and re-uploaded
// with the mirror (Dec 21, 2026): the mirror used to link to the
// original message's files, and those links die with the delete,
// leaving staff a dead picture. A file that will not download
// keeps the old link, which is better than dropping it.
async function replaceWithStaffEmbed(message) {
  const attachments = [...(message.attachments ? message.attachments.values() : [])];
  const files = [];
  const mirrored = [];
  for (const a of attachments) {
    let buf = null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(a.url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) buf = Buffer.from(await res.arrayBuffer());
    } catch { /* keep the link form for this one */ }
    if (buf) {
      const name = a.name || 'file';
      files.push(new AttachmentBuilder(buf, { name }));
      mirrored.push({ url: `attachment://${name}`, contentType: a.contentType, name });
    } else {
      mirrored.push(a);
    }
  }
  try {
    await message.delete();
  } catch (err) {
    console.error(`${TAG} staff message delete failed, keeping original:`, err.message);
    return 'kept';
  }
  try {
    const embed = buildStaffThreadEmbed({
      staffName: message.author.username,
      staffAvatar: typeof message.author.displayAvatarURL === 'function'
        ? message.author.displayAvatarURL() : undefined,
      text: resolveGuildEmojis(message.content, message.guild),
      attachments: mirrored,
    });
    // The re-uploaded files ride under the card; their
    // attachment:// links do not belong in the words.
    const data = embed.toJSON();
    if (data.description) {
      const kept = data.description.split('\n').filter((l) => !l.trim().startsWith('attachment://'));
      if (kept.join('\n').trim()) embed.setDescription(clampDesc(kept.join('\n')));
      else embed.setDescription(undefined);
    }
    await message.channel.send(staffThreadCard(embed, {
      ...(files.length ? { files } : {}),
      allowedMentions: { parse: [] },
    }));
  } catch (err) {
    // The delete already went through: without a fallback the
    // staffer's words would vanish from the thread entirely (the
    // member got the DM, but no staff reader could see what was
    // said) - Dec 19, 2026, modmail pass session 2, class 7. Post
    // the words as a plain line so they survive in the thread.
    console.error(`${TAG} staff mirror post failed after delete:`, err.message);
    const words = relayText(message.content, attachments);
    await message.channel.send({
      content: `**${message.author.username}:** ${words}`.slice(0, 2000),
      ...(files.length ? { files } : {}),
      allowedMentions: { parse: [] },
    }).catch((e) => console.error(`${TAG} staff mirror fallback post failed:`, e.message));
    return 'fallback';
  }
  return 'replaced';
}

// ---- Panel dashboard ------------------------------------------------------
// The dashboard rebuild (Dec 26, 2026, owner order: the panel
// "should be built like a card dashboard as well" — a count line
// and two buttons was not a dashboard). The panel now stands in
// the Mod-And-Notes dashboard's shape: counts at the top, the
// waiting list under them, the standing How-it-works words, and
// the two buttons (Start modmail, Open modmails). The colour
// stays the house blood red: it is the modmail identity colour
// and matches the member-side DM embeds.
//
// Every number comes from the conversation records themselves:
//  - waiting now: the open records across this module's store
//    and the conversation engine's store — the same set Needs
//    Attention counts, so the panel and the hub never disagree;
//  - opened / closed in the last 7 days: the "Conversation
//    opened" / "Conversation closed" system lines both engines
//    write into their transcript logs, counted in the window.
//    Nothing else in the records proves a week count, so
//    nothing else is claimed.
// The waiting time on each row is honest about its source: the
// time since the member's last message in the transcript log
// when the log proves one, otherwise the time since the
// conversation opened. Rows run longest-waiting first, the
// order staff work the queue. A read that fails hands back null
// and the panel renders its unavailable line rather than a wrong
// zero (the hub's rule, Dec 21, 2026: an unreadable queue is not
// an empty one).
const WEEK_MS = 7 * DAY_MS;
const SNOWFLAKE_EPOCH = 1420070400000n;

function snowflakeTime(id) {
  try {
    return Number((BigInt(String(id)) >> 22n) + SNOWFLAKE_EPOCH);
  } catch {
    return null;
  }
}

// The member's last message time for one conversation, from its
// transcript entries ('user' lines at or after the open; the
// engine's thread id matched when the entry carries one — the
// legacy log has no thread ids, but the legacy store holds one
// open conversation per member, so the window is the match).
// Null when the log proves no member message.
function lastMemberMessageAt(entries, { threadId, openedAt }) {
  let best = null;
  for (const e of entries || []) {
    if (!e || e.from !== 'user' || !Number.isFinite(e.at)) continue;
    if (threadId && e.threadId && String(e.threadId) !== String(threadId)) continue;
    if (Number.isFinite(openedAt) && e.at < openedAt - 5000) continue;
    if (best === null || e.at > best) best = e.at;
  }
  return best;
}

// The test account's lines never count (owner ruling, Dec 26,
// 2026: "Leave the test account out of the counts"): the count
// walks the log per member so the canary's entries can be left
// out through conversations' own door, the same read the opening
// ping path makes. Unset canary env means nobody is excluded.
function countSystemLines(log, prefix, cutoff) {
  let n = 0;
  for (const [userId, entries] of Object.entries(log || {})) {
    if (!Array.isArray(entries)) continue;
    if (conversations.isTestAccount(userId)) continue;
    for (const e of entries) {
      if (e && e.from === 'system' && typeof e.text === 'string'
        && e.text.startsWith(prefix) && Number.isFinite(e.at) && e.at >= cutoff) n += 1;
    }
  }
  return n;
}

// Pure: tests drive this with fixture stores and logs. nameFor
// answers a member's display name or null (the row then reads
// "A member" — never a raw id). The Open modmails target is the
// longest-waiting conversation's thread, with the Modmail
// channel as the standing fallback when none are waiting.
function panelStatsFromRecords({ legacyState, engineState, legacyLog, engineLog, now, nameFor, guildId }) {
  const na = require('../staff/needs-attention');
  const cutoff = now - WEEK_MS;
  const waiting = [];
  const push = ({ userId, threadId, openedAt, lane, entries }) => {
    const opened = Number.isFinite(openedAt) ? openedAt : snowflakeTime(threadId);
    const lastMsg = lastMemberMessageAt(entries, { threadId, openedAt: opened });
    const waitingSince = lastMsg !== null ? lastMsg : opened;
    waiting.push({
      userId,
      threadId: threadId || null,
      name: (typeof nameFor === 'function' ? nameFor(userId) : null) || 'A member',
      lane: lane || null,
      openedAt: opened,
      waitingSince,
      waited: Number.isFinite(waitingSince) ? na.fmtWaited(now - waitingSince) : null,
    });
  };
  const legacyConvs = (legacyState && legacyState.conversations) || {};
  for (const [userId, conv] of Object.entries(legacyConvs)) {
    if (!conv || typeof conv !== 'object') continue;
    // A test-account conversation standing open is a proof pass,
    // not a member waiting: it never joins the list or its count
    // (the same ruling as the week counts above).
    if (conversations.isTestAccount(userId)) continue;
    push({
      userId,
      threadId: conv.threadId,
      openedAt: conv.openedAt,
      lane: conv.openedBy && conv.openedBy !== 'user' ? TEXT.staffStarted : null,
      entries: (legacyLog && legacyLog[userId]) || [],
    });
  }
  const engineConvs = (engineState && engineState.conversations) || {};
  for (const [threadId, rec] of Object.entries(engineConvs)) {
    if (!rec || typeof rec !== 'object' || typeof rec.userId !== 'string') continue;
    if (conversations.isTestAccount(rec.userId)) continue;
    // A soft-closed engine record (Dec 26, 2026) stays in the
    // store so a reply can revive it; it is not waiting.
    if (conversations.isClosedRecord(rec)) continue;
    push({
      userId: rec.userId,
      threadId: rec.threadId || threadId,
      openedAt: rec.openedAt,
      lane: rec.door === 'staff'
        ? TEXT.staffStarted
        : (rec.kind ? (conversations.KIND_LABEL[rec.kind] || null) : null),
      entries: (engineLog && engineLog[rec.userId]) || [],
    });
  }
  // Longest waiting first; ties by the earlier open, then by
  // thread id, so the order never wobbles between renders.
  waiting.sort((a, b) => (a.waitingSince || 0) - (b.waitingSince || 0)
    || (a.openedAt || 0) - (b.openedAt || 0)
    || String(a.threadId).localeCompare(String(b.threadId)));
  const gid = guildId || config.guildId;
  const first = waiting[0];
  const fallbackChannel = (config.modmail && config.modmail.parentChannelId)
    || (config.tickets && config.tickets.panelChannelId);
  const url = first && first.threadId
    ? `https://discord.com/channels/${gid}/${first.threadId}`
    : (fallbackChannel
      ? `https://discord.com/channels/${gid}/${fallbackChannel}`
      : `https://discord.com/channels/${gid}`);
  return {
    waiting: waiting.length,
    openedWeek: countSystemLines(legacyLog, 'Conversation opened', cutoff)
      + countSystemLines(engineLog, 'Conversation opened', cutoff),
    closedWeek: countSystemLines(legacyLog, 'Conversation closed', cutoff)
      + countSystemLines(engineLog, 'Conversation closed', cutoff),
    list: waiting,
    url,
  };
}

// The live read behind the panel: both stores and both logs
// through their owners' doors. Either log unavailable (a
// quarantined transcript) makes the week counts unprovable, so
// the whole read hands back null and the panel shows its
// unavailable line. Names come from the client's caches — the
// guild member's display name, else the cached account name.
function panelNameFor(client) {
  const guild = client && client.guilds && client.guilds.cache
    ? client.guilds.cache.get(config.guildId)
    : null;
  return (userId) => {
    const m = guild && guild.members && guild.members.cache
      ? guild.members.cache.get(userId)
      : null;
    if (m) return m.displayName || (m.user && m.user.username) || null;
    const u = client && client.users && client.users.cache
      ? client.users.cache.get(userId)
      : null;
    return u ? u.globalName || u.username || null : null;
  };
}

function modmailDashboardStats(client) {
  try {
    const legacyState = loadStateSnapshot();
    if (!legacyState) return null;
    if (!logAvailable() || !conversations.logAvailable()) return null;
    return panelStatsFromRecords({
      legacyState,
      engineState: conversations.loadStore(),
      legacyLog: loadLog(),
      engineLog: conversations.loadLog(),
      now: Date.now(),
      nameFor: panelNameFor(client),
      guildId: config.guildId,
    });
  } catch (err) {
    console.error(`${TAG} panel dashboard read failed:`, err.message);
    return null;
  }
}

function panelButtons(stats) {
  return [
    new ButtonBuilder().setCustomId('modmail:start').setLabel(TEXT.startButton).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(TEXT.openButton)
      .setURL(stats ? stats.url : `https://discord.com/channels/${config.guildId}`),
  ];
}

// The waiting list the panel draws: the house page size (the CC
// checklist's five), longest first as the stats order them, with
// the overflow counted so the render can add its "+N more
// waiting" row. The full list still stands behind the Open
// modmails door; the panel caps so the picture stays readable.
const WAITING_LIST_CAP = 5;
function displayWaitingList(stats) {
  const list = (stats && stats.list) || [];
  return { shown: list.slice(0, WAITING_LIST_CAP), more: Math.max(0, list.length - WAITING_LIST_CAP) };
}

function panelPayload(stats) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${TEXT.panelTitle}`));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(TEXT.panelBody));
  if (stats) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(TEXT.dashHeroLine(stats.waiting)));
    if (stats.list.length) {
      const { shown, more } = displayWaitingList(stats);
      const lines = shown.map((w) => TEXT.dashWaitingLine(w.name, w.lane, w.waited || 'Under An Hour'));
      if (more > 0) lines.push(TEXT.dashMoreWaiting(more));
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `**${TEXT.dashWaitingTitle}**\n${lines.join('\n')}`,
      ));
    } else {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(TEXT.waitingNone));
    }
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(TEXT.waitingUnavailable));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${TEXT.panelHowTitle}**\n${TEXT.panelHow}`));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(...panelButtons(stats)));
  const foot = stats
    ? `${TEXT.dashOpenedWeek(stats.openedWeek)} · ${TEXT.dashClosedWeek(stats.closedWeek)} · ${TEXT.panelFooter}`
    : TEXT.panelFooter;
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${foot}`));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

// ---- The panel picture (Dec 26, 2026, the panel-look build) ----------------
// The panel's words drawn into a picture by the card service, the
// CC Rank Checklist's shape: the picture stands at the top of the
// card and the two live buttons sit under it. panelPayload above
// stays as the words' fallback for when the card service is down,
// so the panel never goes blank. The words are the same words.
// Images only (the owner's standing rule, Dec 26, 2026): the
// fallback never replaces a standing picture - the ensure below
// keeps the picture and raises the failure in Bot Health when
// the card service does not answer; the fallback lands only
// where no picture stands yet, and a standing text post is
// re-posted as the picture on the next pass (the shape record).
// The panel split (Dec 26, 2026, later the same day) gave the
// panel its own body, count-led where the Mod-And-Notes dashboard
// is list-led: the waiting count leads as the picture's big
// number (the hero), the waiting list under it (name first, the
// lane under it, the wait as its chip, capped at the house page
// size with a "+N more waiting" row), the How it works lines
// small under the list, and the week's opened/closed counts as
// one small line in the picture's foot. Two marks do not survive
// into the picture: the ⛧ ornaments, because none of the card
// fonts carry that glyph (it would draw as a hollow box, the
// checklist's check-mark lesson), so the title and the How lines
// go in without them.

// A count line's label, from the line itself so the words stay
// single-sourced in TEXT: "Waiting now: **3**" -> "Waiting now".
function countLabel(lineFn) {
  return lineFn(0).replace('**0**', '').trim().replace(/:$/, '');
}

function panelCardData(stats) {
  const staffCard = require('../staff/staff-card');
  // The improvement pass (Dec 26, 2026): the standing panel layout.
  // The card carries the title, the counts and the rows, nothing
  // else: no intro line, no how-it-works, no foot line (the owner:
  // no tiny text, no instructions on the card). The week's opened
  // and closed numbers sit in the count band at full size.
  let section;
  if (stats && stats.list.length) {
    const { shown, more } = displayWaitingList(stats);
    const rows = shown.map((w) => ({
      name: w.name,
      sub: w.lane || undefined,
      chip: {
        text: `Waiting ${w.waited || 'Under An Hour'}`,
        tone: staffCard.toneForAge(Date.now() - w.waitingSince),
      },
    }));
    if (more > 0) rows.push({ name: TEXT.dashMoreWaiting(more), more: true });
    section = { title: TEXT.dashWaitingTitle, rows };
  } else {
    section = stats
      ? { title: TEXT.dashWaitingTitle, calm: TEXT.waitingNone }
      : { title: TEXT.dashWaitingTitle, calm: TEXT.waitingUnavailable, unread: true };
  }
  return {
    layout: 'panel',
    title: TEXT.panelTitle.replace(/⛧/g, '').trim(),
    // The split's lead: the waiting count drawn large, so a staffer
    // knows in two seconds whether someone sits unanswered. No count
    // on a failed read: the unavailable line stands instead, never a
    // wrong zero, and no invented week numbers either.
    hero: stats ? { value: String(stats.waiting), label: countLabel(TEXT.dashWaitingNow) } : undefined,
    stats: stats
      ? [
        { value: String(stats.openedWeek), label: TEXT.cardOpenedWeek },
        { value: String(stats.closedWeek), label: TEXT.cardClosedWeek },
      ]
      : undefined,
    sections: [section],
  };
}

// The standing panel's payload: the picture card when the card
// service answers, the text fallback when it does not.
async function panelCardPayload(stats) {
  const staffCard = require('../staff/staff-card');
  const files = await staffCard.cardFiles('modmail.png', panelCardData(stats));
  if (!files) return panelPayload(stats);
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL('attachment://modmail.png').setDescription('Modmail'),
  ));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(...panelButtons(stats)));
  return { flags: MessageFlags.IsComponentsV2, files, components: [container], allowedMentions: { parse: [] } };
}

// ---- The panel shape record --------------------------------------------------
// Which shape the standing post carries (text lines or the
// picture), kept beside the modmail state: { messageId, picture,
// headerPostId }. The conversion below trusts this record for the
// post it names, and reads the post's own components as the
// second witness, so a lost record still converts off the post
// itself. headerPostId is the kept header post above the panel
// (the header section below); every write here carries it
// through, so a shape save never drops the header's record.
const PANEL_SHAPE_FILE = path.join(__dirname, '..', '..', 'data', 'modmail-panel.json');

function loadPanelShape() {
  const raw = loadJsonSafe(PANEL_SHAPE_FILE, () => null, (v) => v && typeof v === 'object');
  if (!raw || typeof raw !== 'object') return { messageId: null, picture: false, headerPostId: null };
  return {
    messageId: typeof raw.messageId === 'string' ? raw.messageId : null,
    picture: raw.picture === true,
    headerPostId: typeof raw.headerPostId === 'string' ? raw.headerPostId : null,
  };
}

function savePanelShape(messageId, picture) {
  const cur = loadPanelShape();
  atomicWrite(PANEL_SHAPE_FILE, {
    messageId: messageId || null,
    picture: !!picture,
    headerPostId: cur.headerPostId,
  });
}

function savePanelHeaderId(headerPostId) {
  const cur = loadPanelShape();
  atomicWrite(PANEL_SHAPE_FILE, {
    messageId: cur.messageId,
    picture: cur.picture,
    headerPostId: headerPostId || null,
  });
}

function panelIsPicture(messageId, message) {
  const shape = loadPanelShape();
  if (shape.messageId === messageId && shape.picture) return true;
  return messageHasPicture(message);
}

// ---- The header post ---------------------------------------------------------
// The Modmail panel carries a header as its own post above it,
// the owner's ruling (Dec 26, 2026: "You removed my headers" —
// a panel's header card stands above the panel as its own post,
// the Mod-And-Notes dashboard's shape). The panel never had one
// before that ruling; the art is the owner's pick, shipped as a
// repo asset (assets/modmail/Modmail-Header-v7.png, 1200x360,
// the house frame: the wordmark, the MODMAIL title, the art
// panel). The ensure below keeps it the way the dashboard keeps
// its header: posted from the asset when missing, pinned, never
// deleted, and the panel re-posted fresh under it whenever the
// header had to be (re)posted or stands below the panel, so the
// pair ends every pass in order. The tracked post id lives in
// the panel shape record (headerPostId), seeded from config's
// modmail.headerMessageId — the post that stands today. The door
// itself is the shared one (src/staff/panel-header.js) since
// Dec 27, 2026; what stays here is this panel's own record of
// the header's id, and the one standing difference below.
const HEADER_ART_FILE = path.join(__dirname, '..', '..', 'assets', 'modmail', 'Modmail-Header-v7.png');
const HEADER_ART_NAME = 'Modmail-Header-v7.png';
const CONFIG_HEADER_POST_ID = (config.modmail && config.modmail.headerMessageId) || null;

function headerPayload() {
  return panelHeader.headerPayload(HEADER_ART_FILE, HEADER_ART_NAME);
}

function trackedHeaderPostId() {
  return loadPanelShape().headerPostId || CONFIG_HEADER_POST_ID || null;
}

// Discord answers every pin with a system post in the channel
// ("pinned a message to this channel"). The owner's rule (Dec 26,
// 2026): no pin notice stands. Every pin in this panel door goes
// through the shared door in panel-header.js — the pin lands,
// then the notice it just caused is deleted in the same pass.
// Best effort throughout: a notice the sweep cannot reach is
// untidy, never a reason to fail the door. (This panel's own
// copy of the helper stood here until Dec 27, 2026; the copy
// swallowed a failed pin where the shared door logs it — the
// one wording difference, kept.)
async function pinAndCleanPinNotice(channel, message, client) {
  return panelHeader.pinAndCleanPinNotice(channel, message, client && client.user && client.user.id, TAG);
}

// Stand the header post, through the shared door: adopted
// untouched when it is already there (pinned there if a hand
// unpin dropped the pin), posted from the shipped art when it is
// proven gone (no tracked id or a 10008). Returns { msg, posted }.
//
// The one standing difference from the shared door's plain read,
// kept on purpose: the shared door reads a transient fetch error
// as { unknown } and its callers leave their panel alone that
// pass. This panel never did — a transient header fetch skips
// the header and the panel logic below runs as it always has
// (the Dec 26, 2026 settled behaviour: the header pass can never
// block the panel), so an unknown header reads here as no
// header, and the panel pass carries on. The same carve-out
// covers a failed header post, which the shared door also reads
// as unknown: the copy that stood here let the throw end the
// pass, but the settled read — the header is best-effort, the
// panel is the kept post — is that the panel carries on.
async function ensureModmailHeader(parent, client) {
  const state = loadState();
  const header = await panelHeader.ensurePanelHeader({
    channel: parent,
    botId: client && client.user && client.user.id,
    tag: TAG,
    artFile: HEADER_ART_FILE,
    artName: HEADER_ART_NAME,
    headerPostId: trackedHeaderPostId(),
    panelPostId: state.panelMessageId || null,
    recordHeaderPostId: (id) => savePanelHeaderId(id),
  });
  if (header.unknown) return { msg: null, posted: false };
  return { msg: header.msg || null, posted: !!header.posted };
}

// Boot entry: post the start panel in the Modmail channel; when it already
// exists in the same shape, EDIT it so a presentation change
// actually lands on the live panel instead of only on a future
// repost; a post in an older shape is replaced by a fresh post.
// The dashboard
// stats ride along: a caller that already computed them (the
// change refresh below) passes them in; anyone else gets them
// read fresh here. A failed read renders the unavailable line,
// never a wrong zero.
async function ensureModmailPanel(client, stats) {
  const parent = await findParent(client);
  if (!parent) {
    // With the Mod-And-Notes fallback gone (class 18), a missing
    // modmail parent key is a configuration break, not a quiet
    // skip: name it in Bot Health once (alertHealth throttles).
    if (!parentChannelId()) {
      console.error(`${TAG} config.modmail.parentChannelId is not set; the modmail panel cannot post and opens will fail closed`);
      await alertHealth(client, 'modmail-parent-missing', 'Modmail: config.modmail.parentChannelId is not set. The panel cannot post and member DMs will get the failure notice until it is restored.').catch(() => {});
    }
    return false;
  }
  const q = stats === undefined ? modmailDashboardStats(client) : stats;
  const state = loadState();
  // The header post is ensured first: it stands above the panel,
  // and a pass that (re)posted it — or finds it standing below
  // the panel — re-posts the panel fresh under it below, so the
  // pair ends the pass in order.
  const header = await ensureModmailHeader(parent, client);
  // The picture payload is built only once a post or an edit is
  // actually going to happen, so a skipped pass (a transient fetch
  // error below) never spends a card-service call.
  let payloadCache = null;
  const getPayload = async () => {
    // The owner's stored layout (src/layouts) posts in place of the
    // built-in frame when one stands and passes the payload check;
    // the drawn picture stays live either way.
    if (!payloadCache) payloadCache = layouts.applyPanelLayout(PANEL_SURFACE, await panelCardPayload(q));
    return payloadCache;
  };
  if (state.panelMessageId) {
    try {
      const existing = await parent.messages.fetch(state.panelMessageId);
      const outOfOrder = panelHeader.headerBelowPanel(header.msg, existing);
      if (!header.posted && !outOfOrder && isCardStyle(existing)) {
        const payload = await getPayload();
        const hasPicture = !!(payload.files && payload.files.length);
        if (!hasPicture && panelIsPicture(state.panelMessageId, existing)) {
          // Images only (the owner's standing rule, Dec 26,
          // 2026): the card service did not answer, so the
          // standing picture keeps its place - the text fallback
          // is never edited over it. The failure is raised in
          // Bot Health (alertHealth throttles it); the next pass
          // retries the picture.
          await alertHealth(client, 'modmail-panel-card-down',
            'Modmail panel: the card service did not answer, so the standing picture was kept and the text version was not posted. The next pass retries the picture.').catch(() => {});
          return true;
        }
        if (!hasPicture || panelIsPicture(state.panelMessageId, existing)) {
          // Same shape (or the text fallback, which never forces a
          // repost): the edit lands in place.
          await existing.edit(payload);
          if (hasPicture) savePanelShape(state.panelMessageId, true);
          return true;
        }
      }
      // A pre-style panel cannot take the new style by edit (Surface
      // 12), and a text-lines card does not become the picture card
      // by edit either (Dec 26, 2026, the panel-look build): the
      // new post goes up, the record repoints, a pin carries, and
      // only then is the old post deleted. A header (re)post or an
      // out-of-order pair takes the same road: the fresh panel
      // lands under the header.
      const payload = await getPayload();
      const sent = await parent.send(payload);
      await mutateModmail(async () => {
        const fresh = loadState();
        fresh.panelMessageId = sent.id;
        saveState(fresh);
      });
      savePanelShape(sent.id, !!(payload.files && payload.files.length));
      if (existing.pinned || header.posted) await pinAndCleanPinNotice(parent, sent, client);
      await existing.delete().catch(() => {});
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
  const payload = await getPayload();
  const msg = await parent.send(payload);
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
  savePanelShape(msg.id, !!(payload.files && payload.files.length));
  // The fresh panel stands pinned under its header (when the
  // header pass above could stand one): the pair is a kept pair.
  if (header.msg || header.posted) await pinAndCleanPinNotice(parent, msg, client);
  return true;
}

// ---- Panel refresh ----------------------------------------------------------
// Kept current the way the Staff Hub's counts are kept current
// (Dec 26, 2026): the hub re-renders off the store's change door,
// and the panel does the same. Every write to either conversation
// store pokes a debounced re-render, and so does every write to
// either transcript log: a member's message moves their waiting
// time without touching a conversation store. A render whose
// dashboard matches the last one makes no Discord edit, so a
// burst of writes lands as one edit and a write that moves
// nothing on the card (a reply-as flip) lands as none. index.js
// arms it once at startup with the live client, beside the hub's
// own arm.
const PANEL_REFRESH_DEBOUNCE_MS = 1500;
let panelClient = null;
let panelTimer = null;
let lastPanelSig = null;
// The panel's name in the layout store and Menu Forge.
const PANEL_SURFACE = 'Modmail';

function panelDashboardSig(stats) {
  if (!stats) return 'none';
  // The signature covers the drawn shape (the hero count, the
  // week's small line, the capped list and its overflow count),
  // so a change the picture would not show makes no edit, and a
  // sixth waiter still moves it through the "+N more" row.
  const { shown, more } = displayWaitingList(stats);
  return JSON.stringify({
    waiting: stats.waiting,
    openedWeek: stats.openedWeek,
    closedWeek: stats.closedWeek,
    url: stats.url,
    list: shown.map((w) => [w.name, w.lane, w.waited]),
    more,
  });
}

async function refreshModmailPanel(client) {
  try {
    const stats = modmailDashboardStats(client);
    // A changed stored layout re-renders even when the counts hold.
    const sig = `${panelDashboardSig(stats)}${layouts.sigPart(PANEL_SURFACE)}`;
    if (lastPanelSig !== null && sig === lastPanelSig) return true;
    const ok = await ensureModmailPanel(client, stats);
    if (ok) lastPanelSig = sig;
    return ok;
  } catch (err) {
    console.error(`${TAG} panel refresh failed:`, err.message);
    return false;
  }
}

function pokeModmailPanelRefresh() {
  if (!panelClient) return;
  if (panelTimer) clearTimeout(panelTimer);
  panelTimer = setTimeout(() => {
    panelTimer = null;
    refreshModmailPanel(panelClient).catch(() => {});
  }, PANEL_REFRESH_DEBOUNCE_MS);
  if (typeof panelTimer.unref === 'function') panelTimer.unref();
}

function armModmailPanelRefresh(client) {
  if (!client || panelClient === client) return;
  panelClient = client;
  addStoreChangeListener((name) => {
    if (name === 'modmail' || name === 'conversations'
      || name === 'modmail-log' || name === 'conversations-log') pokeModmailPanelRefresh();
  });
}

// ---- Interactions -----------------------------------------------------------
// The Start button's answer: an ephemeral pop-up card in the house
// card style (the lookup/profile card shape) with Discord's own
// member picker attached. Pure payload builder: tests drive it.
function pickerPayload() {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${TEXT.panelTitle}`));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(TEXT.pickBody));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId('modmail:pick')
      .setPlaceholder(TEXT.pickPlaceholder)
      .setMinValues(1)
      .setMaxValues(1),
  ));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${TEXT.panelFooter}`));
  return layouts.applyLayout(LAYOUT.picker,
    { flags: MessageFlags.IsComponentsV2, components: [container], ephemeral: true, allowedMentions: { parse: [] } });
}

// The start confirmation card: who the modmail is with and where
// the thread lives. failed = the thread could not be opened at
// all. sentFirst = a first message was already delivered to the
// member before the open failed - the card must say so, because
// the plain failed text used to hide it and staff retried,
// sending the member the same message twice (Dec 19, 2026,
// modmail pass session 2, class 10).
//
// mirror = what happened to the first message's copy in the
// thread when its embed mirror failed (modmail repair pass, Dec
// 19, 2026, class 9: the inventory's "note it on the card" was
// never built): 'fallback' = it is there as a plain line,
// 'missing' = the plain line failed too. Unset = the mirror
// worked (or there was no first message), and the card is
// unchanged.
function buildStartedCard({ username, threadId, failed, sentFirst, mirror } = {}) {
  const embed = new EmbedBuilder()
    .setColor(STAFF_COLOR)
    .setTitle(TEXT.panelTitle)
    .setTimestamp(new Date());
  let text;
  if (failed && sentFirst) {
    text = `Your message was sent to **${username}**, but the modmail thread could not be opened. Pick them again with Start modmail to open the thread.`;
  } else if (failed) {
    text = `Could not open the modmail thread for ${username}.`;
  } else if (threadId) {
    text = `Modmail started with **${username}**: <#${threadId}>`;
  } else {
    text = `Modmail started with **${username}**. Reply in the thread under Modmail.`;
  }
  if (!failed && mirror === 'fallback') {
    text += '\nYour first message was sent, but its card could not be posted in the thread. It is there as a plain line instead.';
  } else if (!failed && mirror === 'missing') {
    text += '\nYour first message was sent, but it could not be posted in the thread. It is not in the thread.';
  }
  embed.setDescription(text);
  return embed;
}

async function handleModmailButton(interaction) {
  const [, action, userId] = interaction.customId.split(':');
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  if (action === 'start') {
    // Person first: the picker pop-up comes up in place; the
    // confirm card naming the pick follows it (Dec 26, 2026: the
    // first-message form that used to follow the pick is gone).
    await interaction.reply(pickerPayload());
    return;
  }
  if (action === 'confirm' && userId) {
    // The confirm step's Yes button: the conversation engine owns
    // the open; this door only routes the button there.
    return conversations.handleStartConfirm(interaction);
  }
  if (action === 'cancel') {
    return conversations.handleStartCancel(interaction);
  }
  if (action === 'close' && userId) {
    const here = interaction.channel && typeof interaction.channel.isThread === 'function' && interaction.channel.isThread()
      ? interaction.channel.id : null;
    const closed = await closeConversation(
      interaction.client, userId, interaction.user.username, here,
    );
    if (!closed) {
      // Nothing was open: say so plainly, with the member's real
      // name - this used to claim "Closed the modmail with that
      // member" when nothing had closed at all (Dec 19, 2026,
      // modmail pass session 2, class 16). A still-open thread
      // (its record was lost) is archived so it stops looking
      // live.
      let name = 'that member';
      try { name = (await interaction.client.users.fetch(userId)).username; } catch { /* keep the fallback */ }
      const thread = interaction.channel;
      if (thread && thread.isThread()) {
        await thread.setArchived(true, 'Modmail closed').catch(() => {});
      }
      await interaction.reply({ content: TEXT.closedNone(name), ephemeral: true });
      return;
    }
    const name = closed.username;
    // Thread follow-ups run BEFORE the reply so the reply can
    // carry their outcome (class 11): a failed archive or a
    // failed Mod-Log transcript post is told to the closer, not
    // swallowed.
    let archiveFailed = false;
    let closeEmbedFailed = false;
    const thread = interaction.channel;
    if (thread && thread.isThread()) {
      await thread.send({ ...buildClosePayload(name), allowedMentions: { parse: [] } }).catch((err) => {
        closeEmbedFailed = true;
        console.error(`${TAG} close embed post failed for ${userId}:`, err.message);
      });
      await thread.setArchived(true, 'Modmail closed').catch(async (err) => {
        archiveFailed = true;
        console.error(`${TAG} close archive failed for ${userId}:`, err.message);
        await alertHealth(interaction.client, 'modmail-close-archive-failed', `Modmail: the closed thread for user ${userId} could not be archived (${err.message}). It may need a manual archive.`).catch(() => {});
      });
    }
    const notes = [];
    if (closed.logPosted === false) notes.push('The transcript could not be posted to Mod-Log.');
    if (closeEmbedFailed) notes.push('The closing marker could not be posted in the thread.');
    if (archiveFailed) notes.push('The thread could not be archived - it may need a manual archive.');
    await interaction.reply({
      content: notes.length ? `${TEXT.closed(name)}\n${notes.join('\n')}` : TEXT.closed(name),
    });
  }
}

// This module's own picker answer and first-message form handler
// (handleModmailSelect / handleModmailModal) stood here, dormant
// since the pick moved to the conversation engine's start door
// on Dec 26, 2026. They were boxed on Dec 27, 2026 in
// src/modmail-archive.js on the archive branch - they had no
// live route, and keeping them here meant the tests exercised
// an unrouted twin of the start flow. The live flow is the
// engine's confirm door (conversations.handleStartSelect /
// handleStartConfirm); the panel Start button above routes
// there.

// ---- Message relay ------------------------------------------------------------
// The failure trio (B-5 pattern, Dec 16, 2026): the member is told
// their message did not reach staff, the transcript notes it, and
// Bot Health is alerted (alertHealth throttles per key, so an
// outage cannot spam the channel). Shared by the open-failure
// path and - since Dec 19, 2026 (modmail pass session 2, class
// 2) - the post-open relay failure and no-relayable-text paths,
// which used to drop the message in silence.
async function notifyDmNotDelivered(message, { logText, alertKey, alertText }) {
  await message.author.send({ content: TEXT.openFailedDmBody }).catch(() => {});
  logLine(message.author.id, 'system', logText);
  await alertHealth(message.client, alertKey, alertText).catch(() => {});
}

// One entry for every MessageCreate: DMs to the bot open/relay into
// the user's thread; staff posts inside an open modmail thread relay
// out to the user's DMs. Everything else is ignored. opts.viaRouter
// is set by the index.js text-command router when it hands over a
// "!" DM no command claimed - the prefix filter below is skipped
// for those, because the router already decided it is not a
// command (Dec 19, 2026, session 2, class 6).
async function handleModmailMessage(message, opts = {}) {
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
      if (!opts.viaRouter && (rawText.startsWith('!') || rawText.startsWith('/!'))) return;
      const attachments = [...message.attachments.values()];
      let text = relayText(message.content, attachments);
      let embedText = message.content;
      let embedAttachments = attachments;
      if (!text) {
        // Stickers, forwards, and polls carry no relayable content
        // text (class 5): take the words from the snapshot /
        // sticker / poll instead of dropping the message.
        const fallback = relayFallbackText(message);
        if (fallback) {
          text = fallback;
          embedText = fallback;
          const snaps = message.messageSnapshots;
          const firstSnap = snaps && typeof snaps.first === 'function' ? snaps.first() : null;
          if (firstSnap && firstSnap.attachments) {
            embedAttachments = [...(typeof firstSnap.attachments.values === 'function'
              ? firstSnap.attachments.values() : firstSnap.attachments)];
          }
        }
      }
      // A forwarded message with no words of its own (an
      // embed-only original) still carries: the native forward
      // below moves it, and the log line marks it. embedText stays
      // empty, so a failed forward has nothing to flatten into.
      const fwdSource = forwardSourceOf(message);
      if (!text && fwdSource) {
        text = '(forwarded message)';
        embedText = '';
        embedAttachments = [];
      }
      if (!text) {
        // Nothing relayable, but something WAS sent: never silence.
        if (messageHasContent(message)) {
          await notifyDmNotDelivered(message, {
            logText: 'A message with no relayable text (sticker, forward, or poll) was not delivered and the member was sent the failure notice.',
            alertKey: `modmail-relay-failed:${message.author.id}`,
            alertText: `Modmail: a member's DM had no relayable text and was not delivered (user ${message.author.id}). The member was sent the failure notice.`,
          });
        }
        return;
      }
      const { thread, openFailed, handBack } = await openConversation(message.client, message.author, 'user', { reuseOnly: !!opts.cutover });
      // Cutover: the old record is gone; the engine takes this DM.
      if (handBack) return 'handback';
      if (!thread) {
        // B-5 (Dec 16, 2026): never drop a member's DM in silence.
        if (openFailed) {
          await notifyDmNotDelivered(message, {
            logText: 'Modmail thread could not be opened; this message was not delivered and the member was sent the failure notice.',
            alertKey: `modmail-open-failed:${message.author.id}`,
            alertText: `Modmail: a member's DM could not be opened into a thread (user ${message.author.id}). The message was not delivered; the member was sent the failure notice.`,
          });
        }
        return;
      }
      if (fwdSource) {
        // The forwarded original lands in the thread as a true
        // forward. Only a refused forward falls back to the
        // flattened card relay below.
        const carried = await relayForwardToThread(message, thread);
        if (carried) {
          logLine(message.author.id, 'user', text);
          return;
        }
        if (!embedText) {
          await notifyDmNotDelivered(message, {
            logText: 'A forwarded message could not be carried into the thread and was not delivered; the member was sent the failure notice.',
            alertKey: `modmail-relay-failed:${message.author.id}`,
            alertText: `Modmail: a member's forwarded DM could not be carried into their open thread (user ${message.author.id}). The message was not delivered; the member was sent the failure notice.`,
          });
          return;
        }
      }
      const payload = buildUserRelayPayload({
        user: {
          id: message.author.id,
          username: message.author.username,
          avatarUrl: message.author.displayAvatarURL(),
        },
        text: embedText,
        attachments: embedAttachments,
      });
      const files = embedAttachments.map((a) => a.url).filter(Boolean);
      try {
        await thread.send({ ...payload, files, allowedMentions: { parse: [] } });
      } catch (err) {
        // The open succeeded but the post into the thread failed
        // (oversize file, over-long embed, a locked thread, a
        // transient error): the B-5 notice covered only a failed
        // OPEN, so this dropped the DM in silence (class 2). Run
        // the same trio.
        console.error(`${TAG} thread relay post failed for ${message.author.id}:`, err.message);
        await notifyDmNotDelivered(message, {
          logText: 'The thread was open but this message could not be posted into it; it was not delivered and the member was sent the failure notice.',
          alertKey: `modmail-relay-failed:${message.author.id}`,
          alertText: `Modmail: a member's DM could not be posted into their open thread (user ${message.author.id}). The message was not delivered; the member was sent the failure notice.`,
        });
        return;
      }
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
    // A staff forward in the thread carries to the member's DMs as
    // a true forward (Dec 25, 2026), the same door the member side
    // uses. A refused forward falls through to the notice below.
    const staffFwd = forwardSourceOf(message);
    if (staffFwd && canUse(message.member)) {
      try {
        const user = await message.client.users.fetch(found.userId);
        const dmChannel = await user.createDM();
        await staffFwd.forward(dmChannel);
        logLine(found.userId, 'staff', relayFallbackText(message) || '(forwarded message)');
        return;
      } catch (err) {
        console.error(`${TAG} staff forward relay failed for ${found.userId}:`, err.message);
      }
    }
    if (!text) {
      // A sticker, forward, or poll in the thread relays nothing
      // on its own (class 5, staff side): tell the staffer in the
      // thread instead of letting it look sent.
      if (messageHasContent(message) && canUse(message.member)) {
        await message.channel.send({ content: TEXT.notRelayable, allowedMentions: { parse: [] } })
          .catch((e) => console.error(`${TAG} not-relayable notice failed:`, e.message));
      }
      return;
    }
    if (!shouldRelayThreadMessage({ staff: canUse(message.member), isBot: false, content: message.content })) return;
    try {
      await relayToUser(message.client, found.userId, message.content, {
        attachments,
      });
    } catch (err) {
      // The DM send failed (the member's DMs are closed, they
      // blocked the bot, an attachment is too big): before Dec 19,
      // 2026 (session 2, class 1) this reached only the catch-all
      // console log - the staffer saw their message sit in the
      // thread and believed it sent. Say so IN the thread, note
      // it in the transcript, and do not mirror the message (it
      // was not delivered).
      console.error(`${TAG} DM relay failed for ${found.userId}:`, err.message);
      logLine(found.userId, 'system', 'A staff message was not delivered to the member (the DM send failed).');
      await message.channel.send({ content: TEXT.dmNotDelivered, allowedMentions: { parse: [] } })
        .catch((e) => console.error(`${TAG} not-delivered notice failed:`, e.message));
      return;
    }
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

// No slash commands: /modmail was removed in the Dec 14, 2026
// restructure (owner order); the Modmail panel's Start modmail
// picker is the only door. The old slash handler was archived on
// Dec 19, 2026 (modmail pass session 2, class 17) in
// src/modmail-archive.js - it had no live route, and keeping it
// here meant the tests exercised an unfixed twin of the start
// flow.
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
  resolveEmojiShortcodes,
  resolveGuildEmojis,
  threadNameFor,
  conversationForThread,
  modmailLogChannelId,
  modmailHistory,
  modmailHistoryFor,
  buildTranscript,
  buildOpenedDmEmbed,
  buildClosingLogEmbed,
  sendTranscript,
  buildStaffDmEmbed,
  buildStaffThreadEmbed,
  buildUserRelayEmbed,
  buildHeaderEmbed,
  buildCloseEmbed,
  embedToCardPayload,
  LAYOUT,
  buildStaffDmPayload,
  buildStaffThreadPayload,
  buildUserRelayPayload,
  buildHeaderPayload,
  buildClosePayload,
  buildClosingLogPayload,
  buildOpenedDmPayload,
  buildStartedCardPayload,
  isCardStyle,
  replaceWithStaffEmbed,
  closeConversation,
  openRecordFor,
  loadStateSnapshot,
  doormanRoleId,
  THREAD_ADD_EXCLUDED_USER_IDS,
  ensureStaffInModmailThread,
  ensureModmailPanel,
  ensureModmailHeader,
  headerPayload,
  trackedHeaderPostId,
  loadPanelShape,
  savePanelHeaderId,
  PANEL_SHAPE_FILE,
  CONFIG_HEADER_POST_ID,
  HEADER_ART_FILE,
  panelPayload,
  panelCardData,
  panelCardPayload,
  displayWaitingList,
  WAITING_LIST_CAP,
  loadPanelShape,
  panelStatsFromRecords,
  modmailDashboardStats,
  panelDashboardSig,
  refreshModmailPanel,
  armModmailPanelRefresh,
  pickerPayload,
  buildStartedCard,
  handleModmailButton,
  handleModmailMessage,
  openConversation,
  relayFallbackText,
  forwardSourceOf,
  relayForwardToThread,
  messageHasContent,
  logAvailable,
};
