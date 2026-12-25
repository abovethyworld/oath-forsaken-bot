// Tests for the Event Calendar post's new card style (Dec 25, 2026,
// Surface 10 of the card-style run): the standing post stands as a
// Components V2 container in the house red frame, every word of
// buildEmbed carried, the banner picture in the gallery slot at the
// foot, the calendar art as a Section Thumbnail at the responsive
// size (Medium Responsive, 2) when a thumbnail URL resolves, the
// View Calendar button inside the frame, and the one-time
// conversion of the pre-style standing post (replaced once, record
// repointed, pin carried), with a converted post edited in place
// after that and a transient fetch still leaving the post untouched.
// Run with: node test/event-calendar-v2-tests.js
// Stubs only: no Discord, no network writes.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Collection, MessageFlags } = require('discord.js');

process.env.GCAL_CALENDAR_ID = 'test-calendar';
process.env.GCAL_API_KEY = 'test-key';
const realFetch = global.fetch;
global.fetch = async () => ({ ok: true, json: async () => ({ items: [EV] }) });

const config = require('../src/config');
const cal = require('../src/community/event-calendar');

const EV = {
  summary: '⚔️ Boss of the Week ⚔️',
  description: 'The clan votes on a boss.',
  start: { dateTime: '2027-01-08T15:00:00Z' },
  end: { dateTime: '2027-01-15T15:00:00Z' },
};
const HEADER = '*Next 30 days. Times show in your own timezone.*';
const CAL_FILE = path.join(__dirname, '..', 'data', 'event-calendar.json');
const CAL_CHAN = config.eventCalendar.channelId;
const GID = config.guildId;

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); } });

function containerOf(payload) {
  assert.strictEqual(payload.flags, MessageFlags.IsComponentsV2, 'the payload carries the new-style flag (32768)');
  assert.strictEqual(payload.embeds, undefined, 'no embeds ride on a new-style payload');
  assert.strictEqual(payload.components.length, 1, 'one container');
  const c = payload.components[0].toJSON();
  assert.strictEqual(c.type, 17, 'container component');
  assert.strictEqual(c.accent_color, 0xA31621, 'the frame is house red');
  return c;
}

function allTexts(containerJson) {
  const out = [];
  for (const comp of containerJson.components) {
    if (comp.type === 10) out.push(comp.content);
    if (comp.type === 9) for (const sub of comp.components) if (sub.type === 10) out.push(sub.content);
  }
  return out;
}

