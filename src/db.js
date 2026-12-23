// SQLite storage backend (Stage 5 of the professional rebuild).
//
// The doors in store.js (and every loader routed through them) keep
// their signatures; this module is the storage swap underneath.
// STORE_BACKEND picks the mode:
//
//   json    (default) the JSON files are the only storage. This
//           module is never opened and node:sqlite is never loaded.
//   verify  reads and writes still serve the JSON files, but every
//           write also lands in the database and every read is
//           compared against the database copy. A divergence is
//           logged (data/stage5-divergences.jsonl + a Bot Health
//           alert) and the database copy is re-synced from the JSON
//           value that was served, so a clean cycle is provable.
//   sqlite  reads and writes go to the database. The JSON files are
//           no longer written, EXCEPT the website contract set
//           (CONTRACT_STORES below), which the publisher keeps
//           regenerating as files, same shapes and paths, so the
//           website keeps reading them unchanged until Stage 7.
//
// One store = one top-level data/*.json file. Only files directly
// inside the data folder are stores; anything in a subfolder (the
// plugin-sync service's files, item icons, link requests) is not
// this backend's business and always stays on disk.
//
// Schema (the plan's pragmatic first cut; shapes preserved):
//   kv_store(store, guild_id, key, json, updated_at) for map stores:
//     'guildkv' when the top level is { guildId: { key: value } }
//     (every top-level key a snowflake, every value a plain object;
//     a user-keyed map like rsn-links matches the same shape and
//     lands here too — the shape is what matters, both reassemble
//     losslessly), 'kv' for any other top-level map ({ key: value }).
//   singleton(store, json, updated_at) for whole-file stores:
//     arrays and scalars, one row holding the entire value.
//   store_meta(store, mode, updated_at) records which shape a
//     store's rows take; writers rewrite it with the rows, in the
//     same transaction, so the two can never disagree.
const fs = require('node:fs');
const path = require('node:path');

let dataDirOverride = null;
let conn = null;

function dataDir() {
  return dataDirOverride || path.join(__dirname, '..', 'data');
}

function dbFile() {
  return path.join(dataDir(), 'bot.db');
}

function backendMode() {
  const m = String(process.env.STORE_BACKEND || 'json').toLowerCase();
  return m === 'verify' || m === 'sqlite' ? m : 'json';
}

// The store name for a file path, or null when the path is not a
// top-level data store (other folders, other extensions, temp
// files): those always stay plain file operations in every mode.
function storeNameForFile(file) {
  if (!file || typeof file !== 'string') return null;
  const resolved = path.resolve(file);
  if (path.dirname(resolved) !== path.resolve(dataDir())) return null;
  const base = path.basename(resolved);
  if (!base.endsWith('.json')) return null;
  return base.slice(0, -'.json'.length);
}

