// Tests for the Needs Attention panel (src/needs-attention.js, Dec 19,
// 2026): the pure counts function over fixture stores (every built
// queue, an empty queue, a missing store, a corrupt store), the
// render (one line and one Link button per queue plus Refresh, no
// pings), the staff gate on Refresh, the Staff-Chat refusal, and
// the post / pin-once / edit-in-place refresh against a fake channel.
// Run with: node test/needs-attention-tests.js
// Stubs only: the panel record lives in memory, queue fixtures in a
// temp dir. No Discord, no real data/ reads or writes.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// In-memory panel record in place of data/panel-messages.json.
// Installed before panel-store / needs-attention load.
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

const { Collection, ButtonStyle } = require('discord.js');
const na = require('../src/needs-attention');
const config = require('../src/config');

const GUILD = config.guildId;
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const EPOCH = 1420070400000n;
const idAt = (ms) => String((BigInt(ms) - EPOCH) << 22n);
const ID_LIKE = /\b\d{17,19}\b/;

const U1 = idAt(NOW - 400 * DAY); // user ids: any valid snowflakes
const U2 = idAt(NOW - 401 * DAY);
const U3 = idAt(NOW - 402 * DAY);
const U4 = idAt(NOW - 403 * DAY);
const U5 = idAt(NOW - 404 * DAY);
const names = { [U1]: 'Sam', [U2]: 'Rowan', [U3]: 'Kit' };
const nameFor = (id) => names[id] || null;

function fixtures() {
  return {
    applications: {
      [GUILD]: {
        // open: submitted, no standing record; the older one
        [U1]: { channelId: idAt(NOW - 2 * DAY - HOUR), submitted: true, answers: { rsn: 'Sam_Iron, SamAlt' } },
        // open: newer, no RSN answer, named from the member cache
        [U2]: { channelId: idAt(NOW - 5 * HOUR), submitted: true },
        // decided (approved: standing record exists) - not waiting, though older
        [U3]: { channelId: idAt(NOW - 9 * DAY), submitted: true, answers: { rsn: 'Kit' } },
        // still filling the form - not waiting
        [U4]: { channelId: null, submitted: false, answers: { rsn: 'Draft' } },
        __decided: { [idAt(NOW - 9 * DAY)]: { decision: 'approve', by: U5, at: NOW - 8 * DAY, done: true } },
      },
    },
    membership: { [GUILD]: { [U3]: { standing: 'member', at: NOW - 8 * DAY, via: 'approval' } } },
    checklist: {
      messageId: idAt(NOW - 30 * DAY),
      page: 0,
      entries: [
        { id: 'a', userId: U1, name: 'Sam', oldRank: 'None', newRank: 'Ruby', at: Math.floor((NOW - DAY) / 1000), held: false },
        { id: 'b', userId: U2, oldRank: 'Ruby', newRank: 'Remove', at: Math.floor((NOW - 3 * DAY) / 1000), held: true, filedRsn: 'Rowan_Rs' },
        { id: 'c', rsn: 'NoLinkGuy', oldRank: 'None', newRank: 'Emerald', at: Math.floor((NOW - 2 * HOUR) / 1000), held: false },
      ],
    },
    wom: {
      threadId: idAt(NOW - 20 * DAY),
      messageId: idAt(NOW - 19 * DAY),
      sent: { 'missing:x': NOW - 4 * DAY, 'unknown:y': NOW - DAY },
      cases: [
        { key: 'unknown:y', kind: 'unknown', settle: ['Zed', 'Quill'] },
        { key: 'missing:x', kind: 'missing', userId: U1, rsns: ['Sam_Iron'] },
        { key: 'applicant:z', kind: 'applicant', userId: U4 }, // ping never landed: no time
      ],
      appCases: {},
    },
    modmail: {
      panelMessageId: null,
      conversations: {
        [U3]: { threadId: idAt(NOW - 6 * HOUR), openedAt: NOW - 6 * HOUR, openedBy: 'user' },
        [U5]: { threadId: idAt(NOW - 30 * HOUR), openedBy: 'staff' }, // legacy: no openedAt, no cached name
      },
    },
  };
}

const byKey = (rows) => Object.fromEntries(rows.map((r) => [r.key, r]));

let passed = 0;
const ok = (name) => { passed += 1; console.log(`ok ${passed} - ${name}`); };

