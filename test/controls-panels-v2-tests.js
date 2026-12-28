// Tests for the Staff Controls / Owner Controls new card style
// (Dec 24, 2026, Surface 2 of the card-style run): both panel posts
// stand as Components V2 containers, and a pre-style post is
// replaced once at the first refresh, never edited into the style.
// The Staff Controls header step rides the same file (Dec 26,
// 2026, the header set): the header posts from the shipped art
// ahead of the panel, the panel re-posts under a header that had
// to be posted, and a transient header fetch leaves the panel
// alone that pass.
// Run with: node test/controls-panels-v2-tests.js
// Stubs only: no Discord, no card service, no writes to data/ (the
// store's write door and snapshot read are replaced in the cache
// before the panels load, the owner-controls-tests pattern).
const assert = require('node:assert');
const path = require('node:path');
const { MessageFlags } = require('discord.js');
const config = require('../src/config');

// ---- Store stubs, in place before the panels load ------------------
const writes = [];
const stateFixtures = {}; // basename -> object loadState should read
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  atomicWrite: (f, data) => { writes.push([f, JSON.parse(JSON.stringify(data))]); },
  loadJsonPlain: (f, fallback) => {
    const base = path.basename(f);
    return Object.prototype.hasOwnProperty.call(stateFixtures, base)
      ? JSON.parse(JSON.stringify(stateFixtures[base]))
      : fallback();
  },
};

// The card fetch is a switch: a PNG when "the service answers",
// null when it is down (the panels then carry their words as text).
let cardUp = true;
require('../src/cards/showoff').fetchCard = async () => (cardUp ? Buffer.from([137, 80, 78, 71]) : null);

const staffControls = require('../src/staff/staff-controls');
const ownerControls = require('../src/staff/owner-controls');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

// ---- Payload shape ---------------------------------------------------

function containerOf(payload) {
  assert.strictEqual(payload.flags, MessageFlags.IsComponentsV2, 'the post carries the new-style flag');
  assert.strictEqual(payload.embeds, undefined, 'no embeds ride on a new-style post');
  assert.strictEqual(payload.components.length, 1, 'one container');
  const c = payload.components[0].toJSON();
  assert.strictEqual(c.accent_color, 0xA31621, 'the frame is house red');
  return c;
}

function rowIds(containerJson) {
  return containerJson.components
    .filter((part) => part.type === 1)
    .flatMap((row) => row.components.map((b) => [b.custom_id, b.label]));
}

test('Staff Controls card payload: picture in the gallery slot, divider, the nine buttons in order', () => {
  const files = [{ name: 'staff-controls.png' }];
  const payload = staffControls.buildPayload(files, staffControls.buildButtons());
  assert.strictEqual(payload.files, files, 'the card picture rides as the file');
  const c = containerOf(payload);
  const gallery = c.components[0];
  assert.strictEqual(gallery.type, 12, 'first part is the media gallery');
  assert.strictEqual(gallery.items[0].media.url, 'attachment://staff-controls.png');
  assert.strictEqual(c.components[1].type, 14, 'a divider under the picture');
  // Dec 27, 2026, the hub cards pass: grouped as the card is
  // (Members, RSNs, Syncs), the same nine ids and labels.
  assert.deepStrictEqual(rowIds(c), [
    ['m360:open', 'Member 360'], ['sctl:notes', 'Notes'], ['sctl:transcripts', 'Find A Transcript'],
    [undefined, 'RSN Lookup'], ['stafflink:open', 'Link An RSN'], ['sctl:forceunlink', 'Force Unlink'],
    ['sctl:pool', 'Reload Bounties'], ['sctl:calendar', 'Calendar Sync'], ['sctl:comproster', 'Comp Roster'],
  ]);
});

