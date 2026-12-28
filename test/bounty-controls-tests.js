// Tests for Bounty Controls (src/staff/bounty-controls.js,
// Dec 28, 2026): the panel copy and buttons, the panel post URL
// door, the post and repost pickers (Next Up first, the 25-per-
// page cap), the confirm card's value handling (tier days, the
// type-and-target pairing rule, the day and amount clamps, the
// params the engine is handed), the pool's added-target door
// (add, dedupe, remove, sheet-sync carry-over), the close leg
// (the expiry stamp through the engine's own trigger), and the
// What's Live rows.
// Run with: node test/bounty-controls-tests.js
// Stubs only: the store lives in memory. No Discord, no real
// data/ reads or writes.
const assert = require('node:assert');
const path = require('node:path');

// In-memory store in place of the data/ files, installed before
// any module under test loads.
const files = new Map();
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
const clone = (v) => JSON.parse(JSON.stringify(v));
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (file, fallback, validate) => {
    if (!files.has(file)) return fallback();
    const data = clone(files.get(file));
    if (validate && !validate(data)) return fallback();
    return data;
  },
  loadJsonPlain: (file, fallback) => (files.has(file) ? clone(files.get(file)) : fallback),
  atomicWrite: (file, data) => { files.set(file, clone(data)); },
};

// The bounty engine reads its state through the db door in
// sqlite mode (the bounty-engine tests' stub shape): the same
// in-memory map backs it, keyed by the store's file path.
const dbPath = require.resolve('../src/db');
require('../src/db');
require.cache[dbPath].exports = {
  backendMode: () => 'sqlite',
  readStore: (name) => {
    const file = path.join(__dirname, '..', 'data', `${name}.json`);
    return files.has(file) ? { found: true, value: clone(files.get(file)) } : { found: false, value: null };
  },
  storeUpdatedAt: () => 1,
  verifyRead: () => {},
};

const bc = require('../src/staff/bounty-controls');
const bountySync = require('../src/community/bounty-sync');
const bounty = require('../src/community/bounty');
const config = require('../src/config');

const GUILD = config.guildId;
const POOL_FILE = path.join(__dirname, '..', 'data', 'bounty-pool.json');
const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 11, 28, 17, 0, 0);

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function poolFixture() {
  return {
    generatedFrom: 'test',
    contracts: [
      { id: 'zulrah', name: 'Zulrah', content: 'Zulrah', tier: 'Hard', lane: 'PvM', winners: 1, thumbnail: '', pet: false, blurb: '', winLine: '' },
      { id: 'vorkath', name: 'Vorkath', content: 'Vorkath', tier: 'Medium', lane: 'PvM', winners: 2, thumbnail: '', pet: false, blurb: '', winLine: '' },
      { id: 'herb', name: 'Herb Runs', content: 'Ranarr Weed', tier: 'Easy', lane: 'Skilling', winners: 1, thumbnail: '', pet: false, blurb: '', winLine: '' },
    ],
  };
}

// ---- 1. the panel: copy, buttons, payload shape ----------------------
{
  const embed = bc.buildEmbed().toJSON();
  assert.strictEqual(embed.title, '⛧ Bounty Controls ⛧');
  assert.strictEqual(embed.description, [
    'Post a Contract - Pick a contract from the pool and post it to the Bounty Board.',
    '',
    'Repost a Contract - Pick a contract the clan has run before and post it again.',
    '',
    'Close or Expire One - Pick a live contract and close it now, ahead of its time.',
    '',
    'Reload the Pool - Pulls the latest contracts from the bounty sheet. Run it after you edit the sheet.',
    '',
    "What's Live - Lists the contracts on the board now, with their days left and claim state.",
  ].join('\n'), 'the card words are the ruled draft words');
  assert.deepStrictEqual(bc.TEXT.groups.map((g) => [g.label, g.lines.length]),
    [['Contracts', 3], ['The Pool', 2]],
    'the card groups carry the draft headings');
  const rows = bc.buildButtons().map((r) => r.toJSON());
  assert.deepStrictEqual(rows.map((r) => r.components.map((c) => [c.custom_id, c.label, c.style])), [
    [['bctl:post', 'Post a Contract', 2], ['bctl:repost', 'Repost a Contract', 2], ['bctl:close', 'Close or Expire One', 2]],
    [['bctl:reload', 'Reload the Pool', 2], ['bctl:live', "What's Live", 2]],
  ], 'five grey buttons in the card order; Close or Expire One is grey like the rest');
  const payload = bc.buildPayload(null, bc.buildButtons());
  assert.deepStrictEqual(payload.files, [], 'the fallback drops the picture');
  const c = payload.components[0].toJSON();
  assert.strictEqual(c.accent_color, 0xA31621, 'the house red frame');
  const text = c.components[0];
  assert.strictEqual(text.type, 10);
  assert.strictEqual(text.content, `## ${embed.title}\n\n${embed.description}`, 'the fallback words are the embed words');
  assert.strictEqual(c.components[1].type, 14, 'a divider under the words');
  ok('panel: the draft words, five grey buttons, the house frame, the fallback shape');
}

