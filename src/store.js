// Tiny JSON-file store for strikes. No database needed for a clan-sized bot.
// Data lives in data/strikes.json: { guildId: { userId: [ {reason, modId, at} ] } }
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'data', 'strikes.json');
const TICKETS_FILE = path.join(__dirname, '..', 'data', 'tickets.json');
const APPS_FILE = path.join(__dirname, '..', 'data', 'applications.json');
const APP_STATS_FILE = path.join(__dirname, '..', 'data', 'application-stats.json');
const POLLS_FILE = path.join(__dirname, '..', 'data', 'polls.json');
const ROSTERS_FILE = path.join(__dirname, '..', 'data', 'rosters.json');
const HOLDS_FILE = path.join(__dirname, '..', 'data', 'seniority-holds.json');
const ASSIGNED_FILE = path.join(__dirname, '..', 'data', 'seniority-assigned.json');
const MEMBERSHIP_FILE = path.join(__dirname, '..', 'data', 'membership.json');

const STRIKE_EXPIRY_DAYS = 90;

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

function load() {
  return loadJsonSafe(FILE, () => ({}));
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

function save(data) {
  atomicWrite(FILE, data);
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

module.exports = {
  atomicWrite,
  loadJsonSafe,
  quarantineCorrupt,
  setHealthClient,
  _pendingHealthAlerts: pendingHealthAlerts,
  flushHealthAlerts,
  addStrike(guildId, userId, reason, modId) {
    const data = load();
    data[guildId] ??= {};
    data[guildId][userId] ??= [];
    data[guildId][userId].push({ reason, modId, at: new Date().toISOString() });
    save(data);
    // Match getStrikes: expired strikes don't count toward the total.
    const cutoff = Date.now() - STRIKE_EXPIRY_DAYS * 24 * 3600 * 1000;
    return data[guildId][userId].filter((s) => new Date(s.at).getTime() > cutoff).length;
  },

  getStrikes(guildId, userId) {
    const data = load();
    const all = (data[guildId] && data[guildId][userId]) || [];
    // Strikes expire after 90 days — the system is about recent behavior
    const cutoff = Date.now() - STRIKE_EXPIRY_DAYS * 24 * 3600 * 1000;
    return all.filter((s) => new Date(s.at).getTime() > cutoff);
  },

  clearStrikes(guildId, userId) {
    const data = load();
    if (data[guildId]) delete data[guildId][userId];
    save(data);
  },

  // Remove the most recent unexpired strike (the /modrecord view's
  // remove-one action). Returns the removed strike, or null when the
  // member has no unexpired strikes. Expired entries stay in the file;
  // getStrikes already ignores them everywhere they are read.
  removeLastStrike(guildId, userId) {
    const data = load();
    const all = data[guildId] && data[guildId][userId];
    if (!all || !all.length) return null;
    const cutoff = Date.now() - STRIKE_EXPIRY_DAYS * 24 * 3600 * 1000;
    for (let i = all.length - 1; i >= 0; i--) {
      if (new Date(all[i].at).getTime() > cutoff) {
        const [removed] = all.splice(i, 1);
        save(data);
        return removed;
      }
    }
    return null;
  },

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
  },
  // The Website controls panel's hand fix: drop one member's
  // record entirely. Only ever run by a staff tap; nothing calls
  // this automatically. Other members and guilds are untouched.
  clearMembershipStanding(guildId, userId) {
    const data = loadJson(MEMBERSHIP_FILE);
    if (data[guildId]) delete data[guildId][userId];
    saveJson(MEMBERSHIP_FILE, data);
  },

  // Physically drop expired strikes (getStrikes only filters on read,
  // so without this the file grows forever).
  pruneStrikes() {
    const data = load();
    const cutoff = Date.now() - STRIKE_EXPIRY_DAYS * 24 * 3600 * 1000;
    let changed = false;
    for (const guildId of Object.keys(data)) {
      const guild = data[guildId];
      if (!guild || typeof guild !== 'object') continue;
      for (const userId of Object.keys(guild)) {
        if (!Array.isArray(guild[userId])) continue;
        const kept = guild[userId].filter((s) => new Date(s.at).getTime() > cutoff);
        if (kept.length !== guild[userId].length) {
          changed = true;
          if (kept.length) guild[userId] = kept;
          else delete guild[userId];
        }
      }
    }
    if (changed) save(data);
  },

  // ---- Polls: { pollId: poll } ----
  savePoll(poll) {
    const data = loadJson(POLLS_FILE);
    data[poll.id] = poll;
    saveJson(POLLS_FILE, data);
  },
  getPoll(pollId) {
    return loadJson(POLLS_FILE)[pollId] || null;
  },
  // Find open polls by author in a channel (for the Close poll button)
  findOpenPolls(authorId, channelId) {
    return Object.values(loadJson(POLLS_FILE)).filter(
      (p) => !p.closed && p.authorId === authorId && p.channelId === channelId
    );
  },
  // Poll drafts still waiting on staff review for one author (one allowed at a time)
  findPendingPolls(authorId) {
    return Object.values(loadJson(POLLS_FILE)).filter(
      (p) => p.pending && !p.closed && p.authorId === authorId
    );
  },
  closePoll(pollId) {
    const data = loadJson(POLLS_FILE);
    if (data[pollId]) {
      data[pollId].closed = true;
      saveJson(POLLS_FILE, data);
      return true;
    }
    return false;
  },
  // Delete polls closed more than 30 days ago, or open polls older than 90 days
  prunePolls() {
    const data = loadJson(POLLS_FILE);
    const now = Date.now();
    let changed = false;
    for (const [id, poll] of Object.entries(data)) {
      const age = now - (poll.createdAt || now);
      if ((poll.closed && age > 30 * 24 * 3600 * 1000) || age > 90 * 24 * 3600 * 1000) {
        delete data[id];
        changed = true;
      }
    }
    if (changed) saveJson(POLLS_FILE, data);
  },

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
