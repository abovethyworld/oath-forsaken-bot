// One-shot migrator, Stage 5: copy every top-level data/*.json
// store into the SQLite backend (data/bot.db by default).
//
//   node tools/migrate-to-sqlite.js [--data-dir DIR]
//
// The source files are only read, never written. The migration
// list is the LIVE folder's own top-level .json files at run time
// (subfolders — plugin-sync, item-icons, archive — are not stores
// and are never imported; .corrupt-* and other non-.json artifacts
// do not match the glob either).
//
// Per store the tool prints `name: N keys -> M rows (mode)` and
// then proves the copy: it re-reads the database, asserts the row
// count matches the source's key count for the store's shape, and
// deep-compares the reassembled value against the source value.
// Any mismatch aborts with the store named and a non-zero exit.
// A totals line ends the run: TOTAL rows == TOTAL keys.
//
// Re-running is safe: each store's rows are replaced wholesale, so
// the flip procedure re-runs this to re-sync the database from the
// final JSON state before the flag flips.
const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/db');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data-dir') out.dataDir = argv[++i];
  }
  return out;
}

// Leaf-key accounting shared with the row count: a guildkv store's
// keys are its per-guild records, a kv store's are its top-level
// keys, a singleton's is the one whole-file row.
function expectedRows(mode, value) {
  if (mode === 'singleton') return 1;
  if (mode === 'guildkv') {
    return Object.values(value).reduce((n, sub) => n + Object.keys(sub).length, 0);
  }
  return Object.keys(value).length;
}

function topLevelKeys(value) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === 'object') return Object.keys(value).length;
  return 1;
}

function rowCount(name) {
  const conn = db.openDb();
  const kv = conn.prepare('SELECT COUNT(*) AS n FROM kv_store WHERE store = ?').get(name).n;
  const single = conn.prepare('SELECT COUNT(*) AS n FROM singleton WHERE store = ?').get(name).n;
  return kv + single;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataDir = args.dataDir ? path.resolve(args.dataDir) : path.join(__dirname, '..', 'data');
  if (!fs.existsSync(dataDir)) {
    console.error(`migrate: data dir not found: ${dataDir}`);
    process.exit(1);
  }
  db.setDataDir(dataDir);
  const files = fs.readdirSync(dataDir)
    .filter((f) => f.endsWith('.json') && fs.statSync(path.join(dataDir, f)).isFile())
    .sort();
  console.log(`migrate: ${files.length} stores from ${dataDir}`);
  console.log(`migrate: database at ${db.dbFile()}`);
  let totalRows = 0;
  let totalKeys = 0;
  for (const file of files) {
    const name = file.slice(0, -'.json'.length);
    let value;
    try {
      value = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
    } catch (err) {
      console.error(`migrate: ABORT: ${file} does not parse (${err.message}); no store after this one was imported`);
      process.exit(1);
    }
    const mode = db.classify(value);
    const want = expectedRows(mode, value);
    db.writeStore(name, value);
    const rows = rowCount(name);
    if (rows !== want) {
      console.error(`migrate: ABORT: ${name}: row count ${rows} != source key count ${want}`);
      process.exit(1);
    }
    const back = db.readStore(name);
    if (!back.found || !db.deepEqual(back.value, value)) {
      console.error(`migrate: ABORT: ${name}: round-trip mismatch between the database copy and the source file`);
      process.exit(1);
    }
    totalRows += rows;
    totalKeys += want;
    console.log(`${name}: ${topLevelKeys(value)} top-level keys -> ${rows} rows (${mode}) OK`);
  }
  if (totalRows !== totalKeys) {
    console.error(`migrate: ABORT: TOTAL rows ${totalRows} != TOTAL keys ${totalKeys}`);
    process.exit(1);
  }
  console.log(`TOTAL rows == TOTAL keys: ${totalRows} == ${totalKeys}`);
  console.log(`migrate: ${files.length} stores migrated and verified`);
  db.closeDb();
}

main();
