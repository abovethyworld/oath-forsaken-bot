// Tests for the standing panels' change path (stage 2 of the menu
// map): each panel's real built-in payload, run through the layout
// store. With the store empty every panel posts its built-in payload
// untouched; a captured-and-edited layout (built here the way Menu
// Forge captures a live post: ids on every component, the drawn
// picture as a CDN link) posts with the edit and the live parts kept
// live; computed words must ride as slots.
// Run with: node test/layout-panels-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AttachmentBuilder } = require('discord.js');
const layouts = require('../src/layouts');
const staffControls = require('../src/staff/staff-controls');
const ownerControls = require('../src/staff/owner-controls');
const conversations = require('../src/conversations/conversations');
const recruit = require('../src/applications/recruit');
const rsnLookup = require('../src/staff/rsn-lookup');
const calendar = require('../src/community/event-calendar');
const bump = require('../src/community/bump-tool');
const reminders = require('../src/reminders/reminder-panel');

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-panels-'));
layouts._setStoreDirForTest(dir);
let health = [];
function reset() {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  health = [];
  layouts._setHealthSinkForTest((key, text) => health.push(text));
  layouts._setStoreDirForTest(dir);
}

const json = (p) => JSON.parse(JSON.stringify({
  flags: p.flags,
  components: (p.components || []).map((c) => (c.toJSON ? c.toJSON() : c)),
}));

// A live post as Menu Forge captures it: component ids, and every
// attachment:// picture as an expiring CDN link.
function capture(name, built) {
  let n = 0;
  const walk = (o) => {
    if (Array.isArray(o)) return o.map(walk);
    if (!o || typeof o !== 'object') return o;
    const out = {};
    if (typeof o.type === 'number') out.id = ++n;
    for (const [k, v] of Object.entries(o)) out[k] = walk(v);
    if (out.media && /^attachment:\/\//.test(out.media.url)) {
      out.media = { url: `https://cdn.discordapp.com/attachments/1/2/${out.media.url.slice(13)}?ex=abc`, width: 10, proxy_url: 'https://media.discordapp.net/x' };
    }
    return out;
  };
  return { name, payload: walk(json(built)) };
}

