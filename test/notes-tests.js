// Tests for the staff notes system (src/staff/notes.js, Dec 11, 2026):
// private per-member notes built to the Dec 3, 2026 design — /note
// add/view/remove, staff-only both ways, notes keyed to Discord ID,
// every note saved with author + timestamp in the bot's own data
// file, and a copy posted to Mod-And-Notes on add. The member
// search (Discord names + linked RSNs, pasted ID) is the button
// door's resolver since Dec 19, 2026, when the slash door came
// back on Discord's person picker with a select-menu remove.
// Run with: node test/notes-tests.js
// Stubs only: in-memory JSON store in place of the data files, fake
// guild/channel/interactions. No Discord, no real data/ writes.
const assert = require('node:assert');
// Surface 8 (new card style): a reply payload carries one container;
// its type-10 parts are the texts, its type-1 parts the rows.
function contJson(p) { return p.components[0].toJSON(); }
function contTexts(p) { return contJson(p).components.filter((c) => c.type === 10).map((c) => c.content); }
function contText(p) { return contTexts(p).join('\n'); }
function contRows(p) { return contJson(p).components.filter((c) => c.type === 1); }
function contMenu(p) { return contRows(p)[0].components[0]; }

const path = require('node:path');

// In-memory files in place of the real store's disk reads/writes.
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
const LINKS_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');

const AUTHOR = { id: '111111111111111111', tag: 'staffer#0001', username: 'staffer' };
const OTHER_STAFF = { id: '222222222222222222', tag: 'otherstaff#0002', username: 'otherstaff' };
const MEMBER_USER = { id: '333333333333333333', tag: 'memberone#0003', username: 'memberone' };
const NONSTAFF = { id: '444444444444444444', tag: 'regular#0004', username: 'regular' };

// ─── Fake Discord surface ───────────────────────────────────────────
let modLogPosts = [];
let modLogDeletes = [];
let modLogMessages = new Map();

function fakeMember(user, staff, displayName) {
  return {
    id: user.id,
    user,
    displayName: displayName || user.tag.split('#')[0],
    roles: { cache: new Collection(staff ? [[STAFF_ROLE, { id: STAFF_ROLE }]] : []) },
    permissions: { has: () => false },
  };
}

function makeGuild() {
  const members = new Map();
  const add = (m) => members.set(m.id, m);
  add(fakeMember(AUTHOR, true));
  add(fakeMember(OTHER_STAFF, true));
  add(fakeMember(MEMBER_USER, false, 'Member One'));
  add(fakeMember(NONSTAFF, false));
  const modLog = {
    id: MODLOG_ID,
    send: async (payload) => {
      const msg = { id: `post${modLogPosts.length + 1}`, ...payload };
      modLogPosts.push(msg);
      modLogMessages.set(msg.id, {
        id: msg.id,
        delete: async () => { modLogDeletes.push(msg.id); modLogMessages.delete(msg.id); },
      });
      return msg;
    },
    messages: {
      fetch: async (id) => modLogMessages.get(id) || null,
    },
  };
  return {
    id: 'guild1',
    members: { cache: members },
    channels: {
      cache: new Map([[MODLOG_ID, modLog]]),
      fetch: async () => null,
    },
  };
}

const USERS = { [AUTHOR.id]: AUTHOR, [OTHER_STAFF.id]: OTHER_STAFF, [MEMBER_USER.id]: MEMBER_USER, [NONSTAFF.id]: NONSTAFF };
const fakeClient = {
  users: {
    fetch: async (id) => USERS[id] || { id, tag: `user${id.slice(0, 4)}#0000` },
  },
};

