// Standing watch (Dec 11, 2026): tracks standing-role changes made
// BY HAND in Discord, the gap behind the Kristy case - approved as
// a guest on Oct 14, 2026, handed the Member roles by hand at some
// unknown date, and carrying no membership record until a sweep
// found the drift months later. Role watch (src/staff/role-watch.js)
// already lines records up behind the two moves it can decide on
// its own (guest handed a member role, member handed Guest) and
// flags the rest on the Role Sync panel, but a panel flag nobody
// acts on is not tracking: the owner's order was a watcher that names
// the change and who made it, with the fix one tap away.
//
// How it works:
//  - The same GuildMemberUpdate hook as role watch (wired in
//    index.js) wakes it when a standing role changes: Member,
//    Guest, Friend of the Clan, or a seniority rank role. Events
//    for one member coalesce over a short window, so a rank swap
//    or a multi-role edit is judged once, on the final state.
//  - At fire time the state is re-read fresh. Role watch settles
//    first (its own 5s), so the moves it auto-records are already
//    consistent here and stay silent. The watcher speaks only
//    when the roles imply a standing the record does not say:
//    a member/guest/friend state, or a held rank role, against a
//    missing or different record.
//  - The change is attributed through the audit log (the
//    MemberRoleUpdate entry for that member). A bot actor - this
//    bot above all, whose flows write their own records - is
//    skipped. A human actor is named in the entry. When the log
//    names nobody, the watcher proceeds only if the change
//    clearly was not the bot's: no recent role-watch action for
//    the member and no freshly written record. Otherwise it skips
//    and logs, rather than guess.
//  - One entry per member in the Bot Health channel: who changed,
//    who made the change, and two buttons, gated to the Lord of
//    Chaos role alone (isOwner, no Administrator bypass - the
//    same gate as Set standing, whose write path the Record
//    button reuses):
//      Record as <standing> - writes the record the roles imply
//        (setMembershipStanding, or the record clear for Friend)
//        and runs the standing reconcile in the same action, then
//        resolves the entry.
//      Dismiss - the state is intentional. The dismissal is kept
//        against the member's current role-state signature, so
//        the same state never flags again; any later standing
//        role change re-arms the watcher.
//  - Posting an entry supersedes the Role Sync panel's passive
//    flags for that member (the norecord / friend rows clear -
//    the actionable entry replaces them), and the daily sweep
//    defers to an open entry or a matching dismissal instead of
//    re-flagging. Role watch's other duties (its auto-records,
//    the demotion and left flags) are untouched.
//  - A departed member (record 'left', an open cleanup case, the
//    departed registry) never gets a record offer: their restore
//    flow owns the record, so the watcher skips and logs. Settled
//    members (src/wom-sync/sync-settled.js) are likewise left alone -
//    staff have already ruled on their case.
//
// State lives in data/standing-watch.json: the open entries and
// the dismissals, written atomically through the store.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  AuditLogEvent,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const store = require('../store');
const { isOwner, safeFetch, safeFetchResult, roleIdsOf } = require('../utils');
const layouts = require('../layouts');

const HOUSE_RED = 0xA31621;
const TAG = '[standing-watch]';
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'standing-watch.json');
const COALESCE_MS = 8000;
const AUDIT_WINDOW_MS = 10 * 60 * 1000;
const BOT_ACTION_FRESH_MS = 15 * 60 * 1000;
const OWNER_ONLY = 'Owner only.';

// The real Mod-Log channel, for the Record audit line. This is its
// own config key on purpose: config.channels.modLog points at
// Mod-And-Notes (the known trap - notes.js reads it deliberately,
// note posts belong there) and must never be used here. Same
// precedent as modmail's config.modmail.logChannelId.
function auditLogChannelId() {
  return (config.standingWatch && config.standingWatch.logChannelId) || null;
}

// Standing roles, all read from config - never hardcoded. A rank
// role is a member's rank, so holding one implies member standing
// the same way the checklist reconcile treats it.
const MEMBER_ID = (config.roles || {}).member || null;
const GUEST_ID = (config.roles || {}).guest || null;
const FRIEND_ID = (config.roles || {}).friend || null;
const RANK_IDS = (config.seniorityRanks || []).map((r) => r && r.roleId).filter(Boolean);
const STANDING_ROLE_IDS = [MEMBER_ID, GUEST_ID, FRIEND_ID, ...RANK_IDS].filter(Boolean);

