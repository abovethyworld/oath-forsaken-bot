// Role watch: staff promote guests to members by editing Discord
// roles by hand, so the bot watches the access roles (Member,
// Guest) and lines the records up behind a hand move.
//
// A hand promotion used to strand people: the roles said member
// while the membership record still said guest, so the website,
// the comp roster and the CC checklist all kept treating them as
// a guest, and if the access role itself was missed they could
// not see the server at all. This module closes that gap:
//
//  - Live (guildMemberUpdate, wired in index.js): a guest who
//    gains a member access role is promoted on the record too -
//    standing flipped to member, Initiate added, CC checklist
//    entry queued, comp roster refreshed, welcome posted, one
//    staff line in the CC checklist thread.
//  - The reverse move (added Nov 26, 2026): a recorded member
//    who ends up holding the Guest role and no member role was
//    swapped to guest by hand, so the record follows - standing
//    flipped to guest, seniority rank role removed (the rank
//    itself stays on file in seniority-assigned, so a later
//    promotion restores it), comp roster refreshed, one staff
//    line. Holding Guest is the signal of intent: a member who
//    loses the member role without gaining Guest is NOT moved.
//  - A daily sweep (the same 14:00 UTC pass as the WOM sync
//    sweep) repairs anyone the live watch missed and flags the
//    two cases a person has to decide: a recorded member holding
//    no member role and no Guest role, and a member role held
//    with no record at all. Those two are staff lines only -
//    the watcher never creates standing from roles alone.
//  - Friend of the Clan holders are a separate track and are
//    exempt from every automatic move, as are bots. One exception:
//    a person with a standing record who holds Friend and neither
//    access role was hand-moved to Friend and their record was
//    left behind, so the watcher clears the record itself - the
//    same treatment the Website controls Move to Friend button
//    gives (record cleared, comp roster refreshed, standing
//    reconcile run, skipped while a leaver cleanup case is open).
//    (Dec 2, 2026 had narrowed this case to a staff flag only;
//    the clear-the-record behavior was ordered restored in the
//    Dec 23, 2026 fix-all pass, from the Nov 29, 2026 patch on
//    fix/friend-swap-record.)
//  - People on the settled list (src/wom-sync/sync-settled.js) are exempt
//    from the two staff-call flags: staff have already ruled on
//    their case. Settling never blocks a promotion repair.
//
// Live changes settle for a few seconds before anything is read:
// the application approval flow adds the role first and writes
// the standing a moment later, and a watcher reading in between
// would flag every normal approval. After the settle the record
// is re-read, so approvals pass through untouched and only hand
// moves (which never write a record) are acted on.
//
// Reporting goes to the role sync state (src/ranks/role-sync-panel.js):
// open flags for the staff-call cases, and the bot's recent
// actions. The Owner Controls Sync seniority answer shows them
// privately. The watcher posts no lines of its own. State lives
// in data/role-watch.json; a flag clears when the issue is gone.
// One interplay (Dec 11, 2026): the standing watcher
// (src/leavers/standing-watch.js) tracks live hand changes in Bot Health
// with an actionable record button; when it takes a norecord case
// its entry supersedes the panel row here (it clears the row, and
// the sweep defers to its open entry or dismissal), so a case is
// never flagged on both surfaces at once. Friend cases need no
// such hand-off any more: this watcher clears the record on its
// own settle, before the standing watcher's coalesce window ends,
// so by its fire time the roles and the record already agree.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');
const { safeFetch, buildPromotionWelcome, bottomRankEntry, rankShortName, heldRankShortOf } = require('../utils');
const { addEntry: addCcEntry } = require('../cc-checklist');
const { getRsnEntry, normRsnName } = require('../rsn-links'); // the link store's door directly, not the teams re-export shim
const { loadSettled, isUserSettled } = require('../wom-sync/sync-settled');

