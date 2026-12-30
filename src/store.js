// Tiny JSON-file store. No database needed for a clan-sized bot.
// (The strike store that used to head this file was removed with the
// strike system on Dec 11, 2026; its data file is boxed under
// data/archive/, unreferenced, as history.)
//
// Stage 5 (Dec 22, 2026): the primitives below dispatch on
// STORE_BACKEND through src/db.js. 'json' (the default) is exactly
// the behaviour this file has always had; 'verify' dual-writes and
// compares against the SQLite copy while still serving JSON;
// 'sqlite' serves the database, with the website contract files
// still published as files. Every door in this module, and every
// loader routed through these primitives, inherits the backend
// without a signature change.
const fs = require('node:fs');
const path = require('node:path');
const db = require('./db');

const TICKETS_FILE = path.join(__dirname, '..', 'data', 'tickets.json');
const APPS_FILE = path.join(__dirname, '..', 'data', 'applications.json');
const APP_STATS_FILE = path.join(__dirname, '..', 'data', 'application-stats.json');
const ROSTERS_FILE = path.join(__dirname, '..', 'data', 'rosters.json');
const HOLDS_FILE = path.join(__dirname, '..', 'data', 'seniority-holds.json');
const ASSIGNED_FILE = path.join(__dirname, '..', 'data', 'seniority-assigned.json');
const MEMBERSHIP_FILE = path.join(__dirname, '..', 'data', 'membership.json');

// B20: one policy for every loader that would otherwise read a corrupt file
// as "empty" and let the next save write over the real data. On a non-ENOENT
// read/parse failure the bad file is moved aside (<file>.corrupt-<ms epoch>) and
// Bot Health is told. Alerts queue until a client is registered
// (setHealthClient / flushHealthAlerts) because loaders have no client.
const pendingHealthAlerts = [];
let healthClientRef = null;

// Membership-change listener (Dec 23, 2026): every standing
// write, clear and rollback restore below notifies the one
// registered listener after the write lands. The Reminders panel
// registers at startup (reminder-panel's armPanelRefresh) so a
// removal - a standing change, or the 'left' mark a departure
// writes - re-renders the panel from the live record at once
// instead of waiting for the hourly sweep. Fire-and-forget: a
// listener failure never reaches the writer.
let membershipChangeListener = null;
function setMembershipChangeListener(fn) {
  membershipChangeListener = typeof fn === 'function' ? fn : null;
}
function noteMembershipChange(guildId, userId) {
  if (!membershipChangeListener) return;
  try { membershipChangeListener(guildId, userId); } catch { /* the writer never hears it */ }
}

// Store-change listeners (Dec 24, 2026): the general door the
// membership listener above is the first instance of. Every write
// that lands through atomicWrite below notifies each registered
// listener with the written store's name (null for a file that is
// not a named data store). Consumers register for the stores they
// display and re-render from the live record instead of waiting
// for a timer: the Staff Hub arms on this door so a card-side
// write moves the hub on its own. Fire-and-forget, like the
// membership door: a listener failure never reaches the writer,
// and a write with no listeners costs one Set size check.
const storeChangeListeners = new Set();
function addStoreChangeListener(fn) {
  if (typeof fn === 'function') storeChangeListeners.add(fn);
}
function removeStoreChangeListener(fn) {
  storeChangeListeners.delete(fn);
}
function noteStoreChange(name) {
  if (!name || !storeChangeListeners.size) return;
  for (const fn of [...storeChangeListeners]) {
    try { fn(name); } catch { /* the writer never hears it */ }
  }
}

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
  // Stage 5 divergence alerts queue in db.js until the same client
  // is registered there.
  try { db.setHealthClient(client); } catch { /* backend inert in json mode */ }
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
// In sqlite mode the value comes from the database instead: a missing
// store reads as ENOENT, and a wrong-shaped value falls back with a
// Bot Health alert (there is no file to quarantine). In verify mode
// the file value is served and compared against the database copy.
function loadJsonSafe(file, fallback, validate) {
  const name = db.storeNameForFile(file);
  const mode = name ? db.backendMode() : 'json';
  if (mode === 'sqlite') {
    let res;
    try {
      res = db.readStore(name);
    } catch (err) {
      console.error(`store: failed to read ${name} from the database (${err.message}); serving the fallback`);
      return fallback();
    }
    if (!res.found) return fallback();
    if (validate && !validate(res.value)) {
      pendingHealthAlerts.push({
        key: `sqlite-shape:${name}`,
        text: `Data store ${name} held an unexpected shape in the SQLite backend. The bot is continuing with an empty copy for this read.`,
      });
      flushHealthAlerts();
      return fallback();
    }
    return res.value;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (validate && !validate(raw)) throw new Error('unexpected JSON shape');
    if (mode === 'verify') db.verifyRead(name, raw);
    return raw;
  } catch (err) {
    if (err.code === 'ENOENT') {
      if (mode === 'verify') db.verifyAbsent(name);
      return fallback();
    }
    quarantineCorrupt(file, err);
    return fallback();
  }
}

