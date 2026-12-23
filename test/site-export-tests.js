// Stage 7 tests: the website contract exporter
// (src/website/site-export.js). A snapshot must carry every
// contract file with a matching hash, name the sources it could
// not read instead of inventing them, and version upward on
// every publish. Runs entirely in a temp data dir through the
// db test seam. Run with: node test/site-export-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const db = require('../src/db');
const exporter = require('../src/website/site-export');

function seed(dir) {
  fs.mkdirSync(path.join(dir, 'plugin-sync'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'friends.json'), JSON.stringify([{ rsn: 'A' }]));
  fs.writeFileSync(path.join(dir, 'champions.json'), JSON.stringify([{ name: 'B' }]));
  fs.writeFileSync(path.join(dir, 'membership.json'), JSON.stringify({ g: { u: { standing: 'member' } } }));
  fs.writeFileSync(path.join(dir, 'rsn-links.json'), JSON.stringify({ u: { rsns: ['A'] } }));
  fs.writeFileSync(path.join(dir, 'plugin-sync', 'codes.json'), JSON.stringify({ h: { discordId: '1' } }));
  fs.writeFileSync(path.join(dir, 'plugin-sync', 'roles-snapshot.json'), JSON.stringify({ roles: [] }));
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'site-export-'));
  try {
    delete process.env.STORE_BACKEND; // json mode: files are the stores
    db._setDataDirForTest(tmp);
    seed(tmp);

    const m1 = exporter.exportSiteSnapshot();
    assert.ok(m1, 'export returns a manifest');
    assert.strictEqual(m1.version, 1, 'first snapshot is version 1');
    const dir = exporter.exportDir();
    assert.strictEqual(dir, path.join(tmp, 'site-export'));
    for (const name of ['friends.json', 'champions.json', 'membership.json', 'rsn-links.json', 'codes.json', 'roles-snapshot.json', 'manifest.json']) {
      assert.ok(fs.existsSync(path.join(dir, name)), `${name} published`);
    }
    // Hashes in the manifest match the published bytes.
    for (const [name, info] of Object.entries(m1.files)) {
      const buf = fs.readFileSync(path.join(dir, name));
      assert.strictEqual(info.bytes, buf.length, `${name} byte count`);
      assert.strictEqual(info.sha256, crypto.createHash('sha256').update(buf).digest('hex'), `${name} hash`);
    }
    // Unseeded contract stores are named as missing, never faked.
    assert.ok(m1.missing.includes('seniority.json'), 'missing store named');
    assert.ok(!('seniority.json' in m1.files), 'missing store not published');
    // The plugin pair arrives flattened, content intact.
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'codes.json'), 'utf8')), { h: { discordId: '1' } });

    // A second publish versions upward.
    const m2 = exporter.exportSiteSnapshot();
    assert.strictEqual(m2.version, 2, 'second snapshot is version 2');

    // The store-door hook knows its set.
    assert.strictEqual(exporter.isExportStore('friends'), true);
    assert.strictEqual(exporter.isExportStore('comp-history'), true);
    assert.strictEqual(exporter.isExportStore('membership'), true);
    assert.strictEqual(exporter.isExportStore('rsn-links'), true);
    assert.strictEqual(exporter.isExportStore(null), false);

    // The debounced schedule fires once and lands a snapshot.
    fs.rmSync(path.join(dir, 'manifest.json'));
    exporter.scheduleSiteExport(10);
    exporter.scheduleSiteExport(10);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(fs.existsSync(path.join(dir, 'manifest.json')), 'scheduled export landed');

    console.log('site-export-tests: all ok');
  } finally {
    db._resetForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
