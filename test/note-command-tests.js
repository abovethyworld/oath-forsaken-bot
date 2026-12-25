// Tests for the returned /note slash command (Dec 19, 2026, the owner's
// order: "needs a command and be easier to use"): the command shape
// (person picker on every subcommand, photo on add), the remove
// select menu (newest first, preview + date), the staff gate on the
// select, and the stale-pick answer. The store, add/view flows and
// photo handling are covered by notes-tests.js and
// notes-photo-tests.js; the button door by
// staff-notes-button-tests.js.
// Run with: node test/note-command-tests.js
const assert = require('node:assert');
// Surface 8 (new card style): a reply payload carries one container;
// its type-10 parts are the texts, its type-1 parts the rows.
function contJson(p) { return p.components[0].toJSON(); }
function contTexts(p) { return contJson(p).components.filter((c) => c.type === 10).map((c) => c.content); }
function contText(p) { return contTexts(p).join('\n'); }
function contRows(p) { return contJson(p).components.filter((c) => c.type === 1); }
function contMenu(p) { return contRows(p)[0].components[0]; }

const fs = require('node:fs');
const path = require('node:path');

const files = new Map();
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (file, fallback, validate) => {
    if (!files.has(file)) return fallback();
    const data = files.get(file);
    if (validate && !validate(data)) return fallback();
    return JSON.parse(JSON.stringify(data));
  },
  atomicWrite: (file, data) => { files.set(file, JSON.parse(JSON.stringify(data))); },
};

const { Collection } = require('discord.js');
const notes = require('../src/staff/notes');
const config = require('../src/config');

const STAFF_ROLE = config.roles.staff[0];
const MODLOG_ID = config.channels.modLog;
const AUTHOR = { id: '111111111111111111', tag: 'staffer#0001', username: 'staffer' };
const MEMBER_USER = { id: '333333333333333333', tag: 'memberone#0003', username: 'memberone' };
const NONSTAFF = { id: '444444444444444444', tag: 'regular#0004', username: 'regular' };
const USERS = { [AUTHOR.id]: AUTHOR, [MEMBER_USER.id]: MEMBER_USER, [NONSTAFF.id]: NONSTAFF };
const fakeClient = { users: { fetch: async (id) => USERS[id] || { id, tag: 'x#0000' } } };

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

function fakeMember(user, staff) {
  return {
    id: user.id,
    user,
    displayName: user.username,
    roles: { cache: new Collection(staff ? [[STAFF_ROLE, { id: STAFF_ROLE }]] : []) },
    permissions: { has: () => false },
  };
}

function makeGuild() {
  const members = new Map();
  for (const u of [AUTHOR, MEMBER_USER, NONSTAFF]) {
    members.set(u.id, fakeMember(u, u.id === AUTHOR.id));
  }
  const modLog = {
    id: MODLOG_ID,
    send: async (payload) => ({ id: 'audit1', ...payload }),
    messages: { fetch: async () => null },
  };
  return {
    id: 'guild1',
    members: { cache: members },
    channels: { cache: new Map([[MODLOG_ID, modLog]]), fetch: async () => null },
  };
}

function seedNotes(count) {
  files.clear();
  const data = notes.emptyNotes();
  for (let i = 1; i <= count; i += 1) {
    notes.addNote(data, {
      userId: MEMBER_USER.id, authorId: AUTHOR.id, authorTag: AUTHOR.tag,
      text: `Note text ${i} with some detail`, at: 1700000000000 + i * 86400000,
    });
  }
  files.set(notes.NOTES_FILE, data);
}

function removeInteraction(user, staff) {
  const ix = {
    user,
    member: fakeMember(user, staff),
    guild: makeGuild(),
    guildId: 'guild1',
    options: { getSubcommand: () => 'remove', getUser: () => MEMBER_USER, getString: () => null, getAttachment: () => null },
    replies: [],
    reply: async (p) => { ix.replies.push(p); },
    client: fakeClient,
  };
  return ix;
}

test('command shape: /note with add/view/remove/banned, picker + typed note text', () => {
  assert.strictEqual(notes.commands.length, 1);
  const json = notes.commands[0].data.toJSON();
  assert.strictEqual(json.name, 'note');
  const subs = Object.fromEntries(json.options.map((o) => [o.name, o]));
  assert.deepStrictEqual(Object.keys(subs).sort(), ['add', 'banned', 'remove', 'view']);
  for (const name of ['add', 'view', 'remove']) {
    const member = subs[name].options.find((o) => o.name === 'member');
    assert.ok(member, `${name} has a member option`);
    assert.strictEqual(member.type, 6, `${name} member is a User option (the person picker)`);
    assert.strictEqual(member.required, true, `${name} member is required`);
  }
  // Dec 19, 2026 amendment: the note text is typed in the command.
  const noteOpt = subs.add.options.find((o) => o.name === 'note');
  assert.ok(noteOpt && noteOpt.type === 3 && noteOpt.required === true, 'add takes the note as a required string option');
  const banNote = (subs.banned.options || []).find((o) => o.name === 'note');
  assert.ok(banNote && banNote.type === 3 && !banNote.required, 'banned takes the note as an optional string option');
  const photo = subs.add.options.find((o) => o.name === 'photo');
  assert.ok(photo && photo.type === 11 && photo.required === false, 'add keeps the optional photo attachment');
  assert.strictEqual(typeof notes.commands[0].run, 'function');
});

