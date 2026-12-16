// Ticket system: /setup (panel: tickets) posts an "Open a Ticket" panel.
// Clicking it creates a private channel (user + staff only) with a Close button.
// Closing archives and locks the thread (staff-only).
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const config = require('./config');
const store = require('./store');
const { isStaff, buildPromotionWelcome, safeFetch, ZAMORAK_RED, deleteThreadNotification } = require('./utils');
const { postOrEdit } = require('./panel-store');
const { addEntry: addCcEntry } = require('./cc-checklist');

// Per-button ticket themes (every ticket themed to the button clicked)
const TICKET_TYPES = {
  report: { label: 'Report', emoji: '⚠️', intro: 'Tell staff what happened. Include names, dates, and any proof.' },
  inquiry: { label: 'Inquiry', emoji: '💬', intro: 'Ask your question below.' },
  claim: { label: 'Reward Claim', emoji: '🏆', intro: 'Tell staff what you won and which event it was from.' },
};

async function setupTickets(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: 'You do not have permission to use this command.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const t = config.tickets;
  const channel = interaction.guild.channels.cache.get(t.panelChannelId);
  if (!channel) {
    await interaction.editReply('Ticket panel channel not found. Tell staff.');
    return;
  }
  await postTicketPanel(channel);
  await interaction.editReply(`Ticket panel posted/refreshed in ${channel}.`);
}

// The Contact Staff panel payload + post, split out of setupTickets
// so the Owner Controls Repost panels flow posts the identical
// panel without an interaction.
async function postTicketPanel(channel) {
  const embed = new EmbedBuilder()
    .setTitle('⛧ Contact Staff ⛧')
    .setDescription(
      `**⚠️ Report**\n` +
      `⛧ See something wrong in the server? Tell staff here.\n\n` +
      `**💬 Inquiry**\n` +
      `⛧ Got a question? Ask it here.\n\n` +
      `**🏆 Claim Reward**\n` +
      `⛧ Won an event? Claim your reward here.\n\n` +
      `**⬆️ Become a Member**\n` +
      `⛧ Currently a guest? Press the button and pick your account type to become a member.\n\n` +
      `Press a button below to get started.`
    )
    .setColor(ZAMORAK_RED);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket:create:report')
      .setLabel('Report')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('⚠️'),
    new ButtonBuilder()
      .setCustomId('ticket:create:inquiry')
      .setLabel('Inquiry')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('💬'),
    new ButtonBuilder()
      .setCustomId('ticket:create:claim')
      .setLabel('Claim Reward')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🏆'),
    new ButtonBuilder()
      .setCustomId('ticket:create:member')
      .setLabel('Become a Member')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('⬆️')
  );
  await postOrEdit(channel, 'tickets', { embeds: [embed], components: [row] });
}

// Repost-panels door (Dec 14, 2026): refresh the Contact Staff panel
// in its configured channel, seeding the panel-store record from
// the live panel message first so the refresh edits it in place.
async function repostTicketPanel(guild) {
  const channelId = config.tickets && config.tickets.panelChannelId;
  if (!channelId || !guild) return false;
  const channel = guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  if (!channel) return false;
  const { seedRecord, findPanelMessage } = require('./panel-store');
  const existing = await findPanelMessage(channel, guild.client.user.id, '⛧ Contact Staff ⛧');
  if (existing) seedRecord('tickets', channel.id, existing.id);
  await postTicketPanel(channel);
  return true;
}

// In-memory claim per user+guild while a thread is being created, so two
// taps that land before store.setTicket cannot both open a ticket.
const ticketClaims = new Set();

// ---- Staff thread membership (Dec 11, 2026) --------------------------
// A ticket thread is private: a role mention inside it neither adds
// nor notifies anyone who is not already a member. The welcome post
// tags the Lord of Chaos role, so for that tag to reach anyone, every
// current holder of the staff roles (config.roles.staff - the same
// set isStaff gates tickets on) is added as a thread member at
// creation, alongside the creator. Adding a member posts nothing and
// pings no one, and the adds are idempotent (holders already in the
// thread are skipped; a staff creator is never added twice).
// Best-effort by design: a failed add is logged and ticket creation
// carries on - the creator's ticket never breaks over a staff add.