// The slash door (Dec 19, 2026 shape): the member comes from
// Discord's person picker, so the fake's getUser returns the user
// object for the given id. Name/RSN resolution is the button
// door's path and is covered directly in the resolution block.
function makeInteraction({ user, staff, subcommand, memberQuery, noteText }) {
  const ix = {
    user,
    member: fakeMember(user, staff),
    guild: null, // set by caller
    guildId: 'guild1',
    options: {
      getSubcommand: () => subcommand,
      getUser: (name) => (name === 'member' ? USERS[memberQuery] || null : null),
      getString: (name) => (name === 'note' ? (noteText ?? 'A note.') : null),
      getAttachment: () => null,
    },
    replies: [],
    modal: null,
    reply: async (payload) => { ix.replies.push(payload); return payload; },
    showModal: async (modal) => { ix.modal = modal; },
    client: fakeClient,
  };
  return ix;
}

function makeRemovePick({ user, staff, targetId, noteId }) {
  const pick = {
    user,
    member: fakeMember(user, staff),
    guild: null, // set by caller
    guildId: 'guild1',
    customId: `note:rm:${targetId}`,
    values: [String(noteId)],
    updates: [],
    update: async (p) => { pick.updates.push(p); },
    reply: async (p) => { pick.updates.push(p); },
    client: fakeClient,
  };
  return pick;
}

function makeModalSubmit({ user, staff, targetId, text }) {
  const submit = {
    user,
    member: fakeMember(user, staff),
    guild: null,
    guildId: 'guild1',
    customId: `note:add:${targetId}`,
    fields: { getTextInputValue: (id) => (id === 'text' ? text : '') },
    replies: [],
    reply: async (p) => { submit.replies.push(p); },
    client: fakeClient,
  };
  return submit;
}

function resetWorld() {
  files.clear();
  modLogPosts = [];
  modLogDeletes = [];
  modLogMessages = new Map();
  // Link record: MEMBER_USER plays as "IronTester".
  files.set(LINKS_FILE, {
    [MEMBER_USER.id]: { rsns: ['IronTester'], active: 'IronTester' },
  });
}

function storedNotes(userId) {
  const raw = files.get(notes.NOTES_FILE);
  return raw ? notes.getNotes(raw, userId) : [];
}