// Plain whole-file read for snapshot consumers (the Staff Hub counts,
// the modmail state snapshot): never quarantines, never rewrites,
// fallback() on any failure. Same backend dispatch as loadJsonSafe.
function loadJsonPlain(file, fallback) {
  const name = db.storeNameForFile(file);
  const mode = name ? db.backendMode() : 'json';
  if (mode === 'sqlite') {
    try {
      const res = db.readStore(name);
      return res.found ? res.value : fallback();
    } catch {
      return fallback();
    }
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (mode === 'verify') db.verifyRead(name, raw);
    return raw;
  } catch (err) {
    if (err && err.code === 'ENOENT' && mode === 'verify') db.verifyAbsent(name);
    return fallback();
  }
}

// Atomic write: temp file + rename so a crash mid-write never corrupts the data file.
// In sqlite mode the write lands in the database instead (plus the
// file, for the website contract set, via the publisher). In verify
// mode the file write happens exactly as always and the database
// copy is updated alongside; a database failure there is logged as
// a divergence, never allowed to break the real write.
function atomicWrite(file, data) {
  const name = db.storeNameForFile(file);
  const mode = name ? db.backendMode() : 'json';
  if (mode === 'sqlite') {
    db.writeStore(name, data);
    if (db.isContractStore(name)) db.publishContract(name, data);
    noteExportWrite(file, name);
    noteStoreChange(name);
    return;
  }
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
  if (mode === 'verify') {
    try {
      db.writeStore(name, data);
    } catch (err) {
      db.noteDivergence(name, 'db-write-failed', err.message);
    }
  }
  noteExportWrite(file, name);
  noteStoreChange(name);
}

// Stage 7: a write to a website contract source schedules a
// site-export republish (debounced in the exporter). The export
// set is the contract stores plus the plugin-sync roles snapshot
// the website reads, which arrives here as a file path rather
// than a store name. Never throws: an export problem must not
// break the write that triggered it.
function noteExportWrite(file, name) {
  try {
    const base = path.basename(file);
    const isPluginContract = (base === 'roles-snapshot.json')
      && path.basename(path.dirname(file)) === 'plugin-sync';
    if (!isPluginContract) {
      const exporter = require('./website/site-export');
      if (!exporter.isExportStore(name)) return;
    }
    require('./website/site-export').scheduleSiteExport();
  } catch { /* the exporter logs its own failures */ }
}

function loadJson(file) {
  const name = db.storeNameForFile(file);
  const mode = name ? db.backendMode() : 'json';
  if (mode === 'sqlite') {
    const res = db.readStore(name);
    return res.found ? res.value : {};
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (mode === 'verify') db.verifyRead(name, raw);
    return raw;
  } catch (err) {
    if (err.code === 'ENOENT') {
      if (mode === 'verify') db.verifyAbsent(name);
      return {};
    }
    // Any other read/parse error: throw so the mutation aborts and the file on disk is untouched.
    console.error(`store: failed to read ${file} (${err.message}); leaving it untouched`);
    throw err;
  }
}

function saveJson(file, data) {
  atomicWrite(file, data);
}

// Whether a store has any content yet, for the readers that must
// tell "no store yet" apart from "a store that will not read"
// (transcript availability, queue snapshots). In sqlite mode the
// database is the existence that counts; the file may not exist.
function storeExists(file) {
  const name = db.storeNameForFile(file);
  if (name && db.backendMode() === 'sqlite') {
    try {
      if (db.readStore(name).found) return true;
    } catch { /* fall through to the file check */ }
  }
  return fs.existsSync(file);
}

