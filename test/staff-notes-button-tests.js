// Tests for the Staff Controls Notes button flow (Dec 11, 2026):
// the Notes button on the Staff Controls panel opens a member-query
// modal, resolves the member with the same matcher /note uses, and
// hands back Add / View / Remove action buttons wired to the SAME
// notes store, add modal, view embed and removal as the slash
// command — no parallel implementation. Staff-gated at every step.
// Run with: node test/staff-notes-button-tests.js
// Stubs only: in-memory JSON store in place of the data files, fake
// guild/channel/interactions. No Discord, no real data/ writes.
const assert = require('node:assert');
const path = require('node:path');

// In-memory files in place of the real store's disk reads/writes.
// Installed before notes.js and staff-controls.js load.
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
const notes = require('../src/notes');
const staffControls = require('../src/staff-controls');
const config = require('../src/config');

const STAFF_ROLE = config.roles.staff[0];
const MODLOG_ID = config.channels.modLog;
const LINKS_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');

const AUTHOR = { id: '111111111111111111', tag: 'staffer#0001', username: 'staffer' };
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
  add(fakeMember(MEMBER_USER, false, 'Member One'));
  add(fakeMember(NONSTAFF, false, 'Regular Rick'));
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

const USERS = { [AUTHOR.id]: AUTHOR, [MEMBER_USER.id]: MEMBER_USER, [NONSTAFF.id]: NONSTAFF };
const fakeClient = {
  users: {
    fetch: async (id) => USERS[id] || { id, tag: `user${id.slice(0, 4)}#0000` },
  },
};

function baseIx({ user, staff }) {
  const ix = {
    user,
    member: fakeMember(user, staff),
    guild: null, // set by caller
    guildId: 'guild1',
    client: fakeClient,
    replies: [],
    modal: null,
    reply: async (payload) => { ix.replies.push(payload); return payload; },
    showModal: async (modal) => { ix.modal = modal; },
    deferReply: async () => {},
    editReply: async (payload) => { ix.replies.push(payload); return payload; },
  };
  return ix;
}

const panelTap = (opts, customId) => {
  const ix = baseIx(opts);
  ix.customId = customId;
  return ix;
};

const pickSubmit = (opts, query) => {
  const ix = baseIx(opts);
  ix.customId = 'note:pick';
  ix.fields = { getTextInputValue: (id) => (id === 'member' ? query : '') };
  return ix;
};

const actButton = (opts, action, targetId) => {
  const ix = baseIx(opts);
  ix.customId = `note:act:${action}:${targetId}`;
  return ix;
};

const modalSubmit = (opts, customId, fieldId, value) => {
  const ix = baseIx(opts);
  ix.customId = customId;
  ix.fields = { getTextInputValue: (id) => (id === fieldId ? value : '') };
  return ix;
};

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

function buttonIds(payload) {
  if (!payload || !payload.components) return [];
  return payload.components.flatMap((row) => row.toJSON().components.map((c) => c.custom_id));
}

