// The Contact Staff panel and the Become a Member door.
//
// Merge session 2 (Dec 20, 2026): the panel's Report, Inquiry and
// Claim Reward buttons now open conversations on the one
// conversation engine (src/conversations/conversations.js). The retired ticket
// engine - its thread creation, its store writes and its welcome card
// - moved to src/tickets-archive.js (ARCHIVE, wired to nothing).
// What stays live here:
// - the panel post (/setup and Repost panels), wording from the
//   engine's signed set;
// - the CUTOVER close for tickets already open when the merge
//   shipped (the owner's ruling, Dec 19, 2026: "threads open at the
//   switch finish on the system that opened them") - their Close
//   button (ticket:close) and the old store's read;
// - Become a Member, which is a promotion flow, not a conversation,
//   and never enters the engine;
// - ensureStaffInTicketThread, now a thin name for the engine's one
//   thread-add copy (src/community/bounty.js calls it by this name).
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const store = require('../store');
const { isStaff, buildPromotionWelcome, bottomRankEntry, rankShortName, heldRankShortOf, isCardStyle } = require('../utils');
const { alertHealth } = require('../bot-health');
const conversations = require('./conversations');

const { addEntry: addCcEntry } = require('../cc-checklist');
const layouts = require('../layouts');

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

// A standing panel post carries the title either as its embed title
// (pre-style) or inside its container text (converted).
async function findStandingPanel(channel) {
  try {
    const msgs = await channel.messages.fetch({ limit: 25 });
    if (!msgs) return null;
    const authorId = channel.client && channel.client.user ? channel.client.user.id : null;
    for (const m of msgs.values()) {
      if (authorId && m.author && m.author.id !== authorId) continue;
      if ((m.embeds || []).some((e) => e.title === '⛧ Contact Staff ⛧')) return m;
      try {
        if (JSON.stringify(m.components || []).includes('Contact Staff')) return m;
      } catch { /* unserialisable components: not the panel */ }
    }
  } catch { /* unreadable channel: no panel found */ }
  return null;
}

async function postTicketPanel(channel) {
  // The owner's signed panel wording (Dec 19, 2026), held once in the
  // conversation engine; the button ids are unchanged so the live
  // panel keeps routing. Card style (Surface 12, Dec 25, 2026): a
  // converted post edits in place; a pre-style post is replaced once
  // (Discord sets the new style at creation, never by edit) - the
  // new post goes up, the panel record repoints to it, a pin
  // carries, and only then is the old post deleted. A transient
  // fetch error on the recorded post posts nothing, so a refresh
  // can never duplicate the panel. The record stood missing live
  // before this surface, so the standing post is also resolved from
  // the channel itself by its title.
  const { recordFor, setRecord } = require('../panel-store');
  // The owner's stored layout (src/layouts) posts in place of the
  // built-in panel when one stands and passes the payload check.
  const payload = layouts.applyPanelLayout('Contact Staff', conversations.panelPayload());
  let existing = null;
  const rec = recordFor('tickets');
  if (rec && rec.channelId === channel.id && rec.messageId) {
    try {
      existing = await channel.messages.fetch(rec.messageId);
    } catch (err) {
      if (!err || err.code !== 10008) return null;
    }
  }
  if (!existing) existing = await findStandingPanel(channel);
  if (existing && isCardStyle(existing)) {
    await existing.edit(payload);
    return existing;
  }
  if (existing) {
    const sent = await channel.send(payload);
    setRecord('tickets', channel.id, sent.id);
    if (existing.pinned) await sent.pin().catch(() => {});
    await existing.delete().catch(() => {});
    return sent;
  }
  const sent = await channel.send(payload);
  setRecord('tickets', channel.id, sent.id);
  return sent;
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
  const { seedRecord, findPanelMessage } = require('../panel-store');
  const existing = await findPanelMessage(channel, guild.client.user.id, '⛧ Contact Staff ⛧');
  if (existing) seedRecord('tickets', channel.id, existing.id);
  await postTicketPanel(channel);
  return true;
}