test('Staff Controls RSN Lookup button: a link to the lookup thread, the hub channel until one is recorded', () => {
  const firstRow = (rows) => rows[1].toJSON().components; // the RSNs row
  // No lookup state recorded: the link lands on the channel the
  // lookup thread lives under (config.rsnLookup.parentChannelId).
  let lookup = firstRow(staffControls.buildButtons())[0];
  assert.strictEqual(lookup.style, 5, 'the lookup button is a link button');
  assert.strictEqual(lookup.label, 'RSN Lookup');
  assert.strictEqual(lookup.url, `https://discord.com/channels/${config.guildId}/${config.rsnLookup.parentChannelId}`, 'no recorded thread: the hub channel');
  assert.strictEqual(staffControls.lookupUrl(), lookup.url, 'the exported door agrees');
  // A recorded thread: the link lands on the thread itself.
  stateFixtures['rsn-lookup.json'] = { threadId: 'LOOKUP1', messageId: 'LM1' };
  try {
    lookup = firstRow(staffControls.buildButtons())[0];
    assert.strictEqual(lookup.url, `https://discord.com/channels/${config.guildId}/LOOKUP1`, 'the recorded lookup thread');
  } finally {
    delete stateFixtures['rsn-lookup.json'];
  }
});

test('Staff Controls text fallback: every word of the embed stands as container text', () => {
  const payload = staffControls.buildPayload(null, staffControls.buildButtons());
  assert.deepStrictEqual(payload.files, [], 'the fallback drops the picture');
  const c = containerOf(payload);
  const text = c.components[0];
  assert.strictEqual(text.type, 10, 'first part is a text display');
  const embed = staffControls.buildEmbed().toJSON();
  assert.strictEqual(text.content, `## ${embed.title}\n\n${embed.description}`, 'the words are the embed words, unchanged');
  assert.strictEqual(c.components[1].type, 14, 'a divider under the words');
  assert.strictEqual(rowIds(c).length, 9, 'the nine buttons still stand');
});

test('Owner Controls card payload: picture in the gallery slot, divider, the ten buttons in order', () => {
  const files = [{ name: 'owner-controls.png' }];
  const payload = ownerControls.buildPayload(files, ownerControls.buildButtons());
  assert.strictEqual(payload.files, files, 'the card picture rides as the file');
  const c = containerOf(payload);
  const gallery = c.components[0];
  assert.strictEqual(gallery.type, 12, 'first part is the media gallery');
  assert.strictEqual(gallery.items[0].media.url, 'attachment://owner-controls.png');
  assert.strictEqual(c.components[1].type, 14, 'a divider under the picture');
  // Dec 27, 2026, the hub cards pass: grouped as the card is
  // (Members and ranks, Checks, Panels and posts), the same ten ids
  // and labels. Dec 28, 2026: Bounty is a link button to the
  // Bounty Controls panel, so it carries no custom id, only its
  // label and its URL.
  assert.deepStrictEqual(rowIds(c), [
    ['webctl:open', 'Set Standing'], ['octl:seniority', 'Sync Seniority'], ['octl:hold', 'Seniority Hold'], ['octl:quiet', 'Quiet Roster'],
    ['octl:status', 'Bot Status'], ['octl:perms', 'Check Permissions'], ['octl:applystats', 'Apply Stats'],
    [undefined, 'Bounty'], ['octl:paneltext', 'Panel Text'], ['octl:panels', 'Repost Panels'],
  ]);
  const bountyBtn = c.components
    .filter((part) => part.type === 1)
    .flatMap((row) => row.components)
    .find((b) => b.label === 'Bounty');
  assert.strictEqual(bountyBtn.style, 5, 'Bounty is a link button (style 5)');
  assert.ok(typeof bountyBtn.url === 'string' && bountyBtn.url.includes('discord.com/channels/'), 'Bounty links to the Bounty Controls panel post');
});

