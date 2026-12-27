// Tests for the Mod-And-Notes dashboard (src/staff/modnotes-dashboard.js,
// Dec 26, 2026, the owner's order "Now build the system"):
//  - the counts math over the notes store: the 7-day window, the
//    AutoMod split (the notes sync files every block as a note
//    authored "AutoMod"), the standing total, the
//    most-notes-standing order, and the newest-five order — all
//    read from the ONE store the notes module keeps, through its
//    own doors;
//  - the render shape (the panel split, Dec 26, 2026): the newest
//    notes lead as rows — name first, the note's first words, who
//    filed it, the date — the totals shrink to one small line at
//    the bottom, View notes stands first in the button row, and
//    no raw Discord ids as text anywhere on the card;
//  - the Leave a note flow: button → native user picker → the
//    shared note:add modal → the note files through saveNoteNow
//    with the pressing staffer as author, its copy post in
//    Mod-And-Notes, text only (no photo prompt on this door);
//  - the View notes flow: button → picker → the /note view shape,
//    ephemeral;
//  - the standing post: the boot ensure posts it pinned, edits it
//    in place after, takes the legacy guide card down, and the
//    signature-guarded refresh re-renders on an add and on a
//    removal while leaving an unmoved card alone;
//  - the header post (Dec 26, 2026, the owner's correction "You
//    removed my headers"): a kept post above the dashboard —
//    posted from the shipped art when missing (the dashboard
//    re-posts under it), never deleted, order restored when it
//    stands below the dashboard, and no pin notice left standing
//    after any pin in the pass.
// Run with: node test/modnotes-dashboard-tests.js
// Stubs only: in-memory JSON store in place of the data files, fake
// guild/channel/interactions. No Discord, no real data/ writes.
const assert = require('node:assert');
const path = require('node:path');

// In-memory files in place of the real store's disk reads/writes.
// Installed before notes.js and modnotes-dashboard.js load.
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
const dash = require('../src/staff/modnotes-dashboard');
const config = require('../src/config');

// The card service door, stubbed: cardUp decides whether the
// picture fetch answers (the cc-checklist-v2 tests' pattern). It
// starts down, so the standing groups below run on the text
// fallback exactly as they did before the picture build.
let cardUp = false;
require('../src/cards/showoff').fetchCard = async () => (cardUp ? Buffer.from([137, 80, 78, 71]) : null);

const STAFF_ROLE = config.roles.staff[0];
const MODLOG_ID = config.channels.modLog;
const GUILD = config.guildId;
const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 11, 26, 17, 0, 0);

const AUTHOR = { id: '111111111111111111', tag: 'staffer', username: 'staffer' };
const MEMBER_ONE = { id: '333333333333333333', tag: 'memberone', username: 'memberone' };
const MEMBER_TWO = { id: '444444444444444444', tag: 'membertwo', username: 'membertwo' };
const NONSTAFF = { id: '555555555555555555', tag: 'regular', username: 'regular' };
const BANNED = { id: '666666666666666666', tag: 'bannedone', username: 'bannedone' };

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function contTexts(p) {
  return p.components[0].toJSON().components.filter((c) => c.type === 10).map((c) => c.content);
}
function contRows(p) {
  return p.components[0].toJSON().components.filter((c) => c.type === 1);
}

// ─── Fake Discord surface ───────────────────────────────────────────
function fakeMember(user, staff, displayName) {
  return {
    id: user.id,
    user,
    displayName: displayName || user.username,
    roles: { cache: new Collection(staff ? [[STAFF_ROLE, { id: STAFF_ROLE }]] : []) },
    permissions: { has: () => false },
  };
}

