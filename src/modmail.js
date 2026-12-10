// Modmail (owner ruling, Dec 10, 2026): the standard modmail pattern
// (ModMail/modmailbot and friends), kept lean. A conversation is one
// thread per user under the Mod-And-Notes channel
// (config.modmail.parentChannelId; note config.channels.modLog also
// points at that same channel - it is NOT the Mod-Log channel).
// Messages the user DMs to the bot land in their thread; messages
// the owner types in the thread are relayed to the user's DMs by the
// bot, so the conversation never touches the owner's personal
// account. Closing archives the thread and the full conversation is
// kept in a local transcript log (data/modmail-log.json).
//
// Staff-gated throughout (owner ruling, Dec 10, 2026): any clan
// staff member (config.roles.staff, via utils isStaff) can start a
// conversation from the staff side, reply in a thread, or close one.
// Threads are public threads under Mod-And-Notes, so all staff can
// see them by default. The one owner-only piece is the ping when a
// user cold-DMs the bot: that pings the clan owner alone
// (config.modmail.ownerUserId).
//
// NO auto replies and no canned text: the bot never writes a message
// to a user on its own. Every DM a user receives through this system
// is text a staff member typed in the thread (or in the start flow).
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
// Presentation rework (Dec 10, 2026, owner: "examine photos of how
// those bots work"): every relay is an EMBED, modelled on the
// established modmail bots (research notes in the rework job file).
// Staff -> user: blood-red embed, author is the server ("Oath
// Forsaken Staff" + guild icon, the reference bots' anonymous
// pattern), the staff member's typed words as the body. User ->
// thread: gold embed (classic ModMail's recipient colour), author
// is the user with their avatar. Thread open posts a user-info
// header embed (avatar, account/join dates, roles, standing).
// Direction reads at a glance from the colour alone.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { atomicWrite } = require('./store');
const { isStaff } = require('./utils');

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
  panelHow: '• **Start modmail** opens a thread here for that member.\n• Type in the thread - it lands in their DMs.\n• Their replies come back to the same thread.\n• Lines starting with // stay in the thread.',
  panelFooter: 'Staff only. Replies are anonymous to the member.',
  startButton: 'Start modmail',
  closeButton: 'Close',
  modalTitle: 'Start modmail',
  userIdLabel: 'Their Discord user ID',
  messageLabel: 'First message (sent word for word)',
  staffOnly: 'Only staff can use modmail.',
  badUser: 'That user ID does not match a member of this server.',
  dmFailed: 'Could not DM them - they may have DMs from server members turned off. Nothing was sent.',
  dmAuthor: 'Oath Forsaken Staff',
  headerTitle: '⛧ Modmail ⛧',
  headerHint: 'Type here to reply to them by DM. Lines starting with // stay in this thread.',
  openedPing: (ownerId, name) => `<@${ownerId}> New modmail from ${name}.`,
  closed: (name) => `Closed the modmail with ${name}.`,
};

function ownerId() {
  return (config.modmail && config.modmail.ownerUserId) || null;
}

function parentChannelId() {
  return (config.modmail && config.modmail.parentChannelId)
    || (config.channels && config.channels.modLog)
    || null;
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

// The thread-open header: who this conversation is with, at a
// glance. Pure: callers pass plain user/member/standing shapes.
function buildHeaderEmbed({ user, member, standing, openedBy } = {}) {
  const roles = (member && member.roleMentions) || [];
  const shown = roles.slice(0, 15);
  const embed = new EmbedBuilder()
    .setColor(USER_COLOR)
    .setTitle(TEXT.headerTitle)
    .setAuthor({ name: user ? user.username : 'Member', iconURL: (user && user.avatarUrl) || undefined })
    .setDescription(TEXT.headerHint)
    .addFields(
      { name: 'Member', value: user ? `<@${user.id}>` : 'Unknown', inline: true },
      { name: 'User ID', value: user ? user.id : 'Unknown', inline: true },
      { name: 'Opened by', value: openedBy === 'user' ? 'Their DM' : 'Staff', inline: true },
      { name: 'Account created', value: tsField(user && user.createdTimestamp), inline: true },
      { name: 'Joined server', value: tsField(member && member.joinedTimestamp), inline: true },
      {
        name: 'Standing',
        value: standing && standing.standing
          ? `${standing.standing}${Number.isFinite(Number(standing.at)) && Number(standing.at) > 0 ? ` since <t:${Math.floor(Number(standing.at) / 1000)}:D>` : ''}`
          : 'No record',
        inline: true,
      },
      {
        name: 'Roles',
        value: shown.length ? `${shown.join(' ')}${roles.length > shown.length ? ` +${roles.length - shown.length} more` : ''}` : 'None',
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
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      return {
        panelMessageId: raw.panelMessageId || null,
        conversations: raw.conversations && typeof raw.conversations === 'object' ? raw.conversations : {},
      };
    }
  } catch { /* first run or unreadable: start empty */ }
  return { panelMessageId: null, conversations: {} };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    panelMessageId: state.panelMessageId || null,
    conversations: state.conversations || {},
  });
}

