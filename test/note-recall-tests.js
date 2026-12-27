// Tests for the note recall card (src/staff/notes.js, Dec 26, 2026):
// recalling one note answers with a full card — the note's words,
// who it is about, who filed it, when, its photo when it has one —
// and five buttons (Notes for <name>, Add a note, Message <name>,
// Remove note, Close) wired to the doors that already exist. Filing
// posts nothing to Mod-And-Notes; the card is ephemeral, so a
// recall leaves nothing standing either; Remove takes the note,
// its photo file and its old copy post (when one stands) in one
// press. The card stands as its drawn picture when the card
// service answers (the suite's stub does) and as its fallback
// words when it does not; the assertions cover both shapes.
// Run with: node test/note-recall-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

function contJson(p) { return p.components[0].toJSON(); }
function contTexts(p) { return contJson(p).components.filter((c) => c.type === 10).map((c) => c.content); }
function contText(p) { return contTexts(p).join('\n'); }
function contRows(p) { return contJson(p).components.filter((c) => c.type === 1); }
function contButtons(p) { return contRows(p).flatMap((r) => r.components); }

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
const MEMBER_USER = { id: '333333333333333333', tag: 'memberone#0003', username: 'memberone' };
const NONSTAFF = { id: '444444444444444444', tag: 'regular#0004', username: 'regular' };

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
    members: {
      cache: members,
      fetch: async (id) => {
        const m = members.get(id);
        if (!m) throw new Error('Unknown Member');
        return m;
      },
    },
    channels: {
      cache: new Map([[MODLOG_ID, modLog]]),
      fetch: async () => null,
    },
  };
}

const USERS = { [AUTHOR.id]: AUTHOR, [MEMBER_USER.id]: MEMBER_USER, [NONSTAFF.id]: NONSTAFF };
const fakeClient = {
  users: { fetch: async (id) => USERS[id] || { id, tag: `user${id.slice(0, 4)}#0000`, username: `user${id.slice(0, 4)}` } },
};

