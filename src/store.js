// Tiny JSON-file store. No database needed for a clan-sized bot.
// (The strike store that used to head this file was removed with the
// strike system on Dec 11, 2026; data/strikes.json stays on disk,
// unreferenced, as history.)
const fs = require('node:fs');
const path = require('node:path');

const TICKETS_FILE = path.join(__dirname, '..', 'data', 'tickets.json');
const APPS_FILE = path.join(__dirname, '..', 'data', 'applications.json');
const APP_STATS_FILE = path.join(__dirname, '..', 'data', 'application-stats.json');
const ROSTERS_FILE = path.join(__dirname, '..', 'data', 'rosters.json');
const HOLDS_FILE = path.join(__dirname, '..', 'data', 'seniority-holds.json');
const ASSIGNED_FILE = path.join(__dirname, '..', 'data', 'seniority-assigned.json');
const MEMBERSHIP_FILE = path.join(__dirname, '..', 'data', 'membership.json');
const FRIEND_MOVE_FILE = path.join(__dirname, '..', 'data', 'friend-move-blocks.json');

// B20: one policy for every loader that would otherwise read a corrupt file
// as "empty" and let the next save write over the real data. On a non-ENOENT
// read/parse failure the bad file is moved aside (<file>.corrupt-<ms epoch>) and
// Bot Health is told. Alerts queue until a client is registered
// (setHealthClient / flushHealthAlerts) because loaders have no client.
const pendingHealthAlerts = [];
let healthClientRef = null;

function flushHealthAlerts(client) {
  if (client) healthClientRef = client;
  if (!healthClientRef || !pendingHealthAlerts.length) return;
  let alertHealth;
  try {
    ({ alertHealth } = require('./bot-health'));
  } catch {
    return;
  }
  while (pendingHealthAlerts.length) {
    const a = pendingHealthAlerts.shift();
    Promise.resolve(alertHealth(healthClientRef, a.key, a.text)).catch(() => {});
  }
}

function setHealthClient(client) {
  healthClientRef = client || null;
  flushHealthAlerts();
}

function quarantineCorrupt(file, err) {
  const name = path.basename(file);
  const aside = `${file}.corrupt-${Date.now()}`;
  console.error(`store: failed to parse ${file} (${err.message}); moving it aside to ${path.basename(aside)} and starting empty`);
  let moved = true;
  try {
    fs.renameSync(file, aside);
  } catch {
    moved = false;
  }
  pendingHealthAlerts.push({
    key: `corrupt:${name}`,
    text: `Data file ${name} could not be read (${String(err.message).slice(0, 120)}). ${moved ? `The bad file was moved aside as ${path.basename(aside)}` : 'The bad file could NOT be moved aside'} and the bot is continuing with an empty copy. Restore from backup or ${path.basename(aside)} before the next save if you can.`,
  });
  flushHealthAlerts();
  return aside;
}

// Read JSON with the B20 policy: ENOENT -> fallback(); anything else -> quarantine
// the file and return fallback(). validate (optional) rejects wrong-shaped content.
function loadJsonSafe(file, fallback, validate) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (validate && !validate(raw)) throw new Error('unexpected JSON shape');
    return raw;
  } catch (err) {
    if (err.code === 'ENOENT') return fallback();
    quarantineCorrupt(file, err);
    return fallback();
  }
}

// Atomic write: temp file + rename so a crash mid-write never corrupts the data file.
function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  // Flush the temp file to disk before the rename, so an OS/power crash
  // cannot leave a renamed-but-unflushed file behind.
  const fd = fs.openSync(tmp, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function loadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    // Any other read/parse error: throw so the mutation aborts and the file on disk is untouched.
    console.error(`store: failed to read ${file} (${err.message}); leaving it untouched`);
    throw err;
  }
}

function saveJson(file, data) {
  atomicWrite(file, data);
}

