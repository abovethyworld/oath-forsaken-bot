// Tests for the forms sweep's three shared steps (src/forms/,
// Dec 28, 2026): the Name Picker (list building from the link
// store, the add-step checks, add files and reads back), the
// Number Stepper (bounds, steps, Clear), and Saved Names
// (save/load per member, the pick step, Add, Clear). Plus the
// proof-path door: every handler refuses anyone but the test
// account, and no state moves on a refusal.
// Run with: node test/forms-steps-tests.js
// Stubs only: the store lives in memory. No Discord, no real
// data/ reads or writes, no network (the Wise Old Man lookup is
// injected).
const assert = require('node:assert');
const path = require('node:path');

const TEST_ID = '999000111222333';
const OTHER_ID = '444555666777888';
const CLAN_ID = '222333444555666';
const HOLDER_ID = '333444555666777';
process.env.AUDIT_CANARY_USER_ID = TEST_ID;

// In-memory store in place of the data/ files, installed before
// any module under test loads (the bounty-controls tests' shape).
const files = new Map();
const clone = (v) => JSON.parse(JSON.stringify(v));
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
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
// The canary door, stubbed to the env read the real one makes.
const convPath = require.resolve('../src/conversations/conversations');
require.cache[convPath] = {
  id: convPath,
  filename: convPath,
  loaded: true,
  exports: { isTestAccount: (id) => id != null && String(id) === String(process.env.AUDIT_CANARY_USER_ID || '') },
};

const LINKS_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');
files.set(LINKS_FILE, {
  [TEST_ID]: { rsns: ['Test Main', 'Test Alt'], active: 'Test Main', verified: [], womIds: {} },
  [CLAN_ID]: { rsns: ['Clan Mate'], active: 'Clan Mate', verified: ['Clan Mate'], womIds: {} },
  [HOLDER_ID]: { rsns: ['CLAN MATE', 'Held Name'], active: 'Held Name', verified: [], womIds: {} },
});

const rsnLinks = require('../src/rsn-links');
const namePicker = require('../src/forms/name-picker');
const stepper = require('../src/forms/number-stepper');
const savedNames = require('../src/forms/saved-names');
const router = require('../src/forms/router');

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function stubInteraction({ userId, customId = '', values = null, fieldValue = '' }) {
  const calls = { replies: [], updates: [], modals: [], edits: [] };
  return {
    user: { id: userId, tag: 'stub' },
    customId,
    values,
    fields: { getTextInputValue: () => fieldValue },
    calls,
    reply: async (o) => { calls.replies.push(o); },
    update: async (o) => { calls.updates.push(o); },
    showModal: async (m) => { calls.modals.push(m); },
    deferReply: async () => {},
    editReply: async (o) => { calls.edits.push(o); },
  };
}

function rowsOf(payload) {
  return (payload.components || []).map((r) => r.toJSON());
}
function selectOptions(payload) {
  for (const row of rowsOf(payload)) {
    for (const c of row.components) {
      if (Array.isArray(c.options)) return c.options;
    }
  }
  return [];
}