// The test-account door, read lazily the way needs-attention.js
// reads it (the conversations engine owns the one read of the
// canary ID). A test account's promotion welcome pings nobody,
// ever (Dec 26, 2026).
let isTestAccountDoor = null;
function isTestAccount(userId) {
  if (!isTestAccountDoor) {
    try { isTestAccountDoor = require('../conversations/conversations').isTestAccount; } catch { isTestAccountDoor = () => false; }
  }
  return isTestAccountDoor(userId);
}
const panel = require('../ranks/role-sync-panel');

const SNAPSHOT_FILE = path.join(__dirname, '..', '..', 'data', 'plugin-sync', 'roles-snapshot.json');
const SETTLE_MS = 5000;

// Access roles, all read from config - never hardcoded. Member is
// the one member role; Guest is the visitor role. Iron Sworn and
// Unbound are labels that members and guests both hold, so they are
// never read here. Holding Friend of the Clan exempts a person from
// every check.
const MEMBER_ID = (config.roles || {}).member || null;
const GUEST_ID = (config.roles || {}).guest || null;
const FRIEND_ID = (config.roles || {}).friend;
const MEMBER_ROLE_IDS = [MEMBER_ID].filter(Boolean);
const ACCESS_ROLE_IDS = [...MEMBER_ROLE_IDS, GUEST_ID].filter(Boolean);

// ---- Role sets --------------------------------------------------------
// A member's role ids as a Set, from a discord.js member (roles
// cache), a plain Map-backed fake, or a raw array (the roles
// snapshot stores plain arrays).
function roleIdsOf(member) {
  if (!member) return new Set();
  const cache = member.roles && member.roles.cache;
  if (cache && typeof cache.keys === 'function') return new Set([...cache.keys()]);
  if (Array.isArray(member.roles)) return new Set(member.roles);
  return new Set();
}

function displayNameOf(member) {
  if (!member) return 'user unknown';
  return member.displayName || (member.user && member.user.username) || `user ${member.id}`;
}

// True when the set of access roles differs between two role sets.
// Anything else changing (seniority ranks, account types, cosmetic
// roles) is not this module's business.
function accessChanged(oldIds, newIds) {
  for (const id of ACCESS_ROLE_IDS) {
    if (oldIds.has(id) !== newIds.has(id)) return true;
  }
  return false;
}

// The Friend role is not an access role, but gaining or losing it
// can strand a standing record the same way (the Dec 2, 2026 case:
// Guest removed and Friend added in one hand move), so it wakes
// the watcher too. classify() decides whether anything is owed.
function friendChanged(oldIds, newIds) {
  if (!FRIEND_ID) return false;
  return oldIds.has(FRIEND_ID) !== newIds.has(FRIEND_ID);
}

// ---- The classifier ---------------------------------------------------
// Pure decision: given a person's recorded standing ('member',
// 'guest', or null for no record), the role ids they hold, and
// whether they are a bot, what should happen?
//   'promote'  - recorded guest holding a member access role
//   'demote'   - recorded member holding Guest and no member role
//   'demotion' - recorded member holding no member role, no Guest
//   'norecord' - no record, holding a member access role
//   'friend'   - standing record, holding Friend of the Clan and
//                neither access role (the record is cleared)
//   null       - nothing to do (includes bots, Friend holders,
//                records with an unrecognised standing, and every
//                consistent state)
function classify({ standing, roleIds, isBot }) {
  if (isBot) return null;
  if (standing !== null && standing !== 'member' && standing !== 'guest') return null;
  const roles = roleIds instanceof Set ? roleIds : new Set(roleIds || []);
  const hasMemberRole = MEMBER_ROLE_IDS.some((id) => roles.has(id));
  const hasGuestRole = GUEST_ID ? roles.has(GUEST_ID) : false;
  if (FRIEND_ID && roles.has(FRIEND_ID)) {
    if (standing !== null && !hasMemberRole && !hasGuestRole) return 'friend';
    return null;
  }
  if (standing === 'guest' && hasMemberRole) return 'promote';
  if (standing === 'member' && !hasMemberRole && GUEST_ID && roles.has(GUEST_ID)) return 'demote';
  if (standing === 'member' && !hasMemberRole) return 'demotion';
  if (standing === null && hasMemberRole) return 'norecord';
  return null;
}