const LABELS = { member: 'Member', guest: 'Guest', friend: 'Friend of the Clan' };
const label = (s) => LABELS[s] || s;

// ---- Role sets ----------------------------------------------------------

// True when a standing role's presence differs between two sets.
function standingChanged(oldIds, newIds) {
  for (const id of STANDING_ROLE_IDS) {
    if (oldIds.has(id) !== newIds.has(id)) return true;
  }
  return false;
}

function changedStandingRoles(oldIds, newIds) {
  return STANDING_ROLE_IDS.filter((id) => oldIds.has(id) !== newIds.has(id));
}

// ---- The decision (pure) --------------------------------------------------
// The standing the roles imply, or null when they imply none.
// A member role decides it outright; Friend with no member role
// is the Friend state (a held rank beside it is the reconcile's
// Remove-entry business, not a member claim); a rank role with no
// access role still implies member - nobody hands a clan rank to
// a guest by accident without meaning the promotion; Guest is the
// weakest signal and loses to all of the above.
function impliedStanding(roleIds) {
  const roles = roleIds instanceof Set ? roleIds : new Set(roleIds || []);
  const has = (id) => !!id && roles.has(id);
  if (has(MEMBER_ID)) return 'member';
  if (has(FRIEND_ID) && !has(GUEST_ID)) return 'friend';
  if (RANK_IDS.some(has)) return 'member';
  if (has(GUEST_ID)) return 'guest';
  if (has(FRIEND_ID)) return 'friend';
  return null;
}

// The standing the record side says, in the same vocabulary: a
// record speaks for itself; no record while holding Friend IS
// the Friend state (the record clear is how Friend is recorded),
// and no record otherwise is no standing at all.
function effectiveStanding(standing, roleIds) {
  if (standing) return standing;
  const roles = roleIds instanceof Set ? roleIds : new Set(roleIds || []);
  if (FRIEND_ID && roles.has(FRIEND_ID)) return 'friend';
  return null;
}

// The dismissal signature: the standing roles held plus the
// recorded standing. A dismissal covers exactly this state; any
// change to either leg is a new state and re-arms the watcher.
function signatureFor(roleIds, standing) {
  const roles = roleIds instanceof Set ? roleIds : new Set(roleIds || []);
  const held = STANDING_ROLE_IDS.filter((id) => roles.has(id)).sort();
  return `${held.join(',')}|${standing || 'none'}`;
}

// ---- State ------------------------------------------------------------------
function emptyState() {
  return { version: 1, open: {}, dismissed: {} };
}

function loadState() {
  const raw = store.loadJsonSafe(STATE_FILE, emptyState, (v) => v && typeof v === 'object' && !Array.isArray(v));
  return {
    version: 1,
    open: raw.open && typeof raw.open === 'object' && !Array.isArray(raw.open) ? raw.open : {},
    dismissed: raw.dismissed && typeof raw.dismissed === 'object' && !Array.isArray(raw.dismissed) ? raw.dismissed : {},
  };
}

function saveState(state) {
  store.atomicWrite(STATE_FILE, { version: 1, open: state.open, dismissed: state.dismissed });
}

// Read by the role-watch sweep: an open Bot Health entry already
// owns this member's case, so the panel does not flag it twice.
function hasOpenEntry(userId) {
  return !!loadState().open[String(userId)];
}

// Read by the role-watch sweep: a dismissed state stays dismissed.
function isDismissed(userId, sig) {
  const d = loadState().dismissed[String(userId)];
  return !!d && d.sig === sig;
}

// ---- Attribution --------------------------------------------------------------
// Did this audit entry change any of the standing roles in the
// diff? An entry whose changes cannot be read counts as a match -
// it names the member inside the window, and ruling it out on a
// parse gap would lose the attribution entirely.
function entryTouchesRoles(entry, diffIds) {
  const changes = Array.isArray(entry.changes) ? entry.changes : [];
  if (!changes.length) return true;
  const diff = new Set(diffIds || []);
  for (const change of changes) {
    if (!change || (change.key !== '$add' && change.key !== '$remove')) continue;
    for (const side of [change.new, change.old]) {
      if (!Array.isArray(side)) continue;
      for (const role of side) {
        if (role && diff.has(String(role.id))) return true;
      }
    }
  }
  return false;
}

