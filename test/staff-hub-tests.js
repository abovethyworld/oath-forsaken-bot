// Tests for the Staff Hub card (src/staff/staff-hub.js, Dec 19, 2026;
// summary-only shape Dec 20, 2026): the pure model over fixture
// queue rows (verdict math, START HERE pick across the six queues,
// urgency tones, calm lines for empty queues, one summary section
// and no detail sections), the button set in the new card style
// (Dec 24, 2026: all six jump links out front, Refresh beside
// WOM Sync and Modmail on the second row; the More queues menu
// was removed the same day at the owner's ruling), the staff
// gate on Refresh, and the post / pin-once / edit-in-place
// refresh against a fake channel, card first with a text fallback,
// including the one-time conversion of a pre-style post.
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
const hub = require('../src/staff/staff-hub');
const na = require('../src/staff/needs-attention');
const config = require('../src/config');

const GUILD = config.guildId;
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const EPOCH = 1420070400000n;
const idAt = (ms) => String((BigInt(ms) - EPOCH) << 22n);
const ID_LIKE = /\b\d{17,19}\b/;

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function queueRows() {
  return [
    { key: 'applications', name: 'Applications', button: 'Applications', available: true, count: 0, oldestLabel: null, oldestAt: null, waited: null, url: 'https://x/1' },
    { key: 'checklist', name: 'CC Rank Checklist', button: 'CC Checklist', available: true, count: 2, oldestLabel: 'Odin [Bax Da Boy] (to BOTW Winner)', oldestAt: NOW - DAY, waited: '1 Day', url: 'https://x/2' },
    { key: 'wom', name: 'WOM Sync', button: 'WOM Sync', available: true, count: 1, oldestLabel: 'Wolf [Rolitin] Left, Still In The Group', oldestAt: NOW - 15 * HOUR, waited: '15 Hours', url: 'https://x/3' },
    { key: 'modmail', name: 'Modmail', button: 'Modmail', available: true, count: 1, oldestLabel: null, oldestAt: NOW - 13 * HOUR, waited: '13 Hours', url: 'https://x/4' },
    { key: 'reminders', name: 'Reminders', button: 'Reminders', available: true, count: 5, oldestLabel: 'Gamma [Bud Curzon], guest day 14', oldestAt: NOW - 14 * DAY, waited: '14 Days', url: 'https://x/5' },
    { key: 'gonequiet', name: 'Gone Quiet', button: 'Gone Quiet', available: true, count: 4, oldestLabel: 'Huddy [HooliganHud]', oldestAt: NOW - 43 * DAY, waited: '43 Days', url: 'https://x/6' },
  ];
}

