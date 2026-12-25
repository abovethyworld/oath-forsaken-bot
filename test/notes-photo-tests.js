// Tests for staff-note photos (src/staff/notes.js, Dec 11, 2026): a note
// can carry one photo on BOTH doors. Slash door: the optional photo
// attachment on /note add is stashed when the modal opens and
// consumed by the modal submit. Button door: after the note saves,
// the staffer is prompted to post the photo as their next message in
// the Staff Controls thread; the bot takes it, deletes their
// message, and re-uploads the file onto the note's own Mod-And-Notes
// post (never the original CDN link). Non-images and oversize files
// are refused politely and the note still saves text-only. /note
// view names the photo; /note remove takes post + photo down.
// Run with: node test/notes-photo-tests.js
// Stubs only: in-memory JSON store, fake guild/channel/interactions,
// a stubbed global fetch for the attachment download. No Discord, no
// real data/ writes.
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
const MEMBER_USER = { id: '333333333333333333', tag: 'memberone#0003', username: 'memberone' };
const STRANGER = { id: '555555555555555555', tag: 'stranger#0005', username: 'stranger' };

// ─── Fake Discord surface ───────────────────────────────────────────
let modLogPosts = [];
let modLogDeletes = [];
let modLogEdits = [];
let modLogMessages = new Map();
let fetchCalls = [];

const realFetch = global.fetch;

