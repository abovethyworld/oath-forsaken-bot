// Tests for the layout store (src/layouts/): the owner's stored
// menus. Stored layout wins; missing or invalid falls back to the
// built-in payload; template slots fill from the builder's live
// values; an unknown slot is left as written and logged once; every
// refusal reaches Bot-Health with no ping; removal archives the file
// and brings the built-in version back; a changed layout re-runs the
// panel's own refresh.
// Run with: node test/layout-store-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const layouts = require('../src/layouts');
const { checkLimits } = require('../src/layouts/validate');

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-store-'));
layouts._setStoreDirForTest(dir);
let health = [];
layouts._setHealthSinkForTest((key, text) => health.push({ key, text }));
function reset() {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  health = [];
  layouts._setHealthSinkForTest((key, text) => health.push({ key, text }));
  layouts._setStoreDirForTest(dir);
}

const RED = 0x6B0E0E;
// A built-in panel the way a builder hands it over: a red container
// with the drawn picture and two routed buttons.
function builtPanel() {
  return {
    flags: 1 << 15,
    files: [{ name: 'panel.png', attachment: Buffer.from('png') }],
    allowedMentions: { parse: [] },
    components: [{
      type: 17,
      accent_color: RED,
      components: [
        { type: 12, items: [{ media: { url: 'attachment://panel.png' } }] },
        { type: 14, divider: true, spacing: 1 },
        { type: 1, components: [
          { type: 2, style: 4, custom_id: 'demo:open', label: 'Open' },
          { type: 2, style: 2, custom_id: 'demo:refresh', label: 'Refresh' },
        ] },
      ],
    }],
  };
}

// The same panel as Menu Forge captures it: a frozen CDN picture,
// read-only fields riding along, and the owner's edits.
function capturedEdit({ label = 'Open the queue', color = 0x222222 } = {}) {
  return {
    name: 'Demo Panel',
    payload: {
      flags: 1 << 15,
      allowed_mentions: { parse: ['everyone'] },
      components: [{
        type: 17,
        id: 1,
        accent_color: color,
        components: [
          { type: 12, id: 2, items: [{ media: { url: 'https://cdn.discordapp.com/attachments/1/2/panel.png?ex=1', proxy_url: 'https://media.discordapp.net/x', width: 10 } }] },
          { type: 10, id: 3, content: 'Edited words' },
          { type: 1, id: 4, components: [
            { type: 2, id: 5, style: 1, custom_id: 'demo:refresh', label: 'Refresh now' },
            { type: 2, id: 6, style: 4, custom_id: 'demo:open', label },
          ] },
        ],
      }],
    },
  };
}