async function runTests() {
  // ---- 1. counts over full fixtures ------------------------------------
  {
    const rows = na.computeCounts(fixtures(), { guildId: GUILD, now: NOW, nameFor });
    assert.deepStrictEqual(rows.map((r) => r.key), na.QUEUES.map((q) => q.key));
    const r = byKey(rows);

    assert.strictEqual(r.applications.available, true);
    assert.strictEqual(r.applications.count, 2, 'decided, in-progress and __decided are not waiting');
    assert.strictEqual(r.applications.oldestLabel, "Sam Iron's application");
    assert.strictEqual(r.applications.waited, '2 days');
    assert.strictEqual(r.applications.url, `https://discord.com/channels/${GUILD}/${config.recruit.applicationsChannelId}`);
    ok('applications: submitted and undecided only; oldest by thread creation; links the applications channel');

    assert.strictEqual(r.checklist.count, 3, 'held entries still wait');
    assert.strictEqual(r.checklist.oldestLabel, 'Rowan Rs (remove CC rank)');
    assert.strictEqual(r.checklist.waited, '3 days');
    assert.strictEqual(r.checklist.url, `https://discord.com/channels/${GUILD}/${config.ccChecklist.threadId}/${fixtures().checklist.messageId}`);
    ok('checklist: every entry on the list; oldest by filing time; links the recorded panel message');

    assert.strictEqual(r.wom.count, 3);
    assert.strictEqual(r.wom.oldestLabel, 'Sam Iron missing from the group');
    assert.strictEqual(r.wom.waited, '4 days');
    assert.strictEqual(r.wom.url, `https://discord.com/channels/${GUILD}/${fixtures().wom.threadId}/${fixtures().wom.messageId}`);
    ok('wom: every case on the panel; oldest by first ping; links the recorded panel message');

    assert.strictEqual(r.modmail.count, 2);
    assert.strictEqual(r.modmail.oldestLabel, 'a modmail', 'no cached name: plain words, never the id');
    assert.strictEqual(r.modmail.waited, '1 day');
    assert.strictEqual(r.modmail.url, `https://discord.com/channels/${GUILD}/${fixtures().modmail.conversations[U5].threadId}`);
    ok('modmail: every open conversation; legacy record timed from its thread; links the oldest thread');

    for (const row of rows) {
      assert.ok(!ID_LIKE.test(row.oldestLabel || ''), `no user id in a label: ${row.oldestLabel}`);
    }
    ok('labels: no user ids shown as labels');
  }

  // ---- 2. named modmail + empty queues ------------------------------------
  {
    const f = fixtures();
    delete f.modmail.conversations[U5];
    let r = byKey(na.computeCounts(f, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(r.modmail.oldestLabel, 'modmail with Kit');
    assert.strictEqual(r.modmail.waited, '6 hours');

    const empty = {
      applications: { [GUILD]: { __decided: {} } },
      membership: {},
      checklist: { entries: [], messageId: null },
      wom: { cases: [], sent: {} },
      modmail: { conversations: {} },
    };
    const rows = na.computeCounts(empty, { guildId: GUILD, now: NOW, nameFor });
    for (const row of rows) {
      assert.strictEqual(row.available, true, row.key);
      assert.strictEqual(row.count, 0, row.key);
      assert.strictEqual(row.oldestLabel, null, row.key);
      assert.strictEqual(row.oldestAt, null, row.key);
      assert.ok(row.url, `${row.key} still links somewhere`);
    }
    r = byKey(rows);
    assert.strictEqual(r.modmail.url, `https://discord.com/channels/${GUILD}/${config.modmail.parentChannelId}`, 'no open modmail: link the channel');
    assert.strictEqual(r.checklist.url, `https://discord.com/channels/${GUILD}/${config.ccChecklist.threadId}`, 'no recorded message: link the thread');
    ok('empty queues: count 0, no oldest, the jump falls back to the channel');
  }

  // ---- 3. missing / corrupt stores -------------------------------------------
  {
    const f = fixtures();
    f.wom = null; // missing
    f.membership = null; // applications cannot be judged without it
    let rows;
    assert.doesNotThrow(() => { rows = na.computeCounts(f, { guildId: GUILD, now: NOW, nameFor }); });
    const r = byKey(rows);
    assert.strictEqual(r.wom.available, false);
    assert.strictEqual(r.wom.count, null);
    assert.strictEqual(r.applications.available, false);
    assert.strictEqual(r.checklist.available, true, 'one bad store never blanks the others');
    assert.strictEqual(r.modmail.available, true);

    // Wrong-shaped content and a throwing name lookup never throw either.
    const junk = { applications: 'x', membership: [], checklist: { entries: 'nope' }, wom: { cases: [null, 5, { kind: 'missing' }] }, modmail: { conversations: [1, 2] } };
    assert.doesNotThrow(() => na.computeCounts(junk, { guildId: GUILD, now: NOW, nameFor: () => { throw new Error('boom'); } }));
    assert.doesNotThrow(() => na.computeCounts(undefined));
    assert.doesNotThrow(() => na.computeCounts(null, {}));

    // readStore: missing and corrupt files read as null, and the corrupt
    // file is left exactly where it was (another module's file).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'na-test-'));
    const bad = path.join(dir, 'modmail.json');
    fs.writeFileSync(bad, '{ not json');
    assert.strictEqual(na.readStore(bad), null);
    assert.strictEqual(fs.readFileSync(bad, 'utf8'), '{ not json', 'corrupt store untouched, not moved aside');
    assert.deepStrictEqual(fs.readdirSync(dir), ['modmail.json']);
    assert.strictEqual(na.readStore(path.join(dir, 'absent.json')), null);
    fs.writeFileSync(path.join(dir, 'arr.json'), '[1,2]');
    assert.strictEqual(na.readStore(path.join(dir, 'arr.json')), null);

    const rendered = na.render(rows, { now: NOW, guildId: GUILD });
    const desc = rendered.embeds[0].data.description;
    assert.match(desc, /\*\*WOM Sync:\*\* unavailable/);
    assert.match(desc, /\*\*Applications:\*\* unavailable/);
    fs.rmSync(dir, { recursive: true, force: true });
    ok('missing or corrupt store: that line reads "unavailable", no throw, the panel still renders, the file is untouched');
  }

  // ---- 4. render --------------------------------------------------------------
  {
    const rows = na.computeCounts(fixtures(), { guildId: GUILD, now: NOW, nameFor });
    const payload = na.render(rows, { now: NOW, guildId: GUILD });
    const embed = payload.embeds[0].data;
    assert.strictEqual(embed.title, 'Needs Attention');
    const lines = embed.description.split('\n').filter((l) => /^\*\*[^*]+:\*\*/.test(l));
    assert.strictEqual(lines.length, na.QUEUES.length, 'one line per queue');
    assert.ok(lines.includes("**Applications:** 2 waiting. Oldest: Sam Iron's application, waiting 2 days"), lines.join('\n'));
    assert.ok(lines.includes('**Modmail:** 2 waiting. Oldest: a modmail, waiting 1 day'), lines.join('\n'));

    const buttons = payload.components.flatMap((row) => row.components.map((c) => c.data));
    const links = buttons.filter((b) => b.style === ButtonStyle.Link);
    assert.strictEqual(links.length, na.QUEUES.length, 'one jump button per queue');
    for (const b of links) {
      assert.ok(/^https:\/\/discord\.com\/channels\//.test(b.url), b.url);
      assert.strictEqual(b.custom_id, undefined, 'a Link button has no handler');
    }
    const refresh = buttons.filter((b) => b.style !== ButtonStyle.Link);
    assert.strictEqual(refresh.length, 1);
    assert.strictEqual(refresh[0].custom_id, 'needs:refresh');
    assert.strictEqual(refresh[0].style, ButtonStyle.Primary);
    assert.deepStrictEqual(payload.allowedMentions, { parse: [] }, 'the panel never pings');
    assert.ok(!/<@&?\d/.test(embed.description), 'no mentions in the panel text');

    const allText = [embed.description, embed.footer.text, ...Object.values(na.TEXT).filter((v) => typeof v === 'string')].join('\n');
    assert.ok(!allText.includes('—'), 'no em dashes in staff-facing text');
    assert.ok(!/\.json|panel-store|computeCounts/i.test(allText), 'no store or code names in the copy');
    ok('render: one line and one Link button per queue, plus a primary Refresh; no pings, no em dashes');
  }

  // ---- 5. home channel: never Staff-Chat -----------------------------------------
  {
    assert.strictEqual(na.homeChannelId(config), config.staffControls.parentChannelId);
    const staffChat = config.ccChecklist.staffChatId;
    assert.strictEqual(na.homeChannelId({ staffControls: { parentChannelId: staffChat }, ccChecklist: { staffChatId: staffChat } }), null);
    assert.strictEqual(na.homeChannelId({}), null);
    ok('home: Bot-Commands-Staff; a config pointing at Staff-Chat is refused');
  }

  // ---- 6. Refresh button: staff gate ---------------------------------------------
  function interaction({ staff }) {
    const STAFF_ROLE = config.roles.staff[0];
    const it = {
      customId: 'needs:refresh',
      member: {
        roles: { cache: new Collection(staff ? [[STAFF_ROLE, { id: STAFF_ROLE }]] : []) },
        permissions: { has: () => false },
      },
      client: { guilds: { cache: new Map() }, channels: { fetch: async () => null } },
      replies: [], deferred: [], edits: [],
      reply: async (p) => { it.replies.push(p); },
      deferReply: async (p) => { it.deferred.push(p); },
      editReply: async (p) => { it.edits.push(p); },
    };
    return it;
  }
  {
    const outsider = interaction({ staff: false });
    await na.handleNeedsAttentionButton(outsider);
    assert.deepStrictEqual(outsider.replies, [{ content: na.TEXT.staffOnly, ephemeral: true }]);
    assert.strictEqual(outsider.deferred.length, 0, 'nothing refreshed for a non-staff tap');

    const staffer = interaction({ staff: true });
    await na.handleNeedsAttentionButton(staffer);
    assert.deepStrictEqual(staffer.deferred, [{ ephemeral: true }]);
    assert.deepStrictEqual(staffer.edits, [na.TEXT.refreshFailed], 'no guild: told plainly, privately');
    ok('refresh button: non-staff refused ephemerally; staff get a private plain-words answer');
  }

  // ---- 7. ensure / refresh: post + pin once, then edit in place ---------------------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'na-test-'));
    const f = fixtures();
    const qfiles = {};
    for (const k of Object.keys(na.FILES)) {
      qfiles[k] = path.join(dir, `${k}.json`);
      fs.writeFileSync(qfiles[k], JSON.stringify(f[k]));
    }
    fs.writeFileSync(qfiles.wom, '{ broken');
    const homeId = config.staffControls.parentChannelId;
    const sent = []; const edits = []; const pins = [];
    const msgs = new Map();
    let n = 0;
    const makeMsg = (payload) => {
      const id = `m${++n}`;
      const m = { id, payload, pin: async () => { pins.push(id); }, edit: async (p) => { edits.push({ id, p }); m.payload = p; return m; } };
      msgs.set(id, m);
      return m;
    };
    const channel = {
      id: homeId,
      send: async (p) => { const m = makeMsg(p); sent.push(m); return m; },
      messages: {
        fetch: async (id) => {
          if (msgs.has(id)) return msgs.get(id);
          const e = new Error('Unknown Message'); e.code = 10008; throw e;
        },
      },
    };
    const fetched = [];
    const guild = { id: GUILD, members: { cache: new Map([[U3, { displayName: 'Kit' }]]) } };
    const client = {
      guilds: { cache: new Map([[GUILD, guild]]) },
      users: { cache: new Map() },
      channels: { fetch: async (id) => { fetched.push(id); return id === homeId ? channel : null; } },
    };

    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW }), true);
    assert.strictEqual(sent.length, 1, 'first run posts');
    assert.deepStrictEqual(pins, ['m1'], 'and pins');
    assert.deepStrictEqual(fetched, [homeId], 'only the Bot-Commands-Staff channel is touched');
    assert.ok(!fetched.includes(config.ccChecklist.staffChatId));
    const desc1 = sent[0].payload.embeds[0].data.description;
    assert.match(desc1, /\*\*WOM Sync:\*\* unavailable/, 'the corrupt store reads unavailable');
    assert.match(desc1, /\*\*CC Rank Checklist:\*\* 3 waiting/);
    assert.deepStrictEqual(sent[0].payload.allowedMentions, { parse: [] });

    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW + HOUR }), true);
    assert.strictEqual(sent.length, 1, 'second run posts nothing new');
    assert.strictEqual(edits.length, 1, 'it edits in place');
    assert.deepStrictEqual(pins, ['m1'], 'an edit does not re-pin');

    msgs.delete('m1'); // deleted by hand
    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW + 2 * HOUR }), true);
    assert.strictEqual(sent.length, 2, 'a deleted panel is re-posted');
    assert.deepStrictEqual(pins, ['m1', 'm2'], 'and re-pinned once');
    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW + 3 * HOUR }), true);
    assert.deepStrictEqual(pins, ['m1', 'm2'], 'no further pins');

    // The queue stores were only read.
    assert.strictEqual(fs.readFileSync(qfiles.wom, 'utf8'), '{ broken');
    assert.strictEqual(fs.readFileSync(qfiles.modmail, 'utf8'), JSON.stringify(f.modmail));
    fs.rmSync(dir, { recursive: true, force: true });
    ok('refresh: posts and pins once, edits in place after, re-posts and re-pins a deleted panel once, reads stores only');
  }

  // ---- 8. registrations --------------------------------------------------------
  {
    const btnSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'buttons.js'), 'utf8');
    assert.ok(btnSrc.includes("kind === 'needs'"), 'buttons route the needs kind');
    const idx = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const line = idx.split('\n').find((l) => l.includes("name: 'needs-attention'"));
    assert.ok(line && line.includes('periodMs: 30 * 60 * 1000'), `due job on 30 minutes: ${line}`);
    assert.ok(idx.includes("step('needs-attention'"), 'ensured at boot');
    assert.strictEqual(na.REFRESH_MS, 30 * 60 * 1000);
    ok('registrations: Refresh routed, due job every 30 minutes, ensure at boot');
  }

  console.log(`\nneeds-attention-tests: ${passed} groups passed`);
}

runTests().catch((err) => {
  console.error('needs-attention-tests FAILED:', err);
  process.exit(1);
});
