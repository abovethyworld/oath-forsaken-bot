// Tests for the Modmail panel's header post (src/conversations/
// modmail.js, Dec 26, 2026, the owner's ruling "You removed my
// headers" — a panel's header card stands above the panel as its
// own post):
//  - the header is a kept post: posted from the shipped art
//    (assets/modmail/Modmail-Header-v7.png) when missing, pinned,
//    never deleted, its id tracked in the panel shape record and
//    seeded from config's modmail.headerMessageId;
//  - header present + panel present, in order: the ensure posts
//    nothing and deletes nothing (the panel edits in place, its
//    standing behaviour);
//  - header missing with the panel standing: the header posts
//    and the panel re-posts fresh under it;
//  - header standing below the panel: the panel re-posts under
//    it, the header untouched;
//  - every pin in the pass deletes its pin notice in the same
//    pass, so no system post is left standing.
// Run with: node test/modmail-header-tests.js
// Stubs only: in-memory JSON store in place of the data files, a
// fake Modmail channel. No Discord, no real data/ writes.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// In-memory files in place of the real store's disk reads/writes.
// Installed before modmail.js loads (it destructures the store's
// doors at require time).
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
  loadJsonPlain: (file, fallback) => (files.has(file)
    ? JSON.parse(JSON.stringify(files.get(file)))
    : fallback()),
  atomicWrite: (file, data) => { files.set(file, JSON.parse(JSON.stringify(data))); },
  storeExists: (file) => files.has(file),
  addStoreChangeListener: () => {},
};

// The card service door, stubbed down: the panel renders its text
// fallback, so no test here depends on the picture service.
require('../src/cards/showoff').fetchCard = async () => null;

const config = require('../src/config');
const modmail = require('../src/conversations/modmail');

const PARENT_ID = config.modmail.parentChannelId;
const STATE_FILE = path.join(__dirname, '..', 'data', 'modmail.json');
const BOT_ID = '999999999999999999';
const STATS = { waiting: 0, openedWeek: 0, closedWeek: 0, list: [], url: 'https://discord.com/channels/g/c' };

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

// ─── Fake Modmail channel ───────────────────────────────────────────
let posts; let messages; let edits; let deletes; let clock;
function makeParent() {
  return {
    id: PARENT_ID,
    guild: { id: config.guildId },
    send: async (payload) => {
      const msg = {
        id: `post${posts.length + 1}`,
        type: 0,
        author: { id: BOT_ID },
        createdTimestamp: ++clock,
        flags: payload && payload.flags ? Number(payload.flags) : 0,
        payload,
        components: payload && payload.components ? payload.components.map((c) => c.toJSON()) : [],
        pinned: false,
        edit: async (p) => {
          edits.push({ id: msg.id, payload: p });
          msg.payload = p;
          msg.components = p && p.components ? p.components.map((c) => c.toJSON()) : [];
          msg.flags = p && p.flags ? Number(p.flags) : msg.flags;
          return msg;
        },
        pin: async () => {
          msg.pinned = true;
          const notice = {
            id: `notice-${msg.id}`,
            type: 6,
            author: { id: BOT_ID },
            createdTimestamp: ++clock,
            pinned: false,
            delete: async () => { deletes.push(notice.id); messages.delete(notice.id); },
          };
          messages.set(notice.id, notice);
        },
        delete: async () => { deletes.push(msg.id); messages.delete(msg.id); },
      };
      posts.push(msg);
      messages.set(msg.id, msg);
      return msg;
    },
    messages: {
      fetch: async (idOrOptions) => {
        if (idOrOptions && typeof idOrOptions === 'object') {
          const all = [...messages.values()];
          const limit = idOrOptions.limit || all.length;
          return new Map(all.slice(-limit).map((m) => [m.id, m]));
        }
        const m = messages.get(idOrOptions);
        if (!m) { const e = new Error('Unknown Message'); e.code = 10008; throw e; }
        return m;
      },
    },
  };
}

const fakeClientFor = (parent) => ({
  user: { id: BOT_ID },
  channels: { fetch: async (id) => (id === PARENT_ID ? parent : null) },
  users: { fetch: async () => null },
  guilds: { cache: new Map() },
});

function resetWorld() {
  files.clear();
  posts = [];
  messages = new Map();
  edits = [];
  deletes = [];
  clock = 0;
}

function readState() {
  return files.get(STATE_FILE) || { panelMessageId: null, conversations: {} };
}
function readShape() {
  return files.get(modmail.PANEL_SHAPE_FILE) || { messageId: null, picture: false, headerPostId: null };
}

// Send a post through the fake, then give it a standing id the
// send counter can never reuse (the modnotes tests' pattern).
async function seedStanding(parent, payload, standingId) {
  const msg = await parent.send(payload);
  messages.delete(msg.id);
  msg.id = standingId;
  messages.set(msg.id, msg);
  msg.pinned = true;
  return msg;
}