// Who made the change? { kind: 'human', user } names them;
// { kind: 'bot' } is a bot account (this bot's flows write their
// own records - never tracked); { kind: 'unknown' } means the log
// held no entry for this member inside the window.
async function findActor(guild, userId, diffIds, sinceMs, opts = {}) {
  const fetchLogs = opts.fetchAuditLogs
    || (guild && typeof guild.fetchAuditLogs === 'function' ? (q) => guild.fetchAuditLogs(q) : null);
  if (!fetchLogs) return { kind: 'unknown' };
  try {
    const logs = await fetchLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 10 });
    const entries = logs && logs.entries ? [...logs.entries.values()] : [];
    const now = Date.now();
    const hits = entries.filter((e) => e && e.target && String(e.target.id) === String(userId)
      && (e.createdTimestamp || 0) >= sinceMs - 5000
      && now - (e.createdTimestamp || 0) < AUDIT_WINDOW_MS
      && entryTouchesRoles(e, diffIds));
    if (!hits.length) return { kind: 'unknown' };
    hits.sort((a, b) => (b.createdTimestamp || 0) - (a.createdTimestamp || 0));
    const executor = hits[0].executor;
    if (!executor) return { kind: 'unknown' };
    if (executor.bot) return { kind: 'bot', user: executor };
    return { kind: 'human', user: executor };
  } catch (err) {
    console.error(`${TAG} audit log read failed:`, err.message);
    return { kind: 'unknown' };
  }
}

// The cautious fallback for an unnamed change: the bot's own
// recent work is on the Role Sync panel's recent list, and every
// bot flow that moves a standing role writes the record in the
// same action - so a recent bot action for this member, or a
// record written moments ago, means hands off.
function botLikelyActed(userId, rec, now = Date.now()) {
  try {
    const recent = require('../ranks/role-sync-panel').loadState().recent || [];
    const hit = recent.find((r) => r && String(r.userId) === String(userId));
    if (hit && typeof hit.at === 'number' && now - hit.at * 1000 < BOT_ACTION_FRESH_MS) return true;
  } catch { /* no panel state readable: the record check below still applies */ }
  if (rec && typeof rec.at === 'number' && now - rec.at < BOT_ACTION_FRESH_MS) return true;
  return false;
}

// ---- Entry rendering ------------------------------------------------------------
function entryText({ userId, implied, recorded, actorId }) {
  const lines = [
    '⛧ Standing watch ⛧',
    `<@${userId}> — standing roles changed by hand, and the record does not match.`,
    `Roles say: **${label(implied)}** · Record says: **${recorded ? label(recorded) : 'no record'}**`,
    actorId ? `Changed by: <@${actorId}>` : 'Changed by: not named in the audit log.',
    `Record as ${label(implied)} updates the record to match the roles. Dismiss leaves both as they are.`,
  ];
  return lines.join('\n');
}

// The Record button names the person it records (Dec 24, 2026,
// the house style: a button that acts on a person carries their
// name), and still names the standing it records, since that is
// the decision on the button. Dismiss keeps its action name: it
// acts on the entry as a whole and leaves the person untouched.
// A name that cannot be read falls back to the action-only label.
function entryButtons(userId, implied, name) {
  const who = typeof name === 'string' ? name.replace(/[*`]/g, '').trim() : '';
  const recordLabel = who ? `Record ${who} as ${label(implied)}` : `Record as ${label(implied)}`;
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`swatch:record:${userId}`)
      .setLabel(recordLabel.slice(0, 80))
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`swatch:dismiss:${userId}`)
      .setLabel('Dismiss')
      .setStyle(ButtonStyle.Secondary),
  )];
}

// The entry post in the new card style (Dec 24, 2026, Surface 7
// of the card-style run): one red container holding the entry's
// words as text, a divider, then the Record and Dismiss buttons.
// This surface has no card picture and no embed form: the words
// are the surface, so the card form and the fallback are the same
// payload. The title line stands as the container's heading, so
// the entry reads title first at a glance; every word under it is
// entryText's, unchanged. A resolved entry carries the same frame
// with no buttons.
function headingText(text) {
  const nl = text.indexOf('\n');
  if (nl < 0) return `## ${text}`;
  return `## ${text.slice(0, nl)}${text.slice(nl)}`;
}

// slots: the open entry's live values for the layout store
// ("Standing Watch Entry", the open form). The resolved forms pass
// none and stay built-in: the template is the open form only.
function buildPayload(text, rows, slots) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(headingText(text)));
  if (rows && rows.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...rows);
  }
  const payload = {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
  if (!slots) return payload;
  // The entry is edited in place (re-flag, then resolved).
  return layouts.applyLayout('Standing Watch Entry', payload, { slots, editsInPlace: true });
}