// The member's linked RSNs: the link list plus the plugin-verified
// list, deduped, in recorded order (same merge as leaver cleanup's
// rsnsOf, keyed through the one name fold, normRsnName).
function linkedRsns(userId) {
  const entry = getRsnEntry(userId);
  const out = [];
  const seen = new Set();
  const lists = [...(entry.rsns || []), ...(entry.verified || [])];
  for (const rsn of lists) {
    if (typeof rsn !== 'string' || !rsn.trim()) continue;
    const key = normRsnName(rsn);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rsn.trim());
  }
  return out;
}

// The promotion welcome, posted in General when staff hand a recorded
// guest the Member role by hand - the same short message the Become a
// Member button posts (not the new-joiner welcome).
async function postWelcome(client, guild, userId) {
  // Fire-time guard (Dec 9, 2026): a welcome is a public post about
  // a person; never post one for someone who has since left.
  try {
    const { isActionable } = require('../actionable');
    const r = await isActionable(guild, { userId });
    if (!r.ok) {
      console.log(`[role-watch] welcome skipped for ${userId} (${r.reason})`);
      return false;
    }
  } catch { /* a guard failure never blocks a welcome */ }
  const generalId = (config.recruit && config.recruit.generalChannelId)
    || (config.channels && config.channels.general);
  if (!generalId) return false;
  let channel = guild && guild.channels && guild.channels.cache
    ? guild.channels.cache.get(generalId) : null;
  if (!channel && client) {
    channel = await safeFetch(client.channels.fetch(generalId), 'role-watch welcome post');
  }
  if (!channel || typeof channel.send !== 'function') return false;
  try {
    await channel.send({
      content: buildPromotionWelcome(userId),
      allowedMentions: isTestAccount(userId) ? { parse: [] } : { parse: ['users'] },
    });
    return true;
  } catch (err) {
    console.error('[role-watch] welcome post failed:', err.message);
    return false;
  }
}

// ---- The promotion ------------------------------------------------------
// Everything a guest-to-member approval would have done, run
// because the roles already moved: flip the record, add Initiate
// when a live member object is at hand, queue the CC checklist
// entry, refresh the comp roster. Never removes a role. The
// welcome is live-path only; the sweep repairs quietly.
async function applyPromotion(client, guild, userId, member, { welcome }) {
  // Apply-time re-read (Dec 9, 2026): the decision to promote was
  // made from an earlier read. If the record has since gone 'left'
  // (they left, or a cleanup case is open), the promotion must not
  // resurrect them - the sweep once overwrote 'left' back to
  // 'member' for exactly this reason. Returns false when skipped.
  const rec = store.getMembership(guild.id)[userId];
  if (rec && rec.standing === 'left') {
    console.log(`[role-watch] promotion skipped for ${userId}: record says left`);
    return false;
  }
  try {
    if (require('../leavers/leaver-cleanup').getCase(userId)) {
      console.log(`[role-watch] promotion skipped for ${userId}: cleanup case open`);
      return false;
    }
  } catch { /* no cleanup state readable: the standing read decides */ }
  store.setMembershipStanding(guild.id, userId, 'member', 'role-watch');
  const bottomEntry = bottomRankEntry();
  const heldRank = heldRankShortOf(member);
  if (member && member.roles && typeof member.roles.add === 'function') {
    if (bottomEntry && bottomEntry.roleId && !roleIdsOf(member).has(bottomEntry.roleId)) {
      await member.roles.add(bottomEntry.roleId, 'Role sync: member promotion')
        .catch((e) => console.error('[role-watch] Initiate add failed:', e.message));
    }
  }
  // The entry names the rank the member actually holds (a returning
  // member may hold one) and the ladder's real bottom rung.
  if (bottomEntry) {
    await addCcEntry(guild, userId, heldRank || 'None', rankShortName(bottomEntry.name))
      .catch((e) => console.error('[role-watch] CC checklist entry failed:', e.message));
  } else {
    console.error('[role-watch] No bottom tenure rank in config; CC checklist entry skipped for', userId);
  }
  // The standing write above is announced, not called out
  // directly (Dec 23, 2026, fix-all round 2): standing.changed
  // subscribers (comp roster, WOM Sync) react in src/events.js.
  await require('../events').emit('standing.changed', { client, guild, userId, to: 'member' });
  if (welcome) await postWelcome(client, guild, userId);
  return true;
}

