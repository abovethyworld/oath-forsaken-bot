// Tests for the shared RSN shape (Dec 15, 2026, deep review B2):
// five local copies of /^[A-Za-z0-9 ]{1,12}$/ refused real names
// containing underscores or hyphens (Dake_st_farm) at the
// application, staff-link, link-request, showoff and team link
// paths. All five now use the one pattern in src/membership.js,
// which accepts the game's full name alphabet.
// Run with: node test/rsn-shape-tests.js
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const { RSN_SHAPE } = require('../src/membership');

test('the shared pattern accepts the real name alphabet', () => {
  for (const ok of ['Dake_st_farm', 'xX-Pro One', 'InventedIron', 'A', 'Abc def-1_2']) {
    assert.ok(RSN_SHAPE.test(ok), `accepts ${ok}`);
  }
  for (const bad of ['', 'ThirteenChars', 'Bad!Name', 'Semi;colon', 'Tab\tName']) {
    assert.ok(!RSN_SHAPE.test(bad), `rejects ${JSON.stringify(bad)}`);
  }
});

test('staff-link shape gate lets an underscore name through to the lookup', async () => {
  const { checkStaffLink } = require('../src/staff/staff-link');
  const res = await checkStaffLink({
    targetId: '999999999999999999',
    rawRsn: 'Dake_st_farm',
    links: {},
    statsFn: async () => ({ notFound: true }),
    verifiedOwnerFn: () => null,
  });
  assert.notStrictEqual(res.code, 'shape', `not refused on shape: ${JSON.stringify(res)}`);
  assert.strictEqual(res.code, 'missing', 'reached the WOM lookup and failed there instead');
});

test('no module keeps a private narrow copy', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  // Recurse into the feature folders (Dec 23, 2026): a top-level-only
  // scan silently skipped every module under src/<branch>/.
  const walk = (dir) => {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...walk(p));
      else if (e.isFile() && e.name.endsWith('.js')) out.push(p);
    }
    return out;
  };
  const srcRoot = path.join(__dirname, '..', 'src');
  for (const full of walk(srcRoot)) {
    const src = fs.readFileSync(full, 'utf8');
    assert.ok(!src.includes('[A-Za-z0-9 ]{1,12}'), `${path.relative(srcRoot, full)} still carries the narrow pattern`);
  }
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
