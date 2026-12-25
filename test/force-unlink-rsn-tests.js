// Regression tests for the Dec 15, 2026 deep-review bug B1: the
// force-unlink confirm step carried the picked RSN in the button
// customId with spaces swapped to underscores and back, which
// corrupted any real RSN containing an underscore (Dake_st_farm
// decoded to "Dake st farm": the link survived, the record claim
// was cleared, and staff were told there was no link). The name now
// rides percent-encoded and round-trips exactly, and storedRsn
// matches through the normName fold like every other name path.
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

const pc = require('../src/website/plugin-connect');
const rsnLinks = require('../src/rsn-links');

const ADMIN = { has: () => true };
const stubClient = { channels: { fetch: async () => null } };

async function pickRsn(targetId, rsn) {
  let replied = null;
  await pc.handleForceUnlinkRsnSelect({
    memberPermissions: ADMIN,
    customId: `forceunlink:rsn:${targetId}`,
    values: [rsn],
    reply: async (o) => { replied = o; },
  });
  assert.ok(replied && replied.components && replied.components.length, 'confirm prompt posted');
  return replied.components[0].components[0].data.custom_id;
}

test('confirm customId round-trips an underscore RSN exactly', async () => {
  const id = await pickRsn('111111111111111111', 'Dake_st_farm');
  const seg = id.split(':')[3];
  assert.strictEqual(decodeURIComponent(seg), 'Dake_st_farm');
});

test('confirm customId round-trips space and hyphen RSNs exactly', async () => {
  for (const rsn of ['Dake St Farm', 'xX-Pro_ One', 'InventedIron']) {
    const id = await pickRsn('111111111111111111', rsn);
    assert.strictEqual(decodeURIComponent(id.split(':')[3]), rsn, rsn);
  }
});

test('storedRsn folds underscores and spaces both ways', () => {
  assert.strictEqual(pc.storedRsn({ rsns: ['Dake_st_farm'] }, 'Dake st farm'), 'Dake_st_farm');
  assert.strictEqual(pc.storedRsn({ rsns: ['Dake St Farm'] }, 'dake_st_farm'), 'Dake St Farm');
  assert.strictEqual(pc.storedRsn({ rsns: ['Other'] }, 'Dake_st_farm'), null);
});

test('full confirm flow unlinks an underscore RSN (no half-unlink)', async () => {
  const targetId = '222222222222222222';
  rsnLinks.linkRsnQuiet(targetId, 'Dake_st_farm');
  assert.ok(rsnLinks.getRsnEntry(targetId).rsns.includes('Dake_st_farm'), 'seeded link present');
  const customId = await pickRsn(targetId, 'Dake_st_farm');
  let replied = null;
  await pc.handleForceUnlinkButton({
    memberPermissions: ADMIN,
    customId,
    user: { id: '333333333333333333' },
    client: stubClient,
    reply: async (o) => { replied = o; },
  });
  assert.ok(replied, 'confirm answered');
  assert.ok(!replied.content.includes('no link under that name'), `no false no-link claim: ${replied.content}`);
  assert.ok(!rsnLinks.getRsnEntry(targetId).rsns.includes('Dake_st_farm'), 'link actually removed');
});

test('forceUnlinkRsn with a folded spelling still finds and removes the link', async () => {
  const targetId = '444444444444444444';
  rsnLinks.linkRsnQuiet(targetId, 'Dake_st_farm');
  const res = await pc.forceUnlinkRsn(stubClient, '333333333333333333', targetId, 'Dake st farm');
  assert.strictEqual(res.hadLink, true);
  assert.ok(!rsnLinks.getRsnEntry(targetId).rsns.includes('Dake_st_farm'), 'link removed via folded spelling');
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