// The reverse of a promotion: a member swapped to Guest by hand.
// The record follows (standing to guest), the seniority rank
// role comes off (the rank stays on file in the assigned record,
// so a later promotion restores it), and the comp roster
// refreshes. The Guest role itself is never touched. Returns
// true when a rank role was removed, so the staff line can say
// so. Rank removal needs a live member object; the sweep's
// snapshot path flips the record only.
async function applyDemotion(client, guild, userId, member) {
  // Apply-time re-read (Dec 9, 2026): never move a record that has
  // gone 'left' (or vanished) since the decision was made.
  const rec = store.getMembership(guild.id)[userId];
  if (!rec || rec.standing === 'left') {
    console.log(`[role-watch] demotion skipped for ${userId}: record ${rec ? 'says left' : 'gone'}`);
    return null; // null = skipped entirely (false = ran, no rank role removed)
  }
  store.setMembershipStanding(guild.id, userId, 'guest', 'role-watch');
  let rankRemoved = false;
  if (member && member.roles && typeof member.roles.remove === 'function') {
    const held = roleIdsOf(member);
    for (const entry of config.seniorityRanks || []) {
      if (entry && entry.roleId && held.has(entry.roleId)) {
        await member.roles.remove(entry.roleId, 'Role sync: member to guest')
          .then(() => { rankRemoved = true; })
          .catch((e) => console.error('[role-watch] rank remove failed:', e.message));
      }
    }
  }
  await require('../events').emit('standing.changed', { client, guild, userId, to: 'guest' });
  return rankRemoved;
}

// A recorded member or guest staff made a Friend of the Clan by
// hand: the record clears, mirroring handleFriendMove in
// src/staff/website-controls.js (that routine is bound to a Discord
// interaction, so it is mirrored, not called): clearMembershipStanding,
// a comp roster refresh, and the standing reconcile for 'friend'.
// Like that button it does nothing while a leaver cleanup case is
// open (the case holds the undo), and it never resurrects a record
// that has gone 'left'. Link, checklist state beyond the reconcile,
// and plugin code are deliberately left alone. Returns true when
// the record was cleared.
async function applyFriendMove(client, guild, userId) {
  const rec = store.getMembership(guild.id)[userId];
  if (!rec || rec.standing === 'left') {
    console.log(`[role-watch] friend move skipped for ${userId}: record ${rec ? 'says left' : 'gone'}`);
    return false;
  }
  try {
    if (require('../leavers/leaver-cleanup').getCase(userId)) {
      console.log(`[role-watch] friend move skipped for ${userId}: cleanup case open`);
      return false;
    }
  } catch { /* no cleanup state readable: the standing read decides */ }
  store.clearMembershipStanding(guild.id, userId);
  // No direct comp-roster call (Dec 23, 2026, fix-all round 2):
  // the reconcile below announces standing.changed, and the
  // roster refresh is one of its subscribers in src/events.js.
  try {
    const reconcile = require('../leavers/standing-reconcile');
    const summary = await reconcile.reconcileStandingSwap(client, guild, userId, 'friend');
    const note = reconcile.summaryLine(summary);
    if (note) console.log(`[role-watch] friend move for ${userId}: ${note}`);
  } catch (e) {
    console.error('[role-watch] friend move reconcile failed:', e.message);
  }
  return true;
}

// ---- Live handler ---------------------------------------------------------
// Called from the guildMemberUpdate handler in index.js whenever
// roles changed. Only access-role changes are acted on. Never
// throws.
const pending = new Set();

