// Tests for the Staff Hub card (src/staff-hub.js, Dec 19, 2026): the
// pure model over fixture rows (verdict math, START HERE pick across
// every source, urgency tones, calm lines for empty queues, the
// contacted note, quiet rows past a mark only, WOM cases grouped by
// heading), the button set (jump links, Refresh, the panels' own
// Mark contacted and WOM case buttons, four-row budget), the staff
// gate on Refresh, and the post / pin-once / edit-in-place refresh
// against a fake channel, card first with an embed fallback.
// Run with: node test/staff-hub-tests.js
// Stubs only: the panel record lives in memory, queue fixtures in a
// temp dir. No Discord, no real data/ reads or writes.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// In-memory panel record in place of data/panel-messages.json.
// Installed before panel-store / staff-hub load.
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
const hub = require('../src/staff-hub');
const na = require('../src/needs-attention');
const reminderPanel = require('../src/reminder-panel');
const womSync = require('../src/wom-sync-alerts');
const config = require('../src/config');

const GUILD = config.guildId;
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const EPOCH = 1420070400000n;
const idAt = (ms) => String((BigInt(ms) - EPOCH) << 22n);
const U1 = idAt(NOW - 400 * DAY);
const U2 = idAt(NOW - 401 * DAY);
const U3 = idAt(NOW - 402 * DAY);
const U4 = idAt(NOW - 403 * DAY);
const ID_LIKE = /\b\d{17,19}\b/;

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function queueRows() {
  return [
    { key: 'applications', name: 'Applications', button: 'Applications', available: true, count: 0, oldestLabel: null, oldestAt: null, waited: null, url: 'https://x/1' },
    { key: 'checklist', name: 'CC Rank Checklist', button: 'CC Checklist', available: true, count: 2, oldestLabel: 'Odin [Bax Da Boy] (to BOTW Winner)', oldestAt: NOW - DAY, waited: '1 day', url: 'https://x/2' },
    { key: 'wom', name: 'WOM Sync', button: 'WOM Sync', available: true, count: 1, oldestLabel: 'Wolf [Rolitin] left, still in the group', oldestAt: NOW - 15 * HOUR, waited: '15 hours', url: 'https://x/3' },
    { key: 'modmail', name: 'Modmail', button: 'Modmail', available: true, count: 1, oldestLabel: null, oldestAt: NOW - 13 * HOUR, waited: '13 hours', url: 'https://x/4' },
    { key: 'reminders', name: 'Reminders', button: 'Reminders', available: true, count: 5, oldestLabel: 'Gamma [Bud Curzon], guest day 14', oldestAt: NOW - 14 * DAY, waited: '14 days', url: 'https://x/5' },
    { key: 'gonequiet', name: 'Gone Quiet', button: 'Gone Quiet', available: true, count: 4, oldestLabel: 'Huddy [HooliganHud]', oldestAt: NOW - 43 * DAY, waited: '43 days', url: 'https://x/6' },
  ];
}

function reminderRows() {
  return {
    notApplied: [
      { userId: U1, name: 'Grub', rsn: null, since: NOW - DAY, stage: 1 },
    ],
    guests: [
      { userId: U3, name: 'Gamma', rsn: 'Bud Curzon', since: NOW - 14 * DAY, stage: 14 },
      { userId: U2, name: 'haaqo', rsn: null, since: NOW - 3 * DAY, stage: 3 },
    ],
    goneQuiet: [
      { userId: U4, name: 'Huddy', rsn: 'HooliganHud', standing: 'Member', days: 43, mark: 30, lastActive: '2026-11-06', spell: 'l:1' },
      { userId: U1, name: 'Sam', rsn: null, standing: 'Guest', days: 120, mark: 0, lastActive: null, spell: 'a:2' },
    ],
  };
}

function womState() {
  return {
    cases: [
      { key: 'remove:1090761976898130042:rolitin', kind: 'remove', rsns: ['Rolitin'], line: 'Wolf (Rolitin). Remove from the group by hand.' },
    ],
    sent: { 'remove:1090761976898130042:rolitin': NOW - 15 * HOUR },
  };
}