// Drop dead roster records so rosters.json can't grow forever: orphans whose
// message never posted (messageId still null an hour after creation, e.g. a
// failed send in postRoster) and rosters whose event time has passed.
// Returns true if anything was dropped.
function pruneRosterRecords(all) {
  const now = Date.now();
  let changed = false;
  for (const [rosterId, data] of Object.entries(all)) {
    if (!data || typeof data !== 'object') continue;
    const eventAt = data.eventTime ?? data.startTime ?? data.eventAt;
    const eventTs = eventAt != null ? new Date(eventAt).getTime() : NaN;
    if (
      (data.messageId == null && data.createdAt && now - data.createdAt > 3600 * 1000) ||
      (!Number.isNaN(eventTs) && eventTs < now)
    ) {
      delete all[rosterId];
      changed = true;
    }
  }
  return changed;
}

// B-9 helper (see the Move-to-Friend block methods on the store):
// remove one block entry if present. loadJson throws on a corrupt
// block file, so callers that must not fail wrap this themselves.
function clearFriendMoveBlockEntry(guildId, userId) {
  const data = loadJson(FRIEND_MOVE_FILE);
  if (data[guildId] && data[guildId][userId]) {
    delete data[guildId][userId];
    saveJson(FRIEND_MOVE_FILE, data);
  }
}