async function onMemberUpdate(client, oldMember, newMember, opts = {}) {
  try {
    if (!client || !newMember || !newMember.id) return false;
    if (newMember.user && newMember.user.bot) return false;
    const oldIds = roleIdsOf(oldMember);
    const newIds = roleIdsOf(newMember);
    if (!accessChanged(oldIds, newIds) && !friendChanged(oldIds, newIds)) return false;
    const guild = newMember.guild;
    if (!guild) return false;
    if (pending.has(newMember.id)) return false;
    pending.add(newMember.id);
    try {
      // Let an in-flight approval finish writing its standing
      // before reading anything (see the header note).
      const settleMs = typeof opts.settleMs === 'number' ? opts.settleMs : SETTLE_MS;
      if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));

      const fresh = (guild.members && guild.members.cache && guild.members.cache.get(newMember.id))
        || newMember;
      if (fresh.user && fresh.user.bot) return false;
      const rec = store.getMembership(guild.id)[newMember.id];
      const standing = rec ? rec.standing : null;
      const action = classify({ standing, roleIds: roleIdsOf(fresh), isBot: false });
      if (!action) {
        // Nothing to do for this person now. If an access change
        // just resolved an open flag, clear it so the panel row
        // goes straight away instead of at the next sweep.
        if (panel.clearFlagsFor(newMember.id)) return true;
        return false;
      }
      if (action !== 'promote' && action !== 'friend' && isUserSettled(loadSettled(), newMember.id)) return false;

      if (action === 'friend') {
        const applied = await applyFriendMove(client, guild, newMember.id);
        if (!applied) return false; // cleanup case open, or the record went 'left' / vanished
        panel.recordAction('friend', newMember.id);
        panel.clearFlagsFor(newMember.id);
        return true;
      }
      if (action === 'promote') {
        const applied = await applyPromotion(client, guild, newMember.id, fresh, { welcome: true });
        if (!applied) return false; // record went 'left' at apply time: nothing recorded
        panel.recordAction('promote', newMember.id);
        return true;
      }
      if (action === 'demote') {
        const rankRemoved = await applyDemotion(client, guild, newMember.id, fresh);
        if (rankRemoved === null) return false; // skipped at apply time
        panel.recordAction('demote', newMember.id, { rankRemoved });
        return true;
      }
      if (!panel.openFlag(action, newMember.id)) return false;
      return true;
    } finally {
      pending.delete(newMember.id);
    }
  } catch (err) {
    console.error('[role-watch] update failed:', err.message);
    return false;
  }
}

// ---- Daily sweep ----------------------------------------------------------
// Everyone in the guild with their roles: the shared member cache
// first (live member objects, so repairs can add Initiate), the
// roles snapshot file second (ids and role lists only - repairs
// there skip the role add, and bot flags are unknown so entries
// read as non-bots). Null when neither can answer, so the sweep
// fails closed instead of guessing at drift.
async function guildRoster(guild) {
  try {
    const { getMembers } = require('../guild-cache');
    const members = await getMembers(guild);
    if (members) {
      const list = [];
      for (const m of members.values()) {
        list.push({
          id: m.id,
          roleIds: roleIdsOf(m),
          name: displayNameOf(m),
          isBot: !!(m.user && m.user.bot),
          member: m,
        });
      }
      return list;
    }
  } catch { /* fall through to the snapshot */ }
  try {
    const snap = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
    if (snap && snap.members && typeof snap.members === 'object') {
      return Object.entries(snap.members).map(([id, roleIds]) => ({
        id,
        roleIds: new Set(Array.isArray(roleIds) ? roleIds : []),
        name: `user ${id}`,
        isBot: false,
        member: null,
      }));
    }
  } catch { /* no snapshot yet */ }
  return null;
}

// True when the standing watcher already owns this person's
// norecord / friend case: an open entry in Bot Health, or a
// dismissal recorded against the exact role/record state the
// sweep is looking at. No watcher state (or an unreadable one)
// reads as not covered, so the sweep flags as it always has.
function standingWatchCovers(person, standing) {
  try {
    const watcher = require('../leavers/standing-watch');
    if (watcher.hasOpenEntry(person.id)) return true;
    return watcher.isDismissed(person.id, watcher.signatureFor(person.roleIds, standing));
  } catch {
    return false;
  }
}