// ---- 2. panelPostUrl: the three rungs ---------------------------------
{
  assert.strictEqual(bc.panelPostUrl(GUILD),
    `https://discord.com/channels/${GUILD}/${config.staffControls.parentChannelId}`,
    'no record: the parent channel');
  files.set(path.join(__dirname, '..', 'data', 'bounty-controls-panel.json'), { threadId: '111', messageId: null });
  assert.strictEqual(bc.panelPostUrl(GUILD),
    `https://discord.com/channels/${GUILD}/111`,
    'a thread and no post: the thread');
  files.set(path.join(__dirname, '..', 'data', 'bounty-controls-panel.json'), { threadId: '111', messageId: '222' });
  assert.strictEqual(bc.panelPostUrl(GUILD),
    `https://discord.com/channels/${GUILD}/111/222`,
    'a thread and a post: the post');
  files.delete(path.join(__dirname, '..', 'data', 'bounty-controls-panel.json'));
  ok('panelPostUrl: channel, then thread, then post');
}

// ---- 3. the post picker: Next Up first, entry shape, paging -----------
{
  const contracts = poolFixture().contracts;
  const opts = bc.postPickerOptions('PvM', contracts);
  assert.strictEqual(opts[0].value, 'next', 'Next Up stands first');
  assert.strictEqual(opts[0].label, 'Next Up');
  assert.deepStrictEqual(opts.slice(1).map((o) => o.label),
    ['Zulrah: Zulrah (Hard)', 'Vorkath: Vorkath (Medium)'],
    'entries read Name: Target (Tier), pool order, lane only');
  assert.strictEqual(opts[2].description, 'PvM lane · 2 winners');
  const many = Array.from({ length: 30 }, (_, i) => ({
    id: `c${i}`, name: `C${i}`, content: `T${i}`, tier: 'Easy', lane: 'PvM', winners: 1,
  }));
  const page0 = bc.pickerPage(bc.postPickerOptions('PvM', many), 0);
  assert.strictEqual(page0.options.length, 25, 'a page holds 25');
  assert.strictEqual(page0.pages, 2, 'Next Up plus 30 contracts runs to two pages');
  const page1 = bc.pickerPage(bc.postPickerOptions('PvM', many), 1);
  assert.strictEqual(page1.options.length, 6);
  assert.strictEqual(bc.pickerPage(bc.postPickerOptions('PvM', many), 99).page, 1, 'the page clamps into range');
  ok('post picker: Next Up first, Name: Target (Tier), 25 to a page');
}

// ---- 4. the repost picker: newest first --------------------------------
{
  const opts = bc.repostPickerOptions({ Old: NOW - 10 * DAY, New: NOW - DAY, Mid: NOW - 5 * DAY });
  assert.deepStrictEqual(opts.map((o) => o.value), ['New', 'Mid', 'Old'], 'newest first');
  assert.ok(opts[0].label.startsWith('New: last ran '), 'each entry names when it last ran');
  assert.deepStrictEqual(bc.repostPickerOptions({}), [], 'an empty record gives an empty picker');
  assert.deepStrictEqual(bc.repostPickerOptions(null), []);
  ok('repost picker: the posted record, newest first');
}

// ---- 5. the confirm card: session values and the pairing rule ---------
{
  const entry = poolFixture().contracts[0];
  const s = bc.confirmSessionFor(entry, 'post');
  assert.strictEqual(s.days, 21, 'days start at the tier length (Hard 21)');
  assert.strictEqual(bc.confirmSessionFor(poolFixture().contracts[1], 'post').days, 14, 'Medium 14');
  assert.strictEqual(bc.confirmSessionFor(poolFixture().contracts[2], 'post').days, 7, 'Easy 7');
  assert.strictEqual(s.proofType, null);
  assert.strictEqual(s.proofTarget, null);
  assert.strictEqual(s.proofAmount, null);
  const typed = bc.withProofType(s, entry, 'kc');
  assert.strictEqual(typed.proofType, 'kc');
  assert.strictEqual(typed.proofAmount, 1, 'picking a type starts the amount at 1');
  assert.strictEqual(typed.proofTarget, 'Zulrah',
    'picking a type starts the target at the contract name, the pickers first offer: type and target stand together');
  assert.strictEqual(bc.withProofType(typed, entry, 'none').proofType, null, 'None clears the proof');
  assert.strictEqual(bc.withProofType(typed, entry, 'none').proofAmount, null);
  assert.strictEqual(bc.withProofType(typed, entry, 'none').proofTarget, null);
  assert.strictEqual(bc.clampDays(0), 1);
  assert.strictEqual(bc.clampDays(91), 90);
  assert.strictEqual(bc.clampDays(45), 45);
  assert.strictEqual(bc.clampAmount(0), 1);
  assert.strictEqual(bc.clampAmount(7), 7);
  ok('confirm values: tier days, the pairing rule, the clamps');
}