const BOT_ID = '999999999999999999';
let modLogPosts; let modLogMessages; let modLogEdits; let modLogPins; let modLogDeletes; let modLogClock;
function makeModLog() {
  return {
    id: MODLOG_ID,
    guild: null, // set by makeGuild
    send: async (payload) => {
      const msg = {
        id: `post${modLogPosts.length + 1}`,
        type: 0,
        author: { id: BOT_ID },
        createdTimestamp: ++modLogClock,
        payload,
        components: payload && payload.components ? payload.components.map((c) => c.toJSON()) : [],
        pinned: false,
        edit: async (p) => {
          modLogEdits.push({ id: msg.id, payload: p });
          msg.payload = p;
          msg.components = p && p.components ? p.components.map((c) => c.toJSON()) : [];
          return msg;
        },
        pin: async () => {
          msg.pinned = true;
          modLogPins.push(msg.id);
          // Discord answers a pin with a system post in the channel;
          // the fake stands one up the same way (type 6, authored by
          // the pinning account) so the cleanup can be watched.
          const notice = {
            id: `notice-${msg.id}`,
            type: 6,
            author: { id: BOT_ID },
            createdTimestamp: ++modLogClock,
            pinned: false,
            delete: async () => { modLogDeletes.push(notice.id); modLogMessages.delete(notice.id); },
          };
          modLogMessages.set(notice.id, notice);
        },
        delete: async () => { modLogDeletes.push(msg.id); modLogMessages.delete(msg.id); },
      };
      modLogPosts.push(msg);
      modLogMessages.set(msg.id, msg);
      return msg;
    },
    messages: {
      fetch: async (idOrOptions) => {
        if (idOrOptions && typeof idOrOptions === 'object') {
          const all = [...modLogMessages.values()];
          const limit = idOrOptions.limit || all.length;
          return new Map(all.slice(-limit).map((m) => [m.id, m]));
        }
        const m = modLogMessages.get(idOrOptions);
        if (!m) { const e = new Error('Unknown Message'); e.code = 10008; throw e; }
        return m;
      },
    },
  };
}

function makeGuild(modLog) {
  const members = new Map();
  const add = (m) => members.set(m.id, m);
  add(fakeMember(AUTHOR, true, 'Staffer'));
  add(fakeMember(MEMBER_ONE, false, 'Member One'));
  add(fakeMember(MEMBER_TWO, false, 'Member Two'));
  add(fakeMember(NONSTAFF, false, 'Regular Rick'));
  const guild = {
    id: GUILD,
    members: { cache: members, fetch: async () => null },
    channels: {
      cache: new Map([[MODLOG_ID, modLog]]),
      fetch: async () => null,
    },
  };
  modLog.guild = guild;
  return guild;
}

const USERS = { [BANNED.id]: BANNED };
const fakeClientFor = (modLog) => ({
  user: { id: BOT_ID },
  channels: { fetch: async (id) => (id === MODLOG_ID ? modLog : null) },
  users: { fetch: async (id) => USERS[id] || null },
  guilds: { cache: new Map() },
});

function baseIx({ user, staff, guild, client }) {
  const ix = {
    user,
    member: fakeMember(user, staff),
    guild,
    guildId: GUILD,
    client,
    replies: [],
    modal: null,
    reply: async (payload) => { ix.replies.push(payload); return payload; },
    update: async (payload) => { ix.replies.push(payload); return payload; },
    showModal: async (modal) => { ix.modal = modal; },
    deferReply: async () => {},
    editReply: async (payload) => { ix.replies.push(payload); return payload; },
  };
  return ix;
}

function resetWorld() {
  files.clear();
  modLogPosts = [];
  modLogMessages = new Map();
  modLogEdits = [];
  modLogPins = [];
  modLogDeletes = [];
  modLogClock = 0;
  notes.clearPendingAdds();
  dash._setLastSig(null);
}

function seedNotes(data) {
  files.set(notes.NOTES_FILE, data);
}
function readNotes() {
  return files.get(notes.NOTES_FILE) || notes.emptyNotes();
}