async function runTests() {
  // ---- 1. tones -------------------------------------------------------------
  {
    assert.strictEqual(hub.toneForAge(HOUR), 'today');
    assert.strictEqual(hub.toneForAge(3 * DAY), 'days');
    assert.strictEqual(hub.toneForAge(13 * DAY), 'days');
    assert.strictEqual(hub.toneForAge(14 * DAY), 'overdue');
    assert.strictEqual(hub.toneForAge(null), 'none');
    assert.strictEqual(hub.toneForStage(1), 'today');
    assert.strictEqual(hub.toneForStage(7), 'days');
    assert.strictEqual(hub.toneForStage(14), 'overdue');
    ok('tones: blue under a day, amber under two weeks, red at two weeks; day stages match');
  }

  // ---- 2. case line split -----------------------------------------------------
  {
    assert.deepStrictEqual(hub.caseParts('Wolf (Rolitin). Remove from the group by hand.'),
      { name: 'Wolf [Rolitin]', action: 'Remove from the group by hand.' });
    assert.deepStrictEqual(hub.caseParts('No dots here'), { name: 'No dots here', action: null });
    ok('case lines: name in brackets, action kept whole');
  }

  // ---- 3. the model -----------------------------------------------------------
  {
    const model = hub.buildModel({
      queueRows: queueRows(),
      reminderRows: reminderRows(),
      contacted: { [`guest:${U3}`]: { stage: 7, at: NOW - 8 * DAY } },
      womState: womState(),
      now: NOW,
    });
    assert.strictEqual(model.verdict, '13 things need a person today.');
    assert.deepStrictEqual(model.startHere,
      { text: 'Huddy [HooliganHud] has gone quiet. Longest wait on the card.', chip: '43 days' },
      'the longest wait leads, as a sentence with its wait');
    const naSec = model.sections[0];
    const apps = naSec.groups[0].entries[0];
    assert.deepStrictEqual(apps, { name: 'Applications', countText: 'nothing waiting', calm: true }, 'an empty queue shrinks to one calm line');
    const checklist = naSec.groups[0].entries[1];
    assert.strictEqual(checklist.countText, '2 waiting');
    assert.deepStrictEqual(checklist.chip, { text: 'waiting 1 day', tone: 'days' });
    const remSec = model.sections[1];
    assert.deepStrictEqual(remSec.groups.map((g) => g.label),
      ['Not applied yet', 'Guests to check in with', 'Gone quiet']);
    const gamma = remSec.groups[1].entries[0];
    assert.strictEqual(gamma.name, 'Gamma [Bud Curzon]');
    assert.match(gamma.facts, /Guest since December 5, 2026/);
    assert.match(gamma.facts, /contacted December 11, 2026/, 'the contacted note rides along');
    assert.deepStrictEqual(gamma.chip, { text: 'day 14', tone: 'overdue' });
    const quiet = remSec.groups[2].entries;
    assert.strictEqual(quiet.length, 1, 'rows not past a quiet mark stay off the card');
    assert.deepStrictEqual(quiet[0].chip, { text: '43 days quiet', tone: 'overdue' });
    const womSec = model.sections[2];
    assert.strictEqual(womSec.groups[0].label, 'Left, still in the group');
    assert.strictEqual(womSec.groups[0].entries[0].name, 'Wolf [Rolitin]');
    assert.strictEqual(womSec.groups[0].entries[0].facts, 'Remove from the group by hand.');
    assert.deepStrictEqual(womSec.groups[0].entries[0].chip, { text: 'waiting 15 hours', tone: 'today' });
    const whole = JSON.stringify(model.sections);
    assert.ok(!ID_LIKE.test(whole), 'no raw Discord ids anywhere on the card');
    ok('model: verdict sums the queues, oldest wait leads, sections carry the detail, names once, no ids');
  }

  // ---- 3b. names that arrive pre-bracketed (live shape, Dec 19, 2026) --------
  {
    const m2 = hub.buildModel({
      queueRows: queueRows(),
      reminderRows: {
        notApplied: [],
        guests: [{ userId: U3, name: 'Gamma [Bud Curzon]', rsn: 'Bud Curzon', since: NOW - 14 * DAY, stage: 14 }],
        goneQuiet: [{ userId: U4, name: 'haaqo [haaqo]', rsn: 'haaqo', days: 41, lastActive: null, standing: 'Friend of the Clan', mark: 30, spell: null }],
      },
      contacted: {},
      womState: { cases: [], sent: {}, names: {} },
      now: NOW,
    });
    const g2 = m2.sections[1].groups.find((g) => g.label === 'Guests to check in with').entries[0];
    assert.strictEqual(g2.name, 'Gamma [Bud Curzon]', 'a pre-bracketed guest name shows the RSN once');
    const q2 = m2.sections[1].groups.find((g) => g.label === 'Gone quiet').entries[0];
    assert.strictEqual(q2.name, 'haaqo', 'name equal to the RSN shows once, no brackets');
    ok('names: rows that arrive pre-bracketed never show the RSN twice');
  }

  // ---- 4. all clear ------------------------------------------------------------
  {
    const empty = queueRows().map((r) => ({ ...r, count: 0, oldestLabel: null, oldestAt: null, waited: null }));
    const model = hub.buildModel({
      queueRows: empty,
      reminderRows: { notApplied: [], guests: [], goneQuiet: [] },
      contacted: {},
      womState: { cases: [], sent: {} },
      now: NOW,
    });
    assert.strictEqual(model.verdict, hub.TEXT.allClear);
    assert.strictEqual(model.startHere, null);
    assert.strictEqual(model.sections[1].calm, hub.TEXT.remindersCalm);
    assert.strictEqual(model.sections[2].calm, hub.TEXT.womAllClear);
    ok('all clear: one calm verdict, no banner, calm sections');
  }

  // ---- 5. unavailable queue + failed reminder load ------------------------------
  {
    const rows = queueRows();
    rows[4] = { ...rows[4], available: false, count: null };
    const model = hub.buildModel({
      queueRows: rows, reminderRows: reminderRows(), contacted: {}, womState: womState(), now: NOW,
    });
    // The reminders queue could not count, but the detail loaded:
    // 2 + 1 + 1 + 4 counted queues + 3 detail people = 11.
    assert.strictEqual(model.verdict, '11 things need a person today.');
    assert.strictEqual(model.sections[0].groups[0].entries[4].countText, 'count unavailable');
    const down = hub.buildModel({
      queueRows: queueRows(), reminderRows: null, contacted: {}, womState: womState(), now: NOW,
    });
    assert.strictEqual(down.sections[1].calm, hub.TEXT.remindersDown);
    ok('failures: an uncountable queue falls back to its detail count; a failed load reads plainly');
  }

  // ---- 6. pickers, not a button wall (the owner, Dec 19, 2026) ----------------------
  {
    const model = hub.buildModel({
      queueRows: queueRows(), reminderRows: reminderRows(), contacted: {}, womState: womState(), now: NOW,
    });
    model.contactPeople = [
      { kind: 'na', userId: U1, name: 'Grub', stage: 1 },
      { kind: 'guest', userId: U3, name: 'Gamma [Bud Curzon]', stage: 14 },
      { kind: 'guest', userId: U2, name: 'Katie [Lawdawg]', stage: 3 },
    ];
    const rows = hub.componentsFor(model, GUILD).map((r) => r.toJSON());
    assert.ok(rows.length <= 4, `picker rows + Refresh only (${rows.length} rows)`);
    const flat = rows.flatMap((r) => r.components);
    assert.strictEqual(flat.filter((c) => c.type === 2).length, 1, 'Refresh is the only button left');
    assert.ok(flat.find((c) => c.custom_id === 'hub:refresh'), 'Refresh stands');
    const menus = flat.filter((c) => c.type === 3);
    assert.deepStrictEqual(menus.map((m) => m.custom_id),
      ['staffhub:goto', 'staffhub:contact', 'staffhub:wom']);
    const goto = menus[0];
    assert.strictEqual(goto.options.length, 6, 'one picker entry per queue');
    assert.strictEqual(goto.options[1].description, '2 waiting');
    assert.strictEqual(goto.options[0].description, 'nothing waiting');
    const contact = menus[1];
    assert.deepStrictEqual(contact.options.map((o) => o.label),
      ['Grub', 'Gamma [Bud Curzon]', 'Katie [Lawdawg]'], 'the picker names the people');
    assert.strictEqual(contact.options[0].value, `na:${U1}`);
    assert.strictEqual(contact.options[1].value, `guest:${U3}`);
    assert.strictEqual(contact.options[1].description, 'Guest day 14');
    const wom = menus[2];
    assert.strictEqual(wom.options.length, 2, 'the case plus Clear all');
    assert.strictEqual(wom.options[0].value, `done:${womSync.caseId('remove:1090761976898130042:rolitin')}`);
    assert.match(wom.options[0].description, /Wolf \[Rolitin\]/);
    assert.strictEqual(wom.options[1].value, 'clearall');
    ok('pickers: Go to, Mark contacted by name, WOM cases, and Refresh alone');
  }

  // ---- 6b. picker choices hand off to the panels' own handlers ------------------
  {
    const STAFF_ROLE = config.roles.staff[0];
    function select(customId, value, { staff = true, owner = false } = {}) {
      const it = {
        customId,
        values: [value],
        user: { id: owner ? config.ownerId : 'staff-person' },
        member: {
          roles: { cache: new Collection(staff ? [[STAFF_ROLE, { id: STAFF_ROLE }]] : []) },
          permissions: { has: () => false },
        },
        client: {},
        replies: [],
        async reply(p) { it.replies.push(p); },
        async deferReply() {},
        async editReply() {},
        async followUp() {},
        async update() {},
        async deferUpdate() {},
      };
      return it;
    }
    // Go to: the pick answers with that queue's own link.
    const go = select('staffhub:goto', 'checklist');
    await hub.handleStaffHubSelect(go, { queueRows: queueRows() });
    assert.match(go.replies[0].content, /https:\/\/x\/2/, 'the queue link comes back');
    // Mark contacted: the reminders handler answers (its own words,
    // its own owner gate) — a staff non-owner hears owner-only.
    const mc = select('staffhub:contact', `guest:${U3}`);
    await hub.handleStaffHubSelect(mc);
    assert.strictEqual(mc.replies[0].content, reminderPanel.TEXT.ownerOnly);
    // WOM Clear all with no cases on file: the WOM handler answers.
    const wa = select('staffhub:wom', 'clearall', { owner: true });
    await hub.handleStaffHubSelect(wa);
    assert.ok(wa.replies.length >= 1, 'the WOM handler answered the clear-all pick');
    // Not staff: nothing runs.
    const no = select('staffhub:goto', 'checklist', { staff: false });
    await hub.handleStaffHubSelect(no, { queueRows: queueRows() });
    assert.strictEqual(no.replies[0].content, hub.TEXT.staffOnly);
    ok('picker hands: Go to links, Mark contacted and WOM act through the home handlers');
  }

  // ---- 7. card payload + embed fallback -------------------------------------------
  {
    const model = hub.buildModel({
      queueRows: queueRows(), reminderRows: reminderRows(), contacted: {}, womState: womState(), now: NOW,
    });
    model.contactPeople = [];
    const payload = hub.cardPayload(model, NOW);
    assert.strictEqual(payload.title, 'Staff Hub');
    assert.strictEqual(payload.sections.length, 3);
    const png = Buffer.from([137, 80, 78, 71]);
    const card = await hub.renderCard(model, { now: NOW, guildId: GUILD, fetchCard: async () => png });
    assert.strictEqual(card.files[0].attachment, png);
    assert.deepStrictEqual(card.embeds, []);
    assert.deepStrictEqual(card.allowedMentions, { parse: [] });
    const embed = hub.renderEmbed(model, { now: NOW, guildId: GUILD });
    assert.strictEqual(embed.embeds.length, 1);
    assert.deepStrictEqual(embed.attachments, [], 'the fallback clears any old picture');
    assert.match(embed.embeds[0].data.description, /13 things need a person today\./);
    ok('payloads: the card carries the model; the fallback embed carries the verdict and clears the picture');
  }

  // ---- 8. refresh button gate -------------------------------------------------------
  {
    function interaction({ staff }) {
      const STAFF_ROLE = config.roles.staff[0];
      const it = {
        customId: 'hub:refresh',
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
    const outsider = interaction({ staff: false });
    await hub.handleStaffHubButton(outsider);
    assert.deepStrictEqual(outsider.replies, [{ content: hub.TEXT.staffOnly, ephemeral: true }]);
    const staffer = interaction({ staff: true });
    await hub.handleStaffHubButton(staffer);
    assert.deepStrictEqual(staffer.deferred, [{ ephemeral: true }]);
    assert.deepStrictEqual(staffer.edits, [hub.TEXT.refreshFailed], 'no guild: told plainly, privately');
    ok('refresh button: non-staff refused ephemerally; staff get a private plain-words answer');
  }

  // ---- 9. refresh: post + pin once, edit in place, card then fallback ----------------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
    const qfiles = {};
    for (const k of Object.keys(na.FILES)) {
      qfiles[k] = path.join(dir, `${k}.json`);
      fs.writeFileSync(qfiles[k], JSON.stringify({ [GUILD]: {} }));
    }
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
    const guild = { id: GUILD, members: { cache: new Map() } };
    const client = {
      guilds: { cache: new Map([[GUILD, guild]]) },
      users: { cache: new Map() },
      channels: { fetch: async (id) => { fetched.push(id); return id === homeId ? channel : null; } },
    };
    const loadRows = async () => ({ guild, members: new Map(), rows: reminderRows() });
    const png = Buffer.from([137, 80, 78, 71]);
    let cardCalls = 0;
    const goodCard = async () => { cardCalls += 1; return png; };

    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard, contacted: {} }), true);
    assert.strictEqual(sent.length, 1, 'first run posts');
    assert.deepStrictEqual(pins, ['m1'], 'and pins');
    assert.deepStrictEqual(fetched, [homeId], 'only Bot-Commands-Staff is touched');
    assert.strictEqual(sent[0].payload.files[0].attachment, png, 'the card picture posts');
    assert.strictEqual(cardCalls, 1);

    const deadCard = async () => { throw new Error('card service down'); };
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW + HOUR, loadRows, fetchCard: deadCard, contacted: {} }), true);
    assert.strictEqual(sent.length, 1, 'second run posts nothing new');
    assert.strictEqual(edits.length, 1, 'it edits in place');
    assert.strictEqual(edits[0].p.embeds.length, 1, 'a dead card service falls back to the embed');
    assert.deepStrictEqual(edits[0].p.attachments, []);
    assert.deepStrictEqual(pins, ['m1'], 'an edit does not re-pin');
    fs.rmSync(dir, { recursive: true, force: true });
    ok('refresh: posts and pins once, edits in place after, card first with an embed fallback');
  }

  // ---- 10. registrations --------------------------------------------------------------
  {
    const btnSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'buttons.js'), 'utf8');
    assert.ok(btnSrc.includes("kind === 'hub'"), 'buttons route the hub kind');
    const idx = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const line = idx.split('\n').find((l) => l.includes("name: 'staff-hub'"));
    assert.ok(line && line.includes('periodMs: 30 * 60 * 1000'), `due job on 30 minutes: ${line}`);
    assert.ok(idx.includes("step('staff-hub'"), 'ensured at boot');
    assert.strictEqual(hub.REFRESH_MS, 30 * 60 * 1000);
    ok('registrations: Refresh routed, due job every 30 minutes, ensure at boot');
  }

  console.log(`\nstaff-hub-tests: ${passed} groups passed`);
}

runTests().catch((err) => {
  console.error('staff-hub-tests FAILED:', err);
  process.exit(1);
});