// ---- getLayout: the one door -------------------------------------------
{
  reset();
  assert.strictEqual(layouts.getLayout('Demo Panel'), null);
  assert.strictEqual(layouts.versionOf('Demo Panel'), 'built-in');
  ok('getLayout: no stored file reads null and the version reads built-in');
}
{
  reset();
  assert.ok(layouts.saveLayout('Demo Panel', capturedEdit()).ok);
  const got = layouts.getLayout('Demo Panel');
  assert.ok(got && Array.isArray(got.components));
  assert.strictEqual(got.allowed_mentions, undefined, 'mention rules are never read from a layout');
  assert.strictEqual(got.components[0].id, undefined, 'captured component ids are dropped');
  assert.deepStrictEqual(Object.keys(got.components[0].components[0].items[0].media), ['url'], 'media keeps only its url');
  assert.notStrictEqual(layouts.versionOf('Demo Panel'), 'built-in');
  ok('getLayout: a stored file reads back as its payload, cleaned of read-only fields');
}
{
  reset();
  fs.writeFileSync(path.join(dir, 'demo-panel.json'), '{ not json');
  assert.strictEqual(layouts.getLayout('Demo Panel'), null);
  assert.strictEqual(health.length, 1);
  assert.match(health[0].text, /Demo Panel was refused \(the file is not valid JSON/);
  layouts.getLayout('Demo Panel');
  assert.strictEqual(health.length, 1, 'the same refusal is logged once, not on every read');
  ok('getLayout: a file that is not JSON reads null and is logged once');
}
{
  reset();
  fs.writeFileSync(path.join(dir, 'demo-panel.json'), JSON.stringify({ name: 'Staff Hub', payload: { components: [] } }));
  assert.strictEqual(layouts.getLayout('Demo Panel'), null);
  assert.match(health[0].text, /holds the layout for "Staff Hub"/);
  ok('getLayout: a file holding another surface\'s layout is refused');
}
{
  reset();
  assert.strictEqual(layouts.fileSlug('Modmail — Opening DM (template)'), 'modmail-opening-dm');
  assert.strictEqual(layouts.fileSlug('/help Menu'), 'help-menu');
  assert.strictEqual(layouts.surfaceKey('Member 360 (template)'), 'Member 360');
  ok('names: one file per surface, the template suffix is the same surface');
}

// ---- stored layout wins --------------------------------------------------
{
  reset();
  const built = builtPanel();
  const none = layouts.resolveLayout('Demo Panel', built, { editsInPlace: true });
  assert.strictEqual(none.source, 'built-in');
  assert.strictEqual(none.payload, built, 'no stored layout: the built-in payload object posts untouched');

  layouts.saveLayout('Demo Panel', capturedEdit());
  const r = layouts.resolveLayout('Demo Panel', builtPanel(), { editsInPlace: true });
  assert.strictEqual(r.source, 'stored');
  const box = r.payload.components[0];
  assert.strictEqual(box.accent_color, 0x222222, 'the stored colour posts');
  assert.strictEqual(box.components[1].content, 'Edited words', 'the stored words post');
  assert.strictEqual(box.components[2].components[1].label, 'Open the queue', 'the stored label posts');
  assert.strictEqual(box.components[0].items[0].media.url, 'attachment://panel.png', 'the frozen picture is repointed at the live drawing');
  assert.strictEqual(r.payload.files, built.files.length ? r.payload.files : null);
  assert.strictEqual(r.payload.files[0].name, 'panel.png', 'the built-in files ride along');
  assert.deepStrictEqual(r.payload.allowedMentions, { parse: [] }, 'the built-in mention rules win');
  assert.strictEqual(health.length, 0);
  ok('stored layout wins: the edit posts, with the live picture and the built-in files and mention rules');
}

// ---- fallback on invalid -------------------------------------------------
function expectRefused(name, layout, pattern, opts = { editsInPlace: true }) {
  reset();
  layouts.saveLayout('Demo Panel', layout);
  const built = builtPanel();
  const r = layouts.resolveLayout('Demo Panel', built, opts);
  assert.strictEqual(r.source, 'built-in', `${name}: built-in posts`);
  assert.strictEqual(r.payload, built, `${name}: the built-in payload is untouched`);
  const refusals = health.filter((h) => /The built-in version posted instead\./.test(h.text));
  assert.strictEqual(refusals.length, 1, `${name}: one Bot-Health refusal line`);
  assert.match(refusals[0].text, pattern);
  ok(`fallback on invalid: ${name}`);
}
{
  const l = capturedEdit({ label: 'x'.repeat(81) });
  expectRefused('a button label over Discord\'s 80', l, /over 80 characters/);
}
{
  const l = capturedEdit();
  l.payload.components[0].components[2].components.push({ type: 2, style: 2, custom_id: 'demo:new', label: 'New' });
  expectRefused('a button the bot does not answer', l, /does not answer \(demo:new\)/);
}
{
  const l = capturedEdit();
  l.payload.components[0].components[2].components.pop();
  expectRefused('a dropped button the flow needs', l, /drops a button or menu the bot needs \(demo:open\)/);
}
{
  const l = capturedEdit();
  const row = l.payload.components[0].components[2];
  for (let i = 0; i < 5; i += 1) row.components.push({ type: 2, style: 5, url: 'https://example.com', label: `L${i}` });
  expectRefused('six buttons in one row', l, /more than 5 buttons/);
}
{
  const l = capturedEdit();
  const box = l.payload.components[0].components;
  for (let i = 0; i < 40; i += 1) box.push({ type: 14 });
  expectRefused('over 40 components', l, /Discord allows 40/);
}
{
  const l = capturedEdit();
  l.payload.components[0].components[1].content = 'y'.repeat(4001);
  expectRefused('text over 4000 characters', l, /Discord allows 4000/);
}
{
  const l = capturedEdit();
  delete l.payload.flags;
  l.payload.components = [l.payload.components[0].components[2]];
  expectRefused('a style change on an edited panel', l, /changes the message style/);
}
{
  const l = capturedEdit();
  l.payload.components[0].components[0].items[0].media.url = 'attachment://other.png';
  expectRefused('a picture the message does not attach', l, /no usable picture URL/);
}
{
  const l = capturedEdit();
  l.payload.components[0].components[2].components[0].custom_id = 'demo:refresh:[Thread ID]';
  expectRefused('an unfilled slot in a custom id', l, /does not answer/, {});
}
{
  const l = capturedEdit();
  l.payload.components[0].components[2].components[0].emoji = { name: 'ironman' };
  expectRefused('a server emoji with no id', l, /emoji is not a usable emoji/);
  reset();
  const u = capturedEdit();
  u.payload.components[0].components[2].components[0].emoji = { name: '⚠️' };
  layouts.saveLayout('Demo Panel', u);
  assert.strictEqual(layouts.resolveLayout('Demo Panel', builtPanel(), { editsInPlace: true }).source, 'stored');
  ok('emoji: a Unicode emoji needs no id');
}
{
  // A builder that never crashes the post path: a layout that makes
  // the store itself throw still posts the built-in version.
  reset();
  layouts.saveLayout('Demo Panel', capturedEdit());
  const built = builtPanel();
  const hostile = { ...built, get components() { throw new Error('boom'); } };
  const r = layouts.resolveLayout('Demo Panel', hostile, { editsInPlace: true });
  assert.strictEqual(r.source, 'built-in');
  assert.strictEqual(r.payload, hostile);
  assert.match(health[0].text, /fell back to its built-in version after an error \(boom\)/);
  ok('fallback on invalid: an error inside the store posts the built-in version');
}

// ---- required live slots (panels whose words are computed) ---------------
{
  reset();
  layouts.saveLayout('Demo Panel', capturedEdit());
  const r = layouts.resolveLayout('Demo Panel', builtPanel(), { editsInPlace: true, required: ['Event list'], slots: { 'Event list': 'live' } });
  assert.strictEqual(r.source, 'built-in');
  assert.match(health[0].text, /no \[Event list\] slot/);
  const l = capturedEdit();
  l.payload.components[0].components[1].content = 'Next up:\n[Event list]';
  reset();
  layouts.saveLayout('Demo Panel', l);
  const r2 = layouts.resolveLayout('Demo Panel', builtPanel(), { editsInPlace: true, required: ['Event list'], slots: { 'Event list': '• Raid night' } });
  assert.strictEqual(r2.source, 'stored');
  assert.strictEqual(r2.payload.components[0].components[1].content, 'Next up:\n• Raid night');
  ok('required slots: a layout that froze computed words is refused; one that carries the slot posts it live');
}

// ---- live rows -----------------------------------------------------------
{
  reset();
  const built = builtPanel();
  built.components[0].components.push({ type: 1, components: [{ type: 2, style: 2, custom_id: 'demo:person:111', label: 'Alice' }] });
  const l = capturedEdit();
  l.payload.components[0].components.push({ type: 1, components: [{ type: 2, style: 2, custom_id: 'demo:person:999', label: 'Frozen' }] });
  layouts.saveLayout('Demo Panel', l);
  const r = layouts.resolveLayout('Demo Panel', built, { editsInPlace: true, liveRows: ['demo:person:'] });
  assert.strictEqual(r.source, 'stored');
  const ids = JSON.stringify(r.payload.components);
  assert.ok(ids.includes('demo:person:111') && !ids.includes('demo:person:999'), 'the frozen per-person row is swapped for the live one');
  ok('live rows: per-person rows stay computed under a stored layout');
}

// ---- slot fill (templates) -------------------------------------------------
function builtCard() {
  return {
    flags: 1 << 15,
    components: [{ type: 17, accent_color: RED, components: [
      { type: 10, content: '**Alice**' },
      { type: 1, components: [{ type: 2, style: 4, custom_id: 'conv:close:555', label: 'Close' }] },
      { type: 1, components: [{ type: 3, custom_id: 'note:pick:42', options: [{ label: 'Live A', value: 'a' }, { label: 'Live B', value: 'b' }] }] },
    ] }],
  };
}
function template() {
  return {
    name: 'Demo Card (template)',
    payload: { flags: 32768, components: [{ type: 17, accent_color: 1, components: [
      { type: 10, content: '## Talking to [Member name]\n<@[User ID]> since <t:[Date]:R>. See the [Bot Guide](https://example.com).' },
      { type: 1, components: [{ type: 2, style: 2, custom_id: 'conv:close:[Thread ID]', label: 'Close [Member name]' }] },
      { type: 1, components: [{ type: 3, custom_id: 'note:pick:[User ID]', placeholder: 'Pick one', options: [{ label: '#[Count]', value: '[Count]' }] }] },
    ] }] },
  };
}
{
  reset();
  layouts.saveLayout('Demo Card', template());
  const r = layouts.resolveLayout('Demo Card', builtCard(), { slots: { 'Member name': 'Alice', 'User ID': '42', 'Thread ID': '555', Date: 1700000000 } });
  assert.strictEqual(r.source, 'stored');
  const box = r.payload.components[0].components;
  assert.strictEqual(box[0].content, '## Talking to Alice\n<@42> since <t:1700000000:R>. See the [Bot Guide](https://example.com).');
  assert.strictEqual(box[1].components[0].custom_id, 'conv:close:555', 'slots fill inside custom ids');
  assert.strictEqual(box[1].components[0].label, 'Close Alice', 'slots fill inside labels');
  assert.deepStrictEqual(box[2].components[0].options.map((o) => o.label), ['Live A', 'Live B'], 'menus keep their live options');
  assert.strictEqual(box[2].components[0].placeholder, 'Pick one', 'the layout still sets the placeholder');
  assert.strictEqual(health.length, 0, 'markdown links are not slots');
  ok('slot fill: known slots fill text, labels and custom ids; menus keep live options');
}
{
  reset();
  const t = template();
  t.payload.components[0].components[0].content += '\nStanding: [Standing]';
  layouts.saveLayout('Demo Card', t);
  const slots = { 'Member name': 'Alice', 'User ID': '42', 'Thread ID': '555', Date: 1 };
  const r = layouts.resolveLayout('Demo Card', builtCard(), { slots });
  assert.strictEqual(r.source, 'stored', 'an unknown text slot does not refuse the layout');
  assert.match(r.payload.components[0].components[0].content, /Standing: \[Standing\]$/, 'it is left as written');
  assert.strictEqual(health.length, 1);
  assert.match(health[0].text, /names a slot the bot does not fill, \[Standing\]/);
  layouts.resolveLayout('Demo Card', builtCard(), { slots });
  layouts.resolveLayout('Demo Card', builtCard(), { slots });
  assert.strictEqual(health.length, 1, 'logged once, not on every post');
  ok('unknown slot: left as written and logged once to Bot-Health');
}
{
  reset();
  const t = template();
  t.payload.components[0].components.splice(1, 0, { type: 10, content: '[Rows]' });
  layouts.saveLayout('Demo Card', t);
  const r = layouts.resolveLayout('Demo Card', builtCard(), { slots: { 'Member name': 'A', 'User ID': '42', 'Thread ID': '555', Date: 1, Rows: [{ type: 10, content: 'row one' }, { type: 10, content: 'row two' }] } });
  assert.strictEqual(r.source, 'stored');
  assert.deepStrictEqual(r.payload.components[0].components.slice(1, 3).map((c) => c.content), ['row one', 'row two']);
  ok('slot fill: a block slot is replaced by the builder\'s components');
}
{
  reset();
  // Ephemeral replies stay ephemeral: the built-in flag bits are kept.
  layouts.saveLayout('Demo Card', template());
  const built = { ...builtCard(), flags: (1 << 15) | 64 };
  const r = layouts.resolveLayout('Demo Card', built, { slots: { 'Member name': 'A', 'User ID': '42', 'Thread ID': '555', Date: 1 } });
  assert.strictEqual(r.payload.flags, (1 << 15) | 64);
  ok('slot fill: the built-in reply flags (ephemeral) survive the stored layout');
}
{
  reset();
  // A classic embed built-in (the comp card) may take a new-style
  // layout when it is sent fresh.
  const built = { embeds: [{ title: 'Comp' }], components: [{ type: 1, components: [{ type: 2, style: 2, custom_id: 'comp:claim', label: 'Claim' }] }] };
  layouts.saveLayout('Demo Card', { payload: { flags: 32768, components: [{ type: 17, components: [{ type: 10, content: 'Comp [Competition]' }, { type: 1, components: [{ type: 2, style: 1, custom_id: 'comp:claim', label: 'Claim it' }] }] }] } });
  const r = layouts.resolveLayout('Demo Card', built, { slots: { Competition: 'Zulrah' } });
  assert.strictEqual(r.source, 'stored');
  assert.deepStrictEqual(r.payload.embeds, [], 'the classic embed is cleared under the new style');
  assert.strictEqual(r.payload.flags & (1 << 15), 1 << 15);
  ok('slot fill: a classic built-in can take a new-style template on a fresh send');
}

// ---- removal and the archive ----------------------------------------------
{
  reset();
  layouts.saveLayout('Demo Panel', capturedEdit({ label: 'One' }));
  const second = layouts.saveLayout('Demo Panel', capturedEdit({ label: 'Two' }));
  assert.ok(second.archived && fs.existsSync(second.archived), 'a replaced layout is archived');
  const removed = layouts.removeLayout('Demo Panel');
  assert.ok(removed.ok && fs.existsSync(removed.archived), 'a removed layout is archived, not deleted');
  assert.strictEqual(fs.readdirSync(path.join(dir, 'archive')).length, 2);
  assert.strictEqual(layouts.getLayout('Demo Panel'), null);
  const built = builtPanel();
  assert.strictEqual(layouts.applyPanelLayout('Demo Panel', built), built, 'the built-in version is back');
  ok('removal: the file moves to the archive and the built-in version comes back');
}

// ---- re-post on change -----------------------------------------------------
(async () => {
  reset();
  layouts._resetForTest();
  layouts._setStoreDirForTest(dir);
  let calls = 0;
  layouts.onLayoutChange('Demo Panel', async () => { calls += 1; });
  assert.deepStrictEqual(await layouts.checkForChanges(), [], 'nothing changed, nothing refreshes');
  layouts.saveLayout('Demo Panel', capturedEdit());
  assert.deepStrictEqual(await layouts.checkForChanges(), ['Demo Panel']);
  assert.strictEqual(calls, 1, 'a stored layout runs the panel\'s refresh');
  assert.deepStrictEqual(await layouts.checkForChanges(), []);
  layouts.removeLayout('Demo Panel');
  assert.deepStrictEqual(await layouts.checkForChanges(), ['Demo Panel']);
  assert.strictEqual(calls, 2, 'a removed layout runs it again, to bring the built-in back');
  ok('re-post: storing and removing a layout each run the panel\'s own refresh once');

  // ---- Bot-Health, no ping -------------------------------------------------
  reset();
  layouts._setHealthSinkForTest(null);
  const health2 = [];
  const botHealth = require('../src/bot-health');
  const real = botHealth.alertHealth;
  botHealth.alertHealth = async (client, key, text, opts) => { health2.push({ client, key, text, opts }); return true; };
  const fakeClient = { id: 'client' };
  layouts.arm(fakeClient);
  fs.writeFileSync(path.join(dir, 'demo-panel.json'), 'nope');
  layouts.getLayout('Demo Panel');
  botHealth.alertHealth = real;
  layouts.arm(null);
  assert.strictEqual(health2.length, 1);
  assert.strictEqual(health2[0].client, fakeClient);
  assert.strictEqual(health2[0].opts.noPing, true, 'refusals go to Bot-Health with no ping');
  assert.ok(!health2[0].opts.pingOwner);
  ok('Bot-Health: a refusal is posted through alertHealth with no ping');

  // ---- the store ships empty -----------------------------------------------
  const shipped = path.join(__dirname, '..', 'data', 'layouts');
  const files = fs.existsSync(shipped) ? fs.readdirSync(shipped).filter((n) => n.endsWith('.json')) : [];
  assert.deepStrictEqual(files, [], 'no layout ships in the tree');
  assert.ok(checkLimits({ flags: 32768, components: [{ type: 10, content: 'x' }] }).ok);
  ok('the store ships empty');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nResults: ${passed} passed, 0 failed`);
})().catch((err) => { console.error(err); process.exit(1); });