// ---- 6. the confirm card render and the post params --------------------
{
  files.set(POOL_FILE, poolFixture());
  const entry = poolFixture().contracts[0];
  const s = bc.confirmSessionFor(entry, 'post');
  const bare = bc.buildConfirmPayload(s, entry);
  const bareText = JSON.stringify(bare);
  assert.ok(bareText.includes('Zulrah'), 'the card names the contract');
  assert.ok(bareText.includes('Reaper of Chaos'), 'the PvM reward title stands');
  assert.ok(!bareText.includes('bctl:proof:'), 'no proof steppers or target picker before a type is picked');
  assert.ok(bareText.includes('bctl:proof'), 'the proof type picker stands');
  const withProof = bc.withProofType(s, entry, 'kc');
  const full = bc.buildConfirmPayload(withProof, entry);
  const fullText = JSON.stringify(full);
  assert.ok(fullText.includes('bctl:amountup'), 'the amount steppers stand once a type is picked');
  assert.ok(fullText.includes('bctl:prooftarget'), 'the target picker stands once a type is picked');
  assert.ok(fullText.includes('Add a Target'), 'the target picker carries the add path');
  assert.deepStrictEqual(bc.postParams(withProof),
    { query: 'Zulrah', daysOverride: 21, proofType: 'kc', proofTarget: 'Zulrah', proofAmount: 1 },
    'Post It hands the engine the session values');
  assert.deepStrictEqual(bc.postParams(s),
    { query: 'Zulrah', daysOverride: 21, proofType: null, proofTarget: null, proofAmount: null },
    'no proof picked: the engine gets its standing no-proof state');
  const half = { ...s, proofType: 'drop', proofTarget: null, proofAmount: 5 };
  assert.deepStrictEqual(bc.postParams(half),
    { query: 'Zulrah', daysOverride: 21, proofType: null, proofTarget: null, proofAmount: null },
    'a type with no target posts as no proof: type and target together or neither');
  files.delete(POOL_FILE);
  ok('confirm card: renders by state; Post It params keep the pairing rule');
}

// ---- 7. the pool door: added targets -----------------------------------
{
  files.set(POOL_FILE, poolFixture());
  assert.deepStrictEqual(bountySync.poolProofTargets(poolFixture().contracts[0]),
    ['Zulrah'], 'name and content dedupe to one');
  const added = bountySync.addPoolProofTarget('Zulrah', 'Tanzanite Fang');
  assert.deepStrictEqual(added, { ok: true, added: true, target: 'Tanzanite Fang' });
  const pool = bountySync.readCurrentPool();
  const entry = pool.contracts.find((c) => c.name === 'Zulrah');
  assert.deepStrictEqual(entry.addedTargets, ['Tanzanite Fang'], 'the target lands on the contract entry in the pool');
  assert.deepStrictEqual(bountySync.poolProofTargets(entry),
    ['Zulrah', 'Tanzanite Fang'], 'the added target is pickable from then on');
  const again = bountySync.addPoolProofTarget('Zulrah', 'tanzanite fang');
  assert.deepStrictEqual(again, { ok: true, added: false, target: 'Tanzanite Fang' },
    'a re-add under any casing answers with the pool spelling and writes nothing new');
  assert.strictEqual(bountySync.addPoolProofTarget('Nope', 'X').ok, false, 'a contract outside the pool refuses');
  const removed = bountySync.removePoolProofTarget('Zulrah', 'Tanzanite Fang');
  assert.deepStrictEqual(removed, { ok: true, removed: true });
  assert.deepStrictEqual(bountySync.readCurrentPool().contracts.find((c) => c.name === 'Zulrah').addedTargets, [],
    'the remove door leaves the pool as it found it');
  assert.deepStrictEqual(bountySync.removePoolProofTarget('Zulrah', 'Zulrah'), { ok: true, removed: false },
    'the remove door never touches a target the sheet itself carries');
  files.delete(POOL_FILE);
  ok('pool door: add lands in the pool, dedupes, removes clean');
}

