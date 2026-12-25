// Website roster inputs. The clan site gives Friend of the Clan role
// holders their own roster rows, separate from members. The bot is the
// only side that can see Discord roles, so it publishes the list to
// data/friends.json for the site exporter: role holders with a linked RSN,
// under their active name. The same sweep publishes data/rank-holders.json:
// members holding a seniority rank role, with their rank and linked RSNs.
// Holding a rank is member standing for the site; the Friend role alone
// is not. Refreshed on the startup sweep and daily, from the guild cache,
// so it costs no extra Discord calls. The same file also publishes the
// WOM group membership (syncWomGroup below), which the site uses as part
// of its members list.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { atomicWrite } = require('../store');
const store = require('../store');
const membership = require('../membership');
const { getMembers } = require('../guild-cache');
const { getRsnEntry } = require('../rsn-links');
const { getGroupMembers, getGroupMemberships } = require('../cards/wom');
const tenure = require('../ranks/tenure');
const { heldRankOf } = require('../utils');

let lastStallKey = ''; // tenure watchdog dedupe (Dec 22, 2026)

const FRIENDS_FILE = path.join(__dirname, '..', '..', 'data', 'friends.json');
const RANKS_FILE = path.join(__dirname, '..', '..', 'data', 'rank-holders.json');
const GROUP_FILE = path.join(__dirname, '..', '..', 'data', 'wom-group.json');
const FRIEND_ROLE_ID = (config.roles || {}).friend;
// Seniority rank roles: the highest-held walk lives in utils
// (heldRankOf over the precedence keys), so a member holding more
// than one rank is published under the highest.
const RANK_ROLE_IDS = (config.seniority || {}).rankIds || {};

async function syncFriends(client) {
  if (!FRIEND_ROLE_ID) return 0;
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) return 0;
  const members = await getMembers(guild);
  if (!members) return 0;
  const friends = [];
  const rankHolders = [];
  for (const member of members.values()) {
    const isFriend = member.roles.cache.has(FRIEND_ROLE_ID);
    const rank = heldRankOf(member, RANK_ROLE_IDS);
    if (!isFriend && !rank) continue;
    const entry = getRsnEntry(member.id);
    if (!entry.active) continue; // a roster row needs a linked RSN
    if (isFriend) {
      friends.push({ discordId: member.id, rsn: entry.active, rsns: entry.rsns });
    }
    if (rank) {
      rankHolders.push({ discordId: member.id, rank, rsn: entry.active, rsns: entry.rsns });
    }
  }
  friends.sort((a, b) => a.rsn.toLowerCase().localeCompare(b.rsn.toLowerCase()));
  rankHolders.sort((a, b) => a.rsn.toLowerCase().localeCompare(b.rsn.toLowerCase()));
  atomicWrite(FRIENDS_FILE, friends);
  atomicWrite(RANKS_FILE, rankHolders);
  return friends.length;
}

// ─── Rank-holders snapshot: the one reader door ───
// data/rank-holders.json is published by syncFriends above and read
// only through these two functions, so every reader sees the same
// snapshot the same way. loadRankHolders is the plain read (the
// store's snapshot read, STORE_BACKEND aware; null when the snapshot
// is missing or unreadable). loadRankHoldersChecked serves readers
// that must tell "the publish never landed" apart from "nobody
// holds a rank": ok is a direct on-disk parse check, because the
// store loader deliberately serves an empty value for a damaged
// snapshot, which is exactly the case those readers must not see as
// an empty list; the rows still come through the store loader.
function loadRankHolders() {
  return store.loadJsonPlain(RANKS_FILE, () => null);
}

function loadRankHoldersChecked() {
  let ok = false;
  try {
    ok = Array.isArray(JSON.parse(fs.readFileSync(RANKS_FILE, 'utf8')));
  } catch {
    ok = false;
  }
  let rows = [];
  try {
    rows = store.loadJsonSafe(RANKS_FILE, () => [], Array.isArray);
  } catch {
    rows = [];
  }
  return { rows: Array.isArray(rows) ? rows : [], ok };
}

// ─── Friends list: the one reader door ───
// data/friends.json is published by syncFriends above and read only
// through this function (the store's snapshot read underneath,
// STORE_BACKEND aware; null when the list is missing or unreadable).
function loadFriends() {
  return store.loadJsonPlain(FRIENDS_FILE, () => null);
}

// The website's members list is the clan's WOM group. Publish its display
// names to data/wom-group.json on the same cadence as the friends list. A
// failed lookup keeps the last good list instead of emptying the roster.
// The same refresh drives the tenure ledger (src/ranks/tenure.js): seed it once
// from the dates WOM holds, then start and bank stretches against each
// fresh list, so seniority tracks time in the clan chat.
async function syncWomGroup() {
  const names = await getGroupMembers(config.womGroupId);
  // A failed or guard-rejected fetch (Dec 9, 2026: empty/shrunken
  // group responses read as failures in wom.js) throws, so the job
  // wrapper records the failure and Bot Health hears about it
  // instead of the run silently keeping the last list as an "OK".
  // The last good list itself is untouched either way.
  if (!names) throw new Error('WOM group fetch failed or was rejected by the empty-group guard');
  names.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  // Tenure upkeep is best-effort: its failure must not block the roster
  // publish below.
  try {
    if (!tenure.isSeeded()) {
      const memberships = await getGroupMemberships(config.womGroupId);
      if (memberships) {
        const seeded = tenure.seedFromMemberships(memberships);
        if (seeded) console.log(`Tenure: seeded ${seeded} member(s) from WOM join dates.`);
      }
    }
    tenure.reconcileAll(names, Date.now());
  } catch (err) {
    console.error('Tenure upkeep failed:', err.message);
  }
  // Tenure watchdog (Dec 22, 2026): after the reconcile, every standing
  // member who is in the group must hold a running clock. A member
  // without one is the Nov 24, 2026 starvation signature - the clocks
  // died silently for a month because nothing checked. The alert goes
  // to Bot Health through the store queue (it pings nobody) and only
  // re-queues when the stalled set changes; Bot Health throttles the
  // rest.
  try {
    const records = store.getMembership(config.guildId) || {};
    const links = membership.loadLinks();
    const inGroup = membership.computeLinkedMemberIds(links, names);
    const stalled = [];
    for (const [id, rec] of Object.entries(records)) {
      if (!rec || rec.standing !== 'member' || !inGroup.has(id)) continue;
      const t = tenure.getRecord(id);
      if (!t || !t.stretchStart) stalled.push(id);
    }
    const stallKey = stalled.slice().sort().join(',');
    if (stalled.length && stallKey !== lastStallKey) {
      store._pendingHealthAlerts.push({
        key: 'tenure-watchdog',
        text: `Tenure watchdog: ${stalled.length} member(s) are in the clan with no running tenure clock: ${stalled.map((id) => `<@${id}>`).join(', ')}. Their promotion time is not accruing. This is the failure the Dec 22, 2026 fix was built to catch; check the tenure ledger and the WOM refresh.`,
      });
      store.flushHealthAlerts();
    }
    lastStallKey = stallKey;
  } catch (err) {
    console.error('Tenure watchdog failed:', err.message);
  }
  atomicWrite(GROUP_FILE, names.map((rsn) => ({ rsn })));
  return names.length;
}

module.exports = { syncFriends, syncWomGroup, loadRankHolders, loadRankHoldersChecked, loadFriends };