async function main() {
  // ---- 1. Name Picker: the list -------------------------------------
  {
    const links = rsnLinks.loadRsnLinks();
    const names = namePicker.collectNames({ links, userId: TEST_ID, targetId: CLAN_ID });
    assert.deepStrictEqual(names, ['Clan Mate', 'Test Main', 'Test Alt', 'Held Name'],
      'the step person first, then the tapper, then the clan; CLAN MATE folds into Clan Mate');
    const own = namePicker.collectNames({ links, userId: TEST_ID, targetId: TEST_ID });
    assert.deepStrictEqual(own.slice(0, 2), ['Test Main', 'Test Alt'], 'own names lead when the step is for the tapper');
    const opts = namePicker.pickerOptions(names, 'test main');
    assert.strictEqual(opts.length, 4);
    assert.strictEqual(opts.find((o) => o.value === 'Test Main').default, true, 'the current name is marked');
    ok('name picker: list order, fold dedupe, current marked');
  }

  // ---- 2. Name Picker: the add-step checks ---------------------------
  {
    const links = rsnLinks.loadRsnLinks();
    const base = { targetId: TEST_ID, links };
    const shape = await namePicker.checkAddName({ ...base, rawRsn: 'Bad!Name', statsFn: async () => ({}) });
    assert.strictEqual(shape.code, 'shape');
    const verified = await namePicker.checkAddName({ ...base, rawRsn: 'Clan Mate', statsFn: async () => ({ displayName: 'Clan Mate' }) });
    assert.strictEqual(verified.code, 'verified', 'a name verified to another member is refused');
    const owned = await namePicker.checkAddName({ ...base, rawRsn: 'Held Name', statsFn: async () => ({ displayName: 'Held Name' }) });
    assert.strictEqual(owned.code, 'owned', 'a name linked to another member is refused');
    const already = await namePicker.checkAddName({ ...base, rawRsn: 'test alt', statsFn: async () => { throw new Error('must not be called'); } });
    assert.deepStrictEqual([already.ok, already.already, already.rsn], [true, true, 'Test Alt'],
      'a name already on the list reads back as held, no lookup needed');
    const missing = await namePicker.checkAddName({ ...base, rawRsn: 'Ghost Name', statsFn: async () => ({ notFound: true }) });
    assert.strictEqual(missing.code, 'missing');
    const unreachable = await namePicker.checkAddName({ ...base, rawRsn: 'Some Name', statsFn: async () => null });
    assert.strictEqual(unreachable.code, 'unreachable');
    const good = await namePicker.checkAddName({ ...base, rawRsn: '  New   Name ', statsFn: async (r) => ({ displayName: r }) });
    assert.deepStrictEqual([good.ok, good.rsn], [true, 'New Name'], 'spacing collapses and the checked name passes');
    ok('name picker: shape, verified, owned, already, missing, unreachable, pass');
  }

  // ---- 3. Name Picker: the handler walk -------------------------------
  {
    let picked = null;
    const openIx = stubInteraction({ userId: TEST_ID });
    const session = await namePicker.openNamePicker(openIx, {
      onDone: (v) => { picked = v; },
      statsFn: async (r) => ({ displayName: r }),
    });
    assert.ok(session && session.id, 'the step opens for the test account');
    assert.deepStrictEqual(selectOptions(openIx.calls.replies[0]).map((o) => o.value),
      ['Test Main', 'Test Alt', 'Clan Mate', 'Held Name'], 'the opened picker lists the link store');

    const selIx = stubInteraction({ userId: TEST_ID, customId: `fstep:np:pick:${session.id}`, values: ['Test Alt'] });
    await router.handleFormsSelect(selIx);
    assert.strictEqual(picked, 'Test Alt', 'a tap on a listed name completes the step with it');
    assert.match(selIx.calls.updates[0].content, /Test Alt/);

    // Add a Name: button -> modal -> submit files it and reads back.
    let added = null;
    const open2 = stubInteraction({ userId: TEST_ID });
    const s2 = await namePicker.openNamePicker(open2, {
      onDone: (v) => { added = v; },
      statsFn: async (r) => ({ displayName: r }),
    });
    const btnIx = stubInteraction({ userId: TEST_ID, customId: `fstep:np:add:${s2.id}` });
    await router.handleFormsButton(btnIx);
    assert.strictEqual(btnIx.calls.modals.length, 1, 'the Add button opens the one-field form');
    assert.strictEqual(btnIx.calls.modals[0].toJSON().custom_id, `fstepnp:add:${s2.id}`);
    const modalIx = stubInteraction({ userId: TEST_ID, customId: `fstepnp:add:${s2.id}`, fieldValue: 'Added Name' });
    await router.handleFormsModal(modalIx);
    assert.strictEqual(added, 'Added Name', 'the add step completes with the new name');
    assert.ok(rsnLinks.getRsnEntry(TEST_ID).rsns.includes('Added Name'), 'the name is filed in the link store');
    const rebuilt = selectOptions(modalIx.calls.edits[0]).map((o) => o.value);
    assert.ok(rebuilt.includes('Added Name'), 'the rebuilt picker reads the name back as a tap');
    assert.ok(rsnLinks.removeRsn(TEST_ID, 'Added Name'), 'cleanup: the filed name removes through the store door');
    ok('name picker: open, pick, add files and reads back');
  }

  // ---- 4. Number Stepper: bounds and Clear ------------------------------
  {
    const range = { min: 0, max: 99, allowClear: true };
    assert.strictEqual(stepper.stepValue(99, 'up1', range), 99, 'the top clamps');
    assert.strictEqual(stepper.stepValue(95, 'up10', range), 99, 'a wide step clamps to the top');
    assert.strictEqual(stepper.stepValue(0, 'down1', range), 0, 'the bottom clamps');
    assert.strictEqual(stepper.stepValue(5, 'up10', range), 15);
    assert.strictEqual(stepper.stepValue(5, 'down10', range), 0);
    assert.strictEqual(stepper.stepValue(null, 'up1', { min: 3, max: 9, allowClear: true }), 3, 'from blank, up lands on the lowest');
    assert.strictEqual(stepper.stepValue(null, 'down1', { min: 3, max: 9, allowClear: true }), 9, 'from blank, down lands on the highest');
    assert.strictEqual(stepper.stepValue(5, 'clear', range), null, 'Clear blanks where blank is allowed');
    assert.strictEqual(stepper.stepValue(5, 'clear', { min: 1, max: 100, allowClear: false }), 5, 'no Clear where the form needs a value');
    const cox = { min: 1, max: 100, allowClear: false };
    assert.strictEqual(stepper.stepValue(1, 'down10', cox), 1, 'the CoX range holds its floor');
    ok('number stepper: step sizes, both bounds, blank landings, Clear rules');
  }

  // ---- 5. Number Stepper: the handler walk ------------------------------
  {
    let result = 'unset';
    const openIx = stubInteraction({ userId: TEST_ID });
    const s = await stepper.openStepper(openIx, {
      label: 'World', value: 98, min: 0, max: 99, allowClear: true,
      onDone: (v) => { result = v; },
    });
    const tap = async (action) => {
      const ix = stubInteraction({ userId: TEST_ID, customId: `fstep:ns:${action}:${s.id}` });
      await router.handleFormsButton(ix);
      return ix;
    };
    let ix = await tap('up10');
    assert.match(ix.calls.updates[0].content, /\*\*99\*\*/, 'stepping past the top lands on it');
    const topRows = rowsOf(ix.calls.updates[0]);
    assert.strictEqual(topRows[0].components[2].disabled, true, 'the +1 button rests at the top');
    ix = await tap('down10');
    assert.match(ix.calls.updates[0].content, /\*\*89\*\*/);
    ix = await tap('clear');
    assert.match(ix.calls.updates[0].content, /Not set/, 'Clear blanks the step');
    ix = await tap('done');
    assert.strictEqual(result, null, 'Done after Clear hands back blank');
    assert.strictEqual(stepper._sessions.size, 0, 'the step is over');
    ok('number stepper: open, step to the bound, Clear, Done');
  }

  // ---- 6. Saved Names: the record ---------------------------------------
  {
    assert.deepStrictEqual(savedNames.savedNamesOf(TEST_ID, 'hub'), [], 'no names before any are saved');
    const a = savedNames.addSavedName(TEST_ID, 'hub', '  My   Hub ');
    assert.deepStrictEqual([a.ok, a.name, a.added], [true, 'My Hub', true], 'spacing cleans on the way in');
    const b = savedNames.addSavedName(TEST_ID, 'hub', 'my hub');
    assert.deepStrictEqual([b.ok, b.added], [true, false], 'the same name in another casing is held, not doubled');
    savedNames.addSavedName(TEST_ID, 'fc', 'Fc Home');
    assert.deepStrictEqual(savedNames.savedNamesOf(TEST_ID, 'hub'), ['My Hub'], 'hub names save per member');
    assert.deepStrictEqual(savedNames.savedNamesOf(TEST_ID, 'fc'), ['Fc Home'], 'fc names save per member');
    assert.deepStrictEqual(savedNames.savedNamesOf(OTHER_ID, 'hub'), [], 'another member sees none of them');
    assert.strictEqual(savedNames.addSavedName(TEST_ID, 'hub', '   ').code, 'blank');
    assert.strictEqual(savedNames.addSavedName(TEST_ID, 'hub', 'x'.repeat(33)).code, 'long', 'the 32-character limit holds');
    assert.strictEqual(savedNames.removeSavedName(TEST_ID, 'hub', 'My Hub'), true, 'a saved name removes');
    assert.strictEqual(savedNames.removeSavedName(TEST_ID, 'fc', 'Fc Home'), true);
    assert.strictEqual(savedNames.loadSavedNames()[TEST_ID], undefined, 'an emptied member leaves the record');
    ok('saved names: save, casing dedupe, per member, limits, remove');
  }

  // ---- 7. Saved Names: the handler walk ----------------------------------
  {
    let result = 'unset';
    const openIx = stubInteraction({ userId: TEST_ID });
    const s = await savedNames.openSavedNames(openIx, { kind: 'fc', onDone: (v) => { result = v; } });
    assert.strictEqual(selectOptions(openIx.calls.replies[0]).length, 0, 'an empty list offers no picker yet');
    const btnIx = stubInteraction({ userId: TEST_ID, customId: `fstep:sn:add:${s.id}` });
    await router.handleFormsButton(btnIx);
    assert.strictEqual(btnIx.calls.modals[0].toJSON().custom_id, `fstepsn:add:${s.id}`, 'the Add button opens the one-field form');
    const modalIx = stubInteraction({ userId: TEST_ID, customId: `fstepsn:add:${s.id}`, fieldValue: 'Fc Home' });
    await router.handleFormsModal(modalIx);
    assert.strictEqual(result, 'Fc Home', 'the add step completes with the new name');
    assert.deepStrictEqual(savedNames.savedNamesOf(TEST_ID, 'fc'), ['Fc Home'], 'the name is saved');
    assert.ok(selectOptions(modalIx.calls.replies[0]).map((o) => o.value).includes('Fc Home'),
      'the rebuilt picker reads the name back as a tap');

    let picked = 'unset';
    const open2 = stubInteraction({ userId: TEST_ID });
    const s2 = await savedNames.openSavedNames(open2, { kind: 'fc', onDone: (v) => { picked = v; } });
    const selIx = stubInteraction({ userId: TEST_ID, customId: `fstep:sn:pick:${s2.id}`, values: ['Fc Home'] });
    await router.handleFormsSelect(selIx);
    assert.strictEqual(picked, 'Fc Home', 'a tap on a saved name completes the step with it');

    let cleared = 'unset';
    const open3 = stubInteraction({ userId: TEST_ID });
    const s3 = await savedNames.openSavedNames(open3, { kind: 'fc', current: 'Fc Home', onDone: (v) => { cleared = v; } });
    const clrIx = stubInteraction({ userId: TEST_ID, customId: `fstep:sn:clear:${s3.id}` });
    await router.handleFormsButton(clrIx);
    assert.strictEqual(cleared, null, 'the Clear tap hands back blank');
    assert.strictEqual(savedNames.removeSavedName(TEST_ID, 'fc', 'Fc Home'), true, 'cleanup through the remove door');
    ok('saved names: open, add saves and reads back, pick, Clear');
  }

  // ---- 8. The door: nobody but the test account ---------------------------
  {
    const before = clone(files.get(LINKS_FILE));
    const openIx = stubInteraction({ userId: OTHER_ID });
    await namePicker.openNamePicker(openIx, {});
    assert.match(openIx.calls.replies[0].content, /not open yet/, 'the picker refuses a non-test account');
    assert.strictEqual(namePicker._sessions.size, 0, 'no session opens on a refusal');

    const stepIx = stubInteraction({ userId: OTHER_ID });
    await stepper.openStepper(stepIx, { min: 0, max: 9 });
    assert.match(stepIx.calls.replies[0].content, /not open yet/, 'the stepper refuses a non-test account');

    const snIx = stubInteraction({ userId: OTHER_ID });
    await savedNames.openSavedNames(snIx, { kind: 'hub' });
    assert.match(snIx.calls.replies[0].content, /not open yet/, 'saved names refuse a non-test account');

    const btnIx = stubInteraction({ userId: OTHER_ID, customId: 'fstep:ns:up1:whatever' });
    await router.handleFormsButton(btnIx);
    assert.match(btnIx.calls.replies[0].content, /not open yet/, 'the router refuses before dispatch');

    const modalIx = stubInteraction({ userId: OTHER_ID, customId: 'fstepnp:add:whatever', fieldValue: 'Sneaky Name' });
    await router.handleFormsModal(modalIx);
    assert.match(modalIx.calls.replies[0].content, /not open yet/, 'the add form refuses a non-test account');
    assert.deepStrictEqual(files.get(LINKS_FILE), before, 'no refusal moved the link store');
    assert.deepStrictEqual(savedNames.loadSavedNames(), {}, 'no refusal saved a name');
    ok('the door: every step refuses anyone but the test account, nothing moves');
  }

  console.log(`\nforms-steps: ${passed} groups passed`);
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exitCode = 1;
});