// ---- Staff thread membership ---------------------------------------
// The one thread-add copy lives in the conversation engine (merge
// session 2, Dec 20, 2026). Before that, this module and modmail.js
// each kept a hand-copied version of the add and of the exclusion
// list (owner ruling, Dec 11, 2026: "Remove nick from mod mail and
// tickets"). These two names stay for src/community/bounty.js.
const THREAD_ADD_EXCLUDED_USER_IDS = conversations.THREAD_ADD_EXCLUDED_USER_IDS;

async function ensureStaffInTicketThread(guild, thread, creatorId) {
  return conversations.ensureStaffInThread(guild, thread, creatorId);
}

// ---- Cutover: the old ticket store, read only -------------------------
// The thread id of the ticket a member has open on the OLD system,
// or null. The old system's own rule: a thread that still exists
// blocks a new ticket, unless it is archived or locked (a moderator
// finished it by hand). Only a proven unknown channel (10003) reads
// as gone; any other fetch error keeps it open. Nothing here writes
// the old store: no old record is rewritten at cutover.
async function openOldTicketThreadId(guild, userId) {
  if (!guild) return null;
  const existingId = store.getTicket(guild.id, userId);
  if (!existingId) return null;
  let existing = guild.channels && guild.channels.cache ? guild.channels.cache.get(existingId) : null;
  if (!existing) {
    try {
      existing = await guild.channels.fetch(existingId);
    } catch (err) {
      if (err && err.code === 10003) return null;
      return existingId;
    }
  }
  if (existing && !existing.archived && !existing.locked) return existingId;
  return null;
}

// The CUTOVER close for a ticket opened before the merge (old store,
// old Close button ticket:close). Unchanged from the retired engine:
// it finishes the old tickets on the system that opened them. Every
// conversation opened since the merge closes on the engine's one
// close path (conv:close:<threadId>) instead.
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

  // Archive and lock the thread instead of deleting. The record goes
  // only once that worked (Dec 21, 2026): dropped first, a failed
  // archive left an open thread whose Close button no longer knew it.
  try {
    await thread.send('Staff has closed this ticket.').catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    await thread.setLocked(true);
    await thread.setArchived(true);
    store.removeTicket(interaction.guildId, ownerId);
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
    // Report / Inquiry / Claim Reward: the engine's panel door.
    return conversations.openFromPanel(interaction, ticketType);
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
    if (require('../leavers/leaver-cleanup').getCase(userId)) {
      return 'Your clan standing is being reviewed by staff right now, so this cannot go through. Ask in Contact Staff and they will sort it.';
    }
  } catch { /* no cleanup state readable: the role gates decide */ }
  return null;
}

