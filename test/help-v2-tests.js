// Tests for the /help menu's new card style (Dec 25, 2026,
// Surface 9 of the card-style run): the menu stands as a
// Components V2 container in the house red frame, the clan logo
// in a Section as a Thumbnail accessory with the responsive size
// value set (Medium Responsive, 2), the banner picture in the
// gallery slot when the card service answered, every word of
// menuEmbed carried, and the same buttons inside the frame. The
// setup card behind View Setup Guide keeps its old shape.
// Run with: node test/help-v2-tests.js
// Stubs only: no Discord, no network writes.
const assert = require('node:assert');
const { MessageFlags } = require('discord.js');

const guide = require('../src/guide/guide');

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

test('menu payload with banner: gallery first, section thumbnail with responsive size, every word, buttons inside', () => {
  const c = containerOf(guide.menuPayload(true));
  const gallery = c.components[0];
  assert.strictEqual(gallery.type, 12, 'the banner stands in the gallery slot');
  assert.strictEqual(gallery.items[0].media.url, 'attachment://help.png', 'the gallery references the banner file');

  const section = c.components.find((x) => x.type === 9);
  assert.ok(section, 'a section carries the title and intro');
  assert.strictEqual(section.components[0].content, '## Help Menu', 'the title stands as the heading');
  assert.strictEqual(section.components[1].content, 'Guides for everything are in the [Bot Guide](https://oathforsaken.cc/guide/).', 'the intro line stands beside the logo');
  assert.strictEqual(section.accessory.type, 11, 'the accessory is a thumbnail');
  assert.strictEqual(section.accessory.media.url, 'https://oathforsaken.cc/assets/server-icon-helm.gif', 'the thumbnail is the clan logo');
  assert.strictEqual(section.accessory.size, 2, 'the thumbnail size is set in the raw payload');
  assert.strictEqual(guide.THUMBNAIL_SIZE_MEDIUM_RESPONSIVE, 2, 'the size constant is Medium Responsive');

  const embed = guide.menuEmbed().toJSON();
  const expectedParts = String(embed.description).split('\n\n');
  const texts = allTexts(c);
  assert.strictEqual(texts[0], '## Help Menu');
  assert.strictEqual(texts[1], expectedParts[0], 'the intro is menuEmbed\'s first part, word for word');
  assert.deepStrictEqual(texts.slice(2), expectedParts.slice(1), 'every group stands word for word, in order');

  assert.ok(c.components.some((x) => x.type === 14), 'a divider stands above the buttons');
  const rows = c.components.filter((x) => x.type === 1);
  assert.strictEqual(rows.length, 2, 'both button rows stand inside the frame');
  const first = rows[0].components;
  assert.strictEqual(first[0].custom_id, 'team:rsn');
  assert.strictEqual(first[0].label, 'Link RSN');
  assert.strictEqual(first[0].style, 4, 'Link RSN keeps the Danger style');
  assert.strictEqual(first[0].emoji.name, '🔗');
  assert.strictEqual(first[1].custom_id, 'help:setup');
  assert.strictEqual(first[1].label, '🙋 View Setup Guide');
  assert.strictEqual(first[1].style, 2);
  assert.strictEqual(rows[1].components[0].style, 5, 'the guide button keeps the Link style');
  assert.strictEqual(rows[1].components[0].label, 'Bot Guide ↗');
  assert.strictEqual(rows[1].components[0].url, 'https://oathforsaken.cc/guide/');
});

test('menu payload without banner: no gallery, the section leads, the words and buttons stand', () => {
  const c = containerOf(guide.menuPayload(false));
  assert.ok(!c.components.some((x) => x.type === 12), 'no gallery when the card service did not answer');
  assert.strictEqual(c.components[0].type, 9, 'the section leads the frame');
  const texts = allTexts(c).join('\n');
  for (const [heading] of guide.MEMBER_GROUPS) assert.ok(texts.includes(`**${heading}**`), `heading ${heading}`);
  for (const [, lines] of guide.MEMBER_GROUPS) {
    for (const [name, sentence] of lines) assert.ok(texts.includes(sentence), `the line for /${name} stands word for word`);
  }
});

test('help command: the reply is private, new style, no embeds', async () => {
  let replied = null;
  const ix = { reply: async (p) => { replied = p; }, deleteReply: async () => {} };
  await guide.commands.find((c) => c.data.name === 'help').run(ix);
  assert.ok(replied, 'the command replied');
  assert.strictEqual(replied.ephemeral, true, 'the reply stays private');
  const c = containerOf(replied);
  const hasFiles = Array.isArray(replied.files) && replied.files.length > 0;
  assert.strictEqual(c.components.some((x) => x.type === 12), hasFiles, 'the gallery stands exactly when a banner file rides');
  if (hasFiles) assert.strictEqual(replied.files[0].name, 'help.png');
});

test('setup card: the View Setup Guide answer stands in the new style with its words (Surface 15)', async () => {
  let replied = null;
  const ix = { customId: 'help:setup', reply: async (p) => { replied = p; }, deleteReply: async () => {} };
  await guide.handleHelpButton(ix);
  assert.ok(replied, 'the button answered');
  assert.strictEqual(replied.flags, 32768, 'the setup card carries the new-style flag');
  assert.strictEqual(replied.ephemeral, true);
  assert.deepStrictEqual(replied.embeds, [], 'no embeds on the setup card');
  const c = replied.components[0].toJSON();
  assert.strictEqual(c.type, 17, 'one container');
  assert.strictEqual(c.accent_color, 0xA31621, 'the frame is house red');
  const all = c.components.filter((x) => x.type === 10).map((x) => x.content).join('\n');
  assert.ok(all.startsWith('## ⛧ Getting started with Oath Forsaken ⛧'), 'the title stands as the heading');
  const ids = c.components.filter((x) => x.type === 1).flatMap((r) => r.components.map((b) => b.custom_id || b.url));
  assert.deepStrictEqual(ids, ['team:rsn', 'https://oathforsaken.cc/guide/', 'https://oathforsaken.cc/guide/safety/', 'https://oathforsaken.cc/guide/setup-droptracker/']);
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