function reminderRows() {
  return {
    notApplied: [{ userId: 'u-grub', name: 'Grub', days: 1 }],
    guests: [{ userId: 'u-gamma', name: 'Gamma', rsn: 'Bud Curzon', days: 14 }],
    quiet: [{ userId: 'u-huddy', name: 'Huddy', rsn: 'HooliganHud', days: 43, never: true }],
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
    ok('tones: blue under a day, amber under two weeks, red at two weeks');
  }

  // ---- 3. the model -----------------------------------------------------------
  {
    const model = hub.buildModel({ queueRows: queueRows(), now: NOW });
    assert.strictEqual(model.total, 13, 'the model totals the waiting count');
    assert.ok(!('verdict' in model), 'no verdict line rides the model (Dec 27, 2026: the line came off the card)');
    assert.deepStrictEqual(model.startHere,
      { text: 'Huddy [HooliganHud] has gone quiet. Longest wait on the card.', chip: '43 Days' },
      'the longest wait leads, as a sentence with its wait');
    assert.strictEqual(model.sections.length, 1, 'the Needs Attention summary is the only section');
    const naSec = model.sections[0];
    assert.strictEqual(naSec.title, 'Needs Attention');
    const apps = naSec.groups[0].entries[0];
    assert.deepStrictEqual(apps, { name: 'Applications', countText: 'Nothing Waiting', calm: true }, 'an empty queue shrinks to one calm line');
    const checklist = naSec.groups[0].entries[1];
    assert.strictEqual(checklist.countText, '2 Waiting');
    assert.deepStrictEqual(checklist.chip, { text: 'Waiting 1 Day', tone: 'days' });
    const whole = JSON.stringify(model.sections);
    assert.ok(!ID_LIKE.test(whole), 'no raw Discord ids anywhere on the card');
    // Dec 27, 2026, the hub cards pass: the row holding the longest
    // wait carries the START HERE mark, exactly one row.
    const leads = naSec.groups[0].entries.filter((e) => e.lead);
    assert.deepStrictEqual(leads.map((e) => e.name), ['Gone Quiet'], 'the longest-wait row is the one lead row');
    ok('model: verdict sums the queues, oldest wait leads, summary rows only, names once, no ids');

  }

  // ---- 4. all clear ------------------------------------------------------------
  {
    const empty = queueRows().map((r) => ({ ...r, count: 0, oldestLabel: null, oldestAt: null, waited: null }));
    const model = hub.buildModel({ queueRows: empty, now: NOW });
    assert.strictEqual(model.total, 0);
    assert.strictEqual(model.startHere, null);
    assert.strictEqual(model.sections.length, 1);
    assert.ok(model.sections[0].groups[0].entries.every((e) => e.calm), 'every queue is one calm line');
    ok('all clear: no banner, calm summary rows');
  }

  // ---- 5. unavailable queue ------------------------------------------------------
  {
    const rows = queueRows();
    rows[4] = { ...rows[4], available: false, count: null };
    const model = hub.buildModel({ queueRows: rows, now: NOW });
    // The reminders queue could not count: the total sums the five
    // queues that could (0 + 2 + 1 + 1 + 4 = 8) and the row says so.
    assert.strictEqual(model.total, 8);
    assert.strictEqual(model.sections[0].groups[0].entries.find((e) => e.name === 'Reminders').countText, 'Count Unavailable');
    ok('failures: an uncountable queue reads plainly and stays out of the total');
  }

  // ---- 6. dashboard only: all six links out front, Refresh ------------------
  {
    const model = hub.buildModel({ queueRows: queueRows(), now: NOW });
    const rows = hub.buttonRowsFor(model, GUILD).map((r) => r.toJSON());
    // Dec 27, 2026, the hub cards pass: three to a row, the six
    // queues over two rows in card order, the doors beside Refresh
    // last; each link reads as its card row.
    assert.strictEqual(rows.length, 3, 'three rows: the queues three to a row, then the doors beside Refresh');
    const queueLinks = [...rows[0].components, ...rows[1].components].filter((c) => c.type === 2 && c.style === 5);
    const frontLinks = queueLinks.slice(0, 5);
    assert.deepStrictEqual(queueLinks.map((l) => l.label),
      ['Applications', 'CC Rank Checklist', 'Reminders', 'Gone Quiet', 'WOM Sync', 'Modmail'],
      'the six queues fill the first two rows in card order, each labelled as its card row');
    assert.deepStrictEqual(frontLinks.map((l) => l.url),
      ['https://x/1', 'https://x/2', 'https://x/5', 'https://x/6', 'https://x/3'], 'queue links land where they land today');
    const secondLinks = [queueLinks[5], ...rows[2].components.filter((c) => c.type === 2 && c.style === 5)];
    assert.deepStrictEqual(secondLinks.map((l) => l.label), ['Modmail', 'Mod And Notes', 'Bot Commands'],
      'Modmail closes the queues; the Mod and Notes door opens the last row, the Bot Commands thread link beside it');
    assert.deepStrictEqual(secondLinks.map((l) => l.url),
      [`https://discord.com/channels/${GUILD}/${config.modmail.parentChannelId}`,
        `https://discord.com/channels/${GUILD}/${config.channels.modLog}`,
        `https://discord.com/channels/${GUILD}/${config.staffControls.parentChannelId}`],
      'the Modmail link lands on the Modmail channel itself (Dec 26, 2026); '
      + 'Mod and Notes lands on the channel until a dashboard post id is stored; '
      + 'Bot Commands falls back to the hub channel until its thread record stands');
    const controls = rows.flatMap((r) => r.components).filter((c) => c.type === 2 && c.style !== 5);
    assert.deepStrictEqual(controls.map((c) => c.custom_id), ['hub:refresh'],
      'Refresh is the only working button on the post');
    assert.strictEqual(rows[2].components[rows[2].components.length - 1].custom_id, 'hub:refresh',
      'Refresh rides at the end of the last row');
    const everyLink = [...frontLinks, ...secondLinks];
    assert.strictEqual(everyLink.length, 8, 'all six queues land from the hub in one tap, plus the Mod and Notes jump and the Bot Commands thread link');
    assert.deepStrictEqual(rows.map((r) => r.components.length), [3, 3, 3],
      'the queues split three and three; the doors row carries Mod and Notes, Bot Commands and Refresh in this set');
    const flat = rows.flatMap((r) => r.components);
    assert.strictEqual(flat.filter((c) => c.type === 3).length, 0, 'no pickers on the dashboard');
    assert.ok(!flat.some((c) => String(c.custom_id || '').startsWith('remind:')), 'no Mark contacted on the hub');
    assert.ok(!flat.some((c) => String(c.custom_id || '').startsWith('womsync:')), 'no WOM actions on the hub');
    // The menu's absence is pinned, not just unmentioned (Dec 24,
    // 2026 ruling): no hub:more button in either payload, no More
    // queues label, and no menu handler left on the module.
    const whole = JSON.stringify(rows);
    assert.ok(!whole.includes('hub:more'), 'no hub:more button in the payload');
    assert.ok(!whole.includes('More queues'), 'no More queues label on the post');
    assert.strictEqual(hub.handleStaffHubOverflow, undefined, 'the menu handler is gone');
    assert.strictEqual(hub.menuComponentsFor, undefined, 'the menu list builder is gone');
    assert.strictEqual(hub.TEXT.more, undefined, 'the menu words are gone');
    ok('dashboard: links out front three to a row, Refresh last, no More queues menu anywhere');
  }

  // ---- 6b. Mod and Notes link: the dashboard post once its id is stored -----
  {
    const dash = require('../src/staff/modnotes-dashboard');
    files.set(dash.STATE_FILE, { postId: '1586515065631285299' });
    try {
      const model = hub.buildModel({ queueRows: queueRows(), now: NOW });
      const rows = hub.buttonRowsFor(model, GUILD).map((r) => r.toJSON());
      const lastLinks = rows[2].components.filter((c) => c.type === 2 && c.style === 5);
      const mn = lastLinks.find((l) => l.label === 'Mod And Notes');
      assert.ok(mn, 'the Mod and Notes link stands on the last row');
      assert.strictEqual(mn.url,
        `https://discord.com/channels/${GUILD}/${config.channels.modLog}/1586515065631285299`,
        'with a stored dashboard post id, the link lands on the dashboard post itself');
      assert.strictEqual(hub.modnotesButton(GUILD).toJSON().url, mn.url, 'the button builder reads the same door');
      assert.ok(hub.HUB_FEED_STORES.has('modnotes-dashboard'), 'a dashboard repost pokes a hub re-render');
    } finally {
      files.delete(dash.STATE_FILE);
    }
    ok('mod and notes link: channel fallback, then the dashboard post itself once its id is stored');
  }

  // ---- 7. card payload + text fallback, both in the new style -------------------
  {
    const { MessageFlags } = require('discord.js');
    const model = hub.buildModel({ queueRows: queueRows(), now: NOW });
    const payload = hub.cardPayload(model, NOW);
    assert.strictEqual(payload.title, 'Staff Hub');
    assert.ok(!('verdict' in payload), 'the card payload carries no verdict line');
    assert.strictEqual(payload.sections.length, 1);
    const png = Buffer.from([137, 80, 78, 71]);
    const card = await hub.renderCard(model, { now: NOW, guildId: GUILD, fetchCard: async () => png });
    assert.strictEqual(card.files[0].attachment, png);
    assert.strictEqual(card.flags, MessageFlags.IsComponentsV2, 'the card posts in the new style');
    assert.ok(!('embeds' in card), 'no embeds on a new-style post');
    const container = card.components[0].toJSON();
    assert.strictEqual(container.type, 17, 'one container carries the post');
    assert.strictEqual(container.accent_color, 0xA31621, 'the house red frames it');
    const gallery = container.components.find((c) => c.type === 12);
    assert.ok(gallery && gallery.items[0].media.url === 'attachment://staff-hub.png', 'the card picture sits in the container');
    assert.strictEqual(container.components.filter((c) => c.type === 1).length, 3, 'the three button rows ride inside');
    assert.deepStrictEqual(card.allowedMentions, { parse: [] });
    const fallback = hub.renderFallback(model, { now: NOW, guildId: GUILD });
    assert.ok(!JSON.stringify(fallback.components.map((c) => c.toJSON())).includes('hub:more'),
      'the fallback carries no menu button either');
    assert.strictEqual(fallback.flags, MessageFlags.IsComponentsV2, 'the fallback stays in the new style');
    assert.deepStrictEqual(fallback.files, [], 'the fallback carries no picture');
    const fbContainer = fallback.components[0].toJSON();
    const text = fbContainer.components.find((c) => c.type === 10);
    assert.ok(text, 'the fallback words stand as container text');
    assert.ok(!text.content.includes('need a person today'), 'the fallback carries no verdict line either');
    // Bug pass, Dec 21, 2026: the queue lines read "[object Object]".
    assert.ok(!text.content.includes('[object'), text.content);
    assert.match(text.content, /^\*\*Applications:\*\* .+$/m);
    const down = queueRows().map((r) => ({ ...r, available: false, count: null, oldestAt: null, waited: null }));
    const downModel = hub.buildModel({ queueRows: down, now: NOW });
    assert.strictEqual(downModel.total, 0, 'unread queues add nothing to the total');
    assert.ok(downModel.sections[0].groups[0].entries.every((e) => e.countText === 'Count Unavailable'),
      'unread queues say so on their own rows, never under an all-clear');
    ok('payloads: the card and the fallback both stand in the new style, no verdict line on either');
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
      const m = { id, payload, pin: async () => { pins.push(id); m.pinned = true; }, edit: async (p) => { edits.push({ id, p }); m.payload = p; return m; } };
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

    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard }), true);
    assert.strictEqual(sent.length, 2, 'first run posts the header, then the hub post under it');
    assert.strictEqual(sent[0].payload.files[0].name, 'Staff-Hub-Header-v1.png', 'the header art posts first, from the shipped asset');
    assert.deepStrictEqual(pins, ['m1', 'm2'], 'and pins both, header first');
    assert.deepStrictEqual(fetched, [homeId], 'only Bot-Commands-Staff is touched');
    assert.strictEqual(sent[1].payload.files[0].attachment, png, 'the card picture posts');
    assert.strictEqual(cardCalls, 1);

    const deadCard = async () => { throw new Error('card service down'); };
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW + HOUR, loadRows, fetchCard: deadCard }), true);
    assert.strictEqual(sent.length, 2, 'second run posts nothing new: the standing header is adopted, not re-posted');
    assert.strictEqual(edits.length, 0, 'a dead card service makes no edit: the standing picture is never replaced by text (Dec 26, 2026)');
    assert.deepStrictEqual(pins, ['m1', 'm2'], 'no re-pin either');
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW + 2 * HOUR, loadRows, fetchCard: goodCard }), true);
    assert.strictEqual(edits.length, 1, 'the next good render edits the picture in place again');
    assert.strictEqual(edits[0].p.files[0].attachment, png, 'the restored edit carries the picture');
    assert.deepStrictEqual(pins, ['m1', 'm2'], 'an edit does not re-pin');
    fs.rmSync(dir, { recursive: true, force: true });
    ok('refresh: posts and pins once, edits in place after, and a dead card service keeps the standing picture');
  }

  // ---- 9c. keeping pass: a standing text-shaped post is restored to the picture ----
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
    const shapeOf = (p) => (p.components || []).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c));
    const makeMsg = (payload) => {
      const id = `m${++n}`;
      const m = {
        id, payload, components: shapeOf(payload),
        pin: async () => { pins.push(id); m.pinned = true; },
        edit: async (p) => { edits.push({ id, p }); m.payload = p; m.components = shapeOf(p); return m; },
      };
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
    const guild = { id: GUILD, members: { cache: new Map() } };
    const client = {
      guilds: { cache: new Map([[GUILD, guild]]) },
      users: { cache: new Map() },
      channels: { fetch: async (id) => (id === homeId ? channel : null) },
    };
    const loadRows = async () => ({ guild, members: new Map(), rows: reminderRows() });
    const png = Buffer.from([137, 80, 78, 71]);
    const goodCard = async () => png;
    const deadCard = async () => { throw new Error('card service down'); };

    // The card service is down at the hub's first post: the text
    // version stands (the only fallback left). The header art is
    // a shipped file, not a card render, so the header post (m1)
    // lands either way; the text post is the hub post (m2).
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: deadCard }), true);
    assert.strictEqual(sent.length, 2, 'the header and the first hub post land even with the card service down');
    assert.strictEqual(hub.messageHasPicture(sent[1]), false, 'the first hub post stands in the text shape');
    // A change-driven refresh whose counts match that render
    // would normally make no edit - but the standing post is in
    // the text shape, so the refresh restores the picture form.
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard, guarded: true }), true);
    assert.strictEqual(edits.length, 1, 'the keeping pass edits the text post back into the picture');
    assert.strictEqual(edits[0].p.files[0].attachment, png, 'the restored post carries the picture');
    assert.strictEqual(hub.messageHasPicture(msgs.get('m2')), true, 'the standing post is a picture again');
    // Once the picture stands, an unchanged guarded refresh goes
    // back to making no edit.
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard, guarded: true }), true);
    assert.strictEqual(edits.length, 1, 'picture standing and counts unchanged: no further edit');
    fs.rmSync(dir, { recursive: true, force: true });
    ok('keeping pass: a standing text-shaped post is restored to the picture, even with unchanged counts');
  }

  // ---- 9b. conversion: a pre-style post is replaced once -------------------------
  {
    const { MessageFlags } = require('discord.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-convert-test-'));
    const qfiles = {};
    for (const k of Object.keys(na.FILES)) {
      qfiles[k] = path.join(dir, `${k}.json`);
      fs.writeFileSync(qfiles[k], JSON.stringify({ [GUILD]: {} }));
    }
    const homeId = config.staffControls.parentChannelId;
    const deleted = []; const pins = []; const sent = [];
    const msgs = new Map();
    const classic = {
      id: 'old1',
      flags: { has: () => false },
      pin: async () => {},
      edit: async () => { throw new Error('a pre-style post cannot take the style by edit'); },
      delete: async () => { deleted.push('old1'); msgs.delete('old1'); },
    };
    msgs.set('old1', classic);
    const panelFile = path.join(__dirname, '..', 'data', 'panel-messages.json');
    files.set(panelFile, { 'staff-hub': { channelId: homeId, messageId: 'old1' } });
    let n = 100;
    const channel = {
      id: homeId,
      send: async (p) => {
        const id = `m${++n}`;
        const m = { id, payload: p, flags: { has: (f) => f === MessageFlags.IsComponentsV2 }, pin: async () => { pins.push(id); m.pinned = true; }, edit: async (p2) => { m.payload = p2; return m; } };
        msgs.set(id, m); sent.push(m);
        return m;
      },
      messages: {
        fetch: async (id) => {
          if (msgs.has(id)) return msgs.get(id);
          const e = new Error('Unknown Message'); e.code = 10008; throw e;
        },
      },
    };
    const guild = { id: GUILD, members: { cache: new Map() } };
    const client = {
      guilds: { cache: new Map([[GUILD, guild]]) },
      users: { cache: new Map() },
      channels: { fetch: async (id) => (id === homeId ? channel : null) },
    };
    const loadRows = async () => ({ guild, members: new Map(), rows: reminderRows() });
    const png = Buffer.from([137, 80, 78, 71]);
    const goodCard = async () => png;
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard }), true);
    assert.deepStrictEqual(deleted, ['old1'], 'the pre-style post is deleted');
    assert.strictEqual(sent.length, 2, 'the header post and the converted hub post land');
    assert.strictEqual(sent[1].payload.flags, MessageFlags.IsComponentsV2, 'the new post stands in the new style');
    assert.deepStrictEqual(pins, [sent[0].id, sent[1].id], 'the header and the new post are pinned');
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW + HOUR, loadRows, fetchCard: goodCard }), true);
    assert.strictEqual(sent.length, 2, 'the converted post edits in place after');
    assert.deepStrictEqual(deleted, ['old1'], 'nothing else is ever deleted');
    fs.rmSync(dir, { recursive: true, force: true });
    ok('conversion: the first refresh replaces a pre-style post once, then edits in place');
  }

  // ---- 9d. the header post: recorded beside the panel, re-posted when it goes ---------
  {
    const { MessageFlags } = require('discord.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-header-test-'));
    const qfiles = {};
    for (const k of Object.keys(na.FILES)) {
      qfiles[k] = path.join(dir, `${k}.json`);
      fs.writeFileSync(qfiles[k], JSON.stringify({ [GUILD]: {} }));
    }
    const homeId = config.staffControls.parentChannelId;
    const panelFile = path.join(__dirname, '..', 'data', 'panel-messages.json');
    files.set(panelFile, {});
    const sent = []; const pins = []; const deleted = [];
    const msgs = new Map();
    let n = 0;
    const makeMsg = (payload) => {
      const id = `m${++n}`;
      const m = {
        id, payload, createdTimestamp: n,
        flags: { has: (f) => f === MessageFlags.IsComponentsV2 },
        pin: async () => { pins.push(id); m.pinned = true; },
        edit: async (p) => { m.payload = p; return m; },
        delete: async () => { deleted.push(id); msgs.delete(id); },
      };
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
    const guild = { id: GUILD, members: { cache: new Map() } };
    const client = {
      guilds: { cache: new Map([[GUILD, guild]]) },
      users: { cache: new Map() },
      channels: { fetch: async (id) => (id === homeId ? channel : null) },
    };
    const loadRows = async () => ({ guild, members: new Map(), rows: reminderRows() });
    const png = Buffer.from([137, 80, 78, 71]);
    const goodCard = async () => png;
    const record = () => files.get(panelFile)['staff-hub'];

    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard }), true);
    assert.deepStrictEqual(sent.map((m) => m.id), ['m1', 'm2'], 'the header posts first, the hub post under it');
    assert.strictEqual(record().headerPostId, 'm1', 'the header id rides the panel record beside the panel id');
    assert.strictEqual(record().messageId, 'm2');

    // The header post is deleted by hand. The next refresh proves
    // it gone (10008), re-posts it from the shipped art, and
    // re-posts the panel under it so the pair stands in order.
    msgs.delete('m1');
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW + HOUR, loadRows, fetchCard: goodCard }), true);
    assert.deepStrictEqual(sent.map((m) => m.id), ['m1', 'm2', 'm3', 'm4'], 'a fresh header posts, then a fresh hub post under it');
    assert.strictEqual(sent[2].payload.files[0].name, 'Staff-Hub-Header-v1.png', 'the re-post carries the shipped art');
    assert.deepStrictEqual(deleted, ['m2'], 'the out-of-order hub post is the one re-posted');
    assert.strictEqual(record().headerPostId, 'm3', 'the record follows the new header');
    assert.strictEqual(record().messageId, 'm4');
    assert.deepStrictEqual(pins, ['m1', 'm2', 'm3', 'm4'], 'both posts of both pairs stand pinned');

    // A later refresh adopts the standing header: nothing posts.
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW + 2 * HOUR, loadRows, fetchCard: goodCard }), true);
    assert.strictEqual(sent.length, 4, 'the standing header is adopted, never re-posted');
    assert.deepStrictEqual(pins, ['m1', 'm2', 'm3', 'm4'], 'and nothing re-pins');
    fs.rmSync(dir, { recursive: true, force: true });
    ok('header: recorded beside the panel, re-posted from the asset when it goes, the panel re-posted under it');
  }

  // ---- 10. registrations --------------------------------------------------------------
  {
    const btnSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'buttons.js'), 'utf8');
    assert.ok(btnSrc.includes("kind === 'hub'"), 'buttons route the hub kind');
    // Only hub:refresh is the Staff Hub's. Every other
    // hub:* button is a /profile card button: the staff route must be
    // limited to that one and must come before the profile route, or
    // members pressing profile tabs get "That button is for staff
    // only." (Dec 21, 2026). The hub:more route went away with the
    // More queues menu (Dec 24, 2026 ruling): it stays unclaimed.
    const staffRoute = btnSrc.indexOf("kind === 'hub' && roleId === 'refresh'");
    const profileRoute = btnSrc.indexOf("kind === 'hub') return handleHubButton");
    assert.ok(staffRoute !== -1, 'the staff hub route is limited to hub:refresh');
    assert.ok(!btnSrc.includes("roleId === 'more'"), 'the hub:more route is unclaimed');
    assert.ok(profileRoute !== -1, 'the profile hub route is present');
    assert.ok(staffRoute < profileRoute, 'the refresh route is checked before the profile route');
    const idx = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const line = idx.split('\n').find((l) => l.includes("name: 'staff-hub'"));
    assert.ok(line && line.includes('periodMs: 30 * 60 * 1000'), `due job on 30 minutes: ${line}`);
    assert.ok(idx.includes("step('staff-hub'"), 'ensured at boot');
    assert.strictEqual(hub.REFRESH_MS, 30 * 60 * 1000);
    ok('registrations: Refresh routed, due job every 30 minutes, ensure at boot');
  }

  // ---- 11. merge session 2: the Hub's Modmail row reads the engine store ------
  {
    const T = idAt(NOW - 2 * DAY);
    const stores = {
      applications: { [GUILD]: { __decided: {} } },
      membership: {},
      checklist: { entries: [], messageId: null },
      wom: { cases: [], sent: {} },
      modmail: { panelMessageId: null, conversations: {} }, // old store: nothing left open
      conversations: { conversations: { [T]: { threadId: T, userId: idAt(NOW - 900 * DAY), door: 'dm', kind: null, openedAt: NOW - 2 * DAY } } },
      reminderPanel: {},
      reminderRows: { notApplied: [], guests: [], goneQuiet: [] },
    };
    const rows = na.computeCounts(stores, { guildId: GUILD, now: NOW, nameFor: () => 'Wren' });
    const model = hub.buildModel({ queueRows: rows, now: NOW });
    const entries = model.sections[0].groups[0].entries;
    const mm = entries.find((e) => e.name === 'Modmail');
    assert.strictEqual(mm.countText, '1 Waiting', 'an engine conversation counts on the Hub');
    assert.strictEqual(model.total, 1);
    assert.strictEqual(model.startHere.text, 'Modmail With Wren has waited in Modmail. Longest wait on the card.');
    const link = rows.find((r) => r.key === 'modmail').url;
    assert.strictEqual(link, `https://discord.com/channels/${GUILD}/${T}`, 'the jump goes to the engine thread');
    ok('hub: a conversation on the new engine store shows in the Modmail row, the total and START HERE');
  }

  // ---- 13. one list: the card rows and the buttons in the same order -------------
  {
    // The fixture rows arrive in the count engine's order (WOM
    // Sync and Modmail ahead of Reminders and Gone Quiet); the
    // card and the buttons must both stand in the one surface
    // order regardless.
    const rows = queueRows();
    rows.push({ key: 'modnotes', name: 'Mod And Notes', button: 'Mod And Notes', available: true, count: null, oldestLabel: null, oldestAt: null, waited: null, plainText: 'Member Notes', url: 'https://x/7' });
    rows.push({ key: 'controls', name: 'Staff Controls', button: 'Staff Controls', available: true, count: null, oldestLabel: null, oldestAt: null, waited: null, plainText: 'Staff Commands', url: 'https://x/9' });
    rows.push({ key: 'bountycontrols', name: 'Bounty Controls', button: 'Bounty Controls', available: true, count: null, oldestLabel: null, oldestAt: null, waited: null, plainText: 'Post And Run Bounties', url: 'https://x/11' });
    const model = hub.buildModel({ queueRows: rows, now: NOW });
    const entries = model.sections[0].groups[0].entries;
    assert.deepStrictEqual(entries.map((e) => e.name),
      ['Applications', 'CC Rank Checklist', 'Reminders', 'Gone Quiet', 'WOM Sync', 'Modmail'],
      'the queue rows stand in the one surface order');
    assert.strictEqual(model.sections.length, 2, 'the doors stand in a second section of their own');
    const panelSec = model.sections[1];
    assert.strictEqual(panelSec.title, 'Panels', 'the doors section is named for what it holds');
    assert.strictEqual(panelSec.joined, true, 'the doors section draws joined: one frame, dividers between the rows');
    const doorEntries = panelSec.groups[0].entries;
    assert.deepStrictEqual(doorEntries.map((e) => e.name),
      ['Mod And Notes', 'Staff Controls', 'Bounty Controls'],
      'the door rows keep the surface order inside their section');
    assert.deepStrictEqual(hub.QUEUE_ORDER,
      ['applications', 'checklist', 'reminders', 'gonequiet', 'wom', 'modmail', 'modnotes', 'controls', 'bountycontrols'],
      'the one ordered list of surfaces');
    const notesEntry = doorEntries.find((e) => e.name === 'Mod And Notes');
    assert.deepStrictEqual(notesEntry, { name: 'Mod And Notes', countText: 'Member Notes', calm: true, plain: true },
      'the Mod and Notes row stands plain, no number on it');
    const controlsEntry = doorEntries.find((e) => e.name === 'Staff Controls');
    assert.deepStrictEqual(controlsEntry, { name: 'Staff Controls', countText: 'Staff Commands', calm: true, plain: true },
      'the Staff Controls row carries no count, only the panel lead as its plain line');
    const bountyEntry = doorEntries.find((e) => e.name === 'Bounty Controls');
    assert.deepStrictEqual(bountyEntry, { name: 'Bounty Controls', countText: 'Post And Run Bounties', calm: true, plain: true },
      'the Bounty Controls row carries no count, only the owner line as its plain text');
    assert.strictEqual(model.total, 13, 'the standing count and the plain rows never feed the total');
    const btnRows = hub.buttonRowsFor(model, GUILD).map((r) => r.toJSON());
    const btns = btnRows
      .flatMap((r) => r.components)
      .map((b) => b.label);
    assert.deepStrictEqual(btns,
      ['Applications', 'CC Rank Checklist', 'Reminders', 'Gone Quiet', 'WOM Sync', 'Modmail', 'Mod And Notes', 'Staff Controls', 'Bounty Controls', 'Bot Commands', 'Refresh'],
      'the buttons stand in the same order as the rows and read as the rows, the Bot Commands thread link after the surfaces, Refresh last');
    assert.deepStrictEqual(btnRows.map((r) => r.components.length), [3, 3, 5], 'the queues split three and three; the doors row holds five');
    const lastRow = btnRows[2].components;
    assert.strictEqual(lastRow[1].url, 'https://x/9', 'the Staff Controls button lands where its row points');
    assert.strictEqual(lastRow[2].url, 'https://x/11', 'the Bounty Controls button lands where its row points');
    assert.strictEqual(lastRow[3].label, 'Bot Commands', 'the Bot Commands link stands after the surfaces');
    assert.strictEqual(lastRow[4].custom_id, 'hub:refresh', 'Refresh still rides last');
    ok('one list: card rows and buttons share the surface order, the three plain rows carry no count');
  }

  // ---- 13f. Bot Commands link: the thread record, and the ensure door --------
  {
    // No record: the button falls back to the hub channel.
    assert.strictEqual(hub.botCommandsThreadUrl(GUILD),
      `https://discord.com/channels/${GUILD}/${config.staffControls.parentChannelId}`,
      'no thread record: the link falls back to the hub channel');
    // A standing record: the button reads the thread from it.
    files.set(hub.BOT_COMMANDS_STATE_FILE, { threadId: '1590000000000000001' });
    try {
      assert.strictEqual(hub.botCommandsThreadUrl(GUILD),
        `https://discord.com/channels/${GUILD}/1590000000000000001`,
        'the link reads its thread from the stored record, never a hard-coded id');
      assert.strictEqual(hub.botCommandsButton(GUILD).toJSON().url,
        `https://discord.com/channels/${GUILD}/1590000000000000001`,
        'the button builder reads the same record');
    } finally {
      files.delete(hub.BOT_COMMANDS_STATE_FILE);
    }

    // The ensure door: creates the thread under the hub channel
    // when the record names none, records it, and adopts it on
    // the next pass instead of creating a second.
    const created = [];
    const thread = {
      id: '1590000000000000002', name: hub.BOT_COMMANDS_THREAD_NAME, archived: false,
      setArchived: async (v) => { thread.archived = v; },
    };
    const channel = {
      id: config.staffControls.parentChannelId,
      messages: { fetch: async () => { const e = new Error('Unknown Message'); e.code = 10008; throw e; } },
      threads: {
        fetchActive: async () => ({ threads: new Map() }),
        fetchArchived: async () => ({ threads: new Map() }),
        create: async (opts) => { created.push(opts); return thread; },
      },
    };
    const client = {
      channels: {
        fetch: async (id) => {
          if (id === thread.id) return thread;
          const e = new Error('Unknown Channel'); e.code = 10003; throw e;
        },
      },
    };
    const first = await hub.ensureBotCommandsThread(client, channel);
    assert.strictEqual(first, thread, 'the door returns the created thread');
    assert.strictEqual(created.length, 1, 'one thread is created');
    assert.strictEqual(created[0].name, 'Staff Bot Commands', 'the thread carries its name');
    assert.strictEqual(created[0].type, 11, 'a public thread under the hub channel (ChannelType.PublicThread)');
    assert.deepStrictEqual(files.get(hub.BOT_COMMANDS_STATE_FILE), { threadId: thread.id },
      'the created thread is recorded');
    const second = await hub.ensureBotCommandsThread(client, channel);
    assert.strictEqual(second, thread, 'the recorded thread is adopted on the next pass');
    assert.strictEqual(created.length, 1, 'no second thread is created');
    files.delete(hub.BOT_COMMANDS_STATE_FILE);
    ok('bot commands link: target from the thread record; the ensure door creates "Staff Bot Commands" once and adopts it after');
  }

  // ---- 13e. the standing-count shape stays honest if a surface ever takes it --
  {
    const rows = queueRows();
    rows.push({ key: 'modnotes', name: 'Mod And Notes', button: 'Mod And Notes', available: true, standing: true, count: 8, oldestLabel: null, oldestAt: null, waited: null, url: 'https://x/7' });
    const model = hub.buildModel({ queueRows: rows, now: NOW });
    const entry = model.sections[0].groups[0].entries.find((e) => e.name === 'Mod And Notes');
    assert.strictEqual(entry.countText, '8 Notes On File', 'a standing row still renders its count as a calm fact');
    assert.strictEqual(model.total, 13, 'a standing count never feeds the total');
    ok('standing shape: still renders a count calmly if a surface ever takes it');
  }

  // ---- 13c. the Staff Controls row builder: the panel module's own door ------
  {
    const row = hub.controlsQueueRow(GUILD);
    assert.strictEqual(row.key, 'controls');
    assert.strictEqual(row.count, null, 'the row carries no count');
    assert.strictEqual(row.plainText, hub.TEXT.controlsReady, 'the row carries the panel lead as its plain line');
    assert.strictEqual(row.url,
      `https://discord.com/channels/${GUILD}/${config.staffControls.parentChannelId}`,
      'with no panel post stored, the button falls back to the parent channel');
    assert.strictEqual(row.url, require('../src/staff/staff-controls').panelPostUrl(GUILD),
      'the row reads its destination through the panel module door');
    ok('controls row: no count, panel lead line, destination through the panel module door');
  }

  // ---- 13d. the Bounty Controls row builder: the panel module's own door ----
  {
    const row = hub.bountyQueueRow(GUILD);
    assert.strictEqual(row.key, 'bountycontrols');
    assert.strictEqual(row.count, null, 'the row carries no count');
    assert.strictEqual(row.plainText, 'Post And Run Bounties', 'the row carries the owner line as its plain text');
    assert.strictEqual(row.url,
      `https://discord.com/channels/${GUILD}/${config.staffControls.parentChannelId}`,
      'with no panel post stored, the button falls back to the parent channel');
    assert.strictEqual(row.url, require('../src/staff/bounty-controls').panelPostUrl(GUILD),
      'the row reads its destination through the panel module door');
    assert.ok(hub.HUB_FEED_STORES.has('bounty-controls-panel'),
      'a reposted Bounty Controls panel pokes the hub refresh like the other panels');
    ok('bounty row: no count, owner line, destination through the panel module door');
  }

  console.log(`\nstaff-hub-tests: ${passed} groups passed`);
}

runTests().catch((err) => {
  console.error('staff-hub-tests FAILED:', err);
  process.exit(1);
});