test('Controls cards: the card rows stand in the same groups and order as the button rows', () => {
  // Dec 27, 2026, the hub cards pass: one card section per group,
  // its rows in the order of its button row; no group repeats the title.
  const staffCard = require('../src/staff/staff-card');
  for (const [mod, title] of [[staffControls, 'Staff Controls'], [ownerControls, 'Owner Controls']]) {
    const card = staffCard.controlsCard({ title, verdict: '', sectionTitle: title, lines: mod.TEXT.lines, groups: mod.TEXT.groups });
    const btnRows = mod.buildButtons().map((r) => r.toJSON().components.map((c) => c.label));
    const cardRows = card.sections.map((sec) => sec.groups[0].entries.map((e) => e.name));
    assert.deepStrictEqual(cardRows, btnRows, `${title}: each card group matches its button row`);
    assert.strictEqual(card.verdict, '', `${title}: no verdict line`);
    assert.strictEqual(mod.TEXT.lines.length, mod.TEXT.groups.reduce((n, g) => n + g.lines.length, 0), `${title}: every line in a group`);
  }
});

test('Owner Controls text fallback: the intro and every job line stand as container text', () => {
  const payload = ownerControls.buildPayload(null, ownerControls.buildButtons());
  assert.deepStrictEqual(payload.files, [], 'the fallback drops the picture');
  const c = containerOf(payload);
  const text = c.components[0];
  assert.strictEqual(text.type, 10, 'first part is a text display');
  const embed = ownerControls.buildEmbed().toJSON();
  assert.strictEqual(text.content, `## ${embed.title}\n\n${embed.description}`, 'the words are the embed words, unchanged');
  assert.strictEqual(rowIds(c).length, 10, 'the ten buttons still stand');
});

// ---- One-time conversion ----------------------------------------------

// A fake panel thread holding the given messages. send() lands a
// new-style message and records it; the classic fake throws on edit,
// the way Discord refuses a style change by edit.
function fakeThread(id, msgs, log) {
  return {
    id,
    name: 'Panel',
    archived: false,
    isThread: () => true,
    setArchived: async () => {},
    messages: {
      fetch: async (mid) => {
        if (msgs.has(mid)) return msgs.get(mid);
        throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      },
    },
    send: async (payload) => {
      const mid = `NEW-${log.sent.length + 1}`;
      const m = {
        id: mid,
        pinned: false,
        flags: { has: (f) => f === MessageFlags.IsComponentsV2 },
        pin: async () => { log.pins.push(mid); m.pinned = true; },
        edit: async (p) => { log.edits.push([mid, p]); return m; },
        delete: async () => { log.deleted.push(mid); msgs.delete(mid); },
      };
      msgs.set(mid, m);
      log.sent.push([mid, payload]);
      return m;
    },
  };
}

function classicMessage(id, log, pinned) {
  return {
    id,
    pinned,
    flags: { has: () => false },
    pin: async () => {},
    edit: async () => { throw new Error('a pre-style post cannot take the style by edit'); },
    delete: async () => { log.deleted.push(id); },
  };
}

function fakeGuild(thread) {
  return {
    id: 'G1',
    channels: {
      cache: { get: (id) => (id === thread.id ? thread : undefined) },
      fetch: async () => null,
    },
  };
}