function loadLog() {
  try {
    const raw = JSON.parse(fs.readFileSync(LOG_FILE, 'utf8'));
    if (raw && typeof raw === 'object') return raw;
  } catch { /* no log yet */ }
  return {};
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

// ---- Conversation plumbing ----------------------------------------------
async function findParent(client) {
  const id = parentChannelId();
  if (!id) return null;
  try { return await client.channels.fetch(id); } catch { return null; }
}

// Open (or reuse) the per-user thread under Mod-And-Notes. One open
// conversation per user, like every established modmail bot.
async function openConversation(client, user, openedBy) {
  const state = loadState();
  const existing = state.conversations[user.id];
  if (existing && existing.threadId) {
    try {
      const thread = await client.channels.fetch(existing.threadId);
      if (thread) {
        if (thread.archived) { try { await thread.setArchived(false); } catch { /* ignore */ } }
        return { thread, state, fresh: false };
      }
    } catch { /* thread gone: fall through and open a new one */ }
    delete state.conversations[user.id];
  }
  const parent = await findParent(client);
  if (!parent || !parent.threads) return { thread: null, state, fresh: false };
  const thread = await parent.threads.create({
    name: threadNameFor(user.username),
    autoArchiveDuration: 10080,
    type: ChannelType.PublicThread,
    reason: 'Modmail conversation',
  });
  state.conversations[user.id] = { threadId: thread.id, openedAt: Date.now(), openedBy };
  saveState(state);
  // User-info header embed, like the reference bots open with.
  // Member/standing lookups are best-effort: the header still posts
  // with whatever could be found.
  let memberInfo = null;
  let standing = null;
  try {
    const guild = client.guilds.cache.get(config.guildId);
    if (guild) {
      const m = await guild.members.fetch(user.id).catch(() => null);
      if (m) {
        memberInfo = {
          joinedTimestamp: m.joinedTimestamp,
          roleMentions: [...m.roles.cache.values()]
            .filter((r) => r.id !== guild.id)
            .map((r) => `<@&${r.id}>`),
        };
      }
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
      createdTimestamp: user.createdTimestamp,
    },
    member: memberInfo,
    standing,
    openedBy,
  });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`modmail:close:${user.id}`).setLabel(TEXT.closeButton).setStyle(ButtonStyle.Danger),
  );
  await thread.send({ embeds: [headerEmbed], components: [row], allowedMentions: { parse: [] } });
  if (openedBy === 'user') {
    const owner = ownerId();
    if (owner) {
      await thread.send({
        content: TEXT.openedPing(owner, user.username),
        allowedMentions: { users: [owner] },
      }).catch(() => {});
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

// ---- Panel ----------------------------------------------------------------
function panelPayload() {
  const embed = new EmbedBuilder()
    .setColor(STAFF_COLOR)
    .setTitle(TEXT.panelTitle)
    .setDescription(TEXT.panelBody)
    .addFields({ name: TEXT.panelHowTitle, value: TEXT.panelHow })
    .setFooter({ text: TEXT.panelFooter });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('modmail:start').setLabel(TEXT.startButton).setStyle(ButtonStyle.Primary),
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

// Boot entry: post the start panel in Mod-And-Notes; when it already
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
    } catch { state.panelMessageId = null; }
  }
  const msg = await parent.send(panelPayload());
  state.panelMessageId = msg.id;
  saveState(state);
  return true;
}