async function runTests() {
  let passed = 0;
  const ok = (name) => { passed += 1; console.log(`ok ${passed} - ${name}`); };

  // ── Pure storage: add/get/remove persist per member ──────────────
  {
    const data = notes.emptyNotes();
    const n1 = notes.addNote(data, { userId: MEMBER_USER.id, authorId: AUTHOR.id, authorTag: AUTHOR.tag, text: 'First note', at: 1000 });
    const n2 = notes.addNote(data, { userId: MEMBER_USER.id, authorId: OTHER_STAFF.id, authorTag: OTHER_STAFF.tag, text: 'Second note', at: 2000 });
    const n3 = notes.addNote(data, { userId: NONSTAFF.id, authorId: AUTHOR.id, authorTag: AUTHOR.tag, text: 'Other member', at: 3000 });
    assert.strictEqual(n1.id, 1);
    assert.strictEqual(n2.id, 2);
    assert.strictEqual(n3.id, 3, 'ids are global, never reused per member');
    assert.strictEqual(notes.getNotes(data, MEMBER_USER.id).length, 2);
    assert.strictEqual(notes.getNotes(data, NONSTAFF.id).length, 1);
    assert.strictEqual(notes.getNotes(data, '999999999999999999').length, 0);
    const removed = notes.removeNote(data, MEMBER_USER.id, 1);
    assert.strictEqual(removed.text, 'First note');
    assert.strictEqual(notes.getNotes(data, MEMBER_USER.id).length, 1);
    assert.strictEqual(notes.removeNote(data, MEMBER_USER.id, 99), null);
    assert.strictEqual(notes.setNotePostId(data, MEMBER_USER.id, 2, 'postX'), true);
    assert.strictEqual(notes.getNotes(data, MEMBER_USER.id)[0].postId, 'postX');
    ok('storage: notes persist per member with author, timestamp and stable ids');
  }

  // ── Resolution: ID, Discord name, RSN, ambiguity, no match ───────
  {
    const links = { [MEMBER_USER.id]: { rsns: ['Iron_Tester'], active: 'Iron_Tester' } };
    const membersById = {
      [MEMBER_USER.id]: { username: 'memberone', displayName: 'Member One' },
      [NONSTAFF.id]: { username: 'regular', displayName: 'Regular Rick' },
    };
    assert.strictEqual(notes.resolveMemberQuery(MEMBER_USER.id, links, membersById).status, 'id');
    assert.strictEqual(notes.resolveMemberQuery('memberone', links, membersById).userId, MEMBER_USER.id);
    assert.strictEqual(notes.resolveMemberQuery('Iron_Tester', links, membersById).userId, MEMBER_USER.id, 'resolves by linked RSN');
    assert.strictEqual(notes.resolveMemberQuery('iron tester', links, membersById).userId, MEMBER_USER.id, 'RSN folding matches underscores/spaces');
    assert.strictEqual(notes.resolveMemberQuery('Regular Rick', links, membersById).userId, NONSTAFF.id, 'unlinked member resolves by Discord name');
    assert.strictEqual(notes.resolveMemberQuery('nobody by this name', links, membersById).status, 'none');
    assert.strictEqual(notes.resolveMemberQuery('r', links, membersById).status, 'many', 'a loose partial match asks for an exact name');
    ok('resolution: pasted ID, Discord name, linked RSN, ambiguity and no-match');
  }

  // ── Gates: non-staff refused add, view, remove and modal submit ──
  {
    resetWorld();
    const guild = makeGuild();
    for (const subcommand of ['add', 'view', 'remove']) {
      const ix = makeInteraction({ user: NONSTAFF, staff: false, subcommand, memberQuery: MEMBER_USER.id });
      ix.guild = guild;
      await notes.noteCommand(ix);
      assert.strictEqual(ix.replies.length, 1);
      assert.match(ix.replies[0].content, /for staff/);
      assert.strictEqual(ix.modal, null, 'no modal for non-staff');
    }
    const badSubmit = makeModalSubmit({ user: NONSTAFF, staff: false, targetId: MEMBER_USER.id, text: 'sneaky' });
    badSubmit.guild = guild;
    await notes.handleNoteModal(badSubmit);
    assert.match(badSubmit.replies[0].content, /for staff/);
    assert.strictEqual(files.has(notes.NOTES_FILE), false, 'nothing was stored');
    assert.strictEqual(modLogPosts.length, 0, 'nothing was posted');
    ok('gates: non-staff are refused add, view, remove and the modal submit');
  }

  // ── Add flow: the command saves at once (Dec 19, 2026 amendment —
  // text typed in the command, no popup); the modal submit is the
  // button door's path onto the same save ─────────────────────────
  {
    resetWorld();
    const guild = makeGuild();
    const ix = makeInteraction({
      user: AUTHOR, staff: true, subcommand: 'add', memberQuery: MEMBER_USER.id,
      noteText: 'Kept DMs open after a scam warning.',
    });
    ix.guild = guild;
    await notes.noteCommand(ix);
    assert.strictEqual(ix.modal, null, 'the command door opens no modal anymore');
    assert.match(ix.replies[0].content, /Note #1 saved/);
    assert.strictEqual(modLogPosts.length, 1, 'the note was posted to Mod-And-Notes');
    const post = modLogPosts[0];
    assert.deepStrictEqual(post.allowedMentions, { parse: [] }, 'the channel post pings nobody');
    const postText = contText(post);
    assert.match(postText, /## Note #1: memberone#0003/);
    assert.match(postText, /scam warning/);

    const stored = storedNotes(MEMBER_USER.id);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].authorId, AUTHOR.id);
    assert.ok(stored[0].at > 0, 'the note carries a timestamp');
    assert.strictEqual(stored[0].postId, 'post1', 'the channel post id is kept on the note');
    ok('add: the command saves the note and posts a copy to Mod-And-Notes');
  }

  // ── View: staff see the history, answered from data ──────────────
  {
    const guild = makeGuild();
    const ix = makeInteraction({ user: OTHER_STAFF, staff: true, subcommand: 'view', memberQuery: MEMBER_USER.id });
    ix.guild = guild;
    await notes.noteCommand(ix);
    assert.strictEqual(ix.replies.length, 1);
    assert.strictEqual(ix.replies[0].ephemeral, true, 'view answers privately');
    const viewText = contText(ix.replies[0]);
    assert.match(viewText, /Notes for memberone#0003 \(1\)/);
    assert.match(viewText, /#1/);
    assert.match(viewText, /staffer#0001/, 'the author shows on the note');
    assert.match(viewText, /scam warning/);
    ok('view: staff see the note history, answered ephemerally');
  }

  // ── Remove: note and its channel post come down, nothing posts ──
  {
    const guild = makeGuild();
    const ix = makeInteraction({ user: AUTHOR, staff: true, subcommand: 'remove', memberQuery: MEMBER_USER.id });
    ix.guild = guild;
    await notes.noteCommand(ix);
    const menu = contMenu(ix.replies[0]);
    assert.strictEqual(menu.custom_id, `note:rm:${MEMBER_USER.id}`, 'remove answers with the note picker');
    const pick = makeRemovePick({ user: AUTHOR, staff: true, targetId: MEMBER_USER.id, noteId: 1 });
    pick.guild = guild;
    const postsBefore = modLogPosts.length;
    await notes.handleNoteRemoveSelect(pick);
    assert.match(contText(pick.updates[0]), /Removed note #1/);
    assert.deepStrictEqual(modLogDeletes, ['post1'], 'removing the note deletes its channel post');
    assert.strictEqual(modLogPosts.length, postsBefore, 'a removal posts nothing to the log channel');
    assert.ok(!modLogPosts.some((p) => /removed by/.test(String(p.content || ''))), 'no removal notice stands in the log');
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 0);

    const again = makeInteraction({ user: AUTHOR, staff: true, subcommand: 'remove', memberQuery: MEMBER_USER.id });
    again.guild = guild;
    await notes.noteCommand(again);
    assert.match(again.replies[0].content, /has no notes/);
    ok('remove: takes the note and its channel post down, posts nothing');
  }

  // ── The channel post is a copy, never the storage ────────────────
  {
    const guild = makeGuild();
    const submit = makeModalSubmit({ user: AUTHOR, staff: true, targetId: MEMBER_USER.id, text: 'Second note, channel copy lost.' });
    submit.guild = guild;
    await notes.handleNoteModal(submit);
    const stored = storedNotes(MEMBER_USER.id);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].id, 2, 'ids keep counting after a removal');
    // The channel post is deleted by hand; the note must survive.
    modLogMessages.delete(stored[0].postId);
    const ix = makeInteraction({ user: AUTHOR, staff: true, subcommand: 'view', memberQuery: MEMBER_USER.id });
    ix.guild = guild;
    await notes.noteCommand(ix);
    assert.match(contText(ix.replies[0]), /channel copy lost/, 'view answers from the data file even with the post gone');
    // And removing it still works with no post to delete.
    const rm = makeInteraction({ user: AUTHOR, staff: true, subcommand: 'remove', memberQuery: MEMBER_USER.id });
    rm.guild = guild;
    await notes.noteCommand(rm);
    const pick = makeRemovePick({ user: AUTHOR, staff: true, targetId: MEMBER_USER.id, noteId: 2 });
    pick.guild = guild;
    await notes.handleNoteRemoveSelect(pick);
    assert.match(contText(pick.updates[0]), /Removed note #2/);
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 0);
    ok('storage wins: a deleted channel post never loses the note');
  }

  console.log(`\nnotes-tests: ${passed} groups passed`);
}

runTests().catch((err) => {
  console.error('notes-tests FAILED:', err);
  process.exit(1);
});
