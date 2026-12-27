// Website contract exporter (Stage 7 of the professional
// rebuild): the website no longer reads the bot's live data
// folder. On every change to a contract source, this module
// republishes the whole contract as a versioned snapshot in
// data/site-export/ - the published stores, the comp
// history, and the plugin-sync roles snapshot the website
// reads - plus a manifest.json with
// the snapshot version, the publish time, and a sha256 + size
// per file. Each file lands by temp-write + rename, the
// manifest last, so a reader never sees a half-written file and
// can always tell which snapshot it is looking at.
//
// Sources are read back through the store door (db.readStore in
// sqlite mode, the file itself in json mode), never by reaching
// around it: in sqlite mode the live contract files are only the
// publisher's courtesy copies, the database is the truth. The
// plugin-sync roles snapshot is the plugin API's territory, not
// a store; it is copied as a file, exactly as it is.
//
// Republishing is debounced (a burst of writes becomes one
// export) and never throws into a caller: a failed export is
// logged and the previous snapshot stays in place.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../db');

const TAG = '[site-export]';

// Contract stores: published top-level stores the website reads.
// Read through the door, so the export is correct in every
// backend mode. membership and rsn-links are in the set: the
// exporter's roster is built from those two stores alone, and a
// snapshot without them left the exporter reading frozen data-dir
// files for the very population the snapshot exists to publish
// (Dec 23, 2026). The plugin connect codes are NOT published:
// the website's plugin doors came out in the Dec 26, 2026
// removal and nothing on the website reads a codes file.
const CONTRACT_STORES = [
  'friends', 'rank-holders', 'seniority', 'champions',
  'comp-results', 'comp-history', 'competitions', 'wom-group',
  'membership', 'rsn-links',
];

// File sources: [path relative to the data dir, export name].
// The plugin-sync roles snapshot, flattened into the export root.
const FILE_SOURCES = [
  ['plugin-sync/roles-snapshot.json', 'roles-snapshot.json'],
];

function exportDir() {
  return path.join(db.dataDir(), 'site-export');
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  const fd = fs.openSync(tmp, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// Read one contract store through the door. Returns the value,
// or undefined when the store has never existed.
function readContractStore(name) {
  const res = db.readStore(name);
  if (res.found) return res.value;
  // json mode (and stores the backend has not classified): the
  // file is the store.
  const file = path.join(db.dataDir(), `${name}.json`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

// Publish a full snapshot now. Returns the manifest, or null on
// failure (logged; the previous snapshot is left untouched).
function exportSiteSnapshot() {
  try {
    const dir = exportDir();
    fs.mkdirSync(dir, { recursive: true });
    const files = {};
    const missing = [];
    const put = (exportName, text) => {
      writeAtomic(path.join(dir, exportName), text);
      const buf = Buffer.from(text);
      files[exportName] = { sha256: sha256(buf), bytes: buf.length };
    };
    for (const name of CONTRACT_STORES) {
      const value = readContractStore(name);
      if (value === undefined) { missing.push(`${name}.json`); continue; }
      put(`${name}.json`, JSON.stringify(value, null, 2));
    }
    for (const [rel, exportName] of FILE_SOURCES) {
      let raw;
      try {
        raw = fs.readFileSync(path.join(db.dataDir(), rel), 'utf8');
        JSON.parse(raw); // never export a file the reader cannot parse
      } catch {
        missing.push(exportName);
        continue;
      }
      put(exportName, raw);
    }
    let version = 1;
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      if (Number.isInteger(prev.version)) version = prev.version + 1;
    } catch { /* first snapshot */ }
    const manifest = {
      version,
      generatedAt: new Date().toISOString(),
      files,
      missing,
    };
    writeAtomic(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return manifest;
  } catch (e) {
    console.error(`${TAG} export failed:`, e.message);
    return null;
  }
}

// Debounced republish: contract writes arrive in bursts (one
// approval touches several stores), and one export per burst is
// enough. The timer is unref'd so it never holds the process open.
let timer = null;
function scheduleSiteExport(delayMs = 5000) {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    exportSiteSnapshot();
  }, delayMs);
  if (timer.unref) timer.unref();
}

// Whether a store write touches the contract (the store door
// asks on every atomicWrite).
function isExportStore(name) {
  return !!name && CONTRACT_STORES.includes(name);
}

module.exports = {
  exportSiteSnapshot,
  scheduleSiteExport,
  isExportStore,
  exportDir,
  CONTRACT_STORES,
  FILE_SOURCES,
};