async function runTests() {
  let passed = 0;
  const ok = (name) => { passed += 1; console.log(`ok ${passed} - ${name}`); };

  // ── Panel: the Notes button and its line are on Staff Controls ───
  {
    const rows = staffControls.buildButtons().map((r) => r.toJSON());
    const comps = rows.flatMap((r) => r.components);
    const notesBtn = comps.find((c) => c.custom_id === 'sctl:notes');
    assert.ok(notesBtn, 'the panel carries the sctl:notes button');
    assert.strictEqual(notesBtn.label, 'Notes');
    const embed = staffControls.buildEmbed().toJSON();
    assert.ok(embed.description.includes('Notes - Add or read staff notes on a member.'), 'the panel carries the Notes line');
    ok('panel: Notes button and its line are on Staff Controls');
  }

  // ── Panel gate: a non-staff tap is refused, no modal ─────────────
  {
    resetWorld();
    const guild = makeGuild();
    const ix = panelTap({ user: NONSTAFF, staff: false }, 'sctl:notes');
    ix.guild = guild;
    await staffControls.handleStaffControlsButton(ix);
    assert.strictEqual(ix.replies.length, 1);
    assert.strictEqual(ix.replies[0].content, staffControls.TEXT.staffOnly);
    assert.strictEqual(ix.replies[0].ephemeral, true);
    assert.strictEqual(ix.modal, null, 'no modal for non-staff');
    ok('panel gate: non-staff tap refused, no picker opens');
  }

  // ── Panel tap (staff): the member-query modal opens ──────────────
  {
    const guild = makeGuild();
    const ix = panelTap({ user: AUTHOR, staff: true }, 'sctl:notes');
    ix.guild = guild;
    await staffControls.handleStaffControlsButton(ix);
    assert.ok(ix.modal, 'staff tap opens the picker modal');
    assert.strictEqual(ix.modal.data.custom_id, 'note:pick');
    ok('panel tap: staff get the member-query modal');
  }

  // ── Picker gate: a non-staff submit is refused, nothing happens ──
  {
    const guild = makeGuild();
    const ix = pickSubmit({ user: NONSTAFF, staff: false }, 'IronTester');
    ix.guild = guild;
    const handled = await notes.handleNoteModal(ix);
    assert.strictEqual(handled, true);
    assert.match(ix.replies[0].content, /for staff/);
    assert.strictEqual(buttonIds(ix.replies[0]).length, 0, 'no action buttons for non-staff');
    assert.strictEqual(files.has(notes.NOTES_FILE), false, 'nothing was stored');
    assert.strictEqual(modLogPosts.length, 0, 'nothing was posted');
    ok('picker gate: non-staff submit refused before anything is shown');
  }

  // ── Picker: a linked RSN resolves to the action buttons ──────────
  {
    const guild = makeGuild();
    const ix = pickSubmit({ user: AUTHOR, staff: true }, 'IronTester');
    ix.guild = guild;
    await notes.handleNoteModal(ix);
    assert.strictEqual(ix.replies.length, 1);
    assert.strictEqual(ix.replies[0].ephemeral, true, 'the picker answer is private');
    assert.match(ix.replies[0].content, /memberone#0003/);
    assert.deepStrictEqual(buttonIds(ix.replies[0]), [
      `note:act:add:${MEMBER_USER.id}`,
      `note:act:view:${MEMBER_USER.id}`,
      `note:act:remove:${MEMBER_USER.id}`,
    ]);
    ok('picker: a linked RSN resolves to Add / View / Remove buttons');
  }

  // ── Picker: ambiguity and no-match answer like /note does ────────
  {
    const guild = makeGuild();
    const many = pickSubmit({ user: AUTHOR, staff: true }, 'r');
    many.guild = guild;
    await notes.handleNoteModal(many);
    assert.match(many.replies[0].content, /matches more than one member/);
    assert.strictEqual(buttonIds(many.replies[0]).length, 0, 'no action buttons on ambiguity');

    const none = pickSubmit({ user: AUTHOR, staff: true }, 'nobody by this name');
    none.guild = guild;
    await notes.handleNoteModal(none);
    assert.match(none.replies[0].content, /No member matches/);
    assert.strictEqual(buttonIds(none.replies[0]).length, 0);
    ok('picker: ambiguity asks for an exact name; no-match says so');
  }

  // ── Add through the buttons: same modal, same store + post ───────
  {
    const guild = makeGuild();
    const addBtn = actButton({ user: AUTHOR, staff: true }, 'add', MEMBER_USER.id);
    addBtn.guild = guild;
    await notes.handleNoteButton(addBtn);
    assert.ok(addBtn.modal, 'Add opens a modal');
    assert.strictEqual(addBtn.modal.data.custom_id, `note:add:${MEMBER_USER.id}`, 'the SAME add modal /note uses');

    const submit = modalSubmit({ user: AUTHOR, staff: true }, `note:add:${MEMBER_USER.id}`, 'text', 'Button-flow note.');
    submit.guild = guild;
    await notes.handleNoteModal(submit);
    assert.match(submit.replies[0].content, /Note #1 saved/);
    const stored = storedNotes(MEMBER_USER.id);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].text, 'Button-flow note.');
    assert.strictEqual(modLogPosts.length, 1, 'the note posted to Mod-And-Notes');
    assert.strictEqual(stored[0].postId, 'post1');
    ok('add: the button flow stores and posts through the /note path');
  }

  // ── View through the buttons: same embed, ephemeral ──────────────
  {
    const guild = makeGuild();
    const viewBtn = actButton({ user: AUTHOR, staff: true }, 'view', MEMBER_USER.id);
    viewBtn.guild = guild;
    await notes.handleNoteButton(viewBtn);
    assert.strictEqual(viewBtn.replies.length, 1);
    assert.strictEqual(viewBtn.replies[0].ephemeral, true);
    const embedJson = viewBtn.replies[0].embeds[0].toJSON();
    assert.match(embedJson.title, /Notes for memberone#0003 \(1\)/);
    assert.match(embedJson.description, /Button-flow note\./);

    const emptyBtn = actButton({ user: AUTHOR, staff: true }, 'view', NONSTAFF.id);
    emptyBtn.guild = guild;
    await notes.handleNoteButton(emptyBtn);
    assert.match(emptyBtn.replies[0].content, /has no notes\./);
    ok('view: the button flow answers with the /note view embed, privately');
  }

  // ── Action-button gate: non-staff refused on every action ────────
  {
    const guild = makeGuild();
    for (const action of ['add', 'view', 'remove']) {
      const ix = actButton({ user: NONSTAFF, staff: false }, action, MEMBER_USER.id);
      ix.guild = guild;
      const handled = await notes.handleNoteButton(ix);
      assert.strictEqual(handled, true);
      assert.match(ix.replies[0].content, /for staff/);
      assert.strictEqual(ix.modal, null, `no modal for non-staff (${action})`);
      assert.strictEqual(ix.replies[0].embeds, undefined, 'no notes shown to non-staff');
    }
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 1, 'the stored note is untouched');
    ok('action gate: non-staff refused on add, view and remove');
  }

  // ── Remove through the buttons: number modal, same removal ───────
  {
    const guild = makeGuild();
    const rmBtn = actButton({ user: AUTHOR, staff: true }, 'remove', MEMBER_USER.id);
    rmBtn.guild = guild;
    await notes.handleNoteButton(rmBtn);
    assert.ok(rmBtn.modal, 'Remove opens a modal');
    assert.strictEqual(rmBtn.modal.data.custom_id, `note:remove:${MEMBER_USER.id}`);

    const bad = modalSubmit({ user: AUTHOR, staff: true }, `note:remove:${MEMBER_USER.id}`, 'number', 'abc');
    bad.guild = guild;
    await notes.handleNoteModal(bad);
    assert.match(bad.replies[0].content, /is not a note number/);
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 1, 'a bad number removes nothing');

    const missing = modalSubmit({ user: AUTHOR, staff: true }, `note:remove:${MEMBER_USER.id}`, 'number', '99');
    missing.guild = guild;
    await notes.handleNoteModal(missing);
    assert.match(missing.replies[0].content, /No note #99/);
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 1);

    const submit = modalSubmit({ user: AUTHOR, staff: true }, `note:remove:${MEMBER_USER.id}`, 'number', '1');
    submit.guild = guild;
    await notes.handleNoteModal(submit);
    assert.match(submit.replies[0].content, /Removed note #1 for memberone#0003\./);
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 0);
    assert.deepStrictEqual(modLogDeletes, ['post1'], 'the channel post came down with the note');
    const audit = modLogPosts[modLogPosts.length - 1];
    assert.match(audit.content, /Note #1 for memberone#0003 removed by staffer#0001/);
    ok('remove: the button flow removes the note, its post, and audits it');
  }

  console.log(`\nstaff-notes-button-tests: ${passed} groups passed`);
}

runTests().catch((err) => {
  console.error('staff-notes-button-tests FAILED:', err);
  process.exit(1);
});