// Thread-add exclusion (owner ruling, Dec 11, 2026: "Remove nick
// from mod mail and tickets"): the user IDs in
// config.modmail.threadAddExcludedUserIds are never added to a
// ticket thread by the staff auto-add below, even while they hold
// a staff role. This is the SAME list the modmail auto-add uses
// (src/modmail.js THREAD_ADD_EXCLUDED_USER_IDS) - one ruling, one
// list, read cross-section from config the same way modmail reads
// config.tickets. Both of Nick's accounts (itsnickss, nikolai) -
// he keeps the Chaos Machinist role; this governs only the thread
// adds, applied by user ID so it holds for both accounts.
const THREAD_ADD_EXCLUDED_USER_IDS = new Set(
  (config.modmail && Array.isArray(config.modmail.threadAddExcludedUserIds))
    ? config.modmail.threadAddExcludedUserIds.map(String)
    : [],
);

async function ensureStaffInTicketThread(guild, thread, creatorId) {
  try {
    if (!guild || !thread || !thread.members
      || typeof thread.members.add !== 'function'
      || typeof thread.members.fetch !== 'function') return;
    const staffRoleIds = (config.roles && Array.isArray(config.roles.staff)) ? config.roles.staff : [];
    if (!staffRoleIds.length) return;
    // Current holders of the staff roles: the roles' member caches
    // first. If any staff role has no usable member cache, fall back
    // to one full member fetch filtered by the staff roles.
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
    // The creator is added separately, so they never come through
    // this path (a staff member who opens a ticket is added once).
    if (creatorId) holderIds.delete(String(creatorId));
    // Excluded holders are never staff-added (owner ruling,
    // Dec 11, 2026 - see THREAD_ADD_EXCLUDED_USER_IDS above).
    for (const id of THREAD_ADD_EXCLUDED_USER_IDS) holderIds.delete(id);
    if (!holderIds.size) return;
    // Who is already in the thread. If that cannot be read, skip the
    // adds rather than guess - the ticket still opens either way.
    const fetched = await thread.members.fetch().catch((e) => {
      console.error('[tickets.js] Staff thread member fetch failed:', e.message);
      return null;
    });
    if (!fetched || typeof fetched.forEach !== 'function') return;
    const inThread = new Set();
    fetched.forEach((tm, key) => { inThread.add(String((tm && tm.id) || key)); });
    for (const id of holderIds) {
      if (inThread.has(id)) continue;
      await thread.members.add(id).catch((e) => console.error(`[tickets.js] Staff thread add failed for ${id}:`, e.message));
    }
  } catch (err) {
    console.error('[tickets.js] Staff thread ensure failed:', err.message);
  }
}

async function createTicket(interaction, ticketType) {
  const claimKey = `${interaction.guildId}:${interaction.user.id}`;
  if (ticketClaims.has(claimKey)) {
    await interaction.reply({ content: 'Your ticket is already being opened.', ephemeral: true }).catch(() => {});
    return;
  }
  ticketClaims.add(claimKey);
  try {
    await createTicketInner(interaction, ticketType);
  } finally {
    ticketClaims.delete(claimKey);
  }
}

