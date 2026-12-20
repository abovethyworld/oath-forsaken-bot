// ARCHIVE - NOT WIRED, NOT LOADED (merge session 2, Dec 20, 2026;
// owner rule: archive, never delete - the same treatment
// src/modmail-archive.js and src/teams.js got).
//
// What is here, copied verbatim from src/tickets.js as it stood at
// origin/main 4e57322, and why it was archived:
// - TICKET_TYPES: the per-button ticket themes. The panel door now
//   opens conversations on the one conversation engine
//   (src/conversations.js), whose opening cards carry the owner's signed
//   wording (Dec 19, 2026).
// - postTicketPanel (old body): the pre-merge panel wording. The live
//   postTicketPanel in src/tickets.js posts the engine's signed panel.
// - ticketClaims, THREAD_ADD_EXCLUDED_USER_IDS,
//   ensureStaffInTicketThread (old body), createTicket,
//   createTicketInner: the retired ticket engine - its own thread
//   creation, its ticket store writes, its welcome card and Close
//   button, and its own hand-kept copy of the staff thread-add and
//   the exclusion list. The engine holds the one thread-add copy
//   now; src/tickets.js keeps the ensureStaffInTicketThread name as a
//   thin call into it (src/bounty.js uses that name).
//
// NOT archived (still live in src/tickets.js): the cutover close
// (closeTicket, ticket:close) and the old ticket store's read, so the
// tickets already open when the merge shipped finish on the system
// that opened them (the owner's ruling, Dec 19, 2026); and the Become a
// Member promotion door, which was never part of the ticket engine.
//
// This file is a reference copy: it references helpers that lived in
// src/tickets.js and src/utils.js (config, store, safeFetch,
// deleteThreadNotification, ZAMORAK_RED, postOrEdit, discord.js
// builders) and is not runnable standalone. Nothing requires it.

// ---- Ticket themes (archived) ------------------------------------------
// Per-button ticket themes (every ticket themed to the button clicked)
const TICKET_TYPES = {
  report: { label: 'Report', emoji: '⚠️', intro: 'Tell staff what happened. Include names, dates, and any proof.' },
  inquiry: { label: 'Inquiry', emoji: '💬', intro: 'Ask your question below.' },
  claim: { label: 'Reward Claim', emoji: '🏆', intro: 'Tell staff what you won and which event it was from.' },
};

// ---- Old panel wording (archived) ------------------------------------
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

// ---- The retired ticket engine (archived) ------------------------------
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

