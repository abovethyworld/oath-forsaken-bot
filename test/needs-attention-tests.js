// Tests for the Needs Attention panel (src/staff/needs-attention.js, Dec 19,
// 2026): the pure counts function over fixture stores (every built
// queue including Reminders and Gone Quiet over hand-built rows, an empty queue, a missing store, a corrupt store), the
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
const na = require('../src/staff/needs-attention');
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
    appStats: { [GUILD]: [] },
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
    // The conversation engine's store (merge session 2): empty here;
    // section 1b drives it.
    conversations: { conversations: {} },
    // The Reminders panel's own state file: read for its thread only.
    reminderPanel: { threadId: idAt(NOW - 50 * DAY), messageId: idAt(NOW - 49 * DAY), pinged: {}, contacted: {}, goneQuiet: {} },
    // Hand-built rows in reminder-panel loadRows(client).rows shape.
    reminderRows: reminderRows(),
  };
}

function reminderRows() {
  return {
    notApplied: [
      { userId: U1, name: 'Sam', rsn: null, since: NOW - 8 * DAY, stage: 7 },
      { userId: U2, name: null, rsn: 'Rowan_Rs', since: NOW - 2 * DAY, stage: 1 },
    ],
    guests: [
      // the longest wait: guest for 15 days, though its stage list differs
      { userId: U3, name: 'Kit', rsn: 'Kit_Pk', since: NOW - 15 * DAY, stage: 14 },
    ],
    goneQuiet: [
      { userId: U4, name: 'Ash', rsn: null, standing: 'Member', days: 95, mark: 90, lastActive: '2026-09-15', spell: 'l:2026-09-15' },
      { userId: U5, name: null, rsn: null, standing: 'Friend of the Clan', days: 40, mark: 30, lastActive: null, spell: 'a:1' },
      // not past a quiet mark: never counts, though its day count is the largest
      { userId: U1, name: 'Sam', rsn: null, standing: 'Guest', days: 120, mark: 0, lastActive: null, spell: 'a:2' },
      { userId: U2, name: 'Rowan', rsn: null, standing: 'Member', days: 200, lastActive: null, spell: 'a:3' },
    ],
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
    assert.strictEqual(r.applications.oldestLabel, "Sam Iron's Application");
    assert.strictEqual(r.applications.waited, '2 Days');
    assert.strictEqual(r.applications.url, `https://discord.com/channels/${GUILD}/${config.recruit.applicationsChannelId}`);
    ok('applications: submitted and undecided only; oldest by thread creation; links the applications channel');

    assert.strictEqual(r.checklist.count, 3, 'held entries still wait');
    assert.strictEqual(r.checklist.oldestLabel, 'Rowan Rs (Remove CC Rank)');
    assert.strictEqual(r.checklist.waited, '3 Days');
    assert.strictEqual(r.checklist.url, `https://discord.com/channels/${GUILD}/${config.ccChecklist.threadId}/${fixtures().checklist.messageId}`);
    ok('checklist: every entry on the list; oldest by filing time; links the recorded panel message');

    assert.strictEqual(r.wom.count, 3);
    assert.strictEqual(r.wom.oldestLabel, 'Sam Iron Missing From The Group');
    assert.strictEqual(r.wom.waited, '4 Days');
    assert.strictEqual(r.wom.url, `https://discord.com/channels/${GUILD}/${fixtures().wom.threadId}/${fixtures().wom.messageId}`);
    ok('wom: every case on the panel; oldest by first ping; links the recorded panel message');

    assert.strictEqual(r.modmail.count, 2);
    assert.strictEqual(r.modmail.oldestLabel, 'A Modmail', 'no cached name: plain words, never the id');
    assert.strictEqual(r.modmail.waited, '1 Day');
    assert.strictEqual(r.modmail.url, `https://discord.com/channels/${GUILD}/${fixtures().modmail.conversations[U5].threadId}`);
    ok('modmail: every open conversation; legacy record timed from its thread; links the oldest thread');

    const rp = fixtures().reminderPanel;
    assert.strictEqual(r.reminders.available, true);
    assert.strictEqual(r.reminders.count, 3, 'notApplied + guests');
    assert.strictEqual(r.reminders.oldestLabel, 'Kit (Guest Check-In)', 'oldest by earliest since');
    assert.strictEqual(r.reminders.waited, '15 Days');
    assert.strictEqual(r.reminders.url, `https://discord.com/channels/${GUILD}/${rp.threadId}/${rp.messageId}`);
    ok('reminders: everyone on the Reminders panel (not applied + guests); oldest by since; links the Reminders panel');

    assert.strictEqual(r.gonequiet.available, true);
    assert.strictEqual(r.gonequiet.count, 2, 'rows with no quiet mark do not count');
    assert.strictEqual(r.gonequiet.oldestLabel, 'Ash (Member)', 'oldest by largest days among counted rows');
    assert.strictEqual(r.gonequiet.waited, '95 Days');
    assert.strictEqual(r.gonequiet.url, r.reminders.url);
    ok('gone quiet: rows past a quiet mark only; oldest by largest days; links the Reminders panel');

    // The split (Dec 24, 2026): once the panel state records the
    // Gone Quiet card's own message, the hub's Gone Quiet button
    // lands on that message, not the Reminders card's.
    const sf = fixtures();
    sf.reminderPanel.messageIdGq = idAt(NOW - 48 * DAY);
    const sr = byKey(na.computeCounts(sf, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(sr.gonequiet.url, `https://discord.com/channels/${GUILD}/${sf.reminderPanel.threadId}/${sf.reminderPanel.messageIdGq}`);
    assert.strictEqual(sr.reminders.url, `https://discord.com/channels/${GUILD}/${sf.reminderPanel.threadId}/${sf.reminderPanel.messageId}`);
    ok('gone quiet: with its own card message recorded, the hub button links that message');

    // The thread move (Dec 24, 2026): once the panel state
    // records the Gone Quiet card's own thread, the hub button
    // lands on the card in that thread; the Reminders link does
    // not move.
    const tf = fixtures();
    tf.reminderPanel.messageIdGq = idAt(NOW - 48 * DAY);
    tf.reminderPanel.threadIdGq = idAt(NOW - 47 * DAY);
    const tr = byKey(na.computeCounts(tf, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(tr.gonequiet.url, `https://discord.com/channels/${GUILD}/${tf.reminderPanel.threadIdGq}/${tf.reminderPanel.messageIdGq}`);
    assert.strictEqual(tr.reminders.url, `https://discord.com/channels/${GUILD}/${tf.reminderPanel.threadId}/${tf.reminderPanel.messageId}`);
    ok('gone quiet: with its own thread recorded, the hub button links the card in that thread');

    for (const row of rows) {
      assert.ok(!ID_LIKE.test(row.oldestLabel || ''), `no user id in a label: ${row.oldestLabel}`);
    }
    ok('labels: no user ids shown as labels');
  }

  // ---- 1b. merge session 2: the engine store joins the modmail queue ------
  {
    const f = fixtures();
    const T9 = idAt(NOW - 3 * DAY);
    f.conversations = { conversations: { [T9]: { threadId: T9, userId: U3, door: 'panel', kind: 'report', openedAt: NOW - 3 * DAY } } };
    const r = byKey(na.computeCounts(f, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(r.modmail.count, 3, 'two old-store conversations + one engine conversation');
    assert.strictEqual(r.modmail.waited, '3 Days', 'the engine conversation is the oldest');
    assert.strictEqual(r.modmail.oldestLabel, 'Modmail With Kit');
    assert.strictEqual(r.modmail.url, `https://discord.com/channels/${GUILD}/${T9}`, 'links the engine thread');
    // A corrupt engine store makes the queue unavailable, never a false count.
    f.conversations = null;
    assert.strictEqual(byKey(na.computeCounts(f, { guildId: GUILD, now: NOW, nameFor })).modmail.available, false);
    // readStores: no engine store yet reads as an empty one; a corrupt one as null.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'na-conv-'));
    const conv = path.join(dir, 'conversations.json');
    assert.deepStrictEqual(na.readStores({ conversations: conv }).conversations, { conversations: {} }, 'missing engine store: empty, not unavailable');
    fs.writeFileSync(conv, '{ nope');
    assert.strictEqual(na.readStores({ conversations: conv }).conversations, null, 'corrupt engine store: unavailable');
    assert.strictEqual(fs.readFileSync(conv, 'utf8'), '{ nope', 'and left where it was');
    fs.rmSync(dir, { recursive: true, force: true });
    assert.ok(na.FILES.conversations && na.FILES.conversations.endsWith('conversations.json'), 'the live file list reads the engine store');
    ok('modmail queue: reads the engine store (data/conversations.json) and the old modmail store together; missing engine store is empty, corrupt is unavailable');
  }

  // ---- 1c. the test account stands outside the modmail count ---------------
  // Owner ruling (Dec 26, 2026: "Leave the test account out of
  // the counts"): the hub's modmail queue reads the same two
  // stores as the Modmail panel and leaves the canary out the
  // same way, so the two surfaces agree.
  {
    const f = fixtures();
    const T10 = idAt(NOW - 2 * DAY);
    f.conversations = { conversations: { [T10]: { threadId: T10, userId: U3, door: 'panel', kind: 'report', openedAt: NOW - 2 * DAY } } };
    const saved = process.env.AUDIT_CANARY_USER_ID;
    try {
      process.env.AUDIT_CANARY_USER_ID = U3;
      const r = byKey(na.computeCounts(f, { guildId: GUILD, now: NOW, nameFor }));
      assert.strictEqual(r.modmail.count, 1, 'the canary\u2019s legacy and engine conversations do not count');
      assert.strictEqual(r.modmail.oldestLabel, 'A Modmail', 'only the unnamed legacy conversation remains');
      delete process.env.AUDIT_CANARY_USER_ID;
      const all = byKey(na.computeCounts(f, { guildId: GUILD, now: NOW, nameFor }));
      assert.strictEqual(all.modmail.count, 3, 'no canary configured: every open conversation counts');
    } finally {
      if (saved === undefined) delete process.env.AUDIT_CANARY_USER_ID;
      else process.env.AUDIT_CANARY_USER_ID = saved;
    }
    ok('modmail queue: the test account stands outside the count, through the canary door');
  }

  // ---- 2. named modmail + empty queues ------------------------------------
  {
    const f = fixtures();
    delete f.modmail.conversations[U5];
    let r = byKey(na.computeCounts(f, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(r.modmail.oldestLabel, 'Modmail With Kit');
    assert.strictEqual(r.modmail.waited, '6 Hours');

    const empty = {
      applications: { [GUILD]: { __decided: {} } },
      membership: {},
      checklist: { entries: [], messageId: null },
      wom: { cases: [], sent: {} },
      modmail: { conversations: {} },
      reminderPanel: {},
      reminderRows: { notApplied: [], guests: [], goneQuiet: [] },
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
    assert.strictEqual(r.modmail.url, `https://discord.com/channels/${GUILD}/${config.modmail.parentChannelId}`, 'no open conversation: link the Modmail channel (Dec 26, 2026: conversation threads live there)');
    assert.strictEqual(r.checklist.url, `https://discord.com/channels/${GUILD}/${config.ccChecklist.threadId}`, 'no recorded message: link the thread');
    const home = `https://discord.com/channels/${GUILD}/${config.staffControls.parentChannelId}`;
    assert.strictEqual(r.reminders.url, home, 'no Reminders thread recorded: Bot-Commands-Staff');
    assert.strictEqual(r.gonequiet.url, home);
    ok('empty queues: count 0, no oldest, the jump falls back to the channel');

    // Name fallbacks: RSN, then the cached name, never the id.
    const nf = fixtures();
    nf.reminderRows.guests = [];
    nf.reminderRows.notApplied = [{ userId: U5, name: null, rsn: null, since: NOW - DAY, stage: 1 }];
    nf.reminderRows.goneQuiet = [{ userId: U5, standing: 'Member', days: 31, mark: 30 }];
    const nr = byKey(na.computeCounts(nf, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(nr.reminders.oldestLabel, 'A Member (Not Applied)');
    assert.strictEqual(nr.gonequiet.oldestLabel, 'A Member (Member)');
    ok('reminders / gone quiet: no name known reads "A Member", never the id');

    // Against the Reminders panel's REAL row builders (the shapes
    // loadRows returns): the fields this panel reads are the ones
    // those builders emit. The guest stands 20 days in, past the
    // day 14 check-in: a guest not yet due stands in the raw rows
    // but counts nothing here, the same cut the panel's render
    // view makes (Dec 30, 2026, the rules fix).
    const rp = require('../src/reminders/reminder-panel');
    const realRows = rp.computeRows({
      members: [{ id: U1, bot: false, roleIds: [], joinedAtMs: NOW - 20 * DAY, displayName: 'Sam' }],
      membership: { [U1]: { standing: 'guest', at: NOW - 20 * DAY } },
      joinDateFor: () => null, rsnFor: () => null, now: NOW,
    });
    realRows.goneQuiet = rp.computeGoneQuiet({
      sections: { members: [{ userId: U2, name: 'Rowan', lastActive: '2026-10-01' }, { userId: U3, name: 'Kit', lastActive: '2026-12-10' }], guests: [], friends: [] },
      membership: {}, joinMsFor: () => null, rsnFor: () => null, now: NOW,
    });
    const rr = byKey(na.computeCounts({ ...fixtures(), reminderRows: realRows }, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(rr.reminders.count, realRows.notApplied.length + realRows.guests.length);
    assert.strictEqual(rr.reminders.count, 1);
    assert.strictEqual(rr.reminders.oldestLabel, 'Sam (Guest Check-In)');
    assert.strictEqual(rr.reminders.waited, '20 Days');
    assert.strictEqual(rr.gonequiet.count, realRows.goneQuiet.length);
    assert.strictEqual(rr.gonequiet.count, 1, 'Kit (9 days) is under every mark');
    assert.strictEqual(rr.gonequiet.oldestLabel, 'Rowan (Member)');
    assert.strictEqual(rr.gonequiet.waited, `${realRows.goneQuiet[0].days} Days`);
    ok('reminders / gone quiet: counts match rows from the real Reminders panel builders');

    // The new clan rules' stages (Dec 30, 2026): the hub counts
    // the extension check-ins and member reach-outs the card
    // shows, under their own labels.
    const nr2 = byKey(na.computeCounts({
      ...fixtures(),
      reminderRows: {
        notApplied: [],
        guests: [],
        guestExt: [{ userId: U3, name: 'Kit', rsn: null, since: NOW - 20 * DAY, stage: 1, extendedUntil: NOW + 2 * DAY, spell: 'x:1' }],
        memberReach: [{ userId: U4, name: 'Ash', rsn: null, since: NOW - 95 * DAY, stage: 90, days: 95, standing: 'Member', spell: 'l:x' }],
        goneQuiet: [],
      },
    }, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(nr2.reminders.count, 2);
    assert.strictEqual(nr2.reminders.oldestLabel, 'Ash (Member Reach-Out)', 'the reach-out start is the oldest wait');
    ok('reminders: the hub counts the extension check-ins and member reach-outs');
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

    // A failed loadRows (null rows): only Reminders and Gone Quiet go
    // unavailable, and they still link the Reminders panel.
    const g = fixtures();
    g.reminderRows = null;
    const gr = byKey(na.computeCounts(g, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(gr.reminders.available, false);
    assert.strictEqual(gr.gonequiet.available, false);
    for (const k of ['applications', 'checklist', 'wom', 'modmail']) assert.strictEqual(gr[k].available, true, k);
    assert.ok(gr.reminders.url && gr.gonequiet.url);
    const gdesc = na.render(Object.values(gr), { now: NOW, guildId: GUILD }).embeds[0].data.description;
    assert.match(gdesc, /\*\*Reminders:\*\* Unavailable/);
    assert.match(gdesc, /\*\*Gone Quiet:\*\* Unavailable/);
    // Wrong-shaped rows are unavailable too, never a throw.
    g.reminderRows = { notApplied: 'x', goneQuiet: 5 };
    const wr = byKey(na.computeCounts(g, { guildId: GUILD, now: NOW, nameFor }));
    assert.strictEqual(wr.reminders.available, false);
    assert.strictEqual(wr.gonequiet.available, false);
    ok('failed reminder rows: Reminders and Gone Quiet unavailable, the other four still render');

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
    assert.match(desc, /\*\*WOM Sync:\*\* Unavailable/);
    assert.match(desc, /\*\*Applications:\*\* Unavailable/);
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
    assert.ok(lines.includes("**Applications:** 2 Waiting. Oldest: Sam Iron's Application, Waiting 2 Days"), lines.join('\n'));
    assert.ok(lines.includes('**Modmail:** 2 Waiting. Oldest: A Modmail, Waiting 1 Day'), lines.join('\n'));
    assert.strictEqual(lines.length, 6, 'six queues');
    assert.ok(lines.includes('**Reminders:** 3 Waiting. Oldest: Kit (Guest Check-In), Waiting 15 Days'), lines.join('\n'));
    assert.ok(lines.includes('**Gone Quiet:** 2 Waiting. Oldest: Ash (Member), Waiting 95 Days'), lines.join('\n'));
    assert.ok(payload.components.length <= 5, 'within Discord\'s five action rows');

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
    assert.strictEqual(refresh[0].style, ButtonStyle.Secondary);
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
    let loadCalls = 0;
    const loadRows = async (c) => { loadCalls += 1; assert.strictEqual(c, client); return { guild, members: new Map(), rows: reminderRows() }; };
    const guild = { id: GUILD, members: { cache: new Map([[U3, { displayName: 'Kit' }]]) } };
    const client = {
      guilds: { cache: new Map([[GUILD, guild]]) },
      users: { cache: new Map() },
      channels: { fetch: async (id) => { fetched.push(id); return id === homeId ? channel : null; } },
    };

    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW, loadRows, card: false, live: true }), true);
    assert.strictEqual(loadCalls, 1, 'one loadRows call per refresh, shared by both queues');
    assert.strictEqual(sent.length, 1, 'first run posts');
    assert.deepStrictEqual(pins, ['m1'], 'and pins');
    assert.deepStrictEqual(fetched, [homeId], 'only the Bot-Commands-Staff channel is touched');
    assert.ok(!fetched.includes(config.ccChecklist.staffChatId));
    const desc1 = sent[0].payload.embeds[0].data.description;
    assert.match(desc1, /\*\*WOM Sync:\*\* Unavailable/, 'the corrupt store reads unavailable');
    assert.match(desc1, /\*\*CC Rank Checklist:\*\* 3 Waiting/);
    assert.match(desc1, /\*\*Reminders:\*\* 3 Waiting/);
    assert.match(desc1, /\*\*Gone Quiet:\*\* 2 Waiting/);
    assert.deepStrictEqual(sent[0].payload.allowedMentions, { parse: [] });

    // A throwing loadRows: Reminders and Gone Quiet unavailable, the rest render.
    const throwing = async () => { loadCalls += 1; throw new Error('members fetch failed'); };
    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW + HOUR, loadRows: throwing, card: false, live: true }), true);
    assert.strictEqual(loadCalls, 2, 'again exactly one call');
    assert.strictEqual(sent.length, 1, 'second run posts nothing new');
    const desc2 = edits[0].p.embeds[0].data.description;
    assert.match(desc2, /\*\*Reminders:\*\* Unavailable/);
    assert.match(desc2, /\*\*Gone Quiet:\*\* Unavailable/);
    assert.match(desc2, /\*\*CC Rank Checklist:\*\* 3 Waiting/);
    assert.match(desc2, /\*\*Modmail:\*\* 2 Waiting/);
    assert.strictEqual(edits.length, 1, 'it edits in place');
    assert.deepStrictEqual(pins, ['m1'], 'an edit does not re-pin');

    msgs.delete('m1'); // deleted by hand
    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW + 2 * HOUR , loadRows, card: false, live: true }), true);
    assert.strictEqual(sent.length, 2, 'a deleted panel is re-posted');
    assert.deepStrictEqual(pins, ['m1', 'm2'], 'and re-pinned once');
    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW + 3 * HOUR , loadRows, card: false, live: true }), true);
    assert.deepStrictEqual(pins, ['m1', 'm2'], 'no further pins');

    // The queue stores were only read.
    assert.strictEqual(fs.readFileSync(qfiles.wom, 'utf8'), '{ broken');
    assert.strictEqual(fs.readFileSync(qfiles.modmail, 'utf8'), JSON.stringify(f.modmail));
    assert.strictEqual(fs.readFileSync(qfiles.reminderPanel, 'utf8'), JSON.stringify(f.reminderPanel), 'the Reminders state file is only read');
    fs.rmSync(dir, { recursive: true, force: true });
    ok('refresh: one loadRows per refresh; a throwing loadRows blanks only its two queues; posts and pins once, edits in place after, re-posts and re-pins a deleted panel once, reads stores only');
  }

  // ---- 8. registrations --------------------------------------------------------
  {
    const btnSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'buttons.js'), 'utf8');
    assert.ok(btnSrc.includes("kind === 'needs'"), 'buttons route the needs kind');
    const idx = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    // Dec 22, 2026 cleanup: the empty job slot came off main with the
    // retired panel; the module stays for the Staff Hub's queue math.
    assert.ok(!idx.includes("name: 'needs-attention'"), 'no due job registered for the retired panel');
    assert.ok(!idx.includes("step('needs-attention'"), 'not ensured at boot');
    assert.strictEqual(na.REFRESH_MS, 30 * 60 * 1000);
    ok('registrations: Refresh routed; job slot removed in the Dec 22 cleanup');
  }

  // ---- 9. the open-application rule (Dec 19, 2026) ---------------
  {
    const T_OLD = NOW - 60 * DAY; // a launch-era decision time
    const T_NEW = NOW - 2 * DAY; // a fresh thread time
    const mk = (records, membership, rows) => ({
      applications: { [GUILD]: records },
      membership: { [GUILD]: membership },
      appStats: { [GUILD]: rows },
      checklist: { entries: [], messageId: null },
      wom: { cases: [], sent: {} },
      modmail: { conversations: {} },
      reminderPanel: {},
      reminderRows: { notApplied: [], guests: [], goneQuiet: [] },
    });
    const count = (stores) => byKey(na.computeCounts(stores, { guildId: GUILD, now: NOW, nameFor })).applications.count;

    // Approved Friend of the Clan: threadless record, no membership
    // record, one approve row from the launch era: closed.
    assert.strictEqual(count(mk(
      { [U1]: { channelId: null, submitted: true, answers: { rsn: 'Sam' } } },
      {},
      [{ userId: U1, type: 'main', decision: 'approve', decidedBy: U5, submittedAt: null, decidedAt: T_OLD + DAY }],
    )), 0, 'approved friend (no membership record) is closed');

    // Approved guest: the decided mark on its thread closes it,
    // with no stats row and no membership record.
    const guestThread = idAt(T_NEW);
    assert.strictEqual(count(mk(
      { [U2]: { channelId: guestThread, submitted: true }, __decided: { [guestThread]: { decision: 'approve', by: U5, at: T_NEW + HOUR, done: true } } },
      {},
      [],
    )), 0, 'a decided thread mark closes the application');

    // Approved with a thread and a stats row decided after it: closed.
    assert.strictEqual(count(mk(
      { [U3]: { channelId: idAt(T_NEW), submitted: true } },
      {},
      [{ userId: U3, type: 'iron', decision: 'approve', decidedBy: U5, submittedAt: null, decidedAt: T_NEW + HOUR }],
    )), 0, 'a decision row after the thread closes the application');

    // A re-application is not closed by the earlier decision: the
    // row predates the new thread.
    assert.strictEqual(count(mk(
      { [U4]: { channelId: idAt(T_NEW), submitted: true } },
      {},
      [{ userId: U4, type: 'iron', decision: 'deny', decidedBy: U5, submittedAt: null, decidedAt: T_OLD + DAY }],
    )), 1, 'an earlier decision does not close a re-application');

    // Undecided with no membership record: still open.
    assert.strictEqual(count(mk(
      { [U5]: { channelId: idAt(T_NEW), submitted: true } },
      {},
      [],
    )), 1, 'an undecided application stays open');
    ok('open rule: approved counts as closed (friend, guest mark, stats row); re-applications and undecided stay open');
  }

  // ---- 10. the card trial (Dec 19, 2026) ----------------------
  {
    const f = fixtures();
    // Plain lines carry the same words as the embed, without markdown.
    assert.deepStrictEqual(
      na.plainLineFor({ name: 'Applications', available: true, count: 3, oldestLabel: 'Kit', waited: '2 Days' }),
      { name: 'Applications', status: '3 Waiting. Oldest: Kit, Waiting 2 Days' },
    );
    assert.deepStrictEqual(
      na.plainLineFor({ name: 'Modmail', available: true, count: 0, oldestLabel: null, waited: null }),
      { name: 'Modmail', status: 'Nothing Waiting' },
    );
    assert.deepStrictEqual(
      na.plainLineFor({ name: 'WOM Sync', available: false, count: null, oldestLabel: null, waited: null }),
      { name: 'WOM Sync', status: 'Unavailable' },
    );
    // The card's structured rows: count, oldest and wait travel as
    // separate parts so the card can weight them (Dec 19 rework).
    assert.deepStrictEqual(
      na.cardRowFor({ name: 'Applications', available: true, count: 3, oldestLabel: 'Kit', waited: '2 Days' }),
      { name: 'Applications', count: 3, countText: '3 Waiting', detail: 'Oldest: Kit', waitText: 'Waiting 2 Days' },
    );
    assert.deepStrictEqual(
      na.cardRowFor({ name: 'Modmail', available: true, count: 0, oldestLabel: null, waited: null }),
      { name: 'Modmail', count: 0, countText: 'Nothing Waiting', detail: null, waitText: null },
    );
    assert.deepStrictEqual(
      na.cardRowFor({ name: 'WOM Sync', available: false, count: null, oldestLabel: null, waited: null }),
      { name: 'WOM Sync', count: null, countText: 'Count Unavailable', detail: null, waitText: null },
    );

    // The card payload: picture attached, no embed, same buttons.
    const rows = na.computeCounts(f, { guildId: GUILD, now: NOW, nameFor: () => null });
    let seenPath = null; let seenBody = null;
    const fakeCard = async (p, body) => { seenPath = p; seenBody = body; return Buffer.from('PNGDATA'); };
    const payload = await na.renderCard(rows, { now: NOW, guildId: GUILD, fetchCard: fakeCard });
    assert.strictEqual(seenPath, '/needs-attention');
    assert.strictEqual(seenBody.rows.length, 6, 'all six queues ride the card');
    assert.strictEqual(seenBody.title, 'Needs Attention');
    assert.match(seenBody.refreshedText, /^Last refreshed .+ ET$/);
    assert.deepStrictEqual(payload.embeds, []);
    assert.strictEqual(payload.files.length, 1);
    assert.strictEqual(payload.files[0].name, 'needs-attention.png');
    const embedPayload = na.render(rows, { now: NOW, guildId: GUILD });
    assert.strictEqual(payload.components.length, embedPayload.components.length, 'same button rows as the embed');
    assert.deepStrictEqual(embedPayload.attachments, [], 'the embed payload clears the picture, so the restore is one step');

    // A refresh on the card path posts the picture; a dead card
    // service falls back to the embed and the panel still refreshes.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'na-card-'));
    const qfiles = {};
    for (const k of Object.keys(na.FILES)) {
      qfiles[k] = path.join(dir, `${k}.json`);
      fs.writeFileSync(qfiles[k], JSON.stringify(f[k]));
    }
    const homeId = config.staffControls.parentChannelId;
    const sent = [];
    const channel = {
      id: homeId,
      send: async (p) => { const m = { id: 'c1', payload: p, pin: async () => {}, edit: async (p2) => { m.payload = p2; return m; } }; sent.push(m); return m; },
      messages: { fetch: async () => { const e = new Error('Unknown Message'); e.code = 10008; throw e; } },
    };
    const guild = { id: GUILD, members: { cache: new Map() } };
    const client = {
      guilds: { cache: new Map([[GUILD, guild]]) },
      users: { cache: new Map() },
      channels: { fetch: async (id) => (id === homeId ? channel : null) },
    };
    const loadRows = async () => ({ guild, members: new Map(), rows: reminderRows() });
    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW, loadRows, card: true, fetchCard: fakeCard, live: true }), true);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].payload.files[0].name, 'needs-attention.png', 'the posted panel carries the picture');
    const deadCard = async () => { throw new Error('card service down'); };
    assert.strictEqual(await na.refresh(client, { files: qfiles, now: NOW + HOUR, loadRows, card: true, fetchCard: deadCard, live: true }), true);
    const lastPayload = sent[sent.length - 1].payload;
    assert.ok(lastPayload.embeds && lastPayload.embeds.length === 1 && !lastPayload.files, 'a dead card service falls back to the embed');
    fs.rmSync(dir, { recursive: true, force: true });
    ok('card trial: plain lines match the embed words; the card payload carries the picture and the same buttons; a dead card service falls back to the embed');
  }

  // ---- 11. retired by default (Dec 19, 2026) ----------------------------
  {
    assert.strictEqual(na.PANEL_LIVE, false, 'the panel is retired');
    let posted = 0;
    const client = {
      guilds: { cache: new Map() },
      channels: { fetch: async () => null },
    };
    assert.strictEqual(await na.refresh(client, { now: NOW, loadRows: async () => { posted += 1; return {}; } }), false);
    assert.strictEqual(posted, 0, 'a retired panel never loads rows or posts');
    ok('retired: PANEL_LIVE is false and a default refresh posts nothing');
  }

  console.log(`\nneeds-attention-tests: ${passed} groups passed`);
}

runTests().catch((err) => {
  console.error('needs-attention-tests FAILED:', err);
  process.exit(1);
});
