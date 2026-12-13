// Tests for the clan-side /character maker (src/character.js, Dec 13, 2026):
// the card + private editor that talk to the OSRS Fitness Worker's shared
// character record. Covered: catalogue normalisation, the design draft
// codec, pet ownership from the RuneProfile cache (owned only, deduped
// across linked RSNs), card/editor payload shapes, session ownership, and
// the save flow (the saved Discord id comes from the interaction, and the
// payload carries outfit/design/pet in the Worker's shapes).
// Run with: node test/character-tests.js
// Stubs only: role-watch + runeprofile replaced in the require cache, and
// a recording global.fetch stands in for the Worker. No Discord, no disk.
const assert = require('node:assert');

process.env.BOT_API_SECRET = 'test-secret';

// --- stubs, installed before character.js loads ---
const LINKS = { '111111111111111111': ['Alice', 'AliceAlt'] };
const CLOG = {
  alice: { obtained: 2, total: 72, items: [
    { id: 13262, name: 'Abyssal orphan', quantity: 1 },
    { id: 22746, name: 'Ikkle Hydra', quantity: 0 },
    { id: 13178, name: 'Callisto cub', quantity: 2 },
  ] },
  alicealt: { obtained: 1, total: 72, items: [
    { id: 13262, name: 'Abyssal orphan', quantity: 1 },
    { id: 9955, name: 'Tangleroot', quantity: 1 },
  ] },
};
const roleWatchPath = require.resolve('../src/role-watch');
require.cache[roleWatchPath] = { exports: { linkedRsns: (id) => LINKS[id] || [] } };
const rpPath = require.resolve('../src/runeprofile');
require.cache[rpPath] = {
  exports: {
    getCachedClogPageItems: (rsn) => CLOG[String(rsn).toLowerCase()] || null,
    getClogPageWithItems: async (rsn) => CLOG[String(rsn).toLowerCase()] || null,
  },
};

const fetchCalls = [];
let fetchHandler = async () => ({ ok: true, json: async () => ({}) });
global.fetch = async (url, opts) => {
  fetchCalls.push({ url, opts });
  return fetchHandler(url, opts);
};

const character = require('../src/character');

const RAW_CAT = {
  slots: [
    { slot: 0, name: 'Head' }, { slot: 1, name: 'Cape' }, { slot: 2, name: 'Neck' }, { slot: 3, name: 'Weapon' },
    { slot: 4, name: 'Body' }, { slot: 7, name: 'Legs' }, { slot: 9, name: 'Hands' }, { slot: 10, name: 'Feet' },
  ],
  items: [
    { id: 1050, name: 'Santa hat', slot: 0, covers: [] },
    { id: 30750, name: 'Oathplate helm', slot: 0, covers: [8, 11] },
    { id: 6570, name: 'Fire cape', slot: 1, covers: [] },
    { id: 42, name: 'Not a look slot', slot: 5, covers: [] },
  ],
  design: {
    parts: [
      { id: 'hair', name: 'Hair', variants: [{ id: 0, name: 'Bald' }, { id: 1, name: 'Mohawk' }, { id: 2, name: 'Long' }] },
      { id: 'jaw', name: 'Beard', variants: [{ id: 0, name: 'Clean' }] },
    ],
    colourGroups: [
      { id: 'hair', name: 'Hair colour', colours: ['#101010', '#884422', '#dddddd'] },
    ],
  },
  pets: [
    { id: 13262, name: 'Abyssal orphan' },
    { id: 13178, name: 'Callisto cub' },
    { id: 9955, name: 'Tangleroot' },
  ],
};