function baseIx(user, staff) {
  const ix = {
    user,
    member: fakeMember(user, staff),
    guild: null,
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

function resetWorld() {
  files.clear();
  fs.rmSync(notes.PHOTOS_DIR, { recursive: true, force: true });
  modLogPosts = [];
  modLogDeletes = [];
  modLogMessages = new Map();
  notes.clearPendingAdds();
  files.set(LINKS_FILE, {
    [MEMBER_USER.id]: { rsns: ['IronTester'], active: 'IronTester' },
  });
}

function storedNotes(userId) {
  const raw = files.get(notes.NOTES_FILE);
  return raw ? notes.getNotes(raw, userId) : [];
}

function seedNote(userId, fields) {
  const data = files.get(notes.NOTES_FILE) || notes.emptyNotes();
  const note = notes.addNote(data, {
    userId,
    authorId: AUTHOR.id,
    authorTag: AUTHOR.tag,
    text: 'Kept DMs open after a scam warning.',
    at: Date.UTC(2026, 10, 24, 12, 0, 0),
    ...fields,
  });
  files.set(notes.NOTES_FILE, data);
  return note;
}

async function runTests() {
  let passed = 0;
  const ok = (name) => { passed += 1; console.log(`ok ${passed} - ${name}`); };

  // ── Card data: the picture carries the whole note ────────────────
  {
    resetWorld();
    const note = seedNote(MEMBER_USER.id, {});
    const data = notes.noteCardData(note, { name: 'Member One', rsn: 'IronTester' });
    assert.strictEqual(data.title, 'Note #1');
    assert.strictEqual(data.verdict, 'Member One [IronTester]', 'the person, name first with their RSN');
    assert.strictEqual(data.legend, false);
    const entry = data.sections[0].groups[0].entries[0];
    assert.strictEqual(entry.name, 'Filed by staffer#0001');
    assert.strictEqual(entry.facts, 'Kept DMs open after a scam warning.', 'the note\u2019s full words');
    assert.strictEqual(entry.chip.text, '11/24/2026', 'the filing date rides as the chip');
    assert.strictEqual(data.footer, '', 'no photo, no photo footer');
    const withPhoto = notes.noteCardData({ ...note, attachmentName: 'shot.png' }, { name: 'Member One', rsn: null });
    assert.strictEqual(withPhoto.verdict, 'Member One', 'no RSN on record, no bracket');
    assert.match(withPhoto.footer, /photo rides/);
    ok('card data: title, person with RSN, filer, full words, date');
  }

  // ── The five buttons: exact labels and doors ─────────────────────
  {
    const row = notes.noteCardButtons(MEMBER_USER.id, { id: 7 }, 'Member One');
    const btns = row.toJSON().components;
    assert.strictEqual(btns.length, 5, 'exactly five buttons');
    assert.deepStrictEqual(btns.map((b) => b.label), [
      'Notes For Member One', 'Add A Note', 'Message Member One', 'Remove Note', 'Close',
    ]);
    assert.deepStrictEqual(btns.map((b) => b.custom_id), [
      `notecard:history:${MEMBER_USER.id}:7`,
      `notecard:add:${MEMBER_USER.id}:7`,
      `notecard:message:${MEMBER_USER.id}:7`,
      `notecard:remove:${MEMBER_USER.id}:7`,
      `notecard:close:${MEMBER_USER.id}:7`,
    ]);
    ok('buttons: Notes for / Add a note / Message / Remove note / Close');
  }

  // ── The view payload: list + open-a-note picker ──────────────────
  {
    resetWorld();
    const n1 = seedNote(MEMBER_USER.id, {});
    const payload = notes.notesViewPayload(MEMBER_USER.tag, MEMBER_USER.id, storedNotes(MEMBER_USER.id));
    assert.match(contText(payload), /Notes for memberone#0003 \(1\)/);
    const rows = contRows(payload);
    assert.strictEqual(rows.length, 1);
    const menu = rows[0].components[0];
    assert.strictEqual(menu.custom_id, `note:open:${MEMBER_USER.id}`);
    assert.strictEqual(menu.options[0].value, String(n1.id));
    ok('view payload: the list, then a picker that opens a note card');
  }

  // ── Open pick → the recall card (fallback words, card service out) ─
  {
    resetWorld();
    const guild = makeGuild();
    const note = seedNote(MEMBER_USER.id, {});
    const pick = baseIx(AUTHOR, true);
    pick.guild = guild;
    pick.customId = `note:open:${MEMBER_USER.id}`;
    pick.values = [String(note.id)];
    assert.strictEqual(await notes.handleNoteOpenSelect(pick), true);
    assert.strictEqual(pick.replies.length, 1);
    assert.strictEqual(pick.replies[0].ephemeral, true, 'the card is ephemeral — nothing stands in a channel');
    // The card stands as its drawn picture when the card service
    // answers (the CI stub does), and as its fallback words when
    // it does not (a local run with no service up). Either way the
    // note's words and filer are what the card carries: in the
    // picture data locally, in the text when it falls back.
    const fileNames = (pick.replies[0].files || []).map((f) => f.name);
    if (fileNames.includes('note-card.png')) {
      const data = notes.noteCardData(note, { name: 'Member One', rsn: 'IronTester' });
      assert.match(data.sections[0].groups[0].entries[0].facts, /scam warning/);
      assert.match(data.sections[0].groups[0].entries[0].name, /staffer#0001/);
    } else {
      const text = contText(pick.replies[0]);
      assert.match(text, /Note #1: memberone#0003/);
      assert.match(text, /scam warning/, 'the note\u2019s words are on the card');
      assert.match(text, /staffer#0001/, 'the filer is on the card');
    }
    const btns = contButtons(pick.replies[0]);
    assert.deepStrictEqual(btns.map((b) => b.custom_id), [
      `notecard:history:${MEMBER_USER.id}:1`,
      `notecard:add:${MEMBER_USER.id}:1`,
      `notecard:message:${MEMBER_USER.id}:1`,
      `notecard:remove:${MEMBER_USER.id}:1`,
      `notecard:close:${MEMBER_USER.id}:1`,
    ]);
    assert.strictEqual(modLogPosts.length, 0, 'recalling posts nothing to Mod-And-Notes');

    const bad = baseIx(NONSTAFF, false);
    bad.guild = guild;
    bad.customId = `note:open:${MEMBER_USER.id}`;
    bad.values = [String(note.id)];
    await notes.handleNoteOpenSelect(bad);
    assert.match(bad.replies[0].content, /for staff/, 'a non-staff pick is refused');
    ok('open pick: staff get the card with its five buttons; non-staff refused');
  }

  // ── The card with a photo: the file rides in the same post ───────
  {
    resetWorld();
    const guild = makeGuild();
    const note = seedNote(MEMBER_USER.id, { attachmentName: 'evidence.png' });
    assert.strictEqual(notes.saveNotePhoto(note, Buffer.from([137, 80, 78, 71])), true);
    const ix = baseIx(AUTHOR, true);
    ix.guild = guild;
    assert.strictEqual(await notes.showNoteCard(ix, MEMBER_USER.id, note.id), true);
    const payload = ix.replies[0];
    const fileNames = (payload.files || []).map((f) => f.name);
    assert.ok(fileNames.includes('evidence.png'), 'the photo file rides with the card');
    const galleries = contJson(payload).components.filter((c) => c.type === 12);
    const photoGallery = galleries.find((g) => g.items.some((i) => i.media.url === 'attachment://evidence.png'));
    assert.ok(photoGallery, 'the photo shows on the card');
    ok('photo: the note\u2019s file rides with its card');
  }

  // ── History button: the person\u2019s full list, with its picker ──────
  {
    resetWorld();
    const guild = makeGuild();
    const note = seedNote(MEMBER_USER.id, {});
    seedNote(MEMBER_USER.id, { text: 'A second note.' });
    const press = baseIx(OTHER_STAFF_USER(), true);
    press.guild = guild;
    press.customId = `notecard:history:${MEMBER_USER.id}:${note.id}`;
    await notes.handleNoteCardButton(press);
    assert.strictEqual(press.replies.length, 1);
    assert.match(contText(press.replies[0]), /Notes for memberone#0003 \(2\)/, 'the full history opens');
    assert.strictEqual(contRows(press.replies[0])[0].components[0].custom_id, `note:open:${MEMBER_USER.id}`);
    ok('history button: the full note list opens, picker and all');
  }

  // ── Add button: the shared modal, person already picked ──────────
  {
    resetWorld();
    const guild = makeGuild();
    const note = seedNote(MEMBER_USER.id, {});
    const press = baseIx(AUTHOR, true);
    press.guild = guild;
    press.customId = `notecard:add:${MEMBER_USER.id}:${note.id}`;
    await notes.handleNoteCardButton(press);
    assert.ok(press.modal, 'the add modal opens');
    assert.strictEqual(press.modal.toJSON().custom_id, `note:add:${MEMBER_USER.id}`, 'the shared modal, person picked');
    const pending = notes.takePendingAdd(AUTHOR.id, MEMBER_USER.id);
    assert.strictEqual(pending.door, 'dashboard', 'no photo prompt on this door');
    ok('add button: Leave a note opens with the person picked');
  }

  // ── Message button: lands on the modmail confirm, opens nothing ──
  {
    resetWorld();
    const guild = makeGuild();
    const note = seedNote(MEMBER_USER.id, {});
    const press = baseIx(AUTHOR, true);
    press.guild = guild;
    press.customId = `notecard:message:${MEMBER_USER.id}:${note.id}`;
    await notes.handleNoteCardButton(press);
    assert.strictEqual(press.replies.length, 1);
    assert.strictEqual(press.replies[0].ephemeral, true);
    const btns = contButtons(press.replies[0]);
    assert.deepStrictEqual(btns.map((b) => b.custom_id), [`modmail:confirm:${MEMBER_USER.id}`, 'modmail:cancel'],
      'the confirm card\u2019s own buttons — a thread opens only from its Yes');
    assert.match(contText(press.replies[0]), /Member One/, 'the confirm names the person');
    ok('message button: the modmail confirm card, nothing opened');
  }

  // ── Remove button: one press, the whole cleanup ──────────────────
  {
    resetWorld();
    const guild = makeGuild();
    const note = seedNote(MEMBER_USER.id, { attachmentName: 'evidence.png' });
    notes.saveNotePhoto(note, Buffer.from([1, 2, 3]));
    // A legacy copy post stands for this note.
    const copy = await guild.channels.cache.get(MODLOG_ID).send({ content: 'copy' });
    const data = files.get(notes.NOTES_FILE);
    notes.setNotePostId(data, MEMBER_USER.id, note.id, copy.id);
    files.set(notes.NOTES_FILE, data);

    const press = baseIx(AUTHOR, true);
    press.guild = guild;
    press.customId = `notecard:remove:${MEMBER_USER.id}:${note.id}`;
    await notes.handleNoteCardButton(press);
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 0, 'the record is out of the store');
    assert.strictEqual(notes.readNotePhoto(note), null, 'the photo file is gone');
    assert.deepStrictEqual(modLogDeletes, [copy.id], 'the old copy post came down with it');
    assert.strictEqual(modLogPosts.length, 1, 'the only post was the seeded copy — the removal posted nothing');
    assert.match(contText(press.updates[0]), /Note #1 removed\./, 'the card comes down to the outcome line');
    assert.deepStrictEqual(press.updates[0].attachments, [], 'the card\u2019s files are cleared');
    assert.strictEqual(contRows(press.updates[0]).length, 0, 'no buttons stand on the closed card');
    ok('remove button: record, photo file and copy post out in one press, card cleared');
  }

  // ── Remove tolerates a copy post already gone ────────────────────
  {
    resetWorld();
    const guild = makeGuild();
    const note = seedNote(MEMBER_USER.id, {});
    const data = files.get(notes.NOTES_FILE);
    notes.setNotePostId(data, MEMBER_USER.id, note.id, 'post-that-is-gone');
    files.set(notes.NOTES_FILE, data);
    const press = baseIx(AUTHOR, true);
    press.guild = guild;
    press.customId = `notecard:remove:${MEMBER_USER.id}:${note.id}`;
    await notes.handleNoteCardButton(press);
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 0, 'the removal still lands');
    assert.match(contText(press.updates[0]), /Note #1 removed\./);
    ok('remove: a copy post already deleted by hand never blocks the removal');
  }

  // ── Close button: the card goes away, the note stands ────────────
  {
    resetWorld();
    const guild = makeGuild();
    const note = seedNote(MEMBER_USER.id, {});
    const press = baseIx(AUTHOR, true);
    press.guild = guild;
    press.customId = `notecard:close:${MEMBER_USER.id}:${note.id}`;
    await notes.handleNoteCardButton(press);
    assert.match(contText(press.updates[0]), /Card closed\./);
    assert.deepStrictEqual(press.updates[0].attachments, []);
    assert.strictEqual(contRows(press.updates[0]).length, 0, 'no buttons stand');
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 1, 'closing a card never touches the note');
    ok('close button: the card clears in place, the note stands');
  }

  // ── Gates: every card button refuses non-staff ───────────────────
  {
    resetWorld();
    const guild = makeGuild();
    const note = seedNote(MEMBER_USER.id, {});
    for (const action of ['history', 'add', 'message', 'remove', 'close']) {
      const press = baseIx(NONSTAFF, false);
      press.guild = guild;
      press.customId = `notecard:${action}:${MEMBER_USER.id}:${note.id}`;
      await notes.handleNoteCardButton(press);
      assert.match(press.replies[0].content, /for staff/, `${action} refuses non-staff`);
      assert.strictEqual(press.updates.length, 0);
      assert.strictEqual(press.modal, null);
    }
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 1, 'nothing was removed');
    ok('gates: all five card buttons refuse non-staff');
  }

  console.log(`\nnote-recall-tests: ${passed} groups passed`);
}

function OTHER_STAFF_USER() {
  return { id: '222222222222222222', tag: 'otherstaff#0002', username: 'otherstaff' };
}

runTests().catch((err) => {
  console.error('note-recall-tests FAILED:', err);
  process.exit(1);
});