function openDb() {
  if (conn) return conn;
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (err) {
    throw new Error(`STORE_BACKEND=${backendMode()} needs node:sqlite, which this Node (${process.version}) does not provide: ${err.message}`);
  }
  fs.mkdirSync(dataDir(), { recursive: true });
  const db = new DatabaseSync(dbFile());
  db.exec('PRAGMA journal_mode = WAL');
  // Wait out a brief write lock instead of throwing SQLITE_BUSY on
  // the spot: readers that swallow errors (loadJsonPlain and
  // friends) would otherwise serve a silent empty read, which once
  // turned a transient lock during a deploy into /profile telling a
  // member he was not tracked (Dec 23, 2026).
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec(`CREATE TABLE IF NOT EXISTS store_meta (
    store TEXT PRIMARY KEY, mode TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS kv_store (
    store TEXT NOT NULL, guild_id TEXT NOT NULL DEFAULT '', key TEXT NOT NULL,
    json TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (store, guild_id, key))`);
  db.exec(`CREATE TABLE IF NOT EXISTS singleton (
    store TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
  conn = db;
  return conn;
}

function closeDb() {
  if (conn) {
    try { conn.close(); } catch { /* already closed */ }
    conn = null;
  }
}

// ---- shape classification (shared by the backend, the migrator,
// and the exporter, so the three can never drift) ----

const SNOWFLAKE = /^\d{17,20}$/;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function classify(value) {
  if (Array.isArray(value) || !isPlainObject(value)) return 'singleton';
  const keys = Object.keys(value);
  if (!keys.length) return 'kv';
  if (keys.every((k) => SNOWFLAKE.test(k)) && keys.every((k) => isPlainObject(value[k]))) return 'guildkv';
  return 'kv';
}

// ---- whole-store write/read (every door writes whole stores;
// reads reassemble the whole value, exactly as the JSON file did) ----

function writeStore(name, value) {
  const db = openDb();
  const mode = classify(value);
  const now = Date.now();
  const delKv = db.prepare('DELETE FROM kv_store WHERE store = ?');
  const delSingle = db.prepare('DELETE FROM singleton WHERE store = ?');
  const setMeta = db.prepare(`INSERT INTO store_meta (store, mode, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(store) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`);
  db.exec('BEGIN');
  try {
    delKv.run(name);
    delSingle.run(name);
    if (mode === 'singleton') {
      db.prepare('INSERT INTO singleton (store, json, updated_at) VALUES (?, ?, ?)')
        .run(name, JSON.stringify(value), now);
    } else if (mode === 'guildkv') {
      const ins = db.prepare('INSERT INTO kv_store (store, guild_id, key, json, updated_at) VALUES (?, ?, ?, ?, ?)');
      for (const [guildId, sub] of Object.entries(value)) {
        for (const [key, v] of Object.entries(sub)) ins.run(name, guildId, key, JSON.stringify(v), now);
      }
    } else {
      const ins = db.prepare('INSERT INTO kv_store (store, guild_id, key, json, updated_at) VALUES (?, ?, ?, ?, ?)');
      for (const [key, v] of Object.entries(value)) ins.run(name, '', key, JSON.stringify(v), now);
    }
    setMeta.run(name, mode, now);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* transaction already gone */ }
    throw err;
  }
}

function readStore(name) {
  const db = openDb();
  const meta = db.prepare('SELECT mode FROM store_meta WHERE store = ?').get(name);
  if (!meta) return { found: false, value: undefined };
  if (meta.mode === 'singleton') {
    const row = db.prepare('SELECT json FROM singleton WHERE store = ?').get(name);
    if (!row) return { found: false, value: undefined };
    return { found: true, value: JSON.parse(row.json) };
  }
  const rows = db.prepare('SELECT guild_id, key, json FROM kv_store WHERE store = ? ORDER BY rowid').all(name);
  const out = {};
  if (meta.mode === 'guildkv') {
    for (const r of rows) {
      if (!out[r.guild_id]) out[r.guild_id] = {};
      out[r.guild_id][r.key] = JSON.parse(r.json);
    }
  } else {
    for (const r of rows) out[r.key] = JSON.parse(r.json);
  }
  return { found: true, value: out };
}

function storeNames() {
  const db = openDb();
  return db.prepare('SELECT store FROM store_meta ORDER BY store').all().map((r) => r.store);
}

// Last write stamp for one store (0 when the database has never
// seen it). The mtime-gated readers (guide overrides, bounty pool,
// team activities) gate on this instead of the file's mtime when
// the backend is not plain json, so their caches still refresh
// exactly when the store changes.
function storeUpdatedAt(name) {
  const db = openDb();
  const row = db.prepare('SELECT updated_at FROM store_meta WHERE store = ?').get(name);
  return row ? row.updated_at : 0;
}

// ---- deep equality (key-order-insensitive; the file and the
// database may order a map's keys differently without differing) ----

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) || 'null';
}

function deepEqual(a, b) {
  return canonical(a) === canonical(b);
}

// ---- read-verify divergences ----

const divergenceCounts = new Map();
let divergenceTotal = 0;
const pendingAlerts = [];
let healthClientRef = null;

function divergenceLogFile() {
  return path.join(dataDir(), 'stage5-divergences.jsonl');
}

function flushDivergenceAlerts() {
  if (!healthClientRef || !pendingAlerts.length) return;
  let alertHealth;
  try {
    ({ alertHealth } = require('./bot-health'));
  } catch {
    return;
  }
  while (pendingAlerts.length) {
    const a = pendingAlerts.shift();
    Promise.resolve(alertHealth(healthClientRef, a.key, a.text)).catch(() => {});
  }
}

function setHealthClient(client) {
  healthClientRef = client || null;
  flushDivergenceAlerts();
}

// Record one divergence: count it, append it to the readable log,
// queue a Bot Health alert (alertHealth throttles per store), and
// optionally re-sync the database copy from the served value.
function noteDivergence(name, kind, detail, healValue) {
  divergenceTotal++;
  const count = (divergenceCounts.get(name) || 0) + 1;
  divergenceCounts.set(name, count);
  try {
    fs.appendFileSync(divergenceLogFile(), `${JSON.stringify({ at: new Date().toISOString(), store: name, kind, detail: String(detail || '').slice(0, 200), storeCount: count })}\n`);
  } catch { /* the log is evidence, never a reason to break a read */ }
  console.error(`db verify: divergence in ${name}.json (${kind})${detail ? `: ${String(detail).slice(0, 160)}` : ''}`);
  pendingAlerts.push({
    key: `stage5-divergence:${name}`,
    text: `Stage 5 read-verify: the store ${name}.json diverged between its JSON file and its SQLite copy (${kind}). The JSON value was served${healValue !== undefined ? ' and the copy re-synced from it' : ''}. Divergences for this store so far: ${count}.`,
  });
  flushDivergenceAlerts();
  if (healValue !== undefined) {
    try { writeStore(name, healValue); } catch (err) {
      console.error(`db verify: re-sync of ${name} failed: ${err.message}`);
    }
  }
}

// Compare the value a read just served (from the JSON file) with
// the database copy. Called only in verify mode.
function verifyRead(name, servedValue) {
  let res;
  try {
    res = readStore(name);
  } catch (err) {
    noteDivergence(name, 'db-read-failed', err.message);
    return;
  }
  if (!res.found) {
    noteDivergence(name, 'missing-in-db', 'the file has data the database has never seen', servedValue);
    return;
  }
  if (!deepEqual(res.value, servedValue)) {
    noteDivergence(name, 'mismatch', 'database copy differs from the JSON file', servedValue);
  }
}

// A read found no JSON file. In verify mode that is only news when
// the database still holds the store.
function verifyAbsent(name) {
  let res;
  try {
    res = readStore(name);
  } catch {
    return;
  }
  if (res.found) noteDivergence(name, 'missing-file', 'the database holds this store but its JSON file is gone');
}

function divergenceStats() {
  return { total: divergenceTotal, perStore: Object.fromEntries(divergenceCounts) };
}

// ---- the website publisher ----
// In sqlite mode the contract files below are still written as
// files, atomically, with exactly the value that went into the
// database, so the website (which reads them directly) never sees
// a frozen file. plugin-sync/codes.json is not in this set: it is
// not a top-level store, the plugin-connect writer keeps writing
// the file itself in every mode, so that contract never freezes
// either.
// membership and rsn-links belong here on the same footing: the
// site roster is built from exactly those two stores (the record
// is the roster, Nov 26, 2026), and the pipeline's refresh watcher
// hashes their files to fire. While they sat outside this set,
// every approval and link written in sqlite mode left the files
// frozen, so the site never rostered the member and /profile
// promised a card the builder could never build (Dec 23, 2026).
// The cache and ledger stores below are here for the same reason:
// the exporter and the page builders read them as files (the WOM
// and RuneProfile caches are the builders' skills source, the
// gains pair feeds the roster rows and pages, badges and join
// dates ride the profile pages, the luck pair feeds the driest
// tile, and the bounty pair feeds the bounty hall). Every one is
// written through the store, so in sqlite mode every one froze
// the same way; the roster pair was only the first to bite.
const CONTRACT_STORES = new Set([
  'friends', 'rank-holders', 'seniority', 'champions',
  'comp-results', 'competitions', 'wom-group',
  'membership', 'rsn-links',
  'wom-cache-v3', 'rp-cache-v2', 'wom-gains', 'gains-snapshots',
  'badges', 'join-dates', 'profile-luck', 'profile-luck-units',
  'bounties', 'bounty-winners',
]);

function isContractStore(name) {
  return CONTRACT_STORES.has(name);
}

function publishContract(name, value) {
  const file = path.join(dataDir(), `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  const fd = fs.openSync(tmp, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// Regenerate every contract file from the current database
// (the flip gate uses this; harmless to run any time after).
function publishAllContracts() {
  const written = [];
  for (const name of CONTRACT_STORES) {
    const res = readStore(name);
    if (res.found) {
      publishContract(name, res.value);
      written.push(name);
    }
  }
  return written;
}

// Point the backend at another data folder and forget the open
// connection. The migration/export tools use it to work on a copy
// of the data (or a chosen folder) without touching the live one;
// the test suites use it as their sandbox seam.
function setDataDir(dir) {
  closeDb();
  dataDirOverride = dir || null;
}

function _setDataDirForTest(dir) {
  setDataDir(dir);
}

function _resetForTest() {
  closeDb();
  dataDirOverride = null;
  divergenceCounts.clear();
  divergenceTotal = 0;
  pendingAlerts.length = 0;
}

module.exports = {
  backendMode,
  dataDir,
  dbFile,
  storeNameForFile,
  openDb,
  closeDb,
  classify,
  writeStore,
  readStore,
  storeNames,
  storeUpdatedAt,
  deepEqual,
  verifyRead,
  verifyAbsent,
  noteDivergence,
  divergenceStats,
  setHealthClient,
  CONTRACT_STORES,
  isContractStore,
  publishContract,
  publishAllContracts,
  setDataDir,
  _setDataDirForTest,
  _resetForTest,
  _pendingAlerts: pendingAlerts,
};