// The open entry's slot values: the same values entryText and
// entryButtons put in the built-in entry.
function entrySlots(info) {
  const slots = {
    'User ID': String(info.userId),
    Standing: label(info.implied),
    'Record standing': info.recorded ? label(info.recorded) : 'no record',
  };
  if (info.actorId) slots['Changed by ID'] = String(info.actorId);
  const who = typeof info.name === 'string' ? info.name.replace(/[*`]/g, '').trim() : '';
  if (who) slots['Member name'] = who;
  return slots;
}

function isV2Message(msg) {
  return !!(msg && msg.flags && typeof msg.flags.has === 'function'
    && msg.flags.has(MessageFlags.IsComponentsV2));
}

const resolvedRecorded = (userId, standing, byId) =>
  `⛧ Standing watch ⛧\nResolved — <@${userId}> is now recorded as **${label(standing)}**, by <@${byId}>.`;
const resolvedDismissed = (userId, byId) =>
  `⛧ Standing watch ⛧\nDismissed by <@${byId}> — <@${userId}>'s roles and record were left as they are. This state will not flag again unless their standing roles change.`;
const resolvedSorted = (userId) =>
  `⛧ Standing watch ⛧\nResolved — <@${userId}>'s roles and record now agree.`;
const resolvedDeparted = (userId) =>
  `⛧ Standing watch ⛧\nClosed — <@${userId}> has left or has a cleanup case open; that flow owns their record now.`;

// Edit an open entry's message to its resolved text, buttons off.
// Best-effort: a deleted message or channel just leaves the state
// cleanup to the caller. A pre-style post cannot take the new
// style by edit, so it is deleted once and the resolved post takes
// its place in the same channel; a post that reads gone (10008)
// gets the same fresh resolved post. A transient fetch error
// leaves the entry as it stands rather than risk a duplicate.
async function editEntry(client, open, text) {
  if (!client || !open || !open.messageId || !open.channelId) return false;
  try {
    const channel = await safeFetch(client.channels.fetch(open.channelId), 'standing watch entry channel');
    if (!channel || !channel.messages) return false;
    const res = await safeFetchResult(channel.messages.fetch(open.messageId), 'standing watch entry message');
    if (res.error && !res.gone) return false;
    const payload = buildPayload(text, null);
    if (res.value) {
      const msg = res.value;
      const flagsReadable = msg.flags && typeof msg.flags.has === 'function';
      if (flagsReadable && !isV2Message(msg)) {
        await msg.delete();
        await channel.send(payload);
        return true;
      }
      await msg.edit(payload);
      return true;
    }
    await channel.send(payload);
    return true;
  } catch (err) {
    console.error(`${TAG} entry edit failed:`, err.message);
    return false;
  }
}

// Post the entry, or edit the member's already-open one - entries
// never stack. A vanished open message is replaced with a fresh
// post. Returns the stored entry, or null when nothing posted.
async function postOrEditEntry(client, info) {
  const state = loadState();
  const existing = state.open[info.userId];
  const text = entryText(info);
  const payload = buildPayload(text, entryButtons(info.userId, info.implied, info.name), entrySlots(info));
  let carryPin = false;
  if (existing && existing.messageId && existing.channelId) {
    try {
      const channel = await safeFetch(client.channels.fetch(existing.channelId), 'standing watch entry channel');
      const res = channel && channel.messages
        ? await safeFetchResult(channel.messages.fetch(existing.messageId), 'standing watch entry message')
        : { value: null, gone: true, error: null };
      if (res.error && !res.gone) {
        // Temporary Discord error (not 10008): skip this pass
        // rather than post a second entry for the same member.
        console.error(`${TAG} open entry fetch failed, skipping:`, res.error.message);
        return null;
      }
      if (res.value) {
        const msg = res.value;
        const flagsReadable = msg.flags && typeof msg.flags.has === 'function';
        if (!flagsReadable || isV2Message(msg)) {
          await msg.edit(payload);
          state.open[info.userId] = { ...existing, ...info, messageId: existing.messageId, channelId: existing.channelId };
          saveState(state);
          return state.open[info.userId];
        }
        // Conversion: a pre-style post cannot take the new style
        // by edit, so it is deleted once and the fresh post below
        // takes its place (and its pin, when it carries one).
        carryPin = !!msg.pinned;
        try {
          await msg.delete();
        } catch (err) {
          console.error(`${TAG} pre-style entry delete failed, skipping:`, err.message);
          return null;
        }
      }
    } catch (err) {
      console.error(`${TAG} open entry edit failed, posting fresh:`, err.message);
    }
  }
  const channel = await require('../bot-health').ensureHealthChannel(client);
  if (!channel || typeof channel.send !== 'function') {
    console.error(`${TAG} no Bot Health channel available for ${info.userId}`);
    return null;
  }
  const msg = await channel.send(payload);
  if (carryPin && typeof msg.pin === 'function') {
    await msg.pin().catch((e) => console.error(`${TAG} entry pin carry failed:`, e.message));
  }
  state.open[info.userId] = { ...info, messageId: msg.id, channelId: channel.id };
  saveState(state);
  return state.open[info.userId];
}

// ---- Fire-time processing -------------------------------------------------------
// One coalesced change, judged on the member's CURRENT state.
async function processChange(client, guild, userId, pend, opts = {}) {
  const id = String(userId);
  let member = (guild.members && guild.members.cache && guild.members.cache.get(id)) || null;
  if (!member && guild.members && typeof guild.members.fetch === 'function') {
    member = await safeFetch(guild.members.fetch(id), 'standing watch member fetch');
  }
  if (!member) member = pend.latest;
  if (!member) return false;
  if (member.user && member.user.bot) return false;

  const roleIds = roleIdsOf(member);
  const rec = store.getMembership(guild.id)[id];
  const standing = rec && typeof rec.standing === 'string' ? rec.standing : null;

  const state = loadState();
  const open = state.open[id];

  // Departed: the restore flow owns the record. Never an offer.
  let departed = standing === 'left';
  if (!departed) {
    try { departed = require('../actionable').isDepartedUser(id); } catch { /* index unreadable: the record leg above still gates */ }
  }
  if (departed) {
    console.log(`${TAG} skipped ${id}: departed or cleanup case open`);
    if (open) {
      await editEntry(client, open, resolvedDeparted(id));
      const s = loadState();
      delete s.open[id];
      saveState(s);
    }
    return false;
  }
  if (standing !== null && standing !== 'member' && standing !== 'guest') {
    console.log(`${TAG} skipped ${id}: unrecognised standing '${standing}'`);
    return false;
  }
  // Settled members were ruled on by staff already.
  try {
    const { loadSettled, isUserSettled } = require('../wom-sync/sync-settled');
    if (isUserSettled(loadSettled(), id)) {
      console.log(`${TAG} skipped ${id}: settled`);
      return false;
    }
  } catch { /* no settled list readable: proceed */ }

  const implied = impliedStanding(roleIds);
  const effective = effectiveStanding(standing, roleIds);
  if (!implied || implied === effective) {
    // Roles and record agree. An open entry from an earlier state
    // is sorted now - resolve it instead of leaving it hanging.
    if (open) {
      await editEntry(client, open, resolvedSorted(id));
      const s = loadState();
      delete s.open[id];
      saveState(s);
      return true;
    }
    return false;
  }

  const sig = signatureFor(roleIds, standing);
  if (state.dismissed[id] && state.dismissed[id].sig === sig) {
    console.log(`${TAG} skipped ${id}: this state was dismissed`);
    return false;
  }

  const actor = await findActor(guild, id, [...pend.diff], pend.firstAt, opts);
  if (actor.kind === 'bot') {
    console.log(`${TAG} skipped ${id}: the change was made by a bot (${actor.user && actor.user.id})`);
    return false;
  }
  if (actor.kind === 'unknown' && botLikelyActed(id, rec)) {
    console.log(`${TAG} skipped ${id}: audit log named nobody and the bot acted here recently`);
    return false;
  }

  const entry = await postOrEditEntry(client, {
    userId: id,
    implied,
    recorded: standing,
    actorId: actor.kind === 'human' ? String(actor.user.id) : null,
    name: member.displayName || (member.user && member.user.username) || null,
    sig,
    at: Math.floor(Date.now() / 1000),
  });
  if (!entry) return false;
  // The actionable entry supersedes the Role Sync panel's passive
  // rows for this member - one flag per case, not two.
  try {
    const panel = require('../ranks/role-sync-panel');
    panel.clearFlag('norecord', id);
    panel.clearFlag('friend', id);
  } catch (err) {
    console.error(`${TAG} panel flag clear failed for ${id}:`, err.message);
  }
  console.log(`${TAG} flagged ${id}: roles say ${implied}, record says ${standing || 'none'} (actor: ${actor.kind === 'human' ? actor.user.id : 'unnamed'})`);
  return true;
}

// ---- Live handler -----------------------------------------------------------------
// Called from the GuildMemberUpdate handler in index.js whenever
// roles changed. Only standing-role changes wake it; events for
// one member coalesce over a short window into a single judgement
// on the final state. Never throws.
const pending = new Map();

async function onMemberUpdate(client, oldMember, newMember, opts = {}) {
  try {
    if (!client || !newMember || !newMember.id) return false;
    if (newMember.user && newMember.user.bot) return false;
    const oldIds = roleIdsOf(oldMember);
    const newIds = roleIdsOf(newMember);
    if (!standingChanged(oldIds, newIds)) return false;
    const guild = newMember.guild;
    if (!guild) return false;
    const id = String(newMember.id);
    const coalesceMs = typeof opts.coalesceMs === 'number' ? opts.coalesceMs : COALESCE_MS;

    const existing = pending.get(id);
    if (existing) {
      existing.latest = newMember;
      for (const r of changedStandingRoles(oldIds, newIds)) existing.diff.add(r);
      if (coalesceMs === 0) return false; // the in-flight run reads the shared entry
      return true;
    }
    const pend = {
      latest: newMember,
      diff: new Set(changedStandingRoles(oldIds, newIds)),
      firstAt: Date.now(),
    };
    pending.set(id, pend);
    if (coalesceMs === 0) {
      try {
        return await processChange(client, guild, id, pend, opts);
      } finally {
        pending.delete(id);
      }
    }
    const timer = setTimeout(() => {
      pending.delete(id);
      processChange(client, guild, id, pend, opts)
        .catch((e) => console.error(`${TAG} update failed:`, e.message));
    }, coalesceMs);
    if (typeof timer.unref === 'function') timer.unref();
    return true;
  } catch (err) {
    console.error(`${TAG} update failed:`, err.message);
    return false;
  }
}

// ---- Buttons ------------------------------------------------------------------------
// Lord of Chaos only (isOwner - the Set standing gate). Record
// writes through the same path Set standing uses: the store write,
// the comp roster refresh, and the standing reconcile in the same
// action. The standing is re-derived at tap time, so a stale
// button can never write a state the roles no longer imply.
async function handleStandingWatchButton(interaction) {
  const [, action, userId] = interaction.customId.split(':');
  if (!userId || (action !== 'record' && action !== 'dismiss')) return;
  if (!isOwner(interaction)) {
    await interaction.reply({ content: OWNER_ONLY, ephemeral: true });
    return;
  }
  const id = String(userId);
  const state = loadState();
  const open = state.open[id];
  if (!open) {
    await interaction.reply({ content: 'That one is already resolved.', ephemeral: true });
    return;
  }
  const guild = interaction.guild;
  const guildId = interaction.guildId;

  // The member's current state, read fresh at the tap.
  let member = null;
  if (guild && guild.members && typeof guild.members.fetch === 'function') {
    member = await safeFetch(guild.members.fetch(id), 'standing watch button member fetch');
  }
  if (!member && guild && guild.members && guild.members.cache) {
    member = guild.members.cache.get(id) || null;
  }
  if (!member) {
    await editEntry(interaction.client, open, resolvedDeparted(id));
    const s = loadState();
    delete s.open[id];
    saveState(s);
    await interaction.reply({ content: `<@${id}> is no longer in the server. The entry is closed.`, ephemeral: true });
    return;
  }
  const roleIds = roleIdsOf(member);
  const rec = store.getMembership(guildId)[id];
  const standing = rec && typeof rec.standing === 'string' ? rec.standing : null;

  if (action === 'dismiss') {
    const s = loadState();
    s.dismissed[id] = { sig: signatureFor(roleIds, standing), at: Math.floor(Date.now() / 1000), by: String(interaction.user.id) };
    delete s.open[id];
    saveState(s);
    await editEntry(interaction.client, open, resolvedDismissed(id, interaction.user.id));
    console.log(`${TAG} ${interaction.user.tag} (${interaction.user.id}) dismissed the standing flag for ${id}`);
    await interaction.reply({ content: `Dismissed. <@${id}>'s roles and record are left as they are.`, ephemeral: true });
    return;
  }

  // action === 'record'. A cleanup case owns the standing while
  // one is open - the same refusal Set standing gives.
  let caseOpen = false;
  try { caseOpen = !!require('./leaver-cleanup').getCase(id); } catch { /* no case state readable */ }
  if (caseOpen || standing === 'left') {
    await interaction.reply({
      content: `<@${id}> has an open cleanup case. Restore it from the case post first, then set their standing.`,
      ephemeral: true,
    });
    return;
  }
  const implied = impliedStanding(roleIds);
  const effective = effectiveStanding(standing, roleIds);
  if (!implied || implied === effective) {
    await editEntry(interaction.client, open, resolvedSorted(id));
    const s = loadState();
    delete s.open[id];
    saveState(s);
    await interaction.reply({ content: `<@${id}>'s roles and record already agree. Nothing to record.`, ephemeral: true });
    return;
  }
  try {
    if (implied === 'friend') {
      store.clearMembershipStanding(guildId, id);
    }
    else store.setMembershipStanding(guildId, id, implied, 'standing-watch');
  } catch (err) {
    console.error(`${TAG} standing write failed:`, err.message);
    await interaction.reply({ content: 'The record could not be saved. Nothing changed.', ephemeral: true });
    return;
  }
  // No direct comp-roster call here (Dec 23, 2026, fix-all round
  // 2): the reconcile below announces standing.changed, and the
  // roster refresh is one of its subscribers in src/events.js.
  const reconcile = require('./standing-reconcile');
  const summary = await reconcile.reconcileStandingSwap(interaction.client, guild, id, implied);
  const note = reconcile.summaryLine(summary);
  console.log(`${TAG} ${interaction.user.tag} (${interaction.user.id}) recorded ${id} as ${implied} (roles changed by hand${open.actorId ? ` by ${open.actorId}` : ''})`);
  try {
    const log = guild && guild.channels && guild.channels.cache.get(auditLogChannelId());
    if (log) {
      await log.send({
        content: `Standing watch: <@${interaction.user.id}> recorded <@${id}> as ${implied} — their roles had been changed by hand${open.actorId ? ` by <@${open.actorId}>` : ''}.${note ? ` ${note}` : ''}`,
        allowedMentions: { parse: [] },
      });
    }
  } catch (e) {
    console.error(`${TAG} mod-log post failed:`, e.message);
  }
  await editEntry(interaction.client, open, resolvedRecorded(id, implied, interaction.user.id));
  const s = loadState();
  delete s.open[id];
  saveState(s);
  await interaction.reply({ content: `<@${id}> is now recorded as ${label(implied)}.`, ephemeral: true });
}

module.exports = {
  COALESCE_MS,
  auditLogChannelId,
  STANDING_ROLE_IDS,
  roleIdsOf,
  standingChanged,
  changedStandingRoles,
  impliedStanding,
  effectiveStanding,
  signatureFor,
  loadState,
  saveState,
  hasOpenEntry,
  isDismissed,
  entryTouchesRoles,
  entryText,
  entryButtons,
  buildPayload,
  entrySlots,
  postOrEditEntry,
  editEntry,
  findActor,
  onMemberUpdate,
  handleStandingWatchButton,
};