module.exports = {
  atomicWrite,
  loadJsonSafe,
  quarantineCorrupt,
  setHealthClient,
  _pendingHealthAlerts: pendingHealthAlerts,
  flushHealthAlerts,
  // ---- Tickets: { guildId: { byUser: { userId: channelId }, byChannel: { channelId: userId } } } ----
  // Dual index: forward for "does this user have a ticket", reverse for "who owns this channel".
  // Old format { guildId: { userId: channelId } } migrates automatically on first write.
  _migrateTickets(data) {
    for (const [guildId, guild] of Object.entries(data)) {
      if (guild.byUser) continue; // already new format
      const byUser = {};
      const byChannel = {};
      for (const [userId, channelId] of Object.entries(guild)) {
        byUser[userId] = channelId;
        byChannel[channelId] = userId;
      }
      data[guildId] = { byUser, byChannel };
    }
    return data;
  },
  _loadTickets() {
    return this._migrateTickets(loadJson(TICKETS_FILE));
  },
  getTicket(guildId, userId) {
    const data = this._loadTickets();
    return (data[guildId] && data[guildId].byUser[userId]) || null;
  },
  setTicket(guildId, userId, channelId) {
    const data = this._loadTickets();
    data[guildId] ??= { byUser: {}, byChannel: {} };
    data[guildId].byUser[userId] = channelId;
    data[guildId].byChannel[channelId] = userId;
    saveJson(TICKETS_FILE, data);
  },
  removeTicket(guildId, userId) {
    const data = this._loadTickets();
    if (data[guildId]) {
      const channelId = data[guildId].byUser[userId];
      delete data[guildId].byUser[userId];
      if (channelId) delete data[guildId].byChannel[channelId];
    }
    saveJson(TICKETS_FILE, data);
  },
  getTicketOwner(guildId, channelId) {
    const data = this._loadTickets();
    return (data[guildId] && data[guildId].byChannel[channelId]) || null;
  },

  // ---- Applications: { guildId: { userId: { channelId, submitted, submittedAt } } } ----
  getApplicationFull(guildId, userId) {
    const data = loadJson(APPS_FILE);
    return (data[guildId] && data[guildId][userId]) || null;
  },
  setApplicationSubmitted(guildId, userId) {
    const data = loadJson(APPS_FILE);
    if (data[guildId] && data[guildId][userId]) {
      data[guildId][userId].submitted = true;
      saveJson(APPS_FILE, data);
    }
  },
  // The forum thread a submitted application lives in (Dec 9, 2026):
  // stamped at creation so a second thread for the same applicant is
  // recognisable as stale instead of silently sharing the record.
  setApplicationChannel(guildId, userId, channelId) {
    const data = loadJson(APPS_FILE);
    if (data[guildId] && data[guildId][userId]) {
      data[guildId][userId].channelId = channelId;
      saveJson(APPS_FILE, data);
    }
  },
  isApplicationSubmitted(guildId, userId) {
    const data = loadJson(APPS_FILE);
    return !!(data[guildId] && data[guildId][userId] && data[guildId][userId].submitted);
  },
  removeApplication(guildId, userId) {
    const data = loadJson(APPS_FILE);
    if (data[guildId]) delete data[guildId][userId];
    saveJson(APPS_FILE, data);
  },
  setApplicationAnswers(guildId, userId, answers) {
    const data = loadJson(APPS_FILE);
    data[guildId] ??= {};
    data[guildId][userId] ??= { channelId: null, submitted: false };
    data[guildId][userId].answers = answers;
    saveJson(APPS_FILE, data);
  },
  getApplicationAnswers(guildId, userId) {
    const data = loadJson(APPS_FILE);
    return (data[guildId] && data[guildId][userId] && data[guildId][userId].answers) || null;
  },

  // ---- Application stats: { guildId: [ { userId, type, decision, decidedBy, submittedAt, decidedAt } ] } ----
  recordApplicationDecision(guildId, entry) {
    const data = loadJson(APP_STATS_FILE);
    data[guildId] ??= [];
    data[guildId].push({ ...entry, decidedAt: Date.now() });
    // Keep last 500 to bound file size
    if (data[guildId].length > 500) data[guildId] = data[guildId].slice(-500);
    saveJson(APP_STATS_FILE, data);
  },
  getApplicationStats(guildId, sinceMs = 0) {
    const data = loadJson(APP_STATS_FILE);
    return (data[guildId] || []).filter((e) => e.decidedAt >= sinceMs);
  },

  // ---- Seniority holds: { guildId: { userId: { at } } } ----
  // Staff can hold a member's seniority rank (honorary/exception). Sync skips them.
  // Holds set before Nov 26, 2026 carry `true` instead of the stamp;
  // both read as held, only the stamp says since when.
  getSeniorityHolds(guildId) {
    const data = loadJson(HOLDS_FILE);
    return new Set(Object.keys(data[guildId] || {}));
  },
  // The raw hold records ({ userId: { at } | true }), for lists
  // that need the stamp getSeniorityHolds throws away.
  getSeniorityHoldRecords(guildId) {
    const data = loadJson(HOLDS_FILE);
    return data[guildId] || {};
  },
  setSeniorityHold(guildId, userId, held) {
    const data = loadJson(HOLDS_FILE);
    data[guildId] ??= {};
    if (held) {
      data[guildId][userId] = { at: Date.now() };
    } else {
      delete data[guildId][userId];
    }
    saveJson(HOLDS_FILE, data);
  },

  // ---- Seniority assigned record: { guildId: { userId: { rank, at } } } ----
  // Everyone the sync has ever ranked, or seen holding a rank. A member
  // in this record who currently holds no rank had the rank removed by
  // staff; the sync reads that as a staff decision and never re-assigns
  // over it. The sync is the only writer, batched once per run.
  getSeniorityAssigned(guildId) {
    const data = loadJson(ASSIGNED_FILE);
    const map = data[guildId];
    return map && typeof map === 'object' ? map : {};
  },
  markSeniorityAssigned(guildId, marks) {
    const data = loadJson(ASSIGNED_FILE);
    data[guildId] ??= {};
    let changed = false;
    for (const [userId, rank] of Object.entries(marks || {})) {
      const cur = data[guildId][userId];
      if (!cur || cur.rank !== rank) {
        data[guildId][userId] = { rank, at: Date.now() };
        changed = true;
      }
    }
    if (changed) saveJson(ASSIGNED_FILE, data);
  },
  // Drop one member's assigned record entirely. The leaver cleanup's
  // restore uses it: a member whose rank vanished because they left
  // the server is not a staff removal, so the marker that would make
  // the sync skip them forever has to go before it can rank them
  // again. Only ever run by that restore; nothing calls it
  // automatically.
  clearSeniorityAssigned(guildId, userId) {
    const data = loadJson(ASSIGNED_FILE);
    if (data[guildId]) delete data[guildId][userId];
    saveJson(ASSIGNED_FILE, data);
  },

  // ---- Membership standing: { guildId: { userId: { standing, at, via } } } ----
  // Recorded when staff decide an application (ruling Nov 6, 2026):
  // approval is the membership decision, and this record is what the
  // seniority sync reads alongside the WOM group list. Standing is
  // only ever written here or by the one-time backfill seed; nothing
  // removes it automatically.
  getMembership(guildId) {
    const data = loadJson(MEMBERSHIP_FILE);
    const map = data[guildId];
    return map && typeof map === 'object' ? map : {};
  },
  setMembershipStanding(guildId, userId, standing, via) {
    const data = loadJson(MEMBERSHIP_FILE);
    data[guildId] ??= {};
    data[guildId][userId] = { standing, at: Date.now(), via };
    saveJson(MEMBERSHIP_FILE, data);
    // A fresh member/guest record supersedes a staff Move-to-Friend
    // block (B-9 below): staff, an approval, or a role sync decided
    // the standing again, so the self-serve gate lifts.
    if (standing === 'member' || standing === 'guest') {
      try { clearFriendMoveBlockEntry(guildId, userId); } catch { /* block cleanup never blocks a standing write */ }
    }
  },
  // The Website controls panel's hand fix: drop one member's
  // record entirely. Only ever run by a staff tap; nothing calls
  // this automatically. Other members and guilds are untouched.
  clearMembershipStanding(guildId, userId) {
    const data = loadJson(MEMBERSHIP_FILE);
    if (data[guildId]) delete data[guildId][userId];
    saveJson(MEMBERSHIP_FILE, data);
  },

  // ---- Staff Move-to-Friend blocks: { guildId: { userId: { at, by } } } ----
  // (Dec 16, 2026, security hunt B-9.) Friend standing has no
  // membership record - the record is cleared on the move - so the
  // fact that STAFF moved this person to Friend (Website controls
  // Move to Friend, or a standing-watch Record of a hand role
  // change) needs its own record. Without it, the self-serve
  // Become a Member button silently undid a staff move (the
  // Mr Squirrel case, Dec 11, 2026). The block only gates the
  // self-serve flow while the person holds the Friend role and not
  // the Member role; ordinary Friends (application path, no block)
  // keep the existing flow untouched. Any member/guest standing
  // write clears it (see setMembershipStanding above).
  markFriendMoveBlock(guildId, userId, by) {
    const data = loadJson(FRIEND_MOVE_FILE);
    data[guildId] ??= {};
    data[guildId][userId] = { at: Date.now(), by: by || null };
    saveJson(FRIEND_MOVE_FILE, data);
  },
  clearFriendMoveBlock(guildId, userId) {
    clearFriendMoveBlockEntry(guildId, userId);
  },
  getFriendMoveBlock(guildId, userId) {
    const data = loadJson(FRIEND_MOVE_FILE);
    const entry = data[guildId] && data[guildId][userId];
    return entry && typeof entry === 'object' ? entry : null;
  },

  // (The poll store lived here until Dec 15, 2026: the /poll
  // command was removed in the Dec 10-11 cleanup and nothing ever
  // called these again - deep review §4. Discord native polls
  // carry no bot-side state.)

  // ---- Rosters: { rosterId: { eventName, roster: { userId: role|null }, channelId, messageId, createdAt } } ----
  saveRoster(rosterId, data) {
    const all = loadJson(ROSTERS_FILE);
    pruneRosterRecords(all);
    all[rosterId] = data;
    saveJson(ROSTERS_FILE, all);
  },
  getRoster(rosterId) {
    const all = loadJson(ROSTERS_FILE);
    if (pruneRosterRecords(all)) saveJson(ROSTERS_FILE, all);
    return all[rosterId] || null;
  },
};