// The strict whole-file read the membership snapshot/restore pair
// below uses: ENOENT reads as empty; anything else throws so the
// caller aborts and the file on disk is untouched. Same policy as
// loadJson, without its log line, matching the pair's original
// behaviour in the promotion flow that calls it.
function readMembershipFileStrict() {
  if (db.backendMode() === 'sqlite') {
    const res = db.readStore('membership');
    return res.found ? res.value : {};
  }
  try {
    const raw = JSON.parse(fs.readFileSync(MEMBERSHIP_FILE, 'utf8'));
    if (db.backendMode() === 'verify') db.verifyRead('membership', raw);
    return raw;
  } catch (err) {
    if (err.code === 'ENOENT') {
      if (db.backendMode() === 'verify') db.verifyAbsent('membership');
      return {};
    }
    throw err;
  }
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
  loadJsonPlain,
  storeExists,
  quarantineCorrupt,
  setHealthClient,
  setMembershipChangeListener,
  addStoreChangeListener,
  removeStoreChangeListener,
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
  // The decided-thread marks ({ threadId: mark }) kept on the
  // applications store under the reserved "__decided" key.
  getDecidedThreads(guildId) {
    const data = loadJson(APPS_FILE);
    return (data[guildId] && data[guildId].__decided) || {};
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
  // The whole applications store as one object, for the branch
  // modules that work on the file as a whole: the decided-thread
  // marks (recruit) and the auto-mark backfill (app-tags). Same
  // read policy as their old local readers: a missing file reads
  // as empty, anything else throws so the caller aborts and the
  // file on disk is untouched.
  getApplicationsData() {
    return loadJson(APPS_FILE);
  },
  saveApplicationsData(data) {
    saveJson(APPS_FILE, data);
  },
  // One guild's applications record map (userId -> record, plus
  // the reserved "__decided" key), for read-only consumers that
  // need every record at once (the Staff Hub queue counts).
  getApplications(guildId) {
    const data = loadJson(APPS_FILE);
    return (data[guildId] && typeof data[guildId] === 'object') ? data[guildId] : {};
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
    noteMembershipChange(guildId, userId);
  },
  // The guest extension deadline (Dec 30, 2026, the new clan
  // rules): one field merged into the record that already stands -
  // the standing, the approval timestamp and the via are the
  // record's own and are never restamped here, because the guest
  // stage math runs off `at`. A finite untilMs sets
  // `guestExtendedUntil`; anything else clears it. A person with
  // no record gets none: the write answers false and changes
  // nothing. The reminder panel's Extend Guest door is the one
  // caller; the engine reads the field back on its next pass.
  setMembershipGuestExtension(guildId, userId, untilMs) {
    const data = loadJson(MEMBERSHIP_FILE);
    const rec = data[guildId] && typeof data[guildId] === 'object' ? data[guildId][userId] : null;
    if (!rec || typeof rec !== 'object') return false;
    if (Number.isFinite(untilMs)) rec.guestExtendedUntil = untilMs;
    else delete rec.guestExtendedUntil;
    saveJson(MEMBERSHIP_FILE, data);
    noteMembershipChange(guildId, userId);
    return true;
  },
  // The Website controls panel's hand fix: drop one member's
  // record entirely. Only ever run by a staff tap; nothing calls
  // this automatically. Other members and guilds are untouched.
  clearMembershipStanding(guildId, userId) {
    const data = loadJson(MEMBERSHIP_FILE);
    if (data[guildId]) delete data[guildId][userId];
    saveJson(MEMBERSHIP_FILE, data);
    noteMembershipChange(guildId, userId);
  },
  // ---- Exact standing snapshot/restore (promotion rollback) ----
  // A failed promotion must leave data/membership.json exactly as
  // it was before the attempt (Dec 20, 2026, session 3 ruling 8).
  // The setter above stamps a fresh timestamp, so the snapshot/
  // restore pair works on the whole record set: the same strict
  // read (a file that will not parse throws and is left untouched)
  // and the same atomic write. The pair moved here from the
  // promotion flow (Stage 3 door closure) so the file is named
  // only by the store that owns it; tickets.js calls it through
  // this door, and the write goes through this.atomicWrite, the
  // same export the flow used before the move.
  snapshotMembershipRecord(guildId, userId) {
    const data = readMembershipFileStrict();
    const map = data[guildId];
    const guildExisted = !!(map && typeof map === 'object');
    const existed = guildExisted && Object.prototype.hasOwnProperty.call(map, userId);
    return { guildExisted, existed, record: existed ? JSON.parse(JSON.stringify(map[userId])) : null };
  },
  // Puts the snapshot back, but only over the record this attempt
  // wrote (anything else changed it meanwhile: leave it). Returns
  // true when the record is back as it was.
  restoreMembershipRecord(guildId, userId, snapshot, written) {
    const data = readMembershipFileStrict();
    const map = data[guildId] && typeof data[guildId] === 'object' ? data[guildId] : null;
    const current = map ? map[userId] : undefined;
    if (JSON.stringify(current) !== JSON.stringify(written)) return false;
    if (snapshot.existed) {
      map[userId] = snapshot.record;
    } else {
      if (map) delete map[userId];
      if (map && !snapshot.guildExisted && !Object.keys(map).length) delete data[guildId];
    }
    this.atomicWrite(MEMBERSHIP_FILE, data);
    noteMembershipChange(guildId, userId);
    return true;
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