async function runTests() {
  // ---- 1. counts math: the window and the AutoMod split ----------------------
  {
    resetWorld();
    const data = notes.emptyNotes();
    const add = (userId, authorTag, at) => notes.addNote(data, {
      userId, authorId: authorTag === 'AutoMod' ? null : AUTHOR.id, authorTag, text: 'x', at,
    });
    add(MEMBER_ONE.id, 'staffer', NOW - DAY); // in window, staff
    add(MEMBER_ONE.id, 'AutoMod', NOW - 2 * DAY); // in window, block
    add(MEMBER_TWO.id, 'AutoMod', NOW - 7 * DAY); // exactly at the edge: in
    add(MEMBER_TWO.id, 'AutoMod', NOW - 7 * DAY - 1); // 1ms too old: out
    add(MEMBER_TWO.id, 'staffer', NOW - 30 * DAY); // standing, out of window
    const stats = dash.computeDashboard(data, NOW);
    assert.strictEqual(stats.weekNotes, 3, 'three notes inside the 7-day window');
    assert.strictEqual(stats.weekBlocks, 2, 'two of them are AutoMod blocks');
    assert.strictEqual(stats.total, 5, 'every standing note counts toward the total');
    ok('counts: 7-day window with an inclusive edge, AutoMod split out of the same store');
  }

  // ---- 2. most standing + newest five -----------------------------------------
  {
    resetWorld();
    const data = notes.emptyNotes();
    const add = (userId, at, text) => notes.addNote(data, {
      userId, authorId: AUTHOR.id, authorTag: 'staffer', text: text || 'x', at,
    });
    // MEMBER_TWO: 3 standing, MEMBER_ONE: 3 standing (newer newest), BANNED: 1.
    add(MEMBER_TWO.id, NOW - 20 * DAY, 'old two');
    add(MEMBER_ONE.id, NOW - 19 * DAY, 'old one');
    add(MEMBER_TWO.id, NOW - 18 * DAY);
    add(MEMBER_ONE.id, NOW - 17 * DAY);
    add(MEMBER_TWO.id, NOW - 16 * DAY);
    add(MEMBER_ONE.id, NOW - 15 * DAY, 'newest one');
    add(BANNED.id, NOW - 14 * DAY, 'the banned note');
    const stats = dash.computeDashboard(data, NOW);
    assert.deepStrictEqual(stats.top.map((p) => [p.userId, p.count]),
      [[MEMBER_ONE.id, 3], [MEMBER_TWO.id, 3], [BANNED.id, 1]],
      'tied counts break by whose newest note is newer');
    assert.deepStrictEqual(stats.newest.map(({ note }) => note.id), [7, 6, 5, 4, 3],
      'newest five across everyone, filing order (id) newest first');
    assert.strictEqual(stats.newest[0].userId, BANNED.id);
    const empty = dash.computeDashboard(notes.emptyNotes(), NOW);
    assert.deepStrictEqual([empty.weekNotes, empty.weekBlocks, empty.top, empty.newest], [0, 0, [], []]);
    ok('lists: most standing capped and ordered, newest five by id, empty store reads as zeros');
  }

  // ---- 3. first words ---------------------------------------------------------
  {
    assert.strictEqual(dash.firstWords('  hello\n\n  world  '), 'hello world');
    const long = dash.firstWords('a'.repeat(100));
    assert.strictEqual(long.length, 60);
    assert.ok(long.endsWith('…'));
    ok('first words: whitespace folded, long notes cut with an ellipsis');
  }

  // ---- 4. render shape ----------------------------------------------------------
  {
    resetWorld();
    const data = notes.emptyNotes();
    notes.addNote(data, { userId: MEMBER_ONE.id, authorId: null, authorTag: 'AutoMod', text: 'Blocked by the word rules', at: NOW - DAY });
    notes.addNote(data, { userId: MEMBER_ONE.id, authorId: AUTHOR.id, authorTag: 'staffer', text: 'Warned about caps in clan chat', at: NOW });
    const stats = dash.computeDashboard(data, NOW);
    const names = new Map([[MEMBER_ONE.id, 'Member One']]);
    const p = dash.dashboardPayload(stats, (id) => names.get(id) || null);
    const texts = contTexts(p);
    assert.strictEqual(texts[0], '## Mod and Notes');
    assert.ok(texts[1].includes('**Newest notes**'), 'the newest notes lead the card');
    assert.ok(texts[1].includes('Member One · Warned about caps in clan chat · filed by staffer · '),
      'newest line: name, first words, who filed it, date');
    assert.ok(texts[1].includes('filed by AutoMod'), 'an AutoMod filing names its filer too');
    assert.ok(texts[1].indexOf('Warned') < texts[1].indexOf('Blocked'), 'newest first inside the list');
    assert.ok(!texts.join('\n').includes('Most notes standing'), 'the standing section gave way');
    const small = texts[texts.length - 1];
    assert.ok(small.startsWith('-# '), 'the totals ride as one small line');
    assert.ok(small.includes('2 notes on file'), 'the total note count in the small line');
    assert.ok(small.includes('Notes filed in the last 7 days: **2**'), 'the week count in the small line');
    assert.ok(small.includes('AutoMod blocks in the last 7 days: **1**'), 'the block count beside it');
    const btns = contRows(p)[0].components;
    assert.deepStrictEqual(btns.map((b) => [b.custom_id, b.label]),
      [['moddash:view', 'View notes'], ['moddash:add', 'Leave a note']],
      'View notes stands first: looking a person up is the main use');
    assert.deepStrictEqual(btns.map((b) => b.style), [2, 2], 'both buttons are grey (the owner\'s colour ruling, Dec 27, 2026)');
    assert.deepStrictEqual(p.allowedMentions, { parse: [] }, 'the card never pings');
    const whole = texts.join('\n');
    assert.ok(!whole.includes(MEMBER_ONE.id) && !whole.includes(AUTHOR.id), 'no raw Discord ids as text');
    // An unresolved name falls back to words, never the id.
    const p2 = dash.dashboardPayload(stats, () => null);
    assert.ok(contTexts(p2)[1].includes('A former member · Warned about caps in clan chat'));
    ok('render: newest rows lead with filers, totals in the small line, View notes first, no ids, no pings');
  }

  // ---- 5. the hub jump target ---------------------------------------------------
  {
    resetWorld();
    assert.strictEqual(dash.dashboardPostUrl(GUILD),
      `https://discord.com/channels/${GUILD}/${MODLOG_ID}`, 'no stored post: the channel');
    files.set(dash.STATE_FILE, { postId: '999999999999999999' });
    assert.strictEqual(dash.dashboardPostUrl(GUILD),
      `https://discord.com/channels/${GUILD}/${MODLOG_ID}/999999999999999999`, 'stored post: the post itself');
    ok('hub link: channel until the dashboard stands, then the dashboard post');
  }

  // ---- 6. leave a note: button, picker, modal, filing ---------------------------
  {
    resetWorld();
    const modLog = makeModLog();
    const guild = makeGuild(modLog);
    const client = fakeClientFor(modLog);

    // Non-staff press: refused, nothing opens.
    const bad = baseIx({ user: NONSTAFF, staff: false, guild, client });
    bad.customId = 'moddash:add';
    assert.strictEqual(await dash.handleDashboardButton(bad), true);
    assert.ok(bad.replies[0].content.includes('staff'), 'non-staff press refused');

    // Staff press: the native picker, ephemeral.
    const press = baseIx({ user: AUTHOR, staff: true, guild, client });
    press.customId = 'moddash:add';
    assert.strictEqual(await dash.handleDashboardButton(press), true);
    assert.strictEqual(press.replies.length, 1);
    assert.strictEqual(press.replies[0].ephemeral, true, 'the picker is ephemeral');
    const menu = contRows(press.replies[0])[0].components[0];
    assert.strictEqual(menu.custom_id, 'moddash:pickadd');
    assert.strictEqual(menu.type, 5, 'a native user select, never a typed id');

    // The pick: the shared note:add modal opens for the picked person.
    const pick = baseIx({ user: AUTHOR, staff: true, guild, client });
    pick.customId = 'moddash:pickadd';
    pick.values = [MEMBER_ONE.id];
    assert.strictEqual(await dash.handleDashboardAddSelect(pick), true);
    assert.ok(pick.modal, 'the modal opened');
    assert.strictEqual(pick.modal.toJSON().custom_id, `note:add:${MEMBER_ONE.id}`, 'the shared add modal');
    const pending = notes.takePendingAdd(AUTHOR.id, MEMBER_ONE.id);
    assert.strictEqual(pending.door, 'dashboard', 'the pending add is stamped for this door (text only, no photo prompt)');
    notes.setPendingAdd(AUTHOR.id, MEMBER_ONE.id, { door: 'dashboard', attachment: null });

    // The submit: files through the notes module's own modal door.
    const submit = baseIx({ user: AUTHOR, staff: true, guild, client });
    submit.customId = `note:add:${MEMBER_ONE.id}`;
    submit.fields = { getTextInputValue: (id) => (id === 'text' ? 'Dashboard note about caps' : '') };
    assert.strictEqual(await notes.handleNoteModal(submit), true);
    const stored = readNotes();
    const list = notes.getNotes(stored, MEMBER_ONE.id);
    assert.strictEqual(list.length, 1, 'the note stands in the store');
    assert.strictEqual(list[0].authorId, AUTHOR.id, 'authored by the pressing staffer');
    assert.strictEqual(list[0].authorTag, AUTHOR.tag);
    assert.strictEqual(list[0].text, 'Dashboard note about caps');
    assert.strictEqual(modLogPosts.length, 0, 'no copy posts to Mod-And-Notes');
    assert.strictEqual(list[0].postId, null, 'the note carries no channel copy');
    const confirm = submit.replies.map((r) => r.content || '').join(' ');
    assert.ok(confirm.includes(`Note #${list[0].id} saved`), 'the staffer gets the save line');
    assert.ok(!confirm.includes('post it as your next message'), 'no photo prompt on this door');
    ok('leave a note: picker → shared modal → filed through addNote with the staffer as author, nothing posted');
  }

  // ---- 7. view notes: button, picker, the /note view shape ----------------------
  {
    resetWorld();
    const modLog = makeModLog();
    const guild = makeGuild(modLog);
    const client = fakeClientFor(modLog);
    const data = notes.emptyNotes();
    notes.addNote(data, { userId: MEMBER_ONE.id, authorId: AUTHOR.id, authorTag: 'staffer', text: 'First note', at: NOW - DAY });
    notes.addNote(data, { userId: MEMBER_ONE.id, authorId: AUTHOR.id, authorTag: 'staffer', text: 'Second note', at: NOW });
    seedNotes(data);

    const press = baseIx({ user: AUTHOR, staff: true, guild, client });
    press.customId = 'moddash:view';
    assert.strictEqual(await dash.handleDashboardButton(press), true);
    const menu = contRows(press.replies[0])[0].components[0];
    assert.strictEqual(menu.custom_id, 'moddash:pickview');
    assert.strictEqual(menu.type, 5, 'the view picker is the native user select too');

    const pick = baseIx({ user: AUTHOR, staff: true, guild, client });
    pick.customId = 'moddash:pickview';
    pick.values = [MEMBER_ONE.id];
    assert.strictEqual(await dash.handleDashboardViewSelect(pick), true);
    assert.strictEqual(pick.replies[0].ephemeral, true, 'the view is ephemeral');
    const text = contTexts(pick.replies[0]).join('\n');
    assert.ok(text.includes('Notes for memberone (2)'), 'the /note view shape, same words');
    assert.ok(text.indexOf('Second note') < text.indexOf('First note'), 'newest first');

    const empty = baseIx({ user: AUTHOR, staff: true, guild, client });
    empty.customId = 'moddash:pickview';
    empty.values = [MEMBER_TWO.id];
    assert.strictEqual(await dash.handleDashboardViewSelect(empty), true);
    assert.ok(empty.replies[0].content.includes('has no notes.'));
    ok('view notes: picker → the standing notes in the /note view shape, ephemeral');
  }

  // ---- 8. the standing posts: header + dashboard ensure, guide migration, refresh ---
  {
    resetWorld();
    const modLog = makeModLog();
    makeGuild(modLog);
    const client = fakeClientFor(modLog);
    // The legacy guide card and a note copy stand in the channel.
    const guide = await modLog.send({ content: 'guide' });
    guide.id = dash.LEGACY_GUIDE_POST_ID;
    modLogMessages.set(guide.id, guide);
    const copy = await modLog.send({ content: 'a note copy' });
    modLogPosts = []; // only the dashboard's own posts count from here

    assert.strictEqual(await dash.ensureModnotesDashboard(client), true);
    assert.strictEqual(modLogPosts.length, 2, 'the header posted, then the dashboard under it');
    const headerMsg = modLogPosts[0];
    const dashMsg = modLogPosts[1];
    assert.strictEqual(headerMsg.pinned, true, 'the header stands pinned');
    assert.strictEqual(headerMsg.payload.files.length, 1, 'the header is the shipped art, one attachment');
    assert.strictEqual(headerMsg.payload.files[0].name, 'Mod-And-Notes-Card-v13.png');
    assert.ok(headerMsg.createdTimestamp < dashMsg.createdTimestamp, 'the header stands above the dashboard');
    assert.strictEqual(dashMsg.pinned, true, 'the dashboard stands pinned');
    assert.strictEqual(dash.loadState().postId, dashMsg.id, 'the post id is stored');
    assert.strictEqual(dash.loadState().headerPostId, headerMsg.id, 'the header post id is stored');
    assert.ok(modLogDeletes.includes(dash.LEGACY_GUIDE_POST_ID), 'the guide card came down');
    assert.ok(!modLogDeletes.includes(copy.id), 'the note copy below was never touched');
    assert.ok(![...modLogMessages.values()].some((m) => m.type === 6), 'no pin notice left standing');
    assert.ok(contTexts(dashMsg.payload).join('\n').includes('Notes filed in the last 7 days: **0**'));

    // Second ensure: both stand in order — the dashboard edits in
    // place, no new post of either kind.
    assert.strictEqual(await dash.ensureModnotesDashboard(client), true);
    assert.strictEqual(modLogPosts.length, 2, 'no duplicate dashboard, no duplicate header');
    assert.strictEqual(modLogEdits.filter((e) => e.id === dashMsg.id).length, 1, 'edited in place');

    // Refresh: an unmoved card makes no edit; an add re-renders; a removal re-renders back.
    dash._setLastSig(null);
    assert.strictEqual(await dash.refreshDashboard(client), true);
    const editsAfterSeed = modLogEdits.length;
    assert.strictEqual(await dash.refreshDashboard(client), true);
    assert.strictEqual(modLogEdits.length, editsAfterSeed, 'signature guard: an unmoved card is not edited again');

    const data = notes.emptyNotes();
    const note = notes.addNote(data, {
      userId: MEMBER_ONE.id, authorId: AUTHOR.id, authorTag: 'staffer', text: 'Fresh note', at: Date.now(),
    });
    seedNotes(data);
    assert.strictEqual(await dash.refreshDashboard(client), true);
    assert.strictEqual(modLogEdits.length, editsAfterSeed + 1, 'the add re-rendered the card');
    assert.ok(contTexts(modLogEdits[modLogEdits.length - 1].payload).join('\n')
      .includes('Notes filed in the last 7 days: **1**'), 'the count moved');

    const after = readNotes();
    notes.removeNote(after, MEMBER_ONE.id, note.id);
    seedNotes(after);
    const editsBeforeRemove = modLogEdits.length;
    assert.strictEqual(await dash.refreshDashboard(client), true);
    assert.strictEqual(modLogEdits.length, editsBeforeRemove + 1, 'the removal re-rendered the card');
    assert.ok(contTexts(modLogEdits[modLogEdits.length - 1].payload).join('\n')
      .includes('Notes filed in the last 7 days: **0**'), 'the count moved back');
    ok('standing posts: header posted above a pinned dashboard, guide down, copies untouched, refresh fires on add and remove only when moved');
  }

  // ---- 9. the picture shape: data, conversion, the header kept --------------------
  {
    resetWorld();
    const data = notes.emptyNotes();
    notes.addNote(data, { userId: MEMBER_ONE.id, authorId: AUTHOR.id, authorTag: 'staffer', text: 'Warned about caps in clan chat', at: NOW });
    const stats = dash.computeDashboard(data, NOW);
    const cd = dash.dashboardCardData(stats, (id) => (id === MEMBER_ONE.id ? 'Member One' : null));
    assert.strictEqual(cd.title, 'Mod and Notes');
    assert.strictEqual(cd.layout, 'panel', 'drawn in the standing panel layout');
    for (const k of ['footer', 'refreshedText', 'legend', 'verdict', 'hero']) {
      assert.strictEqual(cd[k], undefined, `no ${k}: no foot line, no legend, no intro, the list leads`);
    }
    assert.strictEqual(cd.sections.length, 1, 'one section: the newest notes lead alone');
    assert.strictEqual(cd.sections[0].title, 'Newest notes');
    const row = cd.sections[0].rows[0];
    assert.strictEqual(row.name, 'Member One');
    assert.strictEqual(row.sub, 'Warned about caps in clan chat', 'the note itself on its own line');
    assert.ok(/^filed by staffer · [A-Z][a-z]{2} \d{1,2}$/.test(row.side),
      `who filed it and the short day beside the name (got ${row.side})`);
    assert.deepStrictEqual(cd.stats, [
      { value: '1', label: 'note on file' },
      { value: '1', label: 'filed this week' },
      { value: '0', label: 'AutoMod blocks this week' },
    ], 'the totals close the card as a full-size row');
    const emptyCd = dash.dashboardCardData(dash.computeDashboard(notes.emptyNotes(), NOW), () => null);
    assert.strictEqual(emptyCd.sections[0].calm, 'Nothing yet.');
    assert.deepStrictEqual(emptyCd.stats.map((x) => x.value), ['0', '0', '0']);
    ok('picture data: newest rows lead, totals as a full-size closing row');
  }
  {
    resetWorld();
    cardUp = true;
    try {
      const modLog = makeModLog();
      makeGuild(modLog);
      const client = fakeClientFor(modLog);
      seedNotes(notes.emptyNotes());
      // The header photo post standing above a pinned text-shape
      // dashboard, both tracked in the state.
      const header = await modLog.send(dash.headerPayload());
      modLogMessages.delete(header.id);
      header.id = 'header-standing';
      modLogMessages.set(header.id, header);
      header.pinned = true;
      const textPayload = dash.dashboardPayload(dash.computeDashboard(notes.emptyNotes(), NOW), () => null);
      const old = await modLog.send(textPayload);
      // A standing id the fake send counter can never reuse.
      modLogMessages.delete(old.id);
      old.id = 'textpost-standing';
      modLogMessages.set(old.id, old);
      old.pinned = true;
      files.set(dash.STATE_FILE, { postId: old.id, headerPostId: header.id });
      const copy = await modLog.send({ content: 'a note copy' });
      modLogPosts = []; // only the conversion's own posts count from here

      assert.strictEqual(await dash.ensureModnotesDashboard(client), true);
      assert.strictEqual(modLogPosts.length, 1, 'the picture dashboard posted fresh');
      const dashMsg = modLogPosts[0];
      assert.strictEqual(dashMsg.pinned, true, 'the new dashboard stands pinned');
      assert.strictEqual(dash.loadState().postId, dashMsg.id, 'the record repointed');
      assert.strictEqual(dash.loadState().picture, true, 'the shape is recorded');
      assert.strictEqual(dash.loadState().headerPostId, header.id, 'the header record is untouched');
      assert.ok(modLogDeletes.includes(old.id), 'the text-shape post came down');
      assert.ok(!modLogDeletes.includes(header.id), 'the header post was NOT deleted');
      assert.ok(modLogMessages.has(header.id), 'the header still stands');
      assert.ok(!modLogDeletes.includes(copy.id), 'the note copy was never touched');
      const cont = dashMsg.payload.components[0].toJSON();
      assert.strictEqual(cont.components[0].type, 12, 'the picture stands at the top of the card');
      assert.strictEqual(cont.components[0].items[0].media.url, 'attachment://modnotes-dashboard.png');
      assert.ok(!cont.components.some((c) => c.type === 10), 'no text-rendered content lines');
      assert.strictEqual(dashMsg.payload.files.length, 1, 'the picture rides as one attachment');
      const btns = cont.components.filter((c) => c.type === 1)[0].components;
      assert.deepStrictEqual(btns.map((b) => b.custom_id), ['moddash:view', 'moddash:add'],
        'both buttons live under the picture, View notes first');

      // Second ensure: the picture post edits in place.
      assert.strictEqual(await dash.ensureModnotesDashboard(client), true);
      assert.strictEqual(modLogPosts.length, 1, 'no duplicate dashboard');
      assert.strictEqual(modLogEdits.filter((e) => e.id === dashMsg.id).length, 1, 'edited in place');
    } finally {
      cardUp = false;
    }
    ok('picture shape: fresh post converts the text card, header kept standing, copies untouched, then edits in place');
  }

  // ---- 10. the header ensure: missing header, standing dashboard ----------------
  {
    resetWorld();
    const modLog = makeModLog();
    makeGuild(modLog);
    const client = fakeClientFor(modLog);
    seedNotes(notes.emptyNotes());
    // A standing dashboard, pinned, with no header anywhere (the
    // tracked id resolves to the config seed, which this channel
    // has never held).
    const old = await modLog.send(dash.dashboardPayload(dash.computeDashboard(notes.emptyNotes(), NOW), () => null));
    modLogMessages.delete(old.id);
    old.id = 'dash-standing';
    modLogMessages.set(old.id, old);
    old.pinned = true;
    files.set(dash.STATE_FILE, { postId: old.id });
    modLogPosts = [];

    assert.strictEqual(await dash.ensureModnotesDashboard(client), true);
    assert.strictEqual(modLogPosts.length, 2, 'the header posted, then the dashboard re-posted under it');
    const [headerMsg, dashMsg] = modLogPosts;
    assert.strictEqual(dash.loadState().headerPostId, headerMsg.id, 'the new header is tracked');
    assert.strictEqual(dash.loadState().postId, dashMsg.id, 'the dashboard record repointed');
    assert.ok(headerMsg.createdTimestamp < dashMsg.createdTimestamp, 'the header ends above the dashboard');
    assert.strictEqual(headerMsg.pinned, true, 'the header stands pinned');
    assert.strictEqual(dashMsg.pinned, true, 'the dashboard stands pinned');
    assert.ok(modLogDeletes.includes(old.id), 'the old dashboard came down');
    assert.ok(!modLogDeletes.includes(headerMsg.id), 'the header was never deleted');
    assert.ok(![...modLogMessages.values()].some((m) => m.type === 6), 'no pin notice left standing');
    ok('header missing: header posted from the art, dashboard re-posted under it, old dashboard down');
  }

  // ---- 11. the header ensure: both standing in order — nothing posted or deleted --
  {
    resetWorld();
    const modLog = makeModLog();
    makeGuild(modLog);
    const client = fakeClientFor(modLog);
    seedNotes(notes.emptyNotes());
    const header = await modLog.send(dash.headerPayload());
    modLogMessages.delete(header.id);
    header.id = 'header-standing';
    modLogMessages.set(header.id, header);
    header.pinned = true;
    const standing = await modLog.send(dash.dashboardPayload(dash.computeDashboard(notes.emptyNotes(), NOW), () => null));
    modLogMessages.delete(standing.id);
    standing.id = 'dash-standing';
    modLogMessages.set(standing.id, standing);
    standing.pinned = true;
    files.set(dash.STATE_FILE, { postId: standing.id, headerPostId: header.id });
    modLogPosts = [];

    assert.strictEqual(await dash.ensureModnotesDashboard(client), true);
    assert.strictEqual(modLogPosts.length, 0, 'no post of either kind');
    assert.strictEqual(modLogDeletes.length, 0, 'nothing deleted');
    assert.strictEqual(modLogEdits.filter((e) => e.id === standing.id).length, 1, 'the dashboard edited in place');
    assert.strictEqual(dash.loadState().headerPostId, header.id, 'the header record is untouched');
    ok('both standing in order: no posts, no deletes, the dashboard edits in place');
  }

  // ---- 12. the header ensure: header below the dashboard — order restored --------
  {
    resetWorld();
    const modLog = makeModLog();
    makeGuild(modLog);
    const client = fakeClientFor(modLog);
    seedNotes(notes.emptyNotes());
    // The restored arrangement the owner's correction produced:
    // the dashboard already stood, the header was re-posted after
    // it and so sits below it.
    const standing = await modLog.send(dash.dashboardPayload(dash.computeDashboard(notes.emptyNotes(), NOW), () => null));
    modLogMessages.delete(standing.id);
    standing.id = 'dash-standing';
    modLogMessages.set(standing.id, standing);
    standing.pinned = true;
    const header = await modLog.send(dash.headerPayload());
    modLogMessages.delete(header.id);
    header.id = 'header-standing';
    modLogMessages.set(header.id, header);
    header.pinned = true;
    files.set(dash.STATE_FILE, { postId: standing.id, headerPostId: header.id });
    modLogPosts = [];

    assert.strictEqual(await dash.ensureModnotesDashboard(client), true);
    assert.strictEqual(modLogPosts.length, 1, 'only the dashboard re-posted');
    const dashMsg = modLogPosts[0];
    assert.ok(header.createdTimestamp < dashMsg.createdTimestamp, 'the dashboard now stands under the header');
    assert.deepStrictEqual(modLogDeletes.filter((id) => id !== `notice-${dashMsg.id}`), [standing.id],
      'only the old dashboard came down (plus the new pin notice, cleaned)');
    assert.ok(modLogMessages.has(header.id), 'the header still stands, untouched');
    assert.strictEqual(dash.loadState().headerPostId, header.id, 'the header record is untouched');
    assert.strictEqual(dash.loadState().postId, dashMsg.id, 'the dashboard record repointed');
    ok('header below the dashboard: the dashboard re-posts under it, the header is never touched');
  }

  console.log(`\n${passed} groups passed`);
}

runTests().catch((e) => { console.error(e); process.exit(1); });