async function createTicketInner(interaction, ticketType) {
  const t = config.tickets;
  const theme = TICKET_TYPES[ticketType] || TICKET_TYPES.inquiry;

  const existingId = store.getTicket(interaction.guildId, interaction.user.id);
  if (existingId) {
    // A thread that still exists blocks a new ticket, unless it is archived
    // or locked (a moderator closed it by hand): that record is stale.
    let existing = interaction.guild.channels.cache.get(existingId);
    if (!existing) {
      existing = await safeFetch(interaction.guild.channels.fetch(existingId), 'ticket channel fetch');
    }
    if (existing && !existing.archived && !existing.locked) {
      await interaction.reply({ content: `You already have an open ticket: ${existing}`, ephemeral: true });
      return;
    }
    store.removeTicket(interaction.guildId, interaction.user.id); // stale record
  }

  await interaction.deferReply({ ephemeral: true });

  // Get the tickets channel (where threads will be created)
  const ticketsChannel = interaction.guild.channels.cache.get(t.panelChannelId);
  if (!ticketsChannel) {
    await interaction.editReply('Tickets channel not found. Tell staff.');
    return;
  }

  const safeName = interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || 'user';
  let thread;
  try {
    // Create a private thread — named for the ticket type.
    // Append user ID suffix to avoid collisions (two "johndoe"s).
    const threadName = `${theme.label} - ${safeName}-${interaction.user.id.slice(-4)}`.slice(0, 100);
    thread = await ticketsChannel.threads.create({
      name: threadName,
      type: ChannelType.PrivateThread,
      // Nobody added to a ticket may invite others in (Dec 15,
      // 2026, deep review B5): without this, invitable defaults to
      // true on private threads and any thread member can pull in
      // other non-moderators.
      invitable: false,
      reason: `${theme.label} ticket opened by ${interaction.user.tag}`,
    });
    await deleteThreadNotification(ticketsChannel, thread);
    // Add the ticket creator to the thread
    await thread.members.add(interaction.user.id).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    // Add every staff role holder too (Dec 11, 2026): the welcome
    // post below tags the Lord of Chaos role, and in a private thread
    // that tag only notifies members - without these adds it reached
    // nobody and staff only found tickets by browsing the thread list.
    await ensureStaffInTicketThread(interaction.guild, thread, interaction.user.id);
  } catch (err) {
    await interaction.editReply('Could not create the ticket thread. Make sure I have the **Create Private Threads** permission.');
    return;
  }

  store.setTicket(interaction.guildId, interaction.user.id, thread.id);

  const embed = new EmbedBuilder()
    .setTitle(`${theme.emoji} ${theme.label}`)
    .setDescription(theme.intro + (theme.noCloser ? '' : '\n\nStaff will be with you shortly.'))
    .setColor(t.color ?? ZAMORAK_RED);

  const closeRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket:close')
      .setLabel('Close Ticket')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🔒')
  );
  await thread.send({
    // Staff are tagged on new tickets. Every staff role holder was
    // added as a thread member above, so the Lord of Chaos tag here
    // notifies for real - a role ping inside a private thread only
    // ever reaches members.
    content: `${interaction.user} <@&${config.roles.staff[0]}>`.trim(),
    embeds: [embed],
    components: [closeRow],
    allowedMentions: { users: [interaction.user.id], roles: [config.roles.staff[0]] },
  });

  await interaction.editReply(`Ticket created: ${thread}`);
}

// isStaff imported from utils.js

