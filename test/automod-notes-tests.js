// AutoMod → staff notes sync tests (src/staff/automod-notes.js,
// Dec 26, 2026): the watcher reads Discord AutoMod's own alerts
// in aMod-Log and files a staff note for each BLOCK through the
// notes module's system door. Flags file nothing, staff are
// never noted, each alert files at most once, and the note names
// the rule and the date — never the matched words.
// Run with: node test/automod-notes-tests.js
// Stubs only: in-memory JSON store in place of the data files,
// fake guilds/members/messages. No Discord, no real data/ writes.
const assert = require('node:assert');

// In-memory files in place of the real store's disk reads/writes
// (the notes-tests pattern: patch the store before the modules
// under test load it).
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
const config = require('../src/config');
const notes = require('../src/staff/notes');
const sync = require('../src/staff/automod-notes');

const AM_LOG = config.channels.automodLog;
const MODLOG_ID = config.channels.modLog;
const STAFF_ROLE = config.roles.staff[0];
const T0 = Date.UTC(2026, 11, 26, 12, 0, 0); // Dec 26, 2026, morning ET
const MEMBER = '111222333444555666';
const STAFF_USER = '222333444555666777';
const SENTINEL = 'ZZPROOFWORD';
const BLOCK_RULE = 'Block Slurs & Egregious Insults';
const FLAG_RULE = 'Flag Potential Slurs';

let passed = 0;
const ok = (name) => { passed += 1; console.log(`ok - ${name}`); };

function fakeMember(userId, roleIds = []) {
  const cache = new Collection();
  for (const id of roleIds) cache.set(id, { id });
  return { id: userId, roles: { cache }, permissions: { has: () => false } };
}

let seq = 0;
function alertMessage({
  userId = MEMBER, rule = BLOCK_RULE, outcome = 'blocked', at = T0 + 60000,
  channelId = AM_LOG, type = 24, member = null,
} = {}) {
  seq += 1;
  return {
    id: `555000111222333${String(seq).padStart(3, '0')}`,
    type,
    guild: { id: '1558390769746845718' },
    channelId,
    createdTimestamp: at,
    author: { id: userId, bot: false },
    member: member || fakeMember(userId),
    embeds: [{
      type: 'auto_moderation_message',
      description: `${SENTINEL} was the message`,
      fields: [
        { name: 'rule_name', value: rule },
        ...(outcome ? [{ name: 'decision_outcome', value: outcome }] : []),
        { name: 'keyword', value: SENTINEL },
        { name: 'keyword_matched_content', value: SENTINEL },
      ],
    }],
  };
}

function deps({ blocks = true, member = null, ruleBlocksImpl = null } = {}) {
  const filed = [];
  const ruleCalls = [];
  return {
    filed,
    ruleCalls,
    fileNote: async (args) => { filed.push(args); return { id: 99, ...args }; },
    getMember: async (message, userId) => (member !== null ? member : fakeMember(userId)),
    ruleBlocks: ruleBlocksImpl || (async (guild, name) => { ruleCalls.push(name); return blocks; }),
  };
}

function armFresh() {
  sync.resetAutomodNotesForTests();
  files.delete(sync.STATE_FILE);
  sync.armAutomodNotes(T0);
}