function stubFetchOk() {
  fetchCalls = [];
  global.fetch = async (url) => {
    fetchCalls.push(url);
    return { ok: true, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer };
  };
}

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
  const modLog = {
    id: MODLOG_ID,
    send: async (payload) => {
      const msg = { id: `post${modLogPosts.length + 1}`, ...payload };
      modLogPosts.push(msg);
      modLogMessages.set(msg.id, {
        id: msg.id,
        delete: async () => { modLogDeletes.push(msg.id); modLogMessages.delete(msg.id); },
        edit: async (p) => { modLogEdits.push({ id: msg.id, payload: p }); return { id: msg.id, ...p }; },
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

const USERS = { [AUTHOR.id]: AUTHOR, [MEMBER_USER.id]: MEMBER_USER };
const fakeClient = {
  users: {
    fetch: async (id) => USERS[id] || { id, tag: `user${id.slice(0, 4)}#0000` },
  },
};

function makeSlashAdd({ user, staff, attachment, text }) {
  const ix = {
    user,
    member: fakeMember(user, staff),
    guild: null,
    guildId: 'guild1',
    options: {
      getSubcommand: () => 'add',
      getUser: (name) => (name === 'member' ? MEMBER_USER : null),
      getString: (name) => (name === 'note' ? (text || 'A note.') : null),
      getAttachment: (name) => (name === 'photo' ? attachment : null),
    },
    replies: [],
    modal: null,
    deferredWith: null,
    reply: async (payload) => { ix.replies.push(payload); return payload; },
    deferReply: async (p) => { ix.deferredWith = p; },
    editReply: async (p) => { ix.replies.push(p); return p; },
    showModal: async (modal) => { ix.modal = modal; },
    client: fakeClient,
  };
  return ix;
}

function makeSubmit({ user, staff, text, channel }) {
  const submit = {
    user,
    member: fakeMember(user, staff),
    guild: null,
    guildId: 'guild1',
    customId: `note:add:${MEMBER_USER.id}`,
    fields: { getTextInputValue: (id) => (id === 'text' ? text : '') },
    channel: channel || null,
    replies: [],
    followUps: [],
    deferredWith: null,
    reply: async (p) => { submit.replies.push(p); },
    deferReply: async (p) => { submit.deferredWith = p; },
    editReply: async (p) => { submit.replies.push(p); },
    followUp: async (p) => { submit.followUps.push(p); return p; },
    client: fakeClient,
  };
  return submit;
}

// A fake Staff Controls thread whose awaitMessages applies the
// watcher's filter to the given candidate messages, like Discord's
// collector would.
function fakeThread(candidates) {
  return {
    id: 'staff-controls-thread',
    awaitMessages: async ({ filter, max }) => {
      const col = new Collection();
      for (const m of candidates.filter(filter).slice(0, max || 1)) col.set(m.id, m);
      return col;
    },
  };
}

function photoMessage({ author, name, contentType, size }) {
  const att = {
    id: 'att1',
    name,
    url: 'https://cdn.example.test/' + name,
    size: size == null ? 2048 : size,
    contentType,
  };
  const msg = {
    id: 'msg' + Math.random().toString(36).slice(2, 8),
    author,
    attachments: new Collection([[att.id, att]]),
    deleted: false,
    delete: async () => { msg.deleted = true; },
  };
  return msg;
}

async function flush(times = 12) {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setImmediate(r));
}

function resetWorld() {
  files.clear();
  modLogPosts = [];
  modLogDeletes = [];
  modLogEdits = [];
  modLogMessages = new Map();
  fetchCalls = [];
  notes.clearPendingAdds();
  notes.clearPendingPhotoPrompts();
  global.fetch = realFetch;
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

  // ── Stash: consumed once, expires when abandoned ─────────────────
  {
    resetWorld();
    notes.setPendingAdd(AUTHOR.id, MEMBER_USER.id, { door: 'slash', attachment: { name: 'a.png' } });
    const first = notes.takePendingAdd(AUTHOR.id, MEMBER_USER.id);
    assert.strictEqual(first.attachment.name, 'a.png');
    assert.strictEqual(notes.takePendingAdd(AUTHOR.id, MEMBER_USER.id), null, 'a stash is consumed once');
    notes.setPendingAdd(AUTHOR.id, MEMBER_USER.id, {
      door: 'slash',
      attachment: { name: 'old.png' },
      at: Date.now() - notes.PENDING_ADD_TTL_MS - 1,
    });
    assert.strictEqual(notes.takePendingAdd(AUTHOR.id, MEMBER_USER.id), null, 'an abandoned stash expires');
    assert.strictEqual(notes.takePendingAdd(STRANGER.id, MEMBER_USER.id), null, 'stashes are keyed by author');
    ok('stash: keyed by author + target, consumed once, expires');
  }

  // ── Image check: content type, extension fallback, refusal ───────
  {
    assert.strictEqual(notes.isImageAttachment({ name: 'x.png', contentType: 'image/png' }), true);
    assert.strictEqual(notes.isImageAttachment({ name: 'x.jpg', contentType: 'image/jpeg' }), true);
    assert.strictEqual(notes.isImageAttachment({ name: 'x.webp', contentType: null }), true, 'extension fallback');
    assert.strictEqual(notes.isImageAttachment({ name: 'x.pdf', contentType: 'application/pdf' }), false);
    assert.strictEqual(notes.isImageAttachment({ name: 'x.png', contentType: 'application/pdf' }), false, 'a lying extension does not beat the content type');
    assert.strictEqual(notes.isImageAttachment(null), false);
    ok('image check: png/jpg/gif/webp by content type or extension only');
  }

  // ── Slash door: photo rides the post, record names the file ──────
  // (Dec 19, 2026 amendment: the command saves directly — the text
  // is an option on the command, no modal, no submit step.)
  {
    resetWorld();
    stubFetchOk();
    const guild = makeGuild();
    const att = { name: 'evidence.png', url: 'https://cdn.example.test/evidence.png', size: 4096, contentType: 'image/png' };
    const ix = makeSlashAdd({ user: AUTHOR, staff: true, attachment: att, text: 'Photo note.' });
    ix.guild = guild;
    await notes.noteCommand(ix);
    assert.strictEqual(ix.modal, null, 'no modal on the command door anymore');
    assert.deepStrictEqual(fetchCalls, ['https://cdn.example.test/evidence.png'], 'the original file was downloaded once');
    assert.ok(ix.deferredWith && ix.deferredWith.ephemeral, 'the reply was deferred while the photo downloaded');
    assert.match(ix.replies[0].content, /Note #1 saved/);
    assert.match(ix.replies[0].content, /Photo attached: evidence\.png/);

    assert.strictEqual(modLogPosts.length, 1);
    const post = modLogPosts[0];
    assert.ok(Array.isArray(post.files) && post.files.length === 1, 'the file was re-uploaded onto the note post');
    assert.strictEqual(post.files[0].name, 'evidence.png');
    assert.deepStrictEqual(post.allowedMentions, { parse: [] }, 'the post still pings nobody');
    const gallery = contJson(post).components.find((c) => c.type === 12);
    assert.strictEqual(gallery.items[0].media.url, 'attachment://evidence.png', 'the post renders the re-uploaded file');

    const stored = storedNotes(MEMBER_USER.id);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].attachmentName, 'evidence.png', 'the record names the photo');
    assert.strictEqual(stored[0].postId, 'post1');
    ok('slash door: photo re-uploaded onto the note post, record names the file');
  }

  // ── View names the photo; remove takes post + photo down ─────────
  {
    const guild = makeGuild();
    const view = {
      user: AUTHOR,
      member: fakeMember(AUTHOR, true),
      guild,
      guildId: 'guild1',
      options: {
        getSubcommand: () => 'view',
        getUser: () => MEMBER_USER,
      },
      replies: [],
      reply: async (p) => { view.replies.push(p); },
      client: fakeClient,
    };
    await notes.noteCommand(view);
    const viewText = contText(view.replies[0]);
    assert.match(viewText, /Photo attached: evidence\.png/, 'view says a photo is attached and names it');
    assert.match(viewText, /Mod-And-Notes/, 'view points at the post');

    // Remove (Dec 19, 2026 shape): the command answers with the
    // picker; the pick itself runs the removal.
    const rm = {
      user: AUTHOR,
      member: fakeMember(AUTHOR, true),
      guild,
      guildId: 'guild1',
      options: {
        getSubcommand: () => 'remove',
        getUser: () => MEMBER_USER,
      },
      replies: [],
      reply: async (p) => { rm.replies.push(p); },
      client: fakeClient,
    };
    await notes.noteCommand(rm);
    const menu = contMenu(rm.replies[0]);
    assert.strictEqual(menu.custom_id, `note:rm:${MEMBER_USER.id}`);
    assert.strictEqual(menu.options[0].value, '1');
    const pick = {
      user: AUTHOR,
      member: fakeMember(AUTHOR, true),
      guild,
      guildId: 'guild1',
      customId: `note:rm:${MEMBER_USER.id}`,
      values: ['1'],
      updates: [],
      update: async (p) => { pick.updates.push(p); },
      reply: async (p) => { pick.updates.push(p); },
      client: fakeClient,
    };
    await notes.handleNoteRemoveSelect(pick);
    assert.match(contText(pick.updates[0]), /Removed note #1/);
    assert.deepStrictEqual(modLogDeletes, ['post1'], 'removing the note deletes the post — the photo dies with it');
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 0);
    ok('view + remove: the photo is named in view and dies with the post');
  }

  // ── Slash door: a non-image is refused, the note still saves ─────
  {
    resetWorld();
    stubFetchOk();
    const guild = makeGuild();
    const att = { name: 'log.pdf', url: 'https://cdn.example.test/log.pdf', size: 100, contentType: 'application/pdf' };
    const ix = makeSlashAdd({ user: AUTHOR, staff: true, attachment: att, text: 'Text survives.' });
    ix.guild = guild;
    await notes.noteCommand(ix);
    assert.match(ix.replies[0].content, /Note #1 saved/);
    assert.match(ix.replies[0].content, /only image files/, 'the refusal is explained');
    assert.strictEqual(fetchCalls.length, 0, 'a non-image is never downloaded');
    assert.strictEqual(modLogPosts[0].files, undefined, 'no file on the post');
    assert.strictEqual(storedNotes(MEMBER_USER.id)[0].attachmentName, null, 'the record claims no photo');
    ok('slash door: non-image refused politely, note saves text-only');
  }

  // ── Slash door: an oversize photo is refused with the reason ─────
  {
    resetWorld();
    stubFetchOk();
    const guild = makeGuild();
    const att = {
      name: 'huge.png',
      url: 'https://cdn.example.test/huge.png',
      size: notes.MAX_PHOTO_BYTES + 1,
      contentType: 'image/png',
    };
    const ix = makeSlashAdd({ user: AUTHOR, staff: true, attachment: att, text: 'Big file note.' });
    ix.guild = guild;
    await notes.noteCommand(ix);
    assert.match(ix.replies[0].content, /Note #1 saved/);
    assert.match(ix.replies[0].content, /25 MB upload limit/, 'the size reason is given');
    assert.strictEqual(fetchCalls.length, 0, 'an oversize file is never downloaded');
    assert.strictEqual(storedNotes(MEMBER_USER.id)[0].attachmentName, null);
    ok('slash door: oversize photo refused with the reason, note saves');
  }

  // ── Button door: prompt, photo posted, taken and attached ────────
  {
    resetWorld();
    stubFetchOk();
    const guild = makeGuild();
    // Open the add modal through the button flow (stashes the door).
    const addBtn = {
      user: AUTHOR,
      member: fakeMember(AUTHOR, true),
      guild,
      guildId: 'guild1',
      customId: `note:act:add:${MEMBER_USER.id}`,
      replies: [],
      modal: null,
      reply: async (p) => { addBtn.replies.push(p); },
      showModal: async (m) => { addBtn.modal = m; },
      client: fakeClient,
    };
    await notes.handleNoteButton(addBtn);
    assert.ok(addBtn.modal, 'Add opens the shared modal');

    const theirPhoto = photoMessage({ author: AUTHOR, name: 'shot.jpg', contentType: 'image/jpeg' });
    // The thread holds the photo until the test releases it, so the
    // armed state can be checked before the watcher completes.
    let releasePhoto;
    const thread = {
      id: 'staff-controls-thread',
      awaitMessages: async ({ filter }) => {
        await new Promise((r) => { releasePhoto = r; });
        const col = new Collection();
        if (filter(theirPhoto)) col.set(theirPhoto.id, theirPhoto);
        return col;
      },
    };
    const submit = makeSubmit({ user: AUTHOR, staff: true, text: 'Button note.', channel: thread });
    submit.guild = guild;
    await notes.handleNoteModal(submit);
    assert.match(submit.replies[0].content, /Note #1 saved/);
    assert.match(submit.replies[0].content, /post it as your next message here within 2 minutes/, 'the prompt is given');
    assert.strictEqual(notes.hasPendingPhotoPrompt(AUTHOR.id), true, 'the watcher is armed');
    assert.strictEqual(modLogPosts[0].files, undefined, 'the note post starts text-only');

    releasePhoto();
    await flush();
    assert.strictEqual(theirPhoto.deleted, true, "the staffer's message was taken down after the grab");
    assert.strictEqual(modLogEdits.length, 1, 'the note post was edited to carry the photo');
    assert.strictEqual(modLogEdits[0].id, 'post1');
    assert.strictEqual(modLogEdits[0].payload.files[0].name, 'shot.jpg');
    assert.strictEqual(modLogEdits[0].payload.components[0].toJSON().components.find((c) => c.type === 12).items[0].media.url, 'attachment://shot.jpg');
    assert.strictEqual(storedNotes(MEMBER_USER.id)[0].attachmentName, 'shot.jpg', 'the record names the photo');
    assert.strictEqual(submit.followUps.length, 1);
    assert.match(submit.followUps[0].content, /Photo attached to note #1/);
    assert.strictEqual(submit.followUps[0].ephemeral, true, 'the confirmation is private');
    assert.strictEqual(notes.hasPendingPhotoPrompt(AUTHOR.id), false, 'the prompt is spent');
    ok('button door: prompt → photo posted → message deleted → re-uploaded onto the note post');
  }

  // ── Button door: someone else's message is not the photo ─────────
  {
    resetWorld();
    stubFetchOk();
    const guild = makeGuild();
    notes.setPendingAdd(AUTHOR.id, MEMBER_USER.id, { door: 'button', attachment: null });
    const strangersPhoto = photoMessage({ author: STRANGER, name: 'nope.png', contentType: 'image/png' });
    const thread = fakeThread([strangersPhoto]);
    const submit = makeSubmit({ user: AUTHOR, staff: true, text: 'Waiting note.', channel: thread });
    submit.guild = guild;
    await notes.handleNoteModal(submit);
    await flush();
    assert.strictEqual(strangersPhoto.deleted, false, "another member's message is untouched");
    assert.strictEqual(modLogEdits.length, 0, 'nothing was attached');
    assert.strictEqual(submit.followUps.length, 0, 'no noise');
    assert.strictEqual(storedNotes(MEMBER_USER.id)[0].attachmentName, null);
    ok("button door: only the prompting staffer's message counts");
  }

  // ── Button door: timeout is silent, the note stands ──────────────
  {
    resetWorld();
    const guild = makeGuild();
    notes.setPendingAdd(AUTHOR.id, MEMBER_USER.id, { door: 'button', attachment: null });
    const thread = fakeThread([]);
    const submit = makeSubmit({ user: AUTHOR, staff: true, text: 'No photo coming.', channel: thread });
    submit.guild = guild;
    await notes.handleNoteModal(submit);
    await flush();
    assert.strictEqual(submit.followUps.length, 0, 'a timeout says nothing');
    assert.strictEqual(modLogEdits.length, 0);
    assert.strictEqual(storedNotes(MEMBER_USER.id).length, 1, 'the note stands');
    assert.strictEqual(storedNotes(MEMBER_USER.id)[0].attachmentName, null);
    assert.strictEqual(notes.hasPendingPhotoPrompt(AUTHOR.id), false);
    ok('button door: the window closing is silent, the note stands text-only');
  }

  // ── Button door: a non-image post is refused, message kept ───────
  {
    resetWorld();
    stubFetchOk();
    const guild = makeGuild();
    notes.setPendingAdd(AUTHOR.id, MEMBER_USER.id, { door: 'button', attachment: null });
    const doc = photoMessage({ author: AUTHOR, name: 'notes.txt', contentType: 'text/plain' });
    const thread = fakeThread([doc]);
    const submit = makeSubmit({ user: AUTHOR, staff: true, text: 'Doc note.', channel: thread });
    submit.guild = guild;
    await notes.handleNoteModal(submit);
    await flush();
    assert.strictEqual(submit.followUps.length, 1);
    assert.match(submit.followUps[0].content, /not an image/, 'the refusal is explained');
    assert.strictEqual(doc.deleted, false, 'a refused file is not deleted');
    assert.strictEqual(modLogEdits.length, 0);
    assert.strictEqual(storedNotes(MEMBER_USER.id)[0].attachmentName, null);
    ok('button door: a non-image post is refused and left in place');
  }

  // ── One prompt per staffer: a new one supersedes the old ─────────
  {
    resetWorld();
    stubFetchOk();
    const guild = makeGuild();
    let releaseFirst;
    const firstThread = {
      id: 'thread-first',
      awaitMessages: () => new Promise((resolve) => { releaseFirst = resolve; }),
    };
    const ix1 = makeSubmit({ user: AUTHOR, staff: true, text: 'x', channel: firstThread });
    ix1.guild = guild;
    assert.strictEqual(notes.startPhotoPrompt({ interaction: ix1, userId: MEMBER_USER.id, noteId: 41 }), true);
    const secondThread = fakeThread([]);
    const ix2 = makeSubmit({ user: AUTHOR, staff: true, text: 'y', channel: secondThread });
    ix2.guild = guild;
    assert.strictEqual(notes.startPhotoPrompt({ interaction: ix2, userId: MEMBER_USER.id, noteId: 42 }), true);
    await flush();
    // The first watcher's message finally arrives — too late, it was
    // superseded, so it must not attach or confirm anything.
    const latePhoto = photoMessage({ author: AUTHOR, name: 'late.png', contentType: 'image/png' });
    releaseFirst(new Collection([[latePhoto.id, latePhoto]]));
    await flush();
    assert.strictEqual(latePhoto.deleted, false, 'a superseded watcher never grabs the message');
    assert.strictEqual(ix1.followUps.length, 0, 'a superseded watcher stays silent');
    assert.strictEqual(modLogEdits.length, 0);
    ok('prompts: one per staffer — a new prompt supersedes the old');
  }

  console.log(`\nnotes-photo-tests: ${passed} groups passed`);
}

runTests().catch((err) => {
  global.fetch = realFetch;
  console.error('notes-photo-tests FAILED:', err);
  process.exit(1);
});