async function closeTicket(interaction) {
  const thread = interaction.channel;
  const ownerId = store.getTicketOwner(interaction.guildId, thread.id);

  if (!ownerId) {
    await interaction.reply({ content: 'This only works inside a ticket thread.', ephemeral: true });
    return;
  }
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Only staff can close tickets.', ephemeral: true });
    return;
  }

  await interaction.reply({ content: 'Closing ticket…', ephemeral: true });

  store.removeTicket(interaction.guildId, ownerId);
  // Archive and lock the thread instead of deleting
  try {
    await thread.send('Staff has closed this ticket.').catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    await thread.setLocked(true);
    await thread.setArchived(true);
    await interaction.followUp({ content: 'Ticket closed.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  } catch (err) {
    await interaction.followUp({ content: 'Could not archive the thread: ' + (err.message || err), ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  }
}

async function handleTicketButton(interaction) {
  const parts = interaction.customId.split(':');
  const action = parts[1];
  if (action === 'create') {
    const ticketType = parts[2] || 'inquiry';
    // Become a Member is direct promotion, not a ticket
    if (ticketType === 'member') return showMemberSelect(interaction);
    return createTicket(interaction, ticketType);
  }
  if (action === 'close') return closeTicket(interaction);
}

// The Member role is what makes someone a member. Iron Sworn and
// Unbound are labels (guests hold them), so the guards never read them.
function holdsMemberRole(member) {
  return member.roles.cache.has(config.roles.member);
}
// Become a Member is open to guests and to Friends of the Clan: a
// Friend holds no other door into membership (the Apply panel reads
// Friend as already in), so both standings pass the gate and the
// promotion strips whichever of the two they hold.
function holdsGuestOrFriend(member, types) {
  if (types.guest?.roleId && member.roles.cache.has(types.guest.roleId)) return true;
  if (config.roles.friend && member.roles.cache.has(config.roles.friend)) return true;
  return false;
}
function memberRoleExists(guild) {
  return !!guild.roles.cache.get(config.roles.member);
}

// A member with an open leaver-cleanup case must not self-promote
// (Dec 9, 2026): the case means staff removed them or their leave
// is being processed, and the restore path - not this button - is
// what decides their standing. Returns the refusal line, or null.
function cleanupCaseRefusal(userId) {
  try {
    if (require('./leaver-cleanup').getCase(userId)) {
      return 'Your clan standing is being reviewed by staff right now, so this cannot go through. Ask in Contact Staff and they will sort it.';
    }
  } catch { /* no cleanup state readable: the role gates decide */ }
  return null;
}

// A member STAFF moved to Friend of the Clan must not undo that
// move with this button (Dec 16, 2026, security hunt B-9; the
// Mr Squirrel case, Dec 11, 2026: a staff Move to Friend was
// silently reversed by a self-promotion the same day). The block
// is recorded by the staff move itself (store.markFriendMoveBlock)
// and cleared by any later member/guest standing write, so
// ordinary Friends - who arrived by application and carry no
// block - keep this flow exactly as before. DRAFT wording in the
// same pattern as the cleanup refusal above; flagged for the owner.
function friendMoveRefusal(guildId, member) {
  try {
    if (!store.getFriendMoveBlock(guildId, member.id)) return null;
    const friendRole = config.roles && config.roles.friend;
    if (friendRole && member.roles.cache.has(friendRole) && !holdsMemberRole(member)) {
      return 'Staff moved you to Friend of the Clan, so this one is theirs to change. Ask in Contact Staff and they will sort it.';
    }
  } catch { /* no block state readable: the role gates decide */ }
  return null;
}

// Become a Member: guest picks iron/main, bot promotes instantly
async function showMemberSelect(interaction) {
  const types = config.recruit?.types || {};
  const member = interaction.member;
  if (!types.guest?.roleId) {
    await interaction.reply({ content: 'The guest role is not set up. Tell staff.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  const caseRefusal = cleanupCaseRefusal(member.id);
  if (caseRefusal) {
    await interaction.reply({ content: caseRefusal, ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  const friendRefusal = friendMoveRefusal(interaction.guild.id, member);
  if (friendRefusal) {
    await interaction.reply({ content: friendRefusal, ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  if (holdsMemberRole(member)) {
    await interaction.reply({ content: 'You are already a member of the clan.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  if (types.guest?.roleId && !holdsGuestOrFriend(member, types)) {
    await interaction.reply({ content: 'This is for guests looking to join. Apply first if you have not.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  const menu = new StringSelectMenuBuilder()
    .setCustomId('member:select')
    .setPlaceholder('Pick your account type')
    .addOptions([
      { label: 'Ironman', value: 'iron', emoji: config.recruit?.ironEmojiId },
      { label: 'Main', value: 'main', emoji: config.recruit?.mainEmojiId },
    ]);
  await interaction.reply({
    content: 'Pick your account type.',
    components: [new ActionRowBuilder().addComponents(menu)],
    ephemeral: true,
  }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
}

async function handleMemberSelect(interaction) {
  if (interaction.customId !== 'member:select') return;
  const choice = interaction.values[0]; // 'iron' or 'main'
  const types = config.recruit?.types || {};
  const t = types[choice];
  if (!t || !t.roleId) {
    await interaction.reply({ content: 'Something went wrong. Try again.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  const member = interaction.member;
  if (!types.guest?.roleId) {
    await interaction.reply({ content: 'The guest role is not set up. Tell staff.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  // B-9 re-check at the pick, same as the door: a staff Move to
  // Friend between opening the menu and picking still blocks.
  const friendRefusalPick = friendMoveRefusal(interaction.guild.id, member);
  if (friendRefusalPick) {
    await interaction.reply({ content: friendRefusalPick, ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  // Re-verify guest status: they may have been approved via normal application
  // between opening the menu and picking. Prevents double promotion.
  if (holdsMemberRole(member)) {
    await interaction.reply({ content: 'You are already a member of the clan.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  if (types.guest?.roleId && !holdsGuestOrFriend(member, types)) {
    await interaction.reply({ content: 'This is for guests looking to join. Apply first if you have not.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  // Verify the role still exists (config could have changed since the menu was shown)
  const role = interaction.guild.roles.cache.get(t.roleId);
  if (!role || !memberRoleExists(interaction.guild)) {
    await interaction.reply({ content: 'That member role no longer exists. Tell staff.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  const guild = interaction.guild;

  // RSN confirm (ruling Nov 20, 2026): the guest application already
  // collected their RSN and staff approved it, so show the name on
  // file and let them confirm it is still theirs before anything
  // changes. No name on file (staff handed them the Guest role
  // directly) skips the step and promotes the way it always has.
  const answers = store.getApplicationAnswers(guild.id, member.id);
  const rsnOnFile = answers && answers.rsn ? String(answers.rsn).trim() : '';
  if (rsnOnFile) {
    pendingMemberPicks.set(member.id, { choice, at: Date.now() });
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('member:confirm').setLabel('Yes, that is my name').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('member:wrongname').setLabel('Not my name').setStyle(ButtonStyle.Secondary),
    );
    await interaction.update({
      content: `Joining as ${t.label}. Your RSN on file is **${rsnOnFile}**. Is that still your name?`,
      components: [row],
    }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  await executePromotion(interaction, choice);
}

// Staged Become a Member picks waiting on the RSN confirm tap.
// userId -> { choice, at }
const pendingMemberPicks = new Map();
const MEMBER_PICK_TTL_MS = 10 * 60 * 1000;

async function handleMemberConfirm(interaction) {
  const action = interaction.customId.split(':')[1];
  const userId = interaction.user.id;
  if (action === 'wrongname') {
    pendingMemberPicks.delete(userId);
    await interaction.update({
      content: `No problem, nothing changed. Update your name with the Link RSN steps in <#${config.channels?.botGuide}>, or ask staff to fix it, then tap Become a Member again.`,
      components: [],
    }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  if (action !== 'confirm') return;
  const staged = pendingMemberPicks.get(userId);
  if (!staged || Date.now() - staged.at > MEMBER_PICK_TTL_MS) {
    pendingMemberPicks.delete(userId);
    await interaction.update({ content: 'That pick timed out. Press Become a Member and pick again.', components: [] }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  pendingMemberPicks.delete(userId);
  // Re-verify before executing: roles may have changed since the pick.
  const types = config.recruit?.types || {};
  const member = interaction.member;
  const friendRefusalConfirm = friendMoveRefusal(interaction.guild.id, member);
  if (friendRefusalConfirm) {
    await interaction.update({ content: friendRefusalConfirm, components: [] }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  if (holdsMemberRole(member)) {
    await interaction.update({ content: 'You are already a member of the clan.', components: [] }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  if (types.guest?.roleId && !holdsGuestOrFriend(member, types)) {
    await interaction.update({ content: 'This is for guests looking to join. Apply first if you have not.', components: [] }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  const t = types[staged.choice];
  if (!t || !t.roleId || !interaction.guild.roles.cache.get(t.roleId) || !memberRoleExists(interaction.guild)) {
    await interaction.update({ content: 'Something went wrong. Try again.', components: [] }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  await interaction.deferUpdate();
  await executePromotion(interaction, staged.choice);
}

// The promotion itself. The interaction is already deferred (reply or
// update) by whichever path got here.
async function executePromotion(interaction, choice) {
  const types = config.recruit?.types || {};
  const t = types[choice];
  const member = interaction.member;
  const guild = interaction.guild;

  // Re-checked at execution (Dec 9, 2026): a cleanup case opened
  // between the pick and the confirm stops the promotion here too -
  // the standing write below would otherwise resurrect a 'left'
  // record over an open case.
  if (cleanupCaseRefusal(member.id)) {
    await interaction.editReply({ content: 'Your clan standing is being reviewed by staff right now, so this cannot go through. Ask in Contact Staff and they will sort it.', components: [] }).catch((e) => console.error('[tickets.js] Non-fatal error:', e.message));
    return;
  }

  // Same re-check for a staff Move to Friend (B-9): the block may
  // have landed between the confirm tap and execution.
  const friendRefusalExec = friendMoveRefusal(guild.id, member);
  if (friendRefusalExec) {
    await interaction.editReply({ content: friendRefusalExec, components: [] }).catch((e) => console.error('[tickets.js] Non-fatal error:', e.message));
    return;
  }

  // Record the promotion as membership (ruling Nov 20, 2026): an
  // approval writes this record, and the seniority sync, the website
  // roster, and the staff reports read it. Without it a promoted
  // member still read as a guest everywhere outside Discord. No
  // badge is recorded from the pick - the comp roster keeps typing
  // them from Wise Old Man, same as before.
  try {
    store.setMembershipStanding(guild.id, member.id, 'member', 'promotion');
  } catch (e) {
    console.error('[tickets.js] Membership record failed:', e.message);
  }
  // Same fresh start as a re-approval (fix pass): a returning
  // ex-member's stale seniority-assigned marker must not make the
  // sync skip ranking them forever.
  try {
    store.clearSeniorityAssigned(guild.id, member.id);
  } catch (e) {
    console.error('[tickets.js] Seniority marker clear failed:', e.message);
  }
  // Recorded BEFORE the first role add so role-watch's promotion path,
  // which fires on the Member role landing, sees a member and posts no
  // second welcome for this same promotion.

  // Member on, Guest/Friend off. Member is what makes them a member; the
  // Iron Sworn / Unbound label follows the pick (t.roleId) and the
  // other label comes off if they hold it, so nobody holds both.
  // Oath Forsakers is deliberately not touched here (open call).
  await member.roles.add(config.roles.member, 'Guest to member promotion').catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  if (types.guest?.roleId && member.roles.cache.has(types.guest.roleId)) {
    await member.roles.remove(types.guest.roleId, 'Guest to member promotion').catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  }
  if (config.roles.friend && member.roles.cache.has(config.roles.friend)) {
    await member.roles.remove(config.roles.friend, 'Friend to member promotion').catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  }
  await member.roles.add(t.roleId, 'Guest to member promotion').catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  const otherLabel = (choice === 'iron' ? types.main : types.iron)?.roleId;
  if (otherLabel && otherLabel !== t.roleId && member.roles.cache.has(otherLabel)) {
    await member.roles.remove(otherLabel, 'Guest to member promotion: label follows the pick').catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  }
  const entry = (config.seniorityRanks || []).find((r) => r.minMonths === 0);
  if (entry) await member.roles.add(entry.roleId, 'New member tenure rank').catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  // Queue the CC Rank Checklist entry (None -> Initiate), as an
  // approval does, so staff set the in-game rank.
  await addCcEntry(guild, member.id, 'None', 'Initiate').catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));

  try {
    require('./comp-roster').scheduleRefresh(guild);
  } catch (e) {
    console.error('[tickets.js] Comp roster refresh failed:', e.message);
  }

  // Promotion welcome in #general (short, not the new-joiner welcome)
  const generalChan = guild.channels.cache.get(config.recruit?.generalChannelId || config.channels?.general);
  if (generalChan) {
    const welcomeMsg = buildPromotionWelcome(member.id);
    await generalChan.send({ content: welcomeMsg, allowedMentions: { parse: ['users'] } }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  }

  await interaction.editReply({ content: `Welcome aboard! You joined as ${t.label}. Staff will meet you in-game to add you to the clan chat.`, components: [] }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
}

// No slash commands: /setup-tickets was retired in the Dec 10, 2026
// command cleanup - the panel posts through the single /setup
// command, which dispatches to setupTickets (exported below).
const commands = [];

module.exports = { commands, setupTickets, postTicketPanel, repostTicketPanel, handleTicketButton, handleMemberSelect, handleMemberConfirm, ensureStaffInTicketThread, THREAD_ADD_EXCLUDED_USER_IDS };