// Become a Member: the guest answers the clan application's own two
// questions (merge session 2 step 6, the owner's ruling Dec 20, 2026),
// then the bot promotes them. The question payloads are recruit's
// own (guestKindPayload / modePickPayload in src/applications/recruit.js), so the
// wording, options and emoji cannot drift from the application flow;
// only the button ids are re-pointed to this flow:
//   apply:pickkind:<ironman|main>  -> member:kind:<ironman|main>
//   apply:pick:<badge|auto>        -> member:pick:<badge|auto>
// buttons.js sends every member:* button to handleMemberButton.
const MEMBER_PICK_IDS = [['apply:pickkind:', 'member:kind:'], ['apply:pick:', 'member:pick:']];
function memberPickPayload(payload) {
  for (const row of payload.components || []) {
    for (const btn of row.components || []) {
      const id = String((btn.data && btn.data.custom_id) || '');
      const hit = MEMBER_PICK_IDS.find(([from]) => id.startsWith(from));
      // An id this flow does not own would route a member into the
      // application flow: refuse the payload rather than show it.
      if (!hit) throw new Error(`unmapped picker button id: ${id}`);
      btn.setCustomId(hit[1] + id.slice(hit[0].length));
    }
  }
  return payload;
}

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
  if (holdsMemberRole(member)) {
    await interaction.reply({ content: 'You are already a member of the clan.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  if (types.guest?.roleId && !holdsGuestOrFriend(member, types)) {
    await interaction.reply({ content: 'This is for guests looking to join. Apply first if you have not.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }
  // First question: "What game mode do you play?" (Ironman / Main).
  let payload;
  try {
    // Through the layout store (src/layouts). The three steps share
    // one ephemeral message (each edits the last), so all pin the
    // message style.
    payload = layouts.applyLayout('Become a Member — Game-Mode Pick',
      memberPickPayload(require('../applications/recruit').buildGuestKindPick()), { editsInPlace: true });
  } catch (e) {
    console.error('[tickets.js] Become a Member picker failed:', e.message);
    await interaction.reply({ content: 'Something went wrong. Try again.', ephemeral: true }).catch((err) => console.error("[tickets.js] Non-fatal error:", err.message));
    return;
  }
  await interaction.reply({ ...payload, ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
}

// Every member:* button: the two picker questions, then the RSN
// confirm (member:confirm / member:wrongname).
async function handleMemberButton(interaction) {
  const [, action, pick] = interaction.customId.split(':');
  if (action === 'kind') return handleMemberKindPick(interaction, pick);
  if (action === 'pick') return handleMemberModePick(interaction, pick);
  return handleMemberConfirm(interaction);
}

// "What game mode do you play?" answered. Ironman leads to "What kind
// of iron are you?"; Main completes the pick with badge 'main', as
// recruit's handleGuestKindPick does.
async function handleMemberKindPick(interaction, pick) {
  if (pick === 'main') return proceedWithMemberPick(interaction, 'main', 'main');
  if (pick !== 'ironman') return;
  let payload;
  try {
    payload = layouts.applyLayout('Become a Member — Badge Pick',
      memberPickPayload(require('../applications/recruit').buildModePick()), { editsInPlace: true });
  } catch (e) {
    console.error('[tickets.js] Become a Member picker failed:', e.message);
    await interaction.update({ content: 'Something went wrong. Try again.', components: [] }).catch((err) => console.error("[tickets.js] Non-fatal error:", err.message));
    return;
  }
  await interaction.update(payload).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
}

// "What kind of iron are you?" answered: the badge is the pick, null
// for "Not sure", as recruit's handleModePick reads it. 'main' is not
// an iron answer (the screen never offers it), so it is refused here.
async function handleMemberModePick(interaction, pick) {
  const badge = pick === 'auto' ? null : pick;
  const { BADGES } = require('../teams');
  if (badge !== null && (badge === 'main' || !BADGES.some((b) => b.id === badge))) return;
  return proceedWithMemberPick(interaction, 'iron', badge);
}

// A menu from the old one-step picker (shown before this build) can
// still be on someone's screen: send them back to the button.
async function handleMemberSelect(interaction) {
  if (interaction.customId !== 'member:select') return;
  await interaction.reply({ content: 'That pick timed out. Press Become a Member and pick again.', ephemeral: true }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
}

// The finished pick: choice is the game mode ('iron' or 'main', the
// same gameMode value recruit records), badge the per-RSN badge
// recruit would store with the names (null for "Not sure").
async function proceedWithMemberPick(interaction, choice, badge) {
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
    pendingMemberPicks.set(member.id, { choice, badge, at: Date.now() });
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('member:confirm').setLabel('Yes, that is my name').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('member:wrongname').setLabel('Not my name').setStyle(ButtonStyle.Secondary),
    );
    await interaction.update(layouts.applyLayout('Become a Member — Confirm Card', {
      content: `Joining as ${t.label}. Your RSN on file is **${rsnOnFile}**. Is that still your name?`,
      components: [row],
    }, { editsInPlace: true, slots: { 'Game mode': String(t.label), RSN: rsnOnFile } })).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
    return;
  }

  await interaction.deferUpdate();
  await executePromotion(interaction, choice, badge);
}

// Staged Become a Member picks waiting on the RSN confirm tap.
// userId -> { choice, badge, at }
const pendingMemberPicks = new Map();
const MEMBER_PICK_TTL_MS = 10 * 60 * 1000;

async function handleMemberConfirm(interaction) {
  const action = interaction.customId.split(':')[1];
  const userId = interaction.user.id;
  if (action === 'wrongname') {
    pendingMemberPicks.delete(userId);
    await interaction.update({
      content: 'No problem, nothing changed. Update your name by running /profile and pressing Link RSN, or ask staff to fix it, then tap Become a Member again.',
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
  await executePromotion(interaction, staged.choice, staged.badge ?? null);
}

// The picker's writes, as recruit's flow makes them (submit + approval
// prelink): gameMode on the application record, the badge on each of
// the record's names, and the badge stated per linked RSN through
// setStatedBadge, then the mode role sync. A null badge ("Not sure")
// states nothing, as recruit does. With no application on file, or one
// whose names are not linked any more (a rename), the badge is stated
// on the active linked RSN (Dec 21, 2026: the pick used to be dropped
// with nothing said).
// Runs only after every role change landed, so a failed promotion
// records nothing. Never throws: the promotion has already happened.
async function recordMemberPick(client, guildId, userId, gameMode, badge) {
  try {
    const record = store.getApplicationAnswers(guildId, userId);
    const prelinkNames = record && record.prelink && Array.isArray(record.prelink.names) ? record.prelink.names.map((n) => n && n.name).filter(Boolean) : [];
    const names = prelinkNames.length ? prelinkNames : require('../applications/recruit').parseRsnList((record && record.rsn) || '');
    if (record) {
      const next = { ...record, gameMode };
      if (record.prelink && Array.isArray(record.prelink.names)) {
        next.prelink = { ...record.prelink, names: record.prelink.names.map((n) => ({ ...n, badge })) };
      }
      store.setApplicationAnswers(guildId, userId, next);
    }
    if (!badge) return;
    const { setStatedBadge, syncModeRoles } = require('../teams');
    const { getRsnEntry } = require('../rsn-links');
    const entry = getRsnEntry(userId) || {};
    const linked = new Set((entry.rsns || []).map((r) => String(r).toLowerCase()));
    let targets = names.filter((rsn) => linked.has(String(rsn).toLowerCase()));
    if (!targets.length) targets = [entry.active || (entry.rsns || [])[0]].filter(Boolean);
    for (const rsn of targets) setStatedBadge(userId, rsn, badge);
    if (!targets.length) console.error(`[tickets.js] Become a Member pick for ${userId} (${badge}) has no linked RSN to go on`);
    if (targets.length) await syncModeRoles(client, userId).catch((e) => console.error('[tickets.js] Mode role sync failed:', e.message));
  } catch (e) {
    console.error(`[tickets.js] Become a Member pick write failed for ${userId}:`, e.message);
  }
}

// ---- Exact standing restore (fix pass, Dec 20, 2026) ---------------
// A failed promotion must leave the recorded standing exactly as it
// was before the attempt (session 3 ruling 8). The snapshot/restore
// pair lives in the store, with the record it restores: this flow
// calls store.snapshotMembershipRecord before the standing write
// and store.restoreMembershipRecord on the rollback path below.

// The promotion itself. The interaction is already deferred (reply or
// update) by whichever path got here.
async function executePromotion(interaction, choice, badge = null) {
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

  // Record the promotion as membership (ruling Nov 20, 2026): an
  // approval writes this record, and the seniority sync, the website
  // roster, and the staff reports read it. Without it a promoted
  // member still read as a guest everywhere outside Discord. The
  // pick's gameMode and badge are written after the role changes
  // land (recordMemberPick), the same writes recruit's flow makes.
  // Recorded BEFORE the first role add so role-watch's promotion path,
  // which fires on the Member role landing, sees a member and posts no
  // second welcome for this same promotion. The record it replaces is
  // snapshotted so a failed promotion puts it back EXACTLY, timestamp
  // included (fix pass, Dec 20, 2026, session 3 ruling 8: a failed
  // promotion writes nothing).
  let snapshot = null;
  try {
    snapshot = store.snapshotMembershipRecord(guild.id, member.id);
  } catch (e) {
    console.error('[tickets.js] Membership snapshot failed:', e.message);
  }
  let written = null;
  if (snapshot) {
    try {
      store.setMembershipStanding(guild.id, member.id, 'member', 'promotion');
      written = (store.getMembership(guild.id) || {})[member.id] || null;
    } catch (e) {
      console.error('[tickets.js] Membership record failed:', e.message);
    }
  }

  // Member on, Guest/Friend off. Member is what makes them a member; the
  // Iron Sworn / Unbound label follows the pick (t.roleId) and the
  // other label comes off if they hold it, so nobody holds both.
  // The Forsaken is deliberately not touched here (open call).
  // Every role change is checked (merge session 2, inventory: a failed
  // Member add still stripped Guest/Friend and said "Welcome aboard"):
  // if the Member add fails nothing is removed. If any later change
  // fails (fix pass, Dec 20, 2026, session 3 ruling 8) the Member role
  // comes back off and any Guest/Friend this attempt removed goes back
  // on, so the member holds no Member role and role-watch has nothing
  // to finish; the standing record goes back byte for byte; the
  // seniority marker is never touched; nobody is welcomed, nothing is
  // queued or written; Bot Health is told who and what.
  const entry = bottomRankEntry();
  const heldRank = heldRankShortOf(member);
  const failed = [];
  const step = async (label, fn) => {
    try { await fn(); return true; } catch (e) {
      console.error(`[tickets.js] Promotion step failed (${label}) for ${member.id}:`, e.message);
      failed.push(`${label} (${e.message})`);
      return false;
    }
  };
  const removedAccess = [];
  const memberOn = await step('add Member', () => member.roles.add(config.roles.member, 'Guest to member promotion'));
  if (memberOn) {
    if (types.guest?.roleId && member.roles.cache.has(types.guest.roleId)) {
      if (await step('remove Guest', () => member.roles.remove(types.guest.roleId, 'Guest to member promotion'))) removedAccess.push(types.guest.roleId);
    }
    if (!failed.length && config.roles.friend && member.roles.cache.has(config.roles.friend)) {
      if (await step('remove Friend', () => member.roles.remove(config.roles.friend, 'Friend to member promotion'))) removedAccess.push(config.roles.friend);
    }
    if (!failed.length) await step(`add ${t.label || choice} label`, () => member.roles.add(t.roleId, 'Guest to member promotion'));
    const otherLabel = (choice === 'iron' ? types.main : types.iron)?.roleId;
    if (!failed.length && otherLabel && otherLabel !== t.roleId && member.roles.cache.has(otherLabel)) {
      await step('remove the other label', () => member.roles.remove(otherLabel, 'Guest to member promotion: label follows the pick'));
    }
    if (!failed.length && entry) await step('add the new member tenure rank', () => member.roles.add(entry.roleId, 'New member tenure rank'));
  }
  if (failed.length) {
    // Roll the access roles back: Member off first, then whatever
    // Guest/Friend this attempt took away goes back on.
    let memberStillOn = false;
    const rollbackFailed = [];
    if (memberOn) {
      try {
        await member.roles.remove(config.roles.member, 'Become a Member did not complete: rolled back');
      } catch (e) {
        memberStillOn = true;
        rollbackFailed.push(`remove Member (${e.message})`);
        console.error(`[tickets.js] Promotion rollback failed (remove Member) for ${member.id}:`, e.message);
      }
      for (const roleId of removedAccess) {
        try {
          await member.roles.add(roleId, 'Become a Member did not complete: rolled back');
        } catch (e) {
          rollbackFailed.push(`put back <@&${roleId}> (${e.message})`);
          console.error(`[tickets.js] Promotion rollback failed (put back ${roleId}) for ${member.id}:`, e.message);
        }
      }
    }
    // The standing record. If the Member role could not be taken back
    // off, the 'member' record stays: it matches the role they still
    // hold, so role-watch has nothing to finish and posts no welcome.
    let recordNote = 'their standing record was put back exactly as it was';
    if (memberStillOn) {
      recordNote = 'the Member role could NOT be taken back off, so their standing record was left at member to match it';
    } else if (snapshot && written) {
      try {
        if (!store.restoreMembershipRecord(guild.id, member.id, snapshot, written)) {
          recordNote = 'their standing record changed during the attempt and was left as it now stands';
        }
      } catch (e) {
        recordNote = `their standing record could NOT be put back (${e.message})`;
        console.error('[tickets.js] Membership record restore failed:', e.message);
      }
    }
    const rollbackNote = !memberOn
      ? 'No role was changed.'
      : rollbackFailed.length
        ? `Rolling back also failed: ${rollbackFailed.join('; ')}.`
        : 'The Member role was taken back off and any Guest/Friend role this attempt removed was put back.';
    await alertHealth(interaction.client, `promotion-roles-failed:${member.id}`, `Become a Member: the promotion for <@${member.id}> (user ${member.id}) did not complete. Failed: ${failed.join('; ')}. ${rollbackNote} They were not welcomed and ${recordNote}; check their roles by hand.`).catch(() => {});
    await interaction.editReply({ content: 'Something went wrong. Try again.', components: [] }).catch((e) => console.error('[tickets.js] Non-fatal error:', e.message));
    return;
  }
  // Every step landed. Same fresh start as a re-approval (fix pass): a
  // returning ex-member's stale seniority-assigned marker must not make
  // the sync skip ranking them forever. Cleared only now, after every
  // promotion step succeeded (fix pass, Dec 20, 2026).
  try {
    store.clearSeniorityAssigned(guild.id, member.id);
  } catch (e) {
    console.error('[tickets.js] Seniority marker clear failed:', e.message);
  }
  // The picker's gameMode and per-RSN badge, as recruit writes them.
  await recordMemberPick(interaction.client, guild.id, member.id, choice, badge);

  // Queue the CC Rank Checklist entry, as an approval does, so staff
  // set the in-game rank: from the rank actually held to the
  // ladder's real bottom rung.
  if (entry) await addCcEntry(guild, member.id, heldRank || 'None', rankShortName(entry.name)).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  else console.error('[tickets.js] No bottom tenure rank in config; CC checklist entry skipped for', member.id);

  // The promotion is announced, not called out directly
  // (Dec 23, 2026, fix-all round 2): standing.changed subscribers
  // (comp roster, WOM Sync) react in src/events.js.
  await require('../events').emit('standing.changed', { client: interaction.client, guild, userId: member.id, to: 'member' });

  // Promotion welcome in #general (short, not the new-joiner welcome)
  const generalChan = guild.channels.cache.get(config.recruit?.generalChannelId || config.channels?.general);
  if (generalChan) {
    const welcomeMsg = buildPromotionWelcome(member.id);
    // A test account's promotion welcome still posts; it just
    // pings nobody (Dec 26, 2026), not even the account itself.
    await generalChan.send({ content: welcomeMsg, allowedMentions: conversations.isTestAccount(member.id) ? { parse: [] } : { parse: ['users'] } }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
  }

  await interaction.editReply({ content: `Welcome aboard! You joined as ${t.label}. Staff will meet you in-game to add you to the clan chat.`, components: [] }).catch((e) => console.error("[tickets.js] Non-fatal error:", e.message));
}

// No slash commands: /setup-tickets was retired in the Dec 10, 2026
// command cleanup - the panel posts through the single /setup
// command, which dispatches to setupTickets (exported below).
const commands = [];

module.exports = { commands, setupTickets, postTicketPanel, repostTicketPanel, handleTicketButton, handleMemberSelect, handleMemberButton, ensureStaffInTicketThread, THREAD_ADD_EXCLUDED_USER_IDS, openOldTicketThreadId };