test('Staff Controls conversion: a pinned pre-style post is deleted once, replaced, re-pinned, then edited in place', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const msgs = new Map();
  const thread = fakeThread('SCT1', msgs, log);
  const classic = classicMessage('OLD-S', log, true);
  classic.delete = async () => { log.deleted.push('OLD-S'); msgs.delete('OLD-S'); };
  msgs.set('OLD-S', classic);
  stateFixtures['staff-controls-panel.json'] = { threadId: 'SCT1', messageId: 'OLD-S', channelId: 'SCT1' };
  cardUp = true;
  try {
    assert.strictEqual(await staffControls.refresh(fakeGuild(thread)), true);
    assert.deepStrictEqual(log.deleted, ['OLD-S'], 'the pre-style post is deleted');
    assert.strictEqual(log.sent.length, 2, 'the header lands first, then the panel under it');
    assert.strictEqual(log.sent[0][1].files[0].name, 'Staff-Controls-Header-v1.png', 'the first post is the header, from the shipped art');
    assert.strictEqual(log.sent[1][1].flags, MessageFlags.IsComponentsV2, 'the new panel post stands in the new style');
    assert.deepStrictEqual(log.pins, [log.sent[0][0], log.sent[1][0]], 'the header pins, and the panel pin carries to the new post');
    const headerWrite = writes.filter(([f]) => f.endsWith('staff-controls-panel.json')).find(([, d]) => d.headerPostId);
    assert.strictEqual(headerWrite[1].headerPostId, log.sent[0][0], 'the panel record carries the header id the moment it lands');
    const saved = writes.filter(([f]) => f.endsWith('staff-controls-panel.json')).pop();
    assert.strictEqual(saved[1].messageId, log.sent[1][0], 'the panel record points at the new post');
    stateFixtures['staff-controls-panel.json'] = { threadId: 'SCT1', messageId: log.sent[1][0], channelId: 'SCT1', headerPostId: log.sent[0][0] };

    assert.strictEqual(await staffControls.refresh(fakeGuild(thread)), true);
    assert.strictEqual(log.sent.length, 2, 'the standing header is adopted and the converted post is not replaced again');
    assert.deepStrictEqual(log.deleted, ['OLD-S'], 'nothing else is ever deleted');
    assert.strictEqual(log.edits.length, 1, 'the second refresh edits in place');
    assert.strictEqual(log.edits[0][1].flags, MessageFlags.IsComponentsV2, 'the edit stays in the new style');
  } finally {
    delete stateFixtures['staff-controls-panel.json'];
  }
});

test('Staff Controls header: the panel re-posts under a header that had to be posted, carrying its own pin state', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const msgs = new Map();
  const thread = fakeThread('SCT2', msgs, log);
  const panel = {
    id: 'PANEL-O',
    pinned: false,
    createdTimestamp: 100,
    flags: { has: (f) => f === MessageFlags.IsComponentsV2 },
    pin: async () => { log.pins.push('PANEL-O'); },
    edit: async (p) => { log.edits.push(['PANEL-O', p]); return panel; },
    delete: async () => { log.deleted.push('PANEL-O'); msgs.delete('PANEL-O'); },
  };
  msgs.set('PANEL-O', panel);
  stateFixtures['staff-controls-panel.json'] = { threadId: 'SCT2', messageId: 'PANEL-O', channelId: 'SCT2' };
  cardUp = true;
  try {
    assert.strictEqual(await staffControls.refresh(fakeGuild(thread)), true);
    assert.strictEqual(log.sent.length, 2, 'the header lands, then the panel re-posts under it');
    assert.strictEqual(log.sent[0][1].files[0].name, 'Staff-Controls-Header-v1.png', 'the first post is the header');
    assert.deepStrictEqual(log.deleted, ['PANEL-O'], 'the out-of-order panel post is deleted once');
    assert.strictEqual(log.edits.length, 0, 'the panel never edits in place on the header pass');
    assert.deepStrictEqual(log.pins, [log.sent[0][0]], 'only the header pins; the unpinned panel stays unpinned');
    const saved = writes.filter(([f]) => f.endsWith('staff-controls-panel.json')).pop();
    assert.strictEqual(saved[1].messageId, log.sent[1][0], 'the panel record points at the re-posted panel');
  } finally {
    delete stateFixtures['staff-controls-panel.json'];
  }
});