function addInteraction(noteText) {
  const ix = {
    user: AUTHOR,
    member: fakeMember(AUTHOR, true),
    guild: makeGuild(),
    guildId: 'guild1',
    options: {
      getSubcommand: () => 'add',
      getUser: () => MEMBER_USER,
      getString: (name) => (name === 'note' ? noteText : null),
      getAttachment: () => null,
    },
    replies: [],
    modal: null,
    reply: async (p) => { ix.replies.push(p); },
    showModal: async (m) => { ix.modal = m; },
    client: fakeClient,
  };
  return ix;
}

test('add: submitting the command saves at once — no modal anywhere (Dec 19 amendment)', async () => {
  files.clear();
  notes.clearPendingAdds();
  const ix = addInteraction('Typed right in the command.');
  await notes.noteCommand(ix);
  assert.strictEqual(ix.modal, null, 'no popup opens');
  assert.match(ix.replies[0].content, /Note #1 saved for memberone#0003\./);
  const stored = notes.getNotes(files.get(notes.NOTES_FILE), MEMBER_USER.id);
  assert.strictEqual(stored.length, 1);
  assert.strictEqual(stored[0].text, 'Typed right in the command.');
});

test('add: whitespace-only text saves nothing', async () => {
  files.clear();
  const ix = addInteraction('   ');
  await notes.noteCommand(ix);
  assert.match(ix.replies[0].content, /note is empty/);
  assert.strictEqual(files.has(notes.NOTES_FILE), false);
});

test('remove menu: newest first, preview and date on each option, capped at 25', async () => {
  seedNotes(30);
  const ix = removeInteraction(AUTHOR, true);
  await notes.noteCommand(ix);
  assert.strictEqual(ix.replies[0].ephemeral, true, 'the picker is private');
  const menu = contMenu(ix.replies[0]);
  assert.strictEqual(menu.custom_id, `note:rm:${MEMBER_USER.id}`);
  assert.strictEqual(menu.options.length, 25, 'one menu holds at most 25');
  assert.strictEqual(menu.options[0].value, '30', 'newest note first');
  assert.strictEqual(menu.options[24].value, '6');
  assert.match(menu.options[0].label, /^#30 — Note text 30/);
  assert.match(menu.options[0].description, /by staffer#0001/);
});

test('remove with no notes answers plainly, no menu', async () => {
  files.clear();
  const ix = removeInteraction(AUTHOR, true);
  await notes.noteCommand(ix);
  assert.match(ix.replies[0].content, /has no notes/);
  assert.strictEqual(ix.replies[0].components, undefined);
});

test('the select refuses non-staff and answers a stale pick without acting', async () => {
  seedNotes(2);
  const guild = makeGuild();
  const badPick = {
    user: NONSTAFF, member: fakeMember(NONSTAFF, false), guild, guildId: 'guild1',
    customId: `note:rm:${MEMBER_USER.id}`, values: ['1'],
    replies: [], reply: async (p) => { badPick.replies.push(p); },
    updates: [], update: async (p) => { badPick.updates.push(p); },
    client: fakeClient,
  };
  assert.strictEqual(await notes.handleNoteRemoveSelect(badPick), true);
  assert.match(badPick.replies[0].content, /for staff/);
  assert.strictEqual(notes.getNotes(files.get(notes.NOTES_FILE), MEMBER_USER.id).length, 2, 'nothing removed');

  const stalePick = {
    user: AUTHOR, member: fakeMember(AUTHOR, true), guild, guildId: 'guild1',
    customId: `note:rm:${MEMBER_USER.id}`, values: ['99'],
    replies: [], reply: async (p) => { stalePick.replies.push(p); },
    updates: [], update: async (p) => { stalePick.updates.push(p); },
    client: fakeClient,
  };
  assert.strictEqual(await notes.handleNoteRemoveSelect(stalePick), true);
  assert.match(contText(stalePick.updates[0]), /already gone/);
});

test('the router sends note:rm: selects to the notes handler', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  assert.ok(src.includes("interaction.customId.startsWith('note:rm:')"), 'select route present');
  assert.ok(src.includes('handleNoteRemoveSelect'), 'handler imported and routed');
  assert.ok(src.includes("interaction.customId === 'note:pickmember'"), 'person-picker route present');
  assert.ok(src.includes('handleNoteMemberSelect'), 'member select handler imported and routed');
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nnote-command-tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