(async () => {
  assert.ok(AM_LOG, 'config carries the automodLog channel');

  // ─── Parsing ────────────────────────────────────────────────
  {
    const p = sync.parseAutomodAlert(alertMessage({}));
    assert.deepStrictEqual(p, { userId: MEMBER, ruleName: BLOCK_RULE, outcome: 'blocked' });
    ok('parse: wire-shape alert reads member, rule, outcome');
  }
  {
    // Rendered-field fallback (Rule / User named in words).
    const msg = alertMessage({});
    msg.embeds = [{
      type: 'rich',
      fields: [
        { name: 'Rule', value: BLOCK_RULE },
        { name: 'User', value: `<@${MEMBER}>` },
      ],
    }];
    msg.type = 24;
    const p = sync.parseAutomodAlert(msg);
    assert.strictEqual(p.userId, MEMBER);
    assert.strictEqual(p.ruleName, BLOCK_RULE);
    assert.strictEqual(p.outcome, null);
    ok('parse: rendered Rule/User fields read as a fallback');
  }
  {
    assert.strictEqual(sync.parseAutomodAlert({ type: 0, author: { id: MEMBER }, embeds: [] }), null);
    assert.strictEqual(sync.parseAutomodAlert(null), null);
    ok('parse: ordinary messages are not alerts');
  }

  // ─── Block files, flag skips (outcome stated) ───────────────
  armFresh();
  {
    const d = deps({ ruleBlocksImpl: async () => { throw new Error('rules must not be read when the outcome is stated'); } });
    const status = await sync.handleAutomodAlertMessage(alertMessage({}), d);
    assert.strictEqual(status, 'filed');
    assert.strictEqual(d.filed.length, 1);
    const call = d.filed[0];
    assert.strictEqual(call.userId, MEMBER);
    assert.strictEqual(call.authorTag, 'AutoMod');
    assert.ok(call.text.includes(BLOCK_RULE), 'the note names the rule');
    assert.ok(call.text.includes('December 26, 2026'), 'the note names the date');
    assert.ok(!call.text.includes(SENTINEL), 'the note never carries the matched word');
    ok('block alert files one AutoMod note naming rule + date, no matched word');
  }
  {
    const d = deps({});
    const status = await sync.handleAutomodAlertMessage(alertMessage({ rule: FLAG_RULE, outcome: 'flagged' }), d);
    assert.strictEqual(status, 'skipped-flag');
    assert.strictEqual(d.filed.length, 0);
    ok('flag alert files nothing');
  }

  // ─── No outcome stated: the rule's actions decide ───────────
  {
    const d = deps({ blocks: true });
    const status = await sync.handleAutomodAlertMessage(alertMessage({ outcome: null }), d);
    assert.strictEqual(status, 'filed');
    assert.deepStrictEqual(d.ruleCalls, [BLOCK_RULE]);
    ok('no outcome + block rule files');
  }
  {
    const d = deps({ blocks: false });
    const status = await sync.handleAutomodAlertMessage(alertMessage({ rule: FLAG_RULE, outcome: null }), d);
    assert.strictEqual(status, 'skipped-flag');
    assert.strictEqual(d.filed.length, 0);
    ok('no outcome + alert-only rule skips');
  }
  {
    const d = deps({ ruleBlocksImpl: async () => null });
    const status = await sync.handleAutomodAlertMessage(alertMessage({ outcome: null, rule: 'No Such Rule' }), d);
    assert.strictEqual(status, 'unknown-rule');
    assert.strictEqual(d.filed.length, 0);
    ok('unknown rule files nothing (no guessing a block)');
  }

  // ─── Once only: dedupe + the startup watermark ──────────────
  {
    const d = deps({});
    const msg = alertMessage({});
    assert.strictEqual(await sync.handleAutomodAlertMessage(msg, d), 'filed');
    assert.strictEqual(await sync.handleAutomodAlertMessage(msg, d), 'skipped-seen');
    assert.strictEqual(d.filed.length, 1);
    ok('the same alert twice files one note');
  }
  {
    const d = deps({});
    const old = alertMessage({ at: T0 - 1000 });
    assert.strictEqual(await sync.handleAutomodAlertMessage(old, d), 'skipped-old');
    assert.strictEqual(d.filed.length, 0);
    ok('an alert older than the first arm never files (standing backlog)');
  }
  {
    // A restart re-arms from the state file: the watermark and
    // the seen ids survive, so nothing re-files.
    const d = deps({});
    const msg = alertMessage({});
    assert.strictEqual(await sync.handleAutomodAlertMessage(msg, d), 'filed');
    sync.resetAutomodNotesForTests();
    sync.armAutomodNotes(T0 + 999999);
    assert.strictEqual(sync.watcherState().armedAt, T0, 'the watermark is the first arm, not the latest boot');
    assert.strictEqual(await sync.handleAutomodAlertMessage(msg, d), 'skipped-seen');
    assert.strictEqual(d.filed.length, 1);
    ok('restart keeps the watermark and the seen ids');
  }

  // ─── Staff are never noted by this door ─────────────────────
  {
    const d = deps({ member: fakeMember(STAFF_USER, [STAFF_ROLE]) });
    const status = await sync.handleAutomodAlertMessage(alertMessage({ userId: STAFF_USER }), d);
    assert.strictEqual(status, 'skipped-staff');
    assert.strictEqual(d.filed.length, 0);
    ok('a staff member\'s block alert files nothing');
  }

  // ─── Ignored: other channels, ordinary posts ────────────────
  {
    const d = deps({});
    assert.strictEqual(await sync.handleAutomodAlertMessage(alertMessage({ channelId: '999888777666555444' }), d), 'ignored');
    const post = {
      id: '555000111222333999', type: 0, guild: { id: 'g' }, channelId: AM_LOG,
      createdTimestamp: T0 + 60000, author: { id: STAFF_USER, bot: false }, embeds: [],
    };
    assert.strictEqual(await sync.handleAutomodAlertMessage(post, d), 'ignored');
    assert.strictEqual(d.filed.length, 0);
    ok('other channels and ordinary posts in aMod-Log are ignored');
  }

  // ─── The notes module's system door (fileSystemNote) ────────
  {
    const sent = [];
    const modLogChannel = {
      id: MODLOG_ID,
      send: async (payload) => { sent.push(payload); return { id: '777000111222333444' }; },
    };
    const guild = {
      members: { cache: new Collection() },
      channels: {
        cache: new Collection([[MODLOG_ID, modLogChannel]]),
        fetch: async () => null,
      },
      client: { users: { fetch: async () => ({ tag: 'proofperson#0001' }) } },
    };
    const text = 'AutoMod blocked a message under the rule "Block Slurs & Egregious Insults" on December 26, 2026.';
    const note = await notes.fileSystemNote({ guild, userId: MEMBER, authorTag: 'AutoMod', text });
    assert.ok(note, 'the system door returns the note');
    assert.strictEqual(note.authorTag, 'AutoMod');
    assert.strictEqual(note.authorId, null, 'no staffer is named as the author');
    assert.strictEqual(note.text, text);
    assert.strictEqual(sent.length, 1, 'one copy posted');
    assert.deepStrictEqual(sent[0].allowedMentions, { parse: [] }, 'the copy pings nobody');
    const stored = notes.getNotes(files.get(notes.NOTES_FILE), MEMBER);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].id, note.id);
    assert.strictEqual(stored[0].postId, '777000111222333444', 'the Mod-And-Notes post id is kept on the stored note');
    ok('fileSystemNote saves through the notes store and posts its copy, mentions off');
  }
  {
    // Refusals: no guild, a bad user id, empty text.
    assert.strictEqual(await notes.fileSystemNote({ guild: null, userId: MEMBER, authorTag: 'AutoMod', text: 'x' }), null);
    assert.strictEqual(await notes.fileSystemNote({ guild: {}, userId: 'not-an-id', authorTag: 'AutoMod', text: 'x' }), null);
    assert.strictEqual(await notes.fileSystemNote({ guild: {}, userId: MEMBER, authorTag: 'AutoMod', text: '  ' }), null);
    ok('fileSystemNote refuses a bad filing');
  }

  console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
