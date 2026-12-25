// Tests for the /note banned path (Dec 19, 2026 follow-up, the owner's
// go): both notes doors pick from current members, so a banned
// person could never be picked — and banned people are exactly who
// staff need lasting notes on. The banned path shows the server's
// ban list as a select menu on both doors, and a pick lands on the
// same action step, store and flows as a member pick, keyed by the
// banned user's ID.
// Run with: node test/note-banned-tests.js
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
const BANNED = { id: '555555555555555555', tag: 'badactor#0005', username: 'badactor' };
const BANNED2 = { id: '666666666666666666', tag: 'spammer#0006', username: 'spammer' };
const NONSTAFF = { id: '444444444444444444', tag: 'regular#0004', username: 'regular' };
const USERS = { [AUTHOR.id]: AUTHOR, [BANNED.id]: BANNED, [BANNED2.id]: BANNED2, [NONSTAFF.id]: NONSTAFF };
const fakeClient = { users: { fetch: async (id) => USERS[id] || { id, tag: 'x#0000' } } };

let modLogPosts = [];
let modLogDeletes = [];
let modLogMessages = new Map();
let banEntries = [];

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
  members.set(AUTHOR.id, fakeMember(AUTHOR, true));
  members.set(NONSTAFF.id, fakeMember(NONSTAFF, false));
  // The banned users are NOT in the member cache — that is the point.
  const modLog = {
    id: MODLOG_ID,
    send: async (payload) => {
      const msg = { id: `post${modLogPosts.length + 1}`, ...payload };
      modLogPosts.push(msg);
      modLogMessages.set(msg.id, { id: msg.id, delete: async () => { modLogDeletes.push(msg.id); } });
      return msg;
    },
    messages: { fetch: async (id) => modLogMessages.get(id) || null },
  };
  return {
    id: 'guild1',
    members: { cache: members },
    channels: { cache: new Map([[MODLOG_ID, modLog]]), fetch: async () => null },
    bans: {
      fetch: async () => new Collection(banEntries.map((b) => [b.user.id, b])),
    },
  };
}

function baseIx(user, staff) {
  const ix = {
    user,
    member: fakeMember(user, staff),
    guild: makeGuild(),
    guildId: 'guild1',
    replies: [],
    updates: [],
    modal: null,
    reply: async (p) => { ix.replies.push(p); return p; },
    update: async (p) => { ix.updates.push(p); return p; },
    showModal: async (m) => { ix.modal = m; },
    client: fakeClient,
  };
  return ix;
}

function resetWorld(bans) {
  files.clear();
  modLogPosts = [];
  modLogDeletes = [];
  modLogMessages = new Map();
  banEntries = bans;
  notes.clearPendingAdds();
}

function storedNotes(userId) {
  const raw = files.get(notes.NOTES_FILE);
  return raw ? notes.getNotes(raw, userId) : [];
}

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

test('command shape: a banned subcommand with no member option', () => {
  const json = notes.commands[0].data.toJSON();
  const subs = Object.fromEntries(json.options.map((o) => [o.name, o]));
  assert.deepStrictEqual(Object.keys(subs).sort(), ['add', 'banned', 'remove', 'view']);
  const banOpts = subs.banned.options || [];
  assert.strictEqual(banOpts.length, 1, 'banned takes only the optional note text (Dec 19 amendment)');
  assert.strictEqual(banOpts[0].name, 'note');
  assert.strictEqual(banOpts[0].type, 3);
  assert.ok(!banOpts[0].required, 'the text is optional — view and remove need none');
});

test('/note banned shows the ban list with reasons, privately', async () => {
  resetWorld([
    { user: BANNED, reason: 'Scam links in clan chat' },
    { user: BANNED2, reason: null },
  ]);
  const ix = baseIx(AUTHOR, true);
  ix.options = { getSubcommand: () => 'banned', getUser: () => null, getAttachment: () => null };
  await notes.noteCommand(ix);
  assert.strictEqual(ix.replies[0].ephemeral, true);
  const menu = contMenu(ix.replies[0]);
  assert.strictEqual(menu.custom_id, 'note:bansel');
  assert.strictEqual(menu.options.length, 2);
  const withReason = menu.options.find((o) => o.value === BANNED.id);
  assert.strictEqual(withReason.label, 'badactor#0005');
  assert.match(withReason.description, /Ban reason: Scam links in clan chat/);
  const noReason = menu.options.find((o) => o.value === BANNED2.id);
  assert.match(noReason.description, /No reason recorded/);
});

test('empty ban list says so plainly and stops; non-staff are refused', async () => {
  resetWorld([]);
  const ix = baseIx(AUTHOR, true);
  ix.options = { getSubcommand: () => 'banned', getUser: () => null, getAttachment: () => null };
  await notes.noteCommand(ix);
  assert.match(ix.replies[0].content, /no banned users/i);
  assert.strictEqual(ix.replies[0].components, undefined, 'no menu on an empty list');

  resetWorld([{ user: BANNED, reason: 'x' }]);
  const bad = baseIx(NONSTAFF, false);
  bad.options = { getSubcommand: () => 'banned', getUser: () => null, getAttachment: () => null };
  await notes.noteCommand(bad);
  assert.match(bad.replies[0].content, /for staff/);
  assert.strictEqual(bad.replies[0].components, undefined);
});