test('Staff Controls header: the shipped art stands at the path the door reads', () => {
  // The door's art path is resolved from src/staff/, two levels
  // up to the repo root's assets/ (the first ship's drive found
  // a one-level path stat-failing live, Dec 26, 2026): the file
  // must exist where the door looks for it.
  const fs = require('node:fs');
  const artPath = path.join(__dirname, '..', 'assets', 'staff-controls', 'Staff-Controls-Header-v1.png');
  assert.ok(fs.existsSync(artPath), 'the header art ships at the door\u2019s path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'staff', 'staff-controls.js'), 'utf8');
  assert.ok(src.includes("path.join(__dirname, '..', '..', 'assets', 'staff-controls', 'Staff-Controls-Header-v1.png')"), 'the door resolves the art two levels up, from src/staff/');
});

test('Staff Controls header: a transient header fetch leaves the panel alone that pass', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const msgs = new Map();
  const thread = fakeThread('SCT3', msgs, log);
  thread.messages.fetch = async (mid) => {
    if (mid === 'HDR-T') throw Object.assign(new Error('a rough moment'), { code: 500 });
    if (msgs.has(mid)) return msgs.get(mid);
    throw Object.assign(new Error('Unknown Message'), { code: 10008 });
  };
  const panel = {
    id: 'PANEL-T',
    pinned: false,
    flags: { has: (f) => f === MessageFlags.IsComponentsV2 },
    pin: async () => {},
    edit: async (p) => { log.edits.push(['PANEL-T', p]); return panel; },
    delete: async () => { log.deleted.push('PANEL-T'); },
  };
  msgs.set('PANEL-T', panel);
  stateFixtures['staff-controls-panel.json'] = { threadId: 'SCT3', messageId: 'PANEL-T', channelId: 'SCT3', headerPostId: 'HDR-T' };
  try {
    assert.strictEqual(await staffControls.refresh(fakeGuild(thread)), false, 'the pass ends with nothing posted');
    assert.strictEqual(log.sent.length, 0, 'no header and no panel post lands');
    assert.strictEqual(log.edits.length, 0, 'the panel is not edited either');
    assert.deepStrictEqual(log.deleted, [], 'nothing is deleted');
  } finally {
    delete stateFixtures['staff-controls-panel.json'];
  }
});

test('Owner Controls conversion: an unpinned pre-style post is deleted once and replaced, then edited in place', async () => {
  const log = { sent: [], edits: [], deleted: [], pins: [] };
  const msgs = new Map();
  const thread = fakeThread('OCT1', msgs, log);
  const classic = classicMessage('OLD-O', log, false);
  classic.delete = async () => { log.deleted.push('OLD-O'); msgs.delete('OLD-O'); };
  msgs.set('OLD-O', classic);
  stateFixtures['owner-controls-panel.json'] = { threadId: 'OCT1', messageId: 'OLD-O', channelId: 'OCT1' };
  cardUp = false; // the card service is down: the replacement still stands in the new style, as text
  try {
    const res = await ownerControls.refreshDetailed(fakeGuild(thread));
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.created, true, 'a replacement post counts as posted');
    assert.deepStrictEqual(log.deleted, ['OLD-O'], 'the pre-style post is deleted');
    assert.strictEqual(log.sent.length, 1, 'one new post lands');
    assert.strictEqual(log.sent[0][1].flags, MessageFlags.IsComponentsV2, 'the fallback replacement is new-style too');
    assert.deepStrictEqual(log.sent[0][1].files, [], 'the fallback carries no picture');
    assert.deepStrictEqual(log.pins, [], 'an unpinned post gains no pin');
    const saved = writes.filter(([f]) => f.endsWith('owner-controls-panel.json')).pop();
    assert.strictEqual(saved[1].messageId, log.sent[0][0], 'the panel record points at the new post');
    stateFixtures['owner-controls-panel.json'] = { threadId: 'OCT1', messageId: log.sent[0][0], channelId: 'OCT1' };

    const res2 = await ownerControls.refreshDetailed(fakeGuild(thread));
    assert.strictEqual(res2.ok, true);
    assert.strictEqual(res2.created, false, 'an edit is not a new post');
    assert.strictEqual(log.sent.length, 1, 'the converted post is not replaced again');
    assert.strictEqual(log.edits.length, 1, 'the second refresh edits in place');
  } finally {
    delete stateFixtures['owner-controls-panel.json'];
    cardUp = true;
  }
});

(async () => {
  for (const fn of queue) await fn();
  console.log(`\ncontrols-panels-v2: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
