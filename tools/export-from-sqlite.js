// Reverse exporter, Stage 5: write every store in the SQLite
// backend back out as a JSON file — the rollback tool for the
// first 24h after the backend flip, and the way to inspect what
// the database actually holds.
//
//   node tools/export-from-sqlite.js [--data-dir DIR] [--out DIR]
//
// --data-dir is where bot.db lives (default: the repo data/).
// --out is where the .json files land (default: --data-dir).
// Point --out at a scratch folder to verify a copy without
// touching live files; point it at the data folder itself to roll
// back. Each written file is re-parsed and deep-compared against
// the database value; any mismatch aborts naming the store.
const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/db');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data-dir') out.dataDir = argv[++i];
    else if (argv[i] === '--out') out.outDir = argv[++i];
  }
  return out;
}

function atomicWriteFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  const fd = fs.openSync(tmp, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

function leafKeys(mode, value) {
  if (mode === 'singleton') return 1;
  if (mode === 'guildkv') {
    return Object.values(value).reduce((n, sub) => n + Object.keys(sub).length, 0);
  }
  return Object.keys(value).length;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataDir = args.dataDir ? path.resolve(args.dataDir) : path.join(__dirname, '..', 'data');
  const outDir = args.outDir ? path.resolve(args.outDir) : dataDir;
  if (!fs.existsSync(dbFileFor(dataDir))) {
    console.error(`export: no database at ${dbFileFor(dataDir)}`);
    process.exit(1);
  }
  db.setDataDir(dataDir);
  const names = db.storeNames();
  console.log(`export: ${names.length} stores from ${db.dbFile()} -> ${outDir}`);
  let total = 0;
  for (const name of names) {
    const res = db.readStore(name);
    if (!res.found) {
      console.error(`export: ABORT: ${name}: in store_meta but no rows`);
      process.exit(1);
    }
    const file = path.join(outDir, `${name}.json`);
    atomicWriteFile(file, res.value);
    const back = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!db.deepEqual(back, res.value)) {
      console.error(`export: ABORT: ${name}: written file does not match the database value`);
      process.exit(1);
    }
    const keys = leafKeys(db.classify(res.value), res.value);
    total += keys;
    console.log(`${name}: ${keys} keys OK`);
  }
  console.log(`export: ${names.length} stores, ${total} keys, all verified`);
  db.closeDb();
}

function dbFileFor(dir) {
  return path.join(dir, 'bot.db');
}

main();
