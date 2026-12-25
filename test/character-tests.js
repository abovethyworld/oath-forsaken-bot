// Tests for the clan-side /character maker (src/character/character/character.js, Dec 13, 2026):
// the card + private editor that talk to the OSRS Fitness Worker's shared
// character record. Covered: catalogue normalisation (the Worker's real
// shapes), the design codec ({sex, kits, colours} — default design sends
// null), pet ownership from the RuneProfile cache (owned only, deduped
// across linked RSNs), card/editor payload shapes, session ownership, and
// the save flow (the saved Discord id comes from the interaction).
// Stats rule (Dec 13, 2026): the card's stats block is the member's real
// OSRS account — active linked RSN through the WOM client — never the
// fitness record's snapshot; no RSN or no WOM data means no stats block.
// Run with: node test/character-tests.js
'use strict';
const assert = require('assert');
const path = require('path');

process.env.BOT_API_SECRET = 'test-secret-value';

// --- stubs installed before character.js loads ---
const clogPages = new Map(); // `${rsn}` -> page {items:[{id,name,quantity}]}
const roleWatchPath = require.resolve(path.join(__dirname, '..', 'src', 'staff', 'role-watch'));
require.cache[roleWatchPath] = {
  exports: {
    linkedRsns: (userId) => {
      if (userId === '111111111111111111') return ['MainName', 'AltName'];
      if (userId === '222222222222222222') return ['FirstName', 'SecondName'];
      return [];
    },
  },
};
const rpPath = require.resolve(path.join(__dirname, '..', 'src', 'cards', 'runeprofile'));
require.cache[rpPath] = {
  exports: {
    getCachedClogPageItems: (rsn) => clogPages.get(rsn) || null,
    getClogPageWithItems: async (rsn) => clogPages.get(rsn) || null,
  },
};
const rsnLinksPath = require.resolve(path.join(__dirname, '..', 'src', 'rsn-links'));
require.cache[rsnLinksPath] = {
  exports: {
    ...require('../src/rsn-links'),
    getRsnEntry: (userId) => {
      if (userId === '222222222222222222') return { rsns: ['FirstName', 'SecondName'], active: 'SecondName', verified: [] };
      if (userId === '111111111111111111') return { rsns: ['MainName', 'AltName'], active: null, verified: [] };
      return { rsns: [], active: null, verified: [] };
    },
  },
};
const womStatsByRsn = new Map(); // rsn -> getStats result (stats object | {notFound:true} | null)
const womPath = require.resolve(path.join(__dirname, '..', 'src', 'cards', 'wom'));
require.cache[womPath] = {
  exports: {
    getStats: async (rsn) => (womStatsByRsn.has(rsn) ? womStatsByRsn.get(rsn) : null),
  },
};

const fetchCalls = [];
let fetchHandler = async () => ({ ok: true, json: async () => ({}) });
global.fetch = async (url, opts) => {
  fetchCalls.push({ url, opts });
  return fetchHandler(url, opts);
};

const character = require(path.join(__dirname, '..', 'src', 'character', 'character'));

// The catalogue in the Worker's real v2 shape.
const RAW_CAT = {
  slots: [
    { slot: 0, name: 'Head' }, { slot: 1, name: 'Cape' }, { slot: 2, name: 'Neck' },
    { slot: 3, name: 'Weapon' }, { slot: 4, name: 'Body' }, { slot: 7, name: 'Legs' },
    { slot: 9, name: 'Hands' }, { slot: 10, name: 'Feet' },
  ],
  items: [
    { id: 1050, name: 'Santa hat', slot: 0, covers: [] },
    { id: 6570, name: 'Fire cape', slot: 1, covers: [] },
    { id: 4151, name: 'Abyssal whip', slot: 3, covers: [] },
  ],
  design: {
    parts: [
      { part: 'hair', slot: 8, label: 'Hair', variants: { m: [{ id: 0, name: 'Hair 1' }, { id: 1, name: 'Hair 2' }], f: [{ id: 45, name: 'Hair 1' }, { id: 46, name: 'Hair 2' }] } },
      { part: 'jaw', slot: 11, label: 'Beard', variants: { m: [{ id: 10, name: 'Beard 1' }], f: [{ id: 292, name: 'Beard 1' }] } },
    ],
    colourGroups: [{ id: 'hair', classes: [1, 2], appliesTo: ['hair', 'jaw'], size: 2 }],
    palettes: { hair: [{ index: 0, rgb: [78, 59, 22] }, { index: 1, rgb: [227, 223, 223] }] },
  },
  pets: [
    { id: 13262, name: 'Abyssal orphan' },
    { id: 13178, name: 'Callisto cub' },
    { id: 9955, name: 'Chaos elemental' },
  ],
};

