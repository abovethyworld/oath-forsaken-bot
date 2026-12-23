// Stage 5 (Dec 22, 2026): the SQLite backend behind STORE_BACKEND.
// Covers the backend module directly (shape classification and
// round-trips in a temp data dir) and the doors the brief names —
// store.js membership, rsn-links, cc-checklist — in sqlite and
// verify modes against the sandbox data dir, plus the migrator
// and exporter tools end to end. Runs in the suite sandbox like
// every other test file; the real data/ is never touched.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const db = require('../src/db');
const store = require('../src/store');
const rsnLinks = require('../src/rsn-links');
const cc = require('../src/cc-checklist');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const MEMBERSHIP_FILE = path.join(DATA, 'membership.json');
const FRIENDS_FILE = path.join(DATA, 'friends.json');
const GUILD = '123456789012345678';
const USER = '987654321098765432';

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stage5-test-'));
}

function setMode(mode) {
  if (mode) process.env.STORE_BACKEND = mode;
  else delete process.env.STORE_BACKEND;
  db.closeDb();
}

// ---------- the backend module, in a throwaway data dir ----------

test('classify: guild maps, flat maps, whole-file stores', () => {
  const tmp = tmpDir();
  db._setDataDirForTest(tmp);
  try {
    assert.strictEqual(db.classify({ [GUILD]: { [USER]: { standing: 'member' } } }), 'guildkv');
    assert.strictEqual(db.classify({ Zezima: { rsns: ['A'] } }), 'kv');
    // A user-keyed map (the rsn-links shape) also lands in guildkv:
    // the heuristic is shape-only, and both shapes reassemble
    // losslessly — the round-trip test below proves it for links.
    assert.strictEqual(db.classify({ [USER]: { rsns: ['A'] } }), 'guildkv');
    assert.strictEqual(db.classify([{ rsn: 'A' }]), 'singleton');
    assert.strictEqual(db.classify({}), 'kv');
    assert.strictEqual(db.classify(42), 'singleton');
    // A snowflake-keyed map whose values are not objects is a flat map.
    assert.strictEqual(db.classify({ [GUILD]: 7 }), 'kv');
  } finally {
    db._resetForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('writeStore/readStore round-trips every shape', () => {
  const tmp = tmpDir();
  db._setDataDirForTest(tmp);
  try {
    const cases = {
      membership: { [GUILD]: { [USER]: { standing: 'member', at: 1, via: 'test' } } },
      links: { [USER]: { rsns: ['Zezima'], active: 'Zezima', verified: [], womIds: {} } },
      group: [{ rsn: 'Zezima' }, { rsn: 'Lynx Titan' }],
      empty: {},
      scalar: 0,
    };
    for (const [name, value] of Object.entries(cases)) {
      db.writeStore(name, value);
      const back = db.readStore(name);
      assert.ok(back.found, `${name} found`);
      assert.ok(db.deepEqual(back.value, value), `${name} round-trips`);
    }
    assert.strictEqual(db.readStore('never-written').found, false);
    // A rewrite replaces wholesale, it does not merge.
    db.writeStore('links', {});
    assert.ok(db.deepEqual(db.readStore('links').value, {}));
  } finally {
    db._resetForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('storeNameForFile: only top-level data .json files are stores', () => {
  const tmp = tmpDir();
  db._setDataDirForTest(tmp);
  try {
    assert.strictEqual(db.storeNameForFile(path.join(tmp, 'membership.json')), 'membership');
    assert.strictEqual(db.storeNameForFile(path.join(tmp, 'plugin-sync', 'codes.json')), null);
    assert.strictEqual(db.storeNameForFile(path.join(tmp, 'notes.txt')), null);
    assert.strictEqual(db.storeNameForFile('/elsewhere/membership.json'), null);
  } finally {
    db._resetForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------- the doors, in the sandbox data dir ----------

test('sqlite mode: membership door writes the database and the publisher follows', () => {
  setMode('sqlite');
  try {
    // Seed the store the way the migrator will, from the file.
    const seed = JSON.parse(fs.readFileSync(MEMBERSHIP_FILE, 'utf8'));
    db.writeStore('membership', seed);
    store.setMembershipStanding(GUILD, USER, 'member', 'stage5-test');
    const map = store.getMembership(GUILD);
    assert.strictEqual(map[USER].standing, 'member');
    // membership is a website contract store (the site roster is
    // built from it), so the file is republished with exactly the
    // database value on every write (Dec 23, 2026). Before that,
    // the file froze at the Stage 5 flip and the site stopped
    // rostering approved members.
    const onDisk = JSON.parse(fs.readFileSync(MEMBERSHIP_FILE, 'utf8'));
    assert.ok(db.deepEqual(onDisk[GUILD], map), 'membership.json republished with the database value');
    store.clearMembershipStanding(GUILD, USER);
    assert.strictEqual(store.getMembership(GUILD)[USER], undefined);
  } finally {
    setMode(null);
    db._resetForTest();
  }
});

test('sqlite mode: rsn-links door round-trips through the database', () => {
  setMode('sqlite');
  try {
    db.writeStore('rsn-links', {});
    rsnLinks.addRsn(USER, 'Stagefive');
    assert.strictEqual(rsnLinks.getRsn(USER), 'Stagefive');
    rsnLinks.renameLinkedRsn(USER, 'Stagefive', 'Stagefive Jr');
    assert.strictEqual(rsnLinks.getRsn(USER), 'Stagefive Jr');
    assert.strictEqual(rsnLinks.removeRsn(USER, 'Stagefive Jr'), true);
    assert.strictEqual(rsnLinks.getRsn(USER), null);
  } finally {
    setMode(null);
    db._resetForTest();
  }
});

test('sqlite mode: cc-checklist snapshot reads the database copy', () => {
  setMode('sqlite');
  try {
    const value = { entries: [{ id: 'x', userId: USER }], messageId: '1', page: 0 };
    store.atomicWrite(path.join(DATA, 'cc-checklist.json'), value);
    assert.ok(db.deepEqual(cc.loadSnapshot(), value));
    assert.ok(db.deepEqual(cc.load(), value));
  } finally {
    setMode(null);
    db._resetForTest();
  }
});

test('sqlite mode: the website publisher still writes contract files', () => {
  setMode('sqlite');
  try {
    const friends = [{ rsn: 'Publisher Case', discordId: USER }];
    store.atomicWrite(FRIENDS_FILE, friends);
    const onDisk = JSON.parse(fs.readFileSync(FRIENDS_FILE, 'utf8'));
    assert.ok(db.deepEqual(onDisk, friends), 'friends.json regenerated as a file');
    assert.ok(db.deepEqual(db.readStore('friends').value, friends), 'and held in the database');
  } finally {
    setMode(null);
    db._resetForTest();
  }
});

test('sqlite mode: membership and rsn-links publish as files too (the site roster stores)', () => {
  setMode('sqlite');
  try {
    const membership = { [GUILD]: { [USER]: { standing: 'member', at: 4, via: 'publisher-test' } } };
    store.atomicWrite(MEMBERSHIP_FILE, membership);
    assert.ok(db.deepEqual(JSON.parse(fs.readFileSync(MEMBERSHIP_FILE, 'utf8')), membership), 'membership.json regenerated as a file');
    const linksFile = path.join(DATA, 'rsn-links.json');
    const links = { [USER]: { rsns: ['Publisher Case'], active: 'Publisher Case' } };
    store.atomicWrite(linksFile, links);
    assert.ok(db.deepEqual(JSON.parse(fs.readFileSync(linksFile, 'utf8')), links), 'rsn-links.json regenerated as a file');
  } finally {
    setMode(null);
    db._resetForTest();
  }
});

test('sqlite mode: every store the site pipeline reads as a file is published', () => {
  // The exporter and the page builders read these stores from the
  // data folder as files. If any one drops out of the publisher
  // set, its file freezes at the next backend flip and the site
  // silently builds from old data (Dec 23, 2026: the roster pair
  // froze first and approved members stopped getting cards).
  const PIPELINE_STORES = [
    'membership', 'rsn-links', 'wom-cache-v3', 'rp-cache-v2',
    'wom-gains', 'gains-snapshots', 'badges', 'join-dates',
    'profile-luck', 'profile-luck-units', 'bounties', 'bounty-winners',
  ];
  for (const name of PIPELINE_STORES) {
    assert.ok(db.isContractStore(name), `${name} is in the publisher set`);
  }
  setMode('sqlite');
  try {
    const cacheFile = path.join(DATA, 'wom-cache-v3.json');
    const cache = { 'publisher case': { stats: { combat: 100 }, fetchedAt: 5 } };
    store.atomicWrite(cacheFile, cache);
    assert.ok(db.deepEqual(JSON.parse(fs.readFileSync(cacheFile, 'utf8')), cache), 'wom-cache-v3.json regenerated as a file');
  } finally {
    setMode(null);
    db._resetForTest();
  }
});

test('verify mode: writes dual-land, a tampered file diverges and heals', () => {
  setMode('verify');
  try {
    const value = { [GUILD]: { [USER]: { standing: 'guest', at: 2, via: 'verify-test' } } };
    store.atomicWrite(MEMBERSHIP_FILE, value);
    assert.ok(db.deepEqual(JSON.parse(fs.readFileSync(MEMBERSHIP_FILE, 'utf8')), value), 'file written');
    assert.ok(db.deepEqual(db.readStore('membership').value, value), 'database written');
    // Tamper with the file behind the backend's back: the next read
    // serves the file, logs a divergence, and re-syncs the copy.
    const tampered = { [GUILD]: { [USER]: { standing: 'member', at: 3, via: 'tamper' } } };
    fs.writeFileSync(MEMBERSHIP_FILE, JSON.stringify(tampered, null, 2));
    const before = db.divergenceStats().total;
    const served = store.getMembership(GUILD);
    assert.strictEqual(served[USER].standing, 'member', 'verify mode serves the JSON file');
    assert.ok(db.divergenceStats().total > before, 'the divergence was counted');
    assert.ok(db.deepEqual(db.readStore('membership').value, tampered), 'the copy re-synced from the served value');
    const log = fs.readFileSync(path.join(DATA, 'stage5-divergences.jsonl'), 'utf8');
    assert.ok(log.includes('"store":"membership"'), 'the divergence is in the readable log');
  } finally {
    setMode(null);
    db._resetForTest();
  }
});

test('json mode (default): the backend stays out of the way', () => {
  const tmp = tmpDir();
  setMode(null);
  db._setDataDirForTest(tmp);
  try {
    assert.strictEqual(db.backendMode(), 'json');
    const file = path.join(tmp, 'membership.json');
    fs.writeFileSync(file, JSON.stringify({ [GUILD]: {} }));
    assert.ok(store.loadJsonPlain(file, () => null));
    store.atomicWrite(file, { [GUILD]: { [USER]: { standing: 'member' } } });
    assert.ok(!fs.existsSync(path.join(tmp, 'bot.db')), 'no database file is created in json mode');
  } finally {
    db._resetForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------- the tools ----------

test('migrator and exporter: fixture stores round-trip with the count check', () => {
  const src = tmpDir();
  const out = tmpDir();
  try {
    const fixtures = {
      'membership.json': { [GUILD]: { [USER]: { standing: 'member', at: 1, via: 'tool-test' } } },
      'wom-group.json': [{ rsn: 'Zezima' }],
      'job-status.json': { champions: { lastOk: 1, lastFail: 0, lastError: null } },
    };
    for (const [f, v] of Object.entries(fixtures)) {
      fs.writeFileSync(path.join(src, f), JSON.stringify(v, null, 2));
    }
    const mig = execFileSync(process.execPath, [path.join(ROOT, 'tools', 'migrate-to-sqlite.js'), '--data-dir', src], { encoding: 'utf8' });
    assert.ok(mig.includes('TOTAL rows == TOTAL keys'), 'migrator totals line present');
    assert.ok(fs.existsSync(path.join(src, 'bot.db')), 'the database was created in the data dir');
    const exp = execFileSync(process.execPath, [path.join(ROOT, 'tools', 'export-from-sqlite.js'), '--data-dir', src, '--out', out], { encoding: 'utf8' });
    assert.ok(exp.includes('all verified'), 'exporter verified line present');
    for (const [f, v] of Object.entries(fixtures)) {
      assert.ok(db.deepEqual(JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')), v), `${f} exported identical`);
    }
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

(async () => {
  for (const t of queue) await t();
  // Leave the sandbox as the other suites expect it: json mode, no
  // database artifacts behind.
  setMode(null);
  db._resetForTest();
  for (const f of ['bot.db', 'bot.db-wal', 'bot.db-shm', 'stage5-divergences.jsonl']) {
    try { fs.unlinkSync(path.join(DATA, f)); } catch { /* not created */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