// Every text block, button label and accent colour in a payload.
function texts(p) {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (o.type === 10) out.push(o.content);
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v);
  };
  walk(p.components);
  return out;
}
function labels(p) {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (o.type === 2 && o.label) out.push(o.label);
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v);
  };
  walk(p.components);
  return out;
}
function firstText(layout) { return layout.payload.components[0].components.find((c) => c.type === 10); }
function firstButton(layout) {
  let hit = null;
  const walk = (o) => {
    if (hit || !o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (o.type === 2 && o.style !== 5) { hit = o; return; }
    Object.values(o).forEach(walk);
  };
  walk(layout.payload.components);
  return hit;
}

// ---- the simple text panels: Contact Staff, Apply-Here, RSN Lookup ----------
for (const [surface, build] of [
  ['Contact Staff', () => conversations.panelPayload()],
  ['Apply-Here', () => recruit.panelPayload()],
  ['RSN Lookup', () => rsnLookup.buildPanelPayload()],
]) {
  reset();
  const built = build();
  assert.strictEqual(layouts.applyPanelLayout(surface, built), built, `${surface}: empty store posts the built-in object`);
  const l = capture(surface, build());
  firstText(l).content = '## Edited heading';
  l.payload.components[0].accent_color = 0x330000;
  const b = firstButton(l);
  if (b) b.label = 'Edited label';
  layouts.saveLayout(surface, l);
  const r = layouts.resolveLayout(surface, build(), { editsInPlace: true });
  assert.strictEqual(r.source, 'stored', `${surface}: ${health.join(' | ')}`);
  assert.strictEqual(texts(r.payload)[0], '## Edited heading');
  assert.strictEqual(r.payload.components[0].accent_color, 0x330000);
  if (b) assert.ok(labels(r.payload).includes('Edited label'));
  assert.deepStrictEqual(r.payload.allowedMentions, { parse: [] }, `${surface}: a stored layout can never ping`);
  ok(`${surface}: empty store posts the built-in; a captured edit posts with the same routing`);
}

// ---- drawn panels: Staff Controls, Owner Controls ----------------------------
for (const [surface, mod, file] of [
  ['Staff Controls', staffControls, 'staff-controls.png'],
  ['Owner Controls', ownerControls, 'owner-controls.png'],
]) {
  reset();
  const files = () => [new AttachmentBuilder(Buffer.from('png'), { name: file })];
  const build = () => mod.buildPayload(files(), mod.buildButtons('1'));
  const built = build();
  assert.strictEqual(layouts.applyPanelLayout(surface, built), built);
  const l = capture(surface, build());
  l.payload.components[0].accent_color = 0x101010;
  firstButton(l).label = 'Renamed';
  layouts.saveLayout(surface, l);
  const r = layouts.resolveLayout(surface, build(), { editsInPlace: true });
  assert.strictEqual(r.source, 'stored', `${surface}: ${health.join(' | ')}`);
  const gallery = r.payload.components[0].components.find((c) => c.type === 12);
  assert.strictEqual(gallery.items[0].media.url, `attachment://${file}`, `${surface}: the frozen picture link is repointed at the live drawing`);
  assert.strictEqual(r.payload.files[0].name, file, `${surface}: the fresh drawing is attached`);
  assert.ok(labels(r.payload).includes('Renamed'));
  // The text fallback (card service down) has no picture to put in
  // the layout's gallery, so the layout is refused and the built-in
  // text version posts: a stored layout can never post a dead link.
  const down = mod.buildPayload(null, mod.buildButtons('1'));
  const r2 = layouts.resolveLayout(surface, down, { editsInPlace: true });
  assert.strictEqual(r2.source, 'built-in');
  assert.strictEqual(r2.payload, down);
  ok(`${surface}: a captured edit keeps the live picture; with the card service down the built-in posts`);
}

// ---- Event Calendar: the 30-day list is a required live slot -----------------
{
  reset();
  const events = [{ summary: 'Raid night', start: { dateTime: '2027-01-02T20:00:00Z' }, end: { dateTime: '2027-01-02T22:00:00Z' } }];
  const build = () => calendar.buildPayload(events, 'https://cdn.discordapp.com/attachments/9/9/thumb.png?ex=new', 'https://cdn.discordapp.com/attachments/9/9/banner.png?ex=new');
  const built = build();
  const opts = { slots: calendar.calendarSlots(built), required: ['Event list'], editsInPlace: true };
  assert.strictEqual(layouts.applyPanelLayout('Event Calendar', built, opts), built);
  assert.ok(opts.slots['Event list'] && opts.slots.Updated, 'the calendar hands over its list and stamp');

  const frozen = capture('Event Calendar', build());
  layouts.saveLayout('Event Calendar', frozen);
  const r = layouts.resolveLayout('Event Calendar', build(), opts);
  assert.strictEqual(r.source, 'built-in', 'a layout that froze the agenda is refused');
  assert.match(health.join(' '), /no \[Event list\] slot/);

  reset();
  const live = capture('Event Calendar', build());
  const box = live.payload.components[0].components;
  const bodyIdx = box.findIndex((c) => c.type === 10 && texts({ components: [c] })[0] === opts.slots['Event list']);
  box[bodyIdx].content = 'Coming up:\n[Event list]';
  live.payload.components[0].accent_color = 0x220000;
  layouts.saveLayout('Event Calendar', live);
  const r2 = layouts.resolveLayout('Event Calendar', build(), opts);
  assert.strictEqual(r2.source, 'stored', health.join(' | '));
  assert.ok(texts(r2.payload).includes(`Coming up:\n${opts.slots['Event list']}`), 'the live agenda fills the slot');
  ok('Event Calendar: a frozen agenda is refused; a layout carrying [Event list] posts the live list');
}

// ---- Bump: the live status is a required slot --------------------------------
{
  reset();
  const state = { lastBumpedAt: '2026-12-28T10:00:00Z', lastBumpedBy: '42', counts: { 42: 3 }, names: { 42: 'Bumper' } };
  assert.deepStrictEqual(json(bump.standingPanelPayload(state)), json(bump.publicPanelPayload(state)), 'empty store: the standing panel is the built-in panel');
  layouts.saveLayout('Bump', capture('Bump', bump.publicPanelPayload(state)));
  assert.deepStrictEqual(json(bump.standingPanelPayload(state)), json(bump.publicPanelPayload(state)), 'a frozen status is refused');
  assert.match(health.join(' '), /no \[Bump status\] slot/);
  reset();
  const l = capture('Bump', bump.publicPanelPayload(state));
  firstText(l).content = '## Bump the thread\n\n[Bump status]';
  layouts.saveLayout('Bump', l);
  const posted = bump.standingPanelPayload(state);
  assert.strictEqual(texts(posted)[0], `## Bump the thread\n\n${bump.statusLines(state).join('\n')}`);
  assert.match(texts(posted)[0], /Last bump: <t:\d+:f> by <@42>/);
  ok('Bump: a frozen status is refused; a layout carrying [Bump status] posts the live status');
}

// ---- Reminders: per-person rows stay live --------------------------------------
{
  reset();
  const build = (ids) => reminders.buildPayload('reminders', [new AttachmentBuilder(Buffer.from('png'), { name: 'reminders.png' })],
    [...reminders.buildContactRows(ids.map((id) => ({ kind: 'na', userId: id, name: `P${id}` }))),
      ...reminders.buildModmailRows(ids.map((id) => ({ kind: 'na', userId: id, name: `P${id}` })))], null);
  const l = capture('Reminders', build(['111', '222']));
  l.payload.components[0].accent_color = 0x050505;
  layouts.saveLayout('Reminders', l);
  // A day later the list holds different people.
  const r = layouts.resolveLayout('Reminders', build(['333']), { editsInPlace: true, liveRows: ['remind:'] });
  assert.strictEqual(r.source, 'stored', health.join(' | '));
  const ids = JSON.stringify(r.payload.components);
  assert.ok(ids.includes('remind:contact:na:333') && !ids.includes(':111') && !ids.includes(':222'), 'the frozen people are swapped for today\'s');
  assert.strictEqual(r.payload.components[0].accent_color, 0x050505);
  ok('Reminders: a captured edit posts with today\'s per-person rows, not the frozen ones');
}

// ---- signatures: an empty store changes no panel signature --------------------
{
  reset();
  assert.strictEqual(layouts.sigPart('Bump'), '');
  assert.deepStrictEqual(layouts.sigField('Staff Hub'), {});
  layouts.saveLayout('Bump', capture('Bump', bump.publicPanelPayload({})));
  assert.match(layouts.sigPart('Bump'), /^\|layout:[0-9a-f]{12}$/);
  ok('signatures: nothing changes while the store is empty; a stored layout moves the panel signature');
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nResults: ${passed} passed, 0 failed`);