test('payload with art and banner: section thumbnail at responsive size, every word, gallery, button inside', () => {
  const c = containerOf(cal.buildPayload([EV], 'https://example.com/cal-art.png', 'https://example.com/cal-banner.png'));
  const section = c.components.find((x) => x.type === 9);
  assert.ok(section, 'a section carries the title and intro when a thumbnail resolves');
  assert.strictEqual(section.components[0].content, '## ⛧ Event Calendar ⛧', 'the title stands as the heading');
  assert.strictEqual(section.components[1].content, HEADER, 'the intro line stands beside the art');
  assert.strictEqual(section.accessory.type, 11, 'the accessory is a thumbnail');
  assert.strictEqual(section.accessory.media.url, 'https://example.com/cal-art.png', 'the thumbnail is the calendar art');
  assert.strictEqual(section.accessory.size, 2, 'the thumbnail size is set in the raw payload');
  assert.strictEqual(cal.THUMBNAIL_SIZE_MEDIUM_RESPONSIVE, 2, 'the size constant is Medium Responsive');

  const embed = cal.buildEmbed([EV], null, null).embed.toJSON();
  const expectedBody = String(embed.description).slice(HEADER.length).replace(/^\n\n/, '');
  const texts = allTexts(c);
  assert.strictEqual(texts[2], expectedBody, 'the event sections stand word for word, separators included');
  assert.ok(texts[2].includes('## ⛧ *⚔️ Boss of the Week ⚔️*'), 'the event heading stands');
  assert.ok(texts[2].includes('**Starts:** <t:1799420400:F>'), 'the start timestamp line stands');

  const gallery = c.components.find((x) => x.type === 12);
  assert.ok(gallery, 'the banner stands in a gallery');
  assert.strictEqual(gallery.items[0].media.url, 'https://example.com/cal-banner.png', 'the gallery carries the banner');
  assert.ok(c.components.indexOf(gallery) > c.components.findIndex((x) => x.type === 10), 'the gallery stands after the words, at the foot');

  assert.ok(c.components.some((x) => x.type === 14), 'a divider stands above the button');
  const row = c.components.find((x) => x.type === 1);
  assert.ok(row, 'the button row stands inside the frame');
  assert.strictEqual(row.components[0].label, 'View Calendar', 'the button keeps its label');
  assert.strictEqual(row.components[0].style, 5, 'the button keeps its link style');
  assert.strictEqual(row.components[0].url, 'https://calendar.google.com/calendar/embed?src=test-calendar', 'the button keeps its destination');

  const foot = texts[texts.length - 1];
  assert.ok(/^-# <t:\d+:R>$/.test(foot), `the freshness subtext stands at the foot: ${foot}`);
});

test('payload with no art and no banner: plain heading form, no section, no gallery, still new style', () => {
  const c = containerOf(cal.buildPayload([EV], null, null));
  assert.ok(!c.components.some((x) => x.type === 9), 'no section without a thumbnail');
  assert.ok(!c.components.some((x) => x.type === 12), 'no gallery without a banner');
  const texts = allTexts(c);
  assert.strictEqual(texts[0], '## ⛧ Event Calendar ⛧');
  assert.strictEqual(texts[1], HEADER);
  assert.ok(texts[2].includes('Boss of the Week'), 'the events still stand');
});

test('empty calendar: the no-events line stands as text', () => {
  const c = containerOf(cal.buildPayload([], 'https://example.com/cal-art.png', null));
  const texts = allTexts(c);
  assert.ok(texts.includes('*No events scheduled for the next 30 days.*'), `the empty line stands: ${JSON.stringify(texts)}`);
});

function errWith(code, message) { const e = new Error(message); e.code = code; return e; }

function clientFor(channel) {
  return {
    user: { id: 'bot-1' },
    guilds: { cache: new Collection([[GID, { id: GID }]]) },
    channels: { fetch: async () => channel },
  };
}

test('sync: a pre-style standing post is replaced once, record repointed, pin carried', async () => {
  fs.writeFileSync(CAL_FILE, JSON.stringify({ [CAL_CHAN]: 'cal-old' }));
  let sentPayload = null; let newPinned = false; let oldDeleted = false; let oldEdited = false;
  const oldMsg = {
    id: 'cal-old', pinned: true, flags: 0,
    author: { id: 'bot-1' }, embeds: [{ title: '⛧ Event Calendar ⛧' }], components: [],
    edit: async () => { oldEdited = true; },
    delete: async () => { oldDeleted = true; },
  };
  const channel = {
    id: CAL_CHAN,
    send: async (p) => { sentPayload = p; return { id: 'cal-new', pin: async () => { newPinned = true; } }; },
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') return new Collection();
        return oldMsg;
      },
    },
  };
  await cal.syncCalendar(clientFor(channel), CAL_CHAN);
  assert.ok(sentPayload, 'a replacement post was sent');
  assert.strictEqual(sentPayload.flags, MessageFlags.IsComponentsV2, 'the replacement carries the new-style flag');
  assert.strictEqual(oldEdited, false, 'the pre-style post is never edited into the style');
  assert.strictEqual(oldDeleted, true, 'the old post is deleted');
  assert.strictEqual(newPinned, true, 'the pin carries to the new post');
  assert.strictEqual(JSON.parse(fs.readFileSync(CAL_FILE, 'utf8'))[CAL_CHAN], 'cal-new', 'the record points at the new post');
});

test('sync: a converted standing post is edited in place on refresh', async () => {
  fs.writeFileSync(CAL_FILE, JSON.stringify({ [CAL_CHAN]: 'cal-new' }));
  let sends = 0; let editedPayload = null;
  const msg = {
    id: 'cal-new', pinned: false, flags: MessageFlags.IsComponentsV2,
    author: { id: 'bot-1' }, embeds: [], components: [{ type: 17 }],
    edit: async (p) => { editedPayload = p; },
    delete: async () => { throw new Error('a converted post must not be deleted on refresh'); },
  };
  const channel = {
    id: CAL_CHAN,
    send: async () => { sends++; return { id: 'cal-other' }; },
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') return new Collection();
        return msg;
      },
    },
  };
  await cal.syncCalendar(clientFor(channel), CAL_CHAN);
  assert.strictEqual(sends, 0, 'no replacement post on a refresh');
  assert.ok(editedPayload, 'the standing post was edited');
  assert.strictEqual(editedPayload.flags, MessageFlags.IsComponentsV2, 'the edit keeps the new style');
  assert.strictEqual(JSON.parse(fs.readFileSync(CAL_FILE, 'utf8'))[CAL_CHAN], 'cal-new', 'the record still points at the same post');
});

test('sync: a transient stored-post fetch leaves the agenda untouched', async () => {
  fs.writeFileSync(CAL_FILE, JSON.stringify({ [CAL_CHAN]: 'cal-new' }));
  let sends = 0;
  const channel = {
    id: CAL_CHAN,
    send: async () => { sends++; return { id: 'cal-other' }; },
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') return new Collection();
        throw errWith(500, 'Internal Server Error');
      },
    },
  };
  await cal.syncCalendar(clientFor(channel), CAL_CHAN);
  assert.strictEqual(sends, 0, 'no duplicate calendar posted');
  assert.strictEqual(JSON.parse(fs.readFileSync(CAL_FILE, 'utf8'))[CAL_CHAN], 'cal-new', 'the record is untouched');
});

(async () => {
  for (const f of queue) await f();
  global.fetch = realFetch;
  console.log(`\nevent-calendar-v2: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