async function main() {
  // --- catalogue normalisation ---
  const cat = character.normalizeCatalogue(RAW_CAT);
  assert.ok(cat, 'catalogue normalises');
  assert.strictEqual(cat.slots.length, 8);
  assert.deepStrictEqual(cat.slots[0].items.map((i) => i.id), [1050], 'items grouped by slot');
  assert.strictEqual(cat.design.parts.length, 2);
  assert.deepStrictEqual(cat.design.parts[0].variants.f.map((v) => v.id), [45, 46], 'female variants kept apart');
  assert.strictEqual(cat.design.colourGroups[0].colours.length, 2, 'palette becomes the colour list');
  assert.strictEqual(character.normalizeCatalogue(null), null);
  assert.strictEqual(character.normalizeCatalogue({ items: 'x' }), null);

  // --- design codec: the Worker's {sex, kits, colours} shape ---
  const def = character.defaultDesign(cat, 'm');
  assert.deepStrictEqual(def, { sex: 'm', kits: { hair: 0, jaw: 10 }, colours: { hair: 0 } }, 'default = first kits, colour 0');
  assert.strictEqual(character.designToApi(def, cat), null, 'default design sends null (legacy key)');
  assert.deepStrictEqual(character.designFromApi(null, cat), def, 'no saved design = default');
  const female = character.designFromApi({ sex: 'f', kits: { hair: 46, jaw: 10 }, colours: { hair: 1 } }, cat);
  assert.strictEqual(female.sex, 'f');
  assert.strictEqual(female.kits.hair, 46, 'valid female kit kept');
  assert.strictEqual(female.kits.jaw, 292, 'a male kit id on a female design falls back to the female default');
  assert.strictEqual(female.colours.hair, 1);
  assert.deepStrictEqual(character.designToApi(female, cat), female, 'non-default design sends in full');
  const recoloured = character.designFromApi({ sex: 'm', kits: { hair: 0, jaw: 10 }, colours: { hair: 1 } }, cat);
  assert.deepStrictEqual(character.designToApi(recoloured, cat), recoloured, 'a recolour alone is a real design');
  const switched = character.switchSex({ sex: 'm', kits: { hair: 1, jaw: 10 }, colours: { hair: 0 } }, 'f', cat);
  assert.strictEqual(switched.kits.hair, 46, 'sex switch keeps the style by name (Hair 2 -> id 46)');

  // --- pet ownership: quantity > 0 only, deduped across RSNs ---
  clogPages.set('MainName', { items: [
    { id: 13262, name: 'Abyssal orphan', quantity: 1 },
    { id: 13178, name: 'Callisto cub', quantity: 0 },
    { id: 9955, name: 'Chaos elemental', quantity: 2 },
  ] });
  clogPages.set('AltName', { items: [
    { id: 13262, name: 'Abyssal orphan', quantity: 1 },
    { id: 13178, name: 'Callisto cub', quantity: 1 },
  ] });
  const owned = character.ownedPets('111111111111111111');
  assert.deepStrictEqual(owned.map((p) => p.id), [13262, 13178, 9955], 'owned = quantity>0 on any linked RSN, deduped');
  assert.deepStrictEqual(character.ownedPets('999999999999999999'), [], 'unlinked member owns nothing on record');

  // --- daily pet sync (Dec 16, 2026, audit finding 2): the sync reads the
  // links file and pushes one entry per linked member; a failed push
  // rejects so the daily job records a failure instead of a false OK.
  // (It silently returned 0 for three days: the read went through a
  // require('./io') helper that never existed in this repo.) ---
  {
    const fs = require('fs');
    const linksOnDisk = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'rsn-links.json'), 'utf8'));
    fetchCalls.length = 0;
    const pushed = await character.syncAllPets();
    assert.strictEqual(pushed, Object.keys(linksOnDisk).length, 'one entry per linked member');
    const syncCalls = fetchCalls.filter((c) => c.url.endsWith('/api/bot/pets/sync'));
    assert.ok(syncCalls.length >= 1, 'the Worker pets/sync endpoint was called');
    const sent = JSON.parse(syncCalls[0].opts.body);
    assert.strictEqual(sent.entries.length, pushed, 'the batch carries every entry');
    fetchHandler = async () => ({ ok: false, json: async () => ({}) });
    await assert.rejects(() => character.syncAllPets(), /pet sync/, 'a failed Worker push rejects');
    fetchHandler = async () => ({ ok: true, json: async () => ({}) });
  }

  // --- stats: active RSN pick + WOM totals (never the fitness record) ---
  assert.strictEqual(character.activeRsnFor('111111111111111111'), 'MainName', 'no active set: first linked RSN');
  assert.strictEqual(character.activeRsnFor('222222222222222222'), 'SecondName', 'the entry active RSN wins over list order');
  assert.strictEqual(character.activeRsnFor('999999999999999999'), null, 'unlinked member has no active RSN');
  const womFull = {
    combat: 100,
    skills: {
      overall: { level: 1500, xp: 12345678 },
      attack: { level: 80, xp: 2000000 },
      strength: { level: 85, xp: 3000000 },
    },
  };
  assert.deepStrictEqual(character.totalsFromWom(womFull), { totalLevel: 1500, combat: 100, totalXp: 12345678 }, 'totals ride the snapshot overall entry');
  const womNoOverall = { combat: 90, skills: { attack: { level: 80, xp: 2000000 }, strength: { level: 85, xp: 3000000 } } };
  assert.deepStrictEqual(character.totalsFromWom(womNoOverall), { totalLevel: 165, combat: 90, totalXp: 5000000 }, 'no overall entry: per-skill sums, overall itself never double-counted');
  assert.strictEqual(character.totalsFromWom({ notFound: true }), null, 'WOM has never seen the name: no totals');
  assert.strictEqual(character.totalsFromWom(null), null, 'failed lookup: no totals');
  assert.strictEqual(character.totalsFromWom({ combat: 3, skills: {} }), null, 'a snapshot with no skill numbers: no totals');
  womStatsByRsn.set('MainName', womFull);
  womStatsByRsn.set('SecondName', { notFound: true });
  assert.deepStrictEqual(await character.womStatsFor('111111111111111111'),
    { rsn: 'MainName', totalLevel: 1500, combat: 100, totalXp: 12345678 }, 'card stats = active RSN WOM totals');
  assert.strictEqual(await character.womStatsFor('222222222222222222'), null, 'active RSN unknown to WOM: no stats');
  assert.strictEqual(await character.womStatsFor('999999999999999999'), null, 'unlinked member: no stats');

  // --- card payload ---
  const record = {
    exists: true, name: 'Tester',
    outfit: [1050, 0, 0, 0, 0, 0, 0, 0], design: null, pet: null, look: '1050-0-0-0-0-0-0-0',
    portraitUrl: 'https://osrsfitness.oathforsaken.cc/api/public/portrait/look/1050-0-0-0-0-0-0-0.png',
  };
  const withLook = character.cardPayload(record, { stats: { rsn: 'MainName', totalLevel: 1500, combat: 100, totalXp: 12345678 } });
  // Card style (Surface 15): the card stands in the new style; its
  // words and portrait ride the container.
  const cardJson = withLook.components[0].toJSON();
  const cardText = cardJson.components.filter((x) => x.type === 10).map((x) => x.content).join('\n');
  const cardGallery = cardJson.components.find((x) => x.type === 12);
  assert.strictEqual(cardGallery.items[0].media.url, 'https://osrsfitness.oathforsaken.cc/api/public/portrait/look/1050-0-0-0-0-0-0-0.png', 'card uses the Worker portraitUrl');
  assert.ok(cardText.includes('**Total level:** 1500') && cardText.includes('**Combat:** 100') && cardText.includes('**Total XP:** 12,345,678'), 'stats lines carry the WOM numbers, XP comma-formatted');
  const cardRows = cardJson.components.filter((x) => x.type === 1);
  assert.strictEqual(cardRows[0].components[0].custom_id, 'char:edit', 'own card carries the Edit button');
  // The regression the owner hit: the record itself carries the fitness
  // starter floor (33 / 3 / 1,154). Without a WOM read the card must
  // show NO stats block — those numbers can never reach the card.
  const floor = character.cardPayload({ ...record, totalLevel: 33, combat: 3, totalXp: 1154 });
  const floorText = floor.components[0].toJSON().components.filter((x) => x.type === 10).map((x) => x.content).join('\n');
  assert.ok(!floorText.includes('Total level'), 'fitness snapshot numbers never render as the stats block');
  const floorWithStats = character.cardPayload(
    { ...record, totalLevel: 33, combat: 3, totalXp: 1154 },
    { stats: { rsn: 'MainName', totalLevel: 1500, combat: 100, totalXp: 12345678 } },
  );
  const fwsText = floorWithStats.components[0].toJSON().components.filter((x) => x.type === 10).map((x) => x.content).join('\n');
  assert.ok(fwsText.includes('**Total level:** 1500') && fwsText.includes('**Total XP:** 12,345,678') && !fwsText.includes('**Total level:** 33'), 'when both exist, only the WOM numbers render');
  const stranger = character.cardPayload({ exists: false }, { self: false });
  const strangerJson = stranger.components[0].toJSON();
  assert.ok(!JSON.stringify(strangerJson).includes('char:edit'), 'no Edit button on someone else\'s card');
  assert.ok(strangerJson.components.find((x) => x.type === 12).items[0].media.url.endsWith('/portrait/default.png'), 'no record = default portrait');

  // --- editor payloads ---
  const s = character.newSession('111111111111111111', { outfit: [1050, 0, 0, 0, 0, 0, 0, 0], design: null, pet: null }, cat);
  const edRows = (p) => p.components[0].toJSON().components.filter((x) => x.type === 1);
  const gear = character.editorPayload(s, cat);
  assert.strictEqual(edRows(gear).length, 4, 'gear section: section+slot+piece+actions rows');
  const pieceRow = edRows(gear)[2].components[0];
  assert.ok(pieceRow.options.some((o) => o.value === '1050'), 'piece select offers the slot items');
  s.section = 'style';
  const style = character.editorPayload(s, cat);
  assert.strictEqual(edRows(style).length, 5, 'style section fits the five-row limit');
  s.section = 'colours';
  assert.strictEqual(edRows(character.editorPayload(s, cat)).length, 4, 'colours section rows');
  s.section = 'pet';
  const petPayload = character.editorPayload(s, cat);
  const petSelect = edRows(petPayload)[1].components[0];
  assert.deepStrictEqual(petSelect.options.map((o) => o.value), ['0', '13262', '13178', '9955'], 'pet select = No pet + owned pets only (catalogue order intersect)');
  assert.strictEqual(character.getSession(s.token, '222222222222222222'), null, 'session refuses a different user');
  assert.ok(character.getSession(s.token, '111111111111111111'), 'session opens for its owner');

  // --- save flow: id from the interaction, secret header, real shapes ---
  fetchCalls.length = 0;
  fetchHandler = async (url) => {
    if (url.endsWith('/api/public/catalogue')) return { ok: true, json: async () => RAW_CAT };
    if (url.endsWith('/api/bot/renders/enqueue')) return { ok: true, json: async () => ({ key: 'k', ready: true }) };
    if (url.endsWith('/api/bot/character/save')) return { ok: true, json: async () => ({ ok: true, key: 'k' }) };
    return { ok: true, json: async () => ({}) };
  };
  const s2 = character.newSession('111111111111111111', { outfit: [0, 0, 0, 0, 0, 0, 0, 0], design: null, pet: 13178 }, cat);
  let updated = null;
  await character.handleCharacterButton({
    customId: `char:save:${s2.token}`,
    user: { id: '111111111111111111', username: 'tester' },
    member: { displayName: 'Tester D' },
    update: async (p) => { updated = p; },
    reply: async () => { throw new Error('save should update, not reply'); },
  });
  const saveCall = fetchCalls.find((c) => c.url.endsWith('/api/bot/character/save'));
  assert.ok(saveCall, 'save called the Worker');
  assert.strictEqual(saveCall.opts.headers['x-bot-secret'], 'test-secret-value', 'secret header sent');
  const body = JSON.parse(saveCall.opts.body);
  assert.strictEqual(body.discordId, '111111111111111111', 'discordId comes from the interaction user');
  assert.strictEqual(body.name, 'Tester D', 'display name rides along for a first save');
  assert.strictEqual(body.pet, 13178);
  assert.deepStrictEqual(body.outfit, [], 'empty outfit sends an empty id list (the Worker validates an array of item ids)');
  assert.strictEqual(body.design, null, 'default design sends null');
  assert.ok(updated && /Saved/.test(JSON.stringify(updated.components[0].toJSON())), 'save confirms in place');

  // --- the outfit wire shape: an array of the worn item ids, nothing else ---
  // The Worker's normaliseOutfit accepts ONLY an array of known item ids:
  // a {slot: id} object, or an 8-array padded with 0s, is bad_outfit and
  // every save fails. draftOutfit must send the worn ids alone.
  const s5 = character.newSession('111111111111111111', { outfit: [1050, 0, 0, 4151, 0, 0, 0, 0], design: null, pet: null }, cat);
  assert.deepStrictEqual(character.draftOutfit(s5), [1050, 4151], 'draft outfit = worn ids in slot order, no slot keys, no zeroes');
  fetchCalls.length = 0;
  await character.handleCharacterButton({
    customId: `char:save:${s5.token}`,
    user: { id: '111111111111111111', username: 'tester' },
    member: { displayName: 'Tester D' },
    update: async () => {},
    reply: async () => { throw new Error('save should update, not reply'); },
  });
  const body5 = JSON.parse(fetchCalls.find((c) => c.url.endsWith('/api/bot/character/save')).opts.body);
  assert.deepStrictEqual(body5.outfit, [1050, 4151], 'save posts the worn id list for a worn outfit');

  // --- the read-back shape: the Worker returns the outfit as its canonical
  // key string ('1050-0-0-4151-0-0-0-0'), never an array; the editor seed
  // must parse it back or a saved look reopens as an empty outfit ---
  assert.deepStrictEqual(character.outfitFromApi('1050-0-0-4151-0-0-0-0'), [1050, 0, 0, 4151, 0, 0, 0, 0], 'outfit key string parses to the 8-slot draft');
  assert.strictEqual(character.outfitFromApi(null), undefined, 'no saved outfit = no seed');
  assert.strictEqual(character.outfitFromApi('not-a-key'), undefined, 'a malformed key seeds nothing');

  // --- cancel writes nothing ---
  fetchCalls.length = 0;
  const s3 = character.newSession('111111111111111111', { outfit: [0, 0, 0, 0, 0, 0, 0, 0], design: null, pet: null }, cat);
  await character.handleCharacterButton({
    customId: `char:cancel:${s3.token}`,
    user: { id: '111111111111111111', username: 'tester' },
    update: async () => {},
    reply: async () => { throw new Error('cancel should update, not reply'); },
  });
  assert.ok(!fetchCalls.some((c) => c.url.endsWith('/api/bot/character/save')), 'cancel never saves');

  // --- piece select updates the draft outfit ---
  const s4 = character.newSession('111111111111111111', { outfit: [0, 0, 0, 0, 0, 0, 0, 0], design: null, pet: null }, cat);
  await character.handleCharacterSelect({
    customId: `char:piece:${s4.token}`,
    user: { id: '111111111111111111' },
    values: ['1050'],
    update: async () => {},
    reply: async () => { throw new Error('piece select should update'); },
  });
  assert.strictEqual(s4.outfit[0], 1050, 'piece lands in the current slot');
  assert.strictEqual(s4.outfit[1], 0, 'other slots untouched');

  // --- style select updates the draft design; sex switch remaps ---
  await character.handleCharacterSelect({
    customId: `char:dstyle:${s4.token}`,
    user: { id: '111111111111111111' },
    values: ['1'],
    update: async () => {},
    reply: async () => { throw new Error('style select should update'); },
  });
  assert.strictEqual(s4.design.kits.hair, 1, 'kit pick lands on the current part');
  await character.handleCharacterSelect({
    customId: `char:dsex:${s4.token}`,
    user: { id: '111111111111111111' },
    values: ['f'],
    update: async () => {},
    reply: async () => { throw new Error('sex select should update'); },
  });
  assert.strictEqual(s4.design.sex, 'f');
  assert.strictEqual(s4.design.kits.hair, 46, 'hair remapped to the female style of the same name');

  // --- F6 (audit, Dec 14 2026): the body-type switch maps styles by NAME, never by list position ---
  {
    const raw = JSON.parse(JSON.stringify(RAW_CAT));
    raw.design.parts[0].variants = {
      m: [{ id: 0, name: 'Bald' }, { id: 1, name: 'Mohawk' }, { id: 2, name: 'Quiff' }, { id: 3, name: 'Afro (variant)', hidden: true }],
      f: [{ id: 45, name: 'Bald' }, { id: 46, name: 'Plaits' }, { id: 47, name: 'Quiff' }, { id: 48, name: 'Mohawk' }, { id: 49, name: 'Afro (variant)', hidden: true }],
    };
    const c = character.normalizeCatalogue(raw);
    const sw = (kit, sexFrom = 'm') => character.switchSex({ sex: sexFrom, kits: { hair: kit, jaw: sexFrom === 'm' ? 10 : 292 }, colours: { hair: 1 } }, sexFrom === 'm' ? 'f' : 'm', c);
    assert.strictEqual(sw(1).kits.hair, 48, 'Mohawk is list position 1 on the male list and position 3 on the female one: it keeps its name');
    assert.strictEqual(sw(2).kits.hair, 47, 'Quiff keeps its name');
    assert.strictEqual(sw(3).kits.hair, 49, 'a hidden hat variant also keeps its name (a saved design may wear one)');
    assert.strictEqual(sw(0).kits.hair, 45, 'Bald keeps its name');
    assert.strictEqual(sw(46, 'f').kits.hair, 0, 'Plaits has no male counterpart: the part default (the first male style)');
    assert.strictEqual(sw(1).colours.hair, 1, 'colours are kept');
    assert.strictEqual(sw(1).kits.jaw, 292, 'a part with one entry per list still maps');
    assert.strictEqual(character.switchSex({ sex: 'm', kits: { hair: 1, jaw: 10 }, colours: {} }, 'm', c).kits.hair, 1, 'same body type: untouched');
    // F5/F7: hidden entries are not offered in the style picker (unless worn); colour labels use the catalogue's names
    const draft = { outfit: [0, 0, 0, 0, 0, 0, 0, 0], design: { sex: 'm', kits: { hair: 1, jaw: 10 }, colours: { hair: 0 } }, pet: null };
    assert.deepStrictEqual(character.offered(c.design.parts[0].variants.m, 1).map((v) => v.id), [0, 1, 2], 'the hat variant leaves the picker');
    assert.deepStrictEqual(character.offered(c.design.parts[0].variants.m, 3).map((v) => v.id), [0, 1, 2, 3], '...but stays when the draft wears it');
    const raw2 = JSON.parse(JSON.stringify(raw));
    raw2.items.push({ id: 8864, name: 'Crate of fish', slot: 3, covers: [], hidden: 'carried' }, { id: 4501, name: 'Null', slot: 3, covers: [], hidden: 'unnamed' });
    raw2.design.palettes.hair = [{ index: 0, rgb: [78, 59, 22], name: 'Dark brown' }, { index: 1, rgb: [227, 223, 223] }];
    const c2 = character.normalizeCatalogue(raw2);
    const weapons = c2.slots.find((x) => x.slot === 3).items;
    assert.deepStrictEqual(character.offered(weapons, 0).map((i) => i.id), [4151], 'carried objects and unnamed entries leave the weapon picker');
    assert.deepStrictEqual(character.offered(weapons, 8864).map((i) => i.id).sort(), [4151, 8864], '...but the worn one stays visible');
    const s5 = character.newSession('111111111111111111', draft, c2);
    s5.section = 'colours';
    const labels = JSON.stringify(character.editorPayload(s5, c2).components[0].toJSON());
    assert.ok(labels.includes('"label":"Dark brown"'), 'a named colour shows its name');
    assert.ok(labels.includes('"label":"Colour 2"'), 'an unnamed colour keeps the numbered label');
    s5.section = 'style'; s5.stylePart = 'hair';
    const styleLabels = JSON.stringify(character.editorPayload(s5, c2).components[0].toJSON());
    assert.ok(styleLabels.includes('"label":"Mohawk"') && !styleLabels.includes('Afro (variant)'), 'the style picker does not list the hat variant');
  }

  console.log('character-tests: all passed');
}

main().catch((err) => { console.error(err); process.exit(1); });