// ---- 8. the add-a-target form: one field, nothing else -----------------
{
  const modal = bc.buildAddTargetModal().toJSON();
  assert.strictEqual(modal.custom_id, 'bctl:addtarget');
  assert.strictEqual(modal.components.length, 1, 'exactly one field stands in the add step');
  assert.strictEqual(modal.components[0].component.custom_id, 'target');
  assert.strictEqual(modal.components[0].component.required, true);
  ok('add form: one short field, the target name, nowhere else in the surface');
}

// ---- 9. What's Live rows and claim counts -------------------------------
{
  const state = {
    bounties: {
      b1: { target: 'Zulrah', lane: 'PvM', active: true, days: 21, createdAt: NOW - 5 * DAY, winnerIds: ['u1'] },
      b2: { target: 'Herb Runs', lane: 'Skilling', active: true, days: 7, createdAt: NOW - 6 * DAY },
      b3: { target: 'Old One', lane: 'PvM', active: false, days: 7, createdAt: NOW - 30 * DAY },
    },
    claims: {
      c1: { bountyId: 'b1', status: 'pending' },
      c2: { bountyId: 'b1', status: 'granted' },
      c3: { bountyId: 'b1', status: 'rejected' },
      c4: { bountyId: 'b2', status: 'expired' },
    },
  };
  const rows = bc.liveRows(state, NOW);
  assert.strictEqual(rows.length, 2, 'only live contracts stand');
  assert.deepStrictEqual(bc.claimCountsFor(state, 'b1'), { open: 1, proved: 1, closed: 1 });
  assert.strictEqual(rows.find((r) => r.id === 'b1').daysLeft, 16, 'days left runs off the engine expiry');
  assert.strictEqual(bc.TEXT.liveLine(rows.find((r) => r.id === 'b1')),
    '**Zulrah** (PvM) - 16 days left, 1 winner so far. Claims: 1 open, 1 proved, 1 closed.');
  ok("what's live: live rows only, days left, claim state counted");
}

// ---- 10. the close leg: the stamp through the sweep's own door ---------
async function closeLeg() {
  // The engine's state rides the same in-memory store, through
  // the db door stub above.
  const bountyStateFile = path.join(__dirname, '..', 'data', 'bounties.json');
  files.set(bountyStateFile, {
    bounties: { b1: { id: 'b1', target: 'Zulrah', lane: 'PvM', active: true, days: 21, createdAt: NOW - DAY, threadId: null, postId: null } },
    claims: {},
    poolPosted: {},
  });
  const stamped = await bounty.expireBountyNow(null, 'b1');
  assert.strictEqual(stamped, true, 'a live record is stamped');
  const after = files.get(bountyStateFile);
  // The sweep ran with no client and no Discord posts to close:
  // the record's expiry is at or before now, which is the stamp
  // the sweep's own leg reads.
  assert.ok(after.bounties.b1.expiresAt <= Date.now(), 'the expiry stands stamped to now');
  const again = await bounty.expireBountyNow(null, 'missing');
  assert.strictEqual(again, false, 'an unknown id stamps nothing');
  files.delete(bountyStateFile);
  ok('close leg: expireBountyNow stamps the record; the sweep does the close');
}