async function runTests() {
  // ---- 0. the seed and the asset ---------------------------------------------
  {
    assert.strictEqual(modmail.CONFIG_HEADER_POST_ID, '1586554654102261932',
      'config seeds the header post that stands today');
    assert.strictEqual(modmail.trackedHeaderPostId(), '1586554654102261932',
      'with no shape record, the tracked id is the config seed');
    assert.ok(fs.existsSync(modmail.HEADER_ART_FILE), 'the header art ships in the repo');
    assert.strictEqual(path.basename(modmail.HEADER_ART_FILE), 'Modmail-Header-v7.png');
    const payload = modmail.headerPayload();
    assert.strictEqual(payload.files.length, 1, 'the header post is the art alone');
    assert.strictEqual(payload.files[0].name, 'Modmail-Header-v7.png');
    ok('seed + asset: config names the standing post, the v4 art ships in the feature folder');
  }

  // ---- 1. neither standing: header posts, then the panel under it -------------
  {
    resetWorld();
    const parent = makeParent();
    const client = fakeClientFor(parent);
    assert.strictEqual(await modmail.ensureModmailPanel(client, STATS), true);
    assert.strictEqual(posts.length, 2, 'the header posted, then the panel');
    const [headerMsg, panelMsg] = posts;
    assert.strictEqual(headerMsg.payload.files[0].name, 'Modmail-Header-v7.png', 'the first post is the header art');
    assert.strictEqual(headerMsg.pinned, true, 'the header stands pinned');
    assert.strictEqual(panelMsg.pinned, true, 'the panel stands pinned under it');
    assert.ok(headerMsg.createdTimestamp < panelMsg.createdTimestamp, 'the header stands above the panel');
    assert.strictEqual(readState().panelMessageId, panelMsg.id, 'the panel id is stored');
    assert.strictEqual(readShape().headerPostId, headerMsg.id, 'the header id is tracked in the shape record');
    assert.ok(![...messages.values()].some((m) => m.type === 6), 'no pin notice left standing');
    ok('cold channel: header posted from the art, panel posted pinned under it, no notices');
  }

  // ---- 2. both standing in order: nothing posted, nothing deleted -------------
  {
    resetWorld();
    const parent = makeParent();
    const client = fakeClientFor(parent);
    const header = await seedStanding(parent, modmail.headerPayload(), 'header-standing');
    const panel = await seedStanding(parent, { flags: 32768, components: [] }, 'panel-standing');
    files.set(STATE_FILE, { panelMessageId: panel.id, conversations: {} });
    files.set(modmail.PANEL_SHAPE_FILE, { messageId: panel.id, picture: false, headerPostId: header.id });
    posts = [];
    edits = [];
    deletes = [];

    assert.strictEqual(await modmail.ensureModmailPanel(client, STATS), true);
    assert.strictEqual(posts.length, 0, 'no post of either kind');
    assert.strictEqual(deletes.length, 0, 'nothing deleted');
    assert.strictEqual(edits.filter((e) => e.id === panel.id).length, 1, 'the panel edited in place');
    assert.strictEqual(readShape().headerPostId, header.id, 'the header record is untouched');
    ok('both standing in order: no posts, no deletes, the panel edits in place');
  }

  // ---- 3. header missing, panel standing: header posts, panel re-posts --------
  {
    resetWorld();
    const parent = makeParent();
    const client = fakeClientFor(parent);
    const panel = await seedStanding(parent, { flags: 32768, components: [] }, 'panel-standing');
    files.set(STATE_FILE, { panelMessageId: panel.id, conversations: {} });
    files.set(modmail.PANEL_SHAPE_FILE, { messageId: panel.id, picture: false, headerPostId: null });
    posts = [];
    deletes = [];

    assert.strictEqual(await modmail.ensureModmailPanel(client, STATS), true);
    assert.strictEqual(posts.length, 2, 'the header posted, then the panel re-posted under it');
    const [headerMsg, panelMsg] = posts;
    assert.ok(headerMsg.createdTimestamp < panelMsg.createdTimestamp, 'the header ends above the panel');
    assert.strictEqual(headerMsg.pinned, true, 'the header stands pinned');
    assert.strictEqual(panelMsg.pinned, true, 'the re-posted panel stands pinned');
    assert.strictEqual(readState().panelMessageId, panelMsg.id, 'the panel record repointed');
    assert.strictEqual(readShape().headerPostId, headerMsg.id, 'the header is tracked');
    assert.ok(deletes.includes(panel.id), 'the old panel came down');
    assert.ok(!deletes.includes(headerMsg.id), 'the header was never deleted');
    assert.ok(![...messages.values()].some((m) => m.type === 6), 'no pin notice left standing');
    ok('header missing: header posted from the art, panel re-posted under it, old panel down');
  }

  // ---- 4. header below the panel: the panel re-posts, the header untouched -----
  {
    resetWorld();
    const parent = makeParent();
    const client = fakeClientFor(parent);
    const panel = await seedStanding(parent, { flags: 32768, components: [] }, 'panel-standing');
    const header = await seedStanding(parent, modmail.headerPayload(), 'header-standing');
    files.set(STATE_FILE, { panelMessageId: panel.id, conversations: {} });
    files.set(modmail.PANEL_SHAPE_FILE, { messageId: panel.id, picture: false, headerPostId: header.id });
    posts = [];
    deletes = [];

    assert.strictEqual(await modmail.ensureModmailPanel(client, STATS), true);
    assert.strictEqual(posts.length, 1, 'only the panel re-posted');
    const panelMsg = posts[0];
    assert.ok(header.createdTimestamp < panelMsg.createdTimestamp, 'the panel now stands under the header');
    assert.deepStrictEqual(deletes.filter((id) => id !== `notice-${panelMsg.id}`), [panel.id],
      'only the old panel came down (plus the new pin notice, cleaned)');
    assert.ok(messages.has(header.id), 'the header still stands, untouched');
    assert.strictEqual(readShape().headerPostId, header.id, 'the header record is untouched');
    assert.strictEqual(readState().panelMessageId, panelMsg.id, 'the panel record repointed');
    ok('header below the panel: the panel re-posts under it, the header is never touched');
  }

  console.log(`\n${passed} groups passed`);
}

runTests().catch((e) => { console.error(e); process.exit(1); });