// ---- Interactions -----------------------------------------------------------
async function handleModmailButton(interaction) {
  const [, action, userId] = interaction.customId.split(':');
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  if (action === 'start') {
    const modal = new ModalBuilder().setCustomId('modmail:start').setTitle(TEXT.modalTitle);
    const userInput = new TextInputBuilder()
      .setCustomId('userId')
      .setLabel(TEXT.userIdLabel)
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(20);
    const msgInput = new TextInputBuilder()
      .setCustomId('message')
      .setLabel(TEXT.messageLabel)
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(1900);
    modal.addComponents(
      new ActionRowBuilder().addComponents(userInput),
      new ActionRowBuilder().addComponents(msgInput),
    );
    await interaction.showModal(modal);
    return;
  }
  if (action === 'close' && userId) {
    const state = loadState();
    const conv = state.conversations[userId];
    if (!conv) {
      await interaction.reply({ content: TEXT.closed('that member'), ephemeral: true });
      return;
    }
    delete state.conversations[userId];
    saveState(state);
    logLine(userId, 'system', 'Conversation closed by staff.');
    let name = userId;
    try { name = (await interaction.client.users.fetch(userId)).username; } catch { /* keep the id */ }
    await interaction.reply({ content: TEXT.closed(name) });
    const thread = interaction.channel;
    if (thread && thread.isThread()) {
      await thread.send({ embeds: [buildCloseEmbed(name)], allowedMentions: { parse: [] } }).catch(() => {});
      await thread.setArchived(true, 'Modmail closed').catch(() => {});
    }
  }
}

async function handleModmailModal(interaction) {
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.fields.getTextInputValue('userId').trim();
  const firstMessage = interaction.fields.getTextInputValue('message');
  let member = null;
  try { member = await interaction.guild.members.fetch(userId); } catch { member = null; }
  if (!member) {
    await interaction.reply({ content: TEXT.badUser, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    await relayToUser(interaction.client, userId, firstMessage, { guild: interaction.guild });
  } catch {
    await interaction.editReply({ content: TEXT.dmFailed });
    return;
  }
  const { thread } = await openConversation(interaction.client, member.user, 'staff');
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
  await interaction.editReply({ content: `Modmail started with ${member.user.username}. Reply in the thread under Mod-And-Notes.` });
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
      const attachments = [...message.attachments.values()];
      const text = relayText(message.content, attachments);
      if (!text) return;
      const { thread } = await openConversation(message.client, message.author, 'user');
      if (!thread) return;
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
    if (!found) return;
    const attachments = [...message.attachments.values()];
    const text = relayText(message.content, attachments);
    if (!text) return;
    if (!shouldRelayThreadMessage({ staff: canUse(message.member), isBot: false, content: message.content })) return;
    await relayToUser(message.client, found.userId, message.content, {
      guild: message.guild,
      attachments,
    });
    logLine(found.userId, 'staff', text);
  } catch (err) {
    console.error(`${TAG} relay failed:`, err.message);
  }
}

// ---- Slash command --------------------------------------------------------
// /modmail <user> [message]: the staff-side start the owner pictured.
// Creates (or reuses) the user's thread under Mod-And-Notes; when a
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
    content: thread
      ? `Modmail open with ${target.username}: <#${thread.id}>`
      : `Could not open the modmail thread for ${target.username}.`,
  });
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('modmail')
      .setDescription('Start a modmail with a member (Staff only)')
      .addUserOption((o) => o.setName('user').setDescription('Who to message').setRequired(true))
      .addStringOption((o) => o.setName('message').setDescription('First message, sent word for word').setRequired(false).setMaxLength(1900)),
    run: modmailCommand,
  },
];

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
  buildStaffDmEmbed,
  buildStaffThreadEmbed,
  buildUserRelayEmbed,
  buildHeaderEmbed,
  buildCloseEmbed,
  ensureModmailPanel,
  handleModmailButton,
  handleModmailModal,
  handleModmailMessage,
  openConversation,
};