// ---- 11. the lane pick: the confirm card clears legacy fields --------
// Dec 28, 2026, the owner's own tap: Post a Contract, Skilling
// lane, pick a contract, "Something went wrong. Try again." The
// pickers are classic messages carrying content; the confirm
// card is a Components V2 payload. Discord rejects a V2-flagged
// edit whose message still holds legacy content (50035
// MESSAGE_CANNOT_USE_LEGACY_FIELDS_WITH_COMPONENTS_V2) unless
// the edit clears content and embeds itself, and an omitted
// content field leaves the picker's text standing. These flows
// drive the real handlers for BOTH lanes, the repost pick, and
// the close pick, and pin the clear on every V2 payload the
// flow lands by update: the guard for that failure.
async function lanePickFlows() {
  const { Collection, PermissionsBitField, PermissionFlagsBits, MessageFlags } = require('discord.js');
  const bountyStateFile = path.join(__dirname, '..', 'data', 'bounties.json');
  // Fresh module instances for the handler flows: the engine's
  // pool read caches against the store stamp, which the stub
  // holds constant, so an instance loaded by an earlier group
  // would keep the empty pool it first read. The fresh instances
  // read the fixture below.
  delete require.cache[require.resolve('../src/staff/bounty-controls')];
  delete require.cache[require.resolve('../src/community/bounty')];
  const bc = require('../src/staff/bounty-controls');
  files.set(POOL_FILE, poolFixture());
  files.set(bountyStateFile, {
    bounties: {
      b1: { id: 'b1', target: 'Zulrah', lane: 'PvM', active: true, days: 21, createdAt: NOW - DAY, winnerIds: [] },
    },
    claims: {},
    poolPosted: { Zulrah: NOW - DAY },
  });

  function fakeIx(customId, values) {
    const calls = [];
    return {
      customId,
      values: values || [],
      user: { id: 'staff-1' },
      member: {
        roles: { cache: new Collection() },
        permissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
      },
      calls,
      reply: async (p) => { calls.push(['reply', p]); },
      update: async (p) => { calls.push(['update', p]); },
      editReply: async (p) => { calls.push(['editReply', p]); },
      deferReply: async () => {},
      showModal: async () => {},
    };
  }
  const lastUpdate = (ix) => {
    const ups = ix.calls.filter((c) => c[0] === 'update');
    assert.ok(ups.length, `expected an update from ${ix.customId}`);
    return ups[ups.length - 1][1];
  };
  function assertV2Clear(payload, where) {
    assert.ok(payload.flags & MessageFlags.IsComponentsV2, `${where}: the payload carries the V2 flag`);
    assert.strictEqual(payload.content, '', `${where}: content is cleared, not omitted`);
    assert.deepStrictEqual(payload.embeds, [], `${where}: embeds are cleared`);
  }

  // Post a Contract, both lanes, a named pick and Next Up.
  for (const [lane, pick] of [['PvM', 'Zulrah'], ['PvM', 'next'], ['Skilling', 'Herb Runs'], ['Skilling', 'next']]) {
    bc.sessions.clear();
    await bc.handleBountyControlsButton(fakeIx('bctl:post'));
    await bc.handleBountyControlsSelect(fakeIx('bctl:postlane', [lane]));
    const pickIx = fakeIx('bctl:postpick', [pick]);
    await bc.handleBountyControlsSelect(pickIx);
    assertV2Clear(lastUpdate(pickIx), `post ${lane} pick ${pick}: the confirm card`);
    // Cancel out of the confirm card: the note the flow leaves
    // behind carries the same clear.
    const cancelIx = fakeIx('bctl:cancel');
    await bc.handleBountyControlsButton(cancelIx);
    assertV2Clear(lastUpdate(cancelIx), `post ${lane} pick ${pick}: the cancel note`);
  }
  ok('lane pick: both lanes reach the confirm card, its payload clears legacy fields');

  // Repost a Contract to its confirm card and out.
  bc.sessions.clear();
  await bc.handleBountyControlsButton(fakeIx('bctl:repost'));
  const repostIx = fakeIx('bctl:repostpick', ['Zulrah']);
  await bc.handleBountyControlsSelect(repostIx);
  assertV2Clear(lastUpdate(repostIx), 'repost pick: the confirm card');
  const repostCancelIx = fakeIx('bctl:cancel');
  await bc.handleBountyControlsButton(repostCancelIx);
  assertV2Clear(lastUpdate(repostCancelIx), 'repost pick: the cancel note');
  ok('repost pick: the confirm card clears legacy fields');

  // Close or Expire One to its confirm card and out (Keep It:
  // nothing closes).
  bc.sessions.clear();
  await bc.handleBountyControlsButton(fakeIx('bctl:close'));
  const closeIx = fakeIx('bctl:closepick', ['b1']);
  await bc.handleBountyControlsSelect(closeIx);
  assertV2Clear(lastUpdate(closeIx), 'close pick: the close confirm card');
  const keepIx = fakeIx('bctl:closecancel');
  await bc.handleBountyControlsButton(keepIx);
  assertV2Clear(lastUpdate(keepIx), 'close pick: the kept note');
  const stateAfter = files.get(bountyStateFile);
  assert.strictEqual(stateAfter.bounties.b1.active, true, 'the close flow confirmed nothing: the record stands live');
  assert.strictEqual(stateAfter.bounties.b1.expiresAt, undefined, 'no expiry was stamped');
  ok('close pick: the close confirm card clears legacy fields, nothing closed');

  files.delete(POOL_FILE);
  files.delete(bountyStateFile);
}

closeLeg().then(lanePickFlows).then(() => {
  console.log(`\nbounty-controls-tests: ${passed} groups passed`);
}).catch((err) => {
  console.error('bounty-controls-tests FAILED:', err);
  process.exit(1);
});