async function main() {
  // catalogue normalisation
  const cat = character.normalizeCatalogue(RAW_CAT);
  assert.ok(cat, 'catalogue normalises');
  assert.strictEqual(cat.items.length, 3, 'items outside the look slots are dropped');
  assert.strictEqual(cat.bySlot.get(0).length, 2, 'head items grouped');
  assert.strictEqual(cat.design.parts.length, 1, 'single-variant design parts are dropped');
  assert.strictEqual(cat.design.colourGroups.length, 1, 'colour group kept');
  assert.strictEqual(character.normalizeCatalogue(null), null, 'null catalogue stays null');
  assert.strictEqual(character.normalizeCatalogue({ items: 'x' }), null, 'bad catalogue stays null');

  // design codec: defaults omitted, round trip
  const apiDesign = character.designToApi({ v: { 0: 2 }, c: { 0: 1 } }, cat);
  assert.deepStrictEqual(apiDesign, { parts: { hair: 2 }, colours: { hair: 1 } }, 'draft -> api design');
  assert.strictEqual(character.designToApi({ v: {}, c: {} }, cat), undefined, 'all-default design is undefined');
  assert.deepStrictEqual(character.designFromApi(apiDesign, cat), { v: { 0: 2 }, c: { 0: 1 } }, 'api design -> draft round trip');
  assert.deepStrictEqual(character.designFromApi(null, cat), { v: {}, c: {} }, 'no saved design -> empty draft');

  // pet ownership: owned only, deduped across RSNs, sorted
  const owned = character.ownedPets('111111111111111111');
  assert.deepStrictEqual(owned.map((p) => p.id), [13262, 13178, 9955], 'owned pets = quantity > 0 across linked RSNs, deduped');
  assert.deepStrictEqual(character.ownedPets('999999999999999999'), [], 'unlinked member owns nothing on record');

  // card payloads
  const mine = { id: '111111111111111111', username: 'alice', globalName: 'Alice' };
  const card = character.cardPayload(
    { exists: true, name: 'Alice RS', totalLevel: 2277, combat: 126, totalXp: 4600000000, portraitUrl: '/api/public/portrait/look/k.png' },
    mine,
  );
  assert.strictEqual(card.embeds[0].data.fields.length, 3, 'card shows the three headline stats');
  assert.ok(card.embeds[0].data.image.url.endsWith('/api/public/portrait/look/k.png'), 'card portrait is the look portrait');
  assert.strictEqual(card.components[0].components[0].data.custom_id, 'char:edit', 'card carries the Edit button');
  const blank = character.cardPayload({ exists: false }, mine);
  assert.ok(blank.embeds[0].data.image.url.endsWith('/api/public/portrait/default.png'), 'no record -> default portrait');
  assert.ok(/Default character/.test(blank.embeds[0].data.description), 'no record -> says so');

  // editor payload: gear section
  const s = character.newSession('111111111111111111', { outfitIds: [1050, 0, 0, 0, 0, 0, 0, 0], design: { v: {}, c: {} }, pet: null }, cat);
  const gear = character.editorPayload(s, cat);
  assert.strictEqual(gear.components.length, 4, 'gear editor: section + slot + piece + buttons rows');
  const pieceRow = gear.components[2].components[0];
  assert.ok(pieceRow.toJSON().options.some((o) => o.value === '1050'), 'piece select offers the worn slot items');
  // pet section: only owned pets that are catalogue pets
  s.section = 'pet';
  const petPayload = character.editorPayload(s, cat);
  const petSelect = petPayload.components[1].components[0];
  assert.deepStrictEqual(petSelect.toJSON().options.map((o) => o.value), ['0', '13262', '13178', '9955'], 'pet select = No pet + owned pets only');

  // session ownership
  assert.strictEqual(character.getSession(s.token, '222222222222222222'), null, 'a stranger cannot drive the session');
  assert.strictEqual(character.getSession(s.token, '111111111111111111'), s, 'the owner can');

  // save flow: id from the interaction, payload in Worker shapes
  fetchCalls.length = 0;
  fetchHandler = async (url, opts) => {
    if (url.endsWith('/api/public/catalogue')) return { ok: true, json: async () => RAW_CAT };
    if (url.endsWith('/api/bot/renders/enqueue')) return { ok: true, json: async () => ({ key: 'k', ready: true }) };
    if (url.endsWith('/api/bot/character/save')) return { ok: true, json: async () => ({ ok: true, key: 'k' }) };
    return { ok: true, json: async () => ({}) };
  };
  s.section = 'gear';
  s.pet = 13262;
  let updated = null;
  const saveInteraction = {
    customId: `char:save:${s.token}`,
    user: { id: '111111111111111111' },
    update: async (p) => { updated = p; },
    reply: async () => { throw new Error('save should update, not reply'); },
  };
  await character.handleCharacterButton(saveInteraction);
  const saveCall = fetchCalls.find((c) => c.url.endsWith('/api/bot/character/save'));
  assert.ok(saveCall, 'save called the Worker');
  const body = JSON.parse(saveCall.opts.body);
  assert.strictEqual(body.discordId, '111111111111111111', 'saved id comes from the interaction');
  assert.deepStrictEqual(body.outfit, [1050], 'save outfit carries worn ids only');
  assert.strictEqual(body.pet, 13262, 'save carries the pet');
  assert.strictEqual(saveCall.opts.headers['x-bot-secret'], 'test-secret', 'save carries the bot secret header');
  assert.ok(/Saved/.test(updated.content), 'save confirms in the editor');

  // cancel writes nothing
  fetchCalls.length = 0;
  const s2 = character.newSession('111111111111111111', { outfitIds: [0, 0, 0, 0, 0, 0, 0, 0], design: { v: {}, c: {} }, pet: null }, cat);
  let cancelUpdate = null;
  await character.handleCharacterButton({
    customId: `char:cancel:${s2.token}`,
    user: { id: '111111111111111111' },
    update: async (p) => { cancelUpdate = p; },
    reply: async () => {},
  });
  assert.ok(!fetchCalls.some((c) => c.url.endsWith('/save')), 'cancel never calls save');
  assert.ok(/No changes saved/.test(cancelUpdate.content), 'cancel says so');

  // piece select updates the draft and re-renders the editor
  const s3 = character.newSession('111111111111111111', { outfitIds: [0, 0, 0, 0, 0, 0, 0, 0], design: { v: {}, c: {} }, pet: null }, cat);
  let selectUpdate = null;
  await character.handleCharacterSelect({
    customId: `char:piece:${s3.token}`,
    user: { id: '111111111111111111' },
    values: ['1050'],
    update: async (p) => { selectUpdate = p; },
    reply: async () => {},
  });
  assert.strictEqual(s3.outfit[0], 1050, 'piece lands in the current slot (slot 0 here)');
  assert.strictEqual(s3.outfit[1], 0, 'other slots untouched');
  assert.ok(selectUpdate && selectUpdate.embeds.length === 1, 'select re-renders the editor');

  console.log('character-tests: all passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