test('a banned pick lands on the action step, and add/view/remove run on the banned ID', async () => {
  resetWorld([{ user: BANNED, reason: 'Scam links in clan chat' }]);
  const pick = baseIx(AUTHOR, true);
  pick.customId = 'note:bansel';
  pick.values = [BANNED.id];
  await notes.handleBanSelect(pick);
  assert.strictEqual(pick.updates.length, 1);
  assert.match(contText(pick.updates[0]), /badactor#0005/);
  const ids = contRows(pick.updates[0])[0].components.map((b) => b.custom_id);
  assert.deepStrictEqual(ids, [`note:act:add:${BANNED.id}`, `note:act:view:${BANNED.id}`, `note:act:remove:${BANNED.id}`]);

  const addBtn = baseIx(AUTHOR, true);
  addBtn.customId = `note:act:add:${BANNED.id}`;
  await notes.handleNoteButton(addBtn);
  assert.strictEqual(addBtn.modal.data.custom_id, `note:add:${BANNED.id}`);

  const submit = baseIx(AUTHOR, true);
  submit.customId = `note:add:${BANNED.id}`;
  submit.fields = { getTextInputValue: () => 'Banned for scam links. Never unban.' };
  await notes.handleNoteModal(submit);
  assert.match(submit.replies[0].content, /Note #1 saved for badactor#0005/);
  assert.strictEqual(storedNotes(BANNED.id).length, 1, 'the note is stored under the banned user ID');
  assert.strictEqual(modLogPosts.length, 1, 'the copy posted to Mod-And-Notes');

  const viewBtn = baseIx(AUTHOR, true);
  viewBtn.customId = `note:act:view:${BANNED.id}`;
  await notes.handleNoteButton(viewBtn);
  assert.match(contText(viewBtn.replies[0]), /Never unban/);

  const rmBtn = baseIx(AUTHOR, true);
  rmBtn.customId = `note:act:remove:${BANNED.id}`;
  await notes.handleNoteButton(rmBtn);
  const menu = contMenu(rmBtn.replies[0]);
  assert.strictEqual(menu.custom_id, `note:rm:${BANNED.id}`);
  const rmPick = baseIx(AUTHOR, true);
  rmPick.customId = `note:rm:${BANNED.id}`;
  rmPick.values = ['1'];
  await notes.handleNoteRemoveSelect(rmPick);
  assert.match(contText(rmPick.updates[0]), /Removed note #1/);
  assert.strictEqual(storedNotes(BANNED.id).length, 0);
  assert.deepStrictEqual(modLogDeletes, ['post1'], 'the note post came down too');
});

test('button door: the picker carries a Banned users button that opens the same ban menu', async () => {
  resetWorld([{ user: BANNED, reason: 'Scam links' }]);
  const tap = baseIx(AUTHOR, true);
  await notes.openNotesPicker(tap);
  assert.strictEqual(contRows(tap.replies[0]).length, 2, 'person picker row + banned row');
  const btn = contRows(tap.replies[0])[1].components[0];
  assert.strictEqual(btn.custom_id, 'note:banned');

  const click = baseIx(AUTHOR, true);
  click.customId = 'note:banned';
  await notes.handleNoteButton(click);
  const menu = contMenu(click.replies[0]);
  assert.strictEqual(menu.custom_id, 'note:bansel');
  assert.strictEqual(menu.options[0].value, BANNED.id);

  const badClick = baseIx(NONSTAFF, false);
  badClick.customId = 'note:banned';
  await notes.handleNoteButton(badClick);
  assert.match(badClick.replies[0].content, /for staff/);
  assert.strictEqual(badClick.replies[0].components, undefined, 'no ban list for non-staff');
});

test('banned with text typed in the command: Add after the pick saves it, no popup', async () => {
  resetWorld([{ user: BANNED, reason: 'Scam links in clan chat' }]);
  const cmd = baseIx(AUTHOR, true);
  cmd.options = {
    getSubcommand: () => 'banned',
    getUser: () => null,
    getString: (name) => (name === 'note' ? 'Banned for scam links. Never unban.' : null),
    getAttachment: () => null,
  };
  await notes.noteCommand(cmd);
  assert.ok(cmd.replies[0].components, 'the ban list still shows');

  const pick = baseIx(AUTHOR, true);
  pick.customId = 'note:bansel';
  pick.values = [BANNED.id];
  await notes.handleBanSelect(pick);

  const addBtn = baseIx(AUTHOR, true);
  addBtn.customId = `note:act:add:${BANNED.id}`;
  await notes.handleNoteButton(addBtn);
  assert.strictEqual(addBtn.modal, null, 'no popup — the typed text saves directly');
  assert.match(addBtn.replies[0].content, /Note #1 saved for badactor#0005\./);
  assert.strictEqual(storedNotes(BANNED.id)[0].text, 'Banned for scam links. Never unban.');
  assert.strictEqual(modLogPosts.length, 1, 'the copy posted to Mod-And-Notes');

  // The stash is spent: a second Add (button door) opens the modal.
  const addBtn2 = baseIx(AUTHOR, true);
  addBtn2.customId = `note:act:add:${BANNED.id}`;
  await notes.handleNoteButton(addBtn2);
  assert.ok(addBtn2.modal, 'with no typed text waiting, Add opens the modal as usual');
});

test('the router sends note:bansel picks to the notes handler', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  assert.ok(src.includes("interaction.customId === 'note:bansel'"), 'ban select route present');
  assert.ok(src.includes('handleBanSelect'), 'handler imported and routed');
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nnote-banned-tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