async function runSweep(client, { rethrow = false } = {}) {
  try {
    if (!client) return false;
    const guild = client.guilds.cache.get(config.guildId);
    if (!guild) return false;
    const roster = await guildRoster(guild);
    if (!roster) {
      console.warn('[role-watch] sweep skipped: guild membership unavailable.');
      await require('../bot-health').alertHealth(client, 'missing:role-watch roster', 'Role watch sweep skipped: guild membership was unavailable.');
      return false;
    }
    // One read of the records up front: repairs below write through
    // the store, and the sweep judges everyone against the same
    // starting picture.
    const membership = store.getMembership(config.guildId);
    const settled = loadSettled();
    const currentKeys = new Set();
    let repaired = 0;
    let demoted = 0;
    let friended = 0;

    for (const person of roster) {
      const rec = membership[person.id];
      const standing = rec ? rec.standing : null;
      // Left but still holding access (Dec 9, 2026): the record
      // says they are gone, yet a member/guest role is still on
      // them - a half-finished removal or a role handed back by
      // hand. Never auto-fixed (the record must not be overwritten
      // and the roles may be a deliberate staff hold); flagged for
      // a staff call on the Role Sync panel instead.
      if (standing === 'left' && !person.isBot
        && ACCESS_ROLE_IDS.some((id) => id && person.roleIds.has(id))) {
        currentKeys.add(`left:${person.id}`);
        panel.openFlag('left', person.id);
        continue;
      }
      const action = classify({ standing, roleIds: person.roleIds, isBot: person.isBot });
      if (!action) continue;
      if (action !== 'promote' && action !== 'friend' && isUserSettled(settled, person.id)) continue;
      if (action === 'friend') {
        const applied = await applyFriendMove(client, guild, person.id);
        if (!applied) continue; // cleanup case open, or the record went 'left' / vanished
        panel.recordAction('friend', person.id);
        friended++;
        continue;
      }
      if (action === 'promote') {
        const applied = await applyPromotion(client, guild, person.id, person.member, { welcome: false });
        if (!applied) continue; // record went 'left' at apply time
        panel.recordAction('repair', person.id);
        repaired++;
        continue;
      }
      if (action === 'demote') {
        const rankRemoved = await applyDemotion(client, guild, person.id, person.member);
        if (rankRemoved === null) continue; // skipped at apply time
        panel.recordAction('demote', person.id, { rankRemoved });
        demoted++;
        continue;
      }
      // The standing watcher (src/leavers/standing-watch.js) owns the
      // norecord cases it has already taken: an open Bot
      // Health entry, or a dismissal of this exact state, means
      // the panel does not flag the same case a second time. The
      // key is left out of currentKeys too, so a panel row the
      // watcher superseded is pruned below.
      if (action === 'norecord' && standingWatchCovers(person, standing)) continue;
      currentKeys.add(`${action}:${person.id}`);
      panel.openFlag(action, person.id);
    }

    // Flags the sweep no longer sees are resolved.
    panel.pruneOpen(currentKeys);
    if (repaired || demoted || friended || currentKeys.size) {
      console.log(`Role watch sweep: ${repaired} repaired, ${demoted} moved to guest, ${friended} moved to Friend, ${currentKeys.size} open flag(s).`);
    }
    return true;
  } catch (err) {
    console.error('[role-watch] sweep failed:', err.message);
    if (rethrow) throw err; // lets run() record the failure and alert Bot Health
    return false;
  }
}

module.exports = {
  MEMBER_ROLE_IDS,
  ACCESS_ROLE_IDS,
  SETTLE_MS,
  roleIdsOf,
  displayNameOf,
  accessChanged,
  friendChanged,
  classify,
  linkedRsns,
  onMemberUpdate,
  runSweep,
};
