// Tests for the template surfaces wired into the layout store
// (src/layouts): modmail cards, the application review card and
// picks, the Become a Member steps and the Owner Controls taps.
// For each: an empty store returns the builder's own payload
// untouched; the pack's template (an inline copy from
// oath-menus-templates-pack-v3.json) stored for the surface posts
// with its [Slot] markers filled by the builder's live values, or
// is refused back to the built-in payload where the routing or the
// payload check legitimately refuses it.
// Run with: node test/layout-templates-flows-tests.js
// Stubs only: no Discord, no writes outside a temp store.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

const layouts = require('../src/layouts');
const { checkLimits } = require('../src/layouts/validate');
const modmail = require('../src/conversations/modmail');
const conversations = require('../src/conversations/conversations');
const recruit = require('../src/applications/recruit');
const tickets = require('../src/conversations/tickets');
const ownerControls = require('../src/staff/owner-controls');

let passed = 0;
let failed = 0;
const queue = [];
const test = (name, fn) => queue.push(async () => {
  try { await fn(); passed += 1; console.log(`ok ${passed + failed} - ${name}`); }
  catch (e) { failed += 1; console.log(`not ok ${passed + failed} - ${name}: ${e.stack || e.message}`); }
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-templates-'));
let health = [];
function reset() {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  health = [];
  layouts._setStoreDirForTest(dir);
  layouts._setHealthSinkForTest((key, text) => health.push({ key, text }));
}
function store(template) {
  const res = layouts.saveLayout(template.name, template);
  assert.ok(res.ok, `saved ${template.name}: ${res.reason || ''}`);
}

// ---- helpers ---------------------------------------------------------------
const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x && typeof x.toJSON === 'function' && k !== '' ? x.toJSON() : x)));
const toJson = (v) => JSON.parse(JSON.stringify(v));
// A stored layout comes back as plain API JSON; the built-in payload
// is discord.js builders.
const isBuilt = (p) => Array.isArray(p.components) && p.components.length > 0 && typeof p.components[0].toJSON === 'function';
const isStored = (p) => Array.isArray(p.components) && p.components.length > 0 && typeof p.components[0].toJSON !== 'function';
function texts(p) {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (o.type === 10 && typeof o.content === 'string') out.push(o.content);
    Object.values(o).forEach(walk);
  };
  walk(toJson(p.components));
  return out;
}
function ids(p) {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (typeof o.custom_id === 'string') out.push(o.custom_id);
    Object.values(o).forEach(walk);
  };
  walk(toJson(p.components));
  return out;
}
const sameIgnoringTime = (a, b) => assert.deepStrictEqual(
  JSON.stringify(plain(a)).replace(/<t:\d+:/g, '<t:T:'),
  JSON.stringify(plain(b)).replace(/<t:\d+:/g, '<t:T:'));
const nowUnix = () => Math.floor(Date.now() / 1000);
function assertRecentUnix(text, re) {
  const m = re.exec(text);
  assert.ok(m, `no time in ${text}`);
  assert.ok(Math.abs(Number(m[1]) - nowUnix()) <= 5, `time ${m[1]} is the post's own time`);
}
const noMarkers = (p) => assert.ok(!/\[[A-Z][A-Za-z0-9 #'/-]{0,40}\](?!\()/.test(JSON.stringify(toJson(p))), `a slot marker was left: ${JSON.stringify(toJson(p))}`);

// ---- the pack's templates (inline copies) ----------------------------------
const T = {
  openingDm: { name: 'Modmail — Opening DM (template)', payload: { flags: 32768, components: [{ type: 17, accent_color: 10688033, components: [{ type: 10, content: '**Oath Forsaken**' }, { type: 10, content: 'You are now talking to Oath Forsaken staff. Send your messages here. Staff will see them and reply here.' }, { type: 10, content: '-# <t:[Date]:R>' }] }] } },
  header: {"name":"Modmail — Thread Header (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":9,"components":[{"type":10,"content":"## ⛧ Modmail ⛧"},{"type":10,"content":"**[Member name]**"},{"type":10,"content":"Type here to message them by DM.\nLines starting with // stay in this thread."}],"accessory":{"type":11,"media":{"url":"[Picture]"},"size":2}},{"type":10,"content":"**Member**\n<@[User ID]>"},{"type":10,"content":"**Standing**\n[Standing] since <t:[Standing since]:D>"},{"type":10,"content":"**Past modmails**\n[Count], last closed <t:[Last closed date]:D>"},{"type":14,"spacing":1,"divider":true},{"type":1,"components":[{"type":2,"custom_id":"conv:close:[Thread ID]","label":"Close","style":4},{"type":2,"custom_id":"conv:notes:[Thread ID]","label":"Notes","style":2},{"type":2,"custom_id":"conv:replyas:[Thread ID]","label":"Replying As: Staff","style":2}]},{"type":10,"content":"-# <t:[Date]:R>"}]}]}},
  kindCard: { name: 'Modmail — Kind Card (template)', payload: { flags: 32768, components: [{ type: 17, accent_color: 10688033, components: [{ type: 10, content: '[Role ping]' }, { type: 10, content: '## ⚠️ Report' }, { type: 10, content: "Tell staff what happened. Say who was involved and when it happened. Add any proof you have.\n\nReplies you send here go to the member's DMs." }] }] } },
  toStaff: { name: 'Modmail — Message Mirror to Staff (template)', payload: { flags: 32768, components: [{ type: 17, accent_color: 10688033, components: [{ type: 9, components: [{ type: 10, content: '**[Member name]**' }, { type: 10, content: '[Message]' }], accessory: { type: 11, media: { url: '[Picture]' }, size: 2 } }, { type: 12, items: [{ media: { url: '[Picture]' } }] }, { type: 10, content: '-# User ID: [User ID] • <t:[Date]:R>' }] }] } },
  transcript: {"name":"Modmail — Mod-Log Transcript Post (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":10,"content":"## ⛧ Modmail closed ⛧"},{"type":10,"content":"Full transcript attached."},{"type":10,"content":"**Member**\n<@[User ID]>"},{"type":10,"content":"**User ID**\n[User ID]"},{"type":10,"content":"**Closed by**\n[Staff name]"},{"type":10,"content":"**Opened**\n<t:[Opened date]:R>"},{"type":10,"content":"**Closed**\n<t:[Date]:R>"},{"type":13,"file":{"url":"attachment://[Transcript file]"}}]}]}},
  closingLog: {"name":"Modmail — Mod-Log Closing Post (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":10,"content":"## ⛧ Modmail closed ⛧"},{"type":10,"content":"Full transcript attached."},{"type":10,"content":"**Member**\n<@[User ID]>"},{"type":10,"content":"**User ID**\n[User ID]"},{"type":10,"content":"**Closed by**\n[Staff name]"},{"type":10,"content":"**Opened**\n<t:[Opened date]:R>"},{"type":10,"content":"**Closed**\n<t:[Date]:R>"}]}]}},
  started: { name: 'Modmail — Started Card (template)', payload: { flags: 32768, components: [{ type: 17, accent_color: 10688033, components: [{ type: 10, content: '## ⛧ Modmail ⛧' }, { type: 10, content: 'Modmail started with **[Member name]**: <#[Thread ID]>' }, { type: 10, content: '-# <t:[Date]:R>' }] }] } },
  startConfirm: { name: 'Modmail — Start Modmail Confirm Card (template)', payload: { flags: 32768, components: [{ type: 17, accent_color: 10688033, components: [{ type: 10, content: '## ⛧ Modmail ⛧' }, { type: 10, content: 'Are you sure you want to message **[Member name]**? The modmail thread opens, and you type in it. Nothing is sent to them until you do.' }, { type: 14, spacing: 1, divider: true }, { type: 1, components: [{ type: 2, custom_id: 'modmail:confirm:[User ID]', label: 'Yes, Message Them', style: 1 }, { type: 2, custom_id: 'modmail:cancel', label: 'Cancel', style: 2 }] }, { type: 10, content: '-# Messages are anonymous to the member.' }] }] } },
  picker: { name: 'Modmail — Person Picker (template)', payload: { flags: 32768, components: [{ type: 17, accent_color: 10688033, components: [{ type: 10, content: '## ⛧ Modmail ⛧' }, { type: 10, content: 'Pick a member below. You confirm the pick, then the thread opens under Modmail.' }, { type: 14, spacing: 1, divider: true }, { type: 1, components: [{ type: 5, custom_id: 'modmail:pick', placeholder: 'Pick a member', min_values: 1, max_values: 1 }] }, { type: 10, content: '-# Messages are anonymous to the member.' }] }], allowed_mentions: { parse: [] } } },
  review: {"name":"Application Review Card (template)","payload":{"flags":32768,"components":[{"type":17,"accent_color":10688033,"components":[{"type":10,"content":"## Application - [Member name]"},{"type":10,"content":"**Application type:** [Application type label]\n**[Question]:** [Answer]"},{"type":10,"content":"**User**\n<@[User ID]> ([Member name])"},{"type":10,"content":"**Account age**\n✅ [Count] days (meets [Minimum days]-day minimum)"},{"type":10,"content":"**Link state**\n[Link state]"},{"type":14,"spacing":1,"divider":true},{"type":1,"components":[{"type":2,"style":4,"label":"Accept","custom_id":"apply:approve:[User ID]:[Application type]:[Bracket]","emoji":{"name":"✅"}},{"type":2,"style":2,"label":"Deny With Reason","custom_id":"apply:denyreason:[User ID]:[Application type]:[Bracket]","emoji":{"name":"📝"}},{"type":2,"style":4,"label":"Deny","custom_id":"apply:deny:[User ID]:[Application type]:[Bracket]","emoji":{"name":"✖️"}}]},{"type":10,"content":"-# <t:[Timestamp]:R>"}]}]}},
  modePick: {"name":"Application — Mode Pick (template)","payload":{"content":"What kind of iron are you?","components":[{"type":1,"components":[{"type":2,"style":2,"label":"Ironman","custom_id":"apply:pick:ironman","emoji":{"id":"1558644677886869604","name":"standard_iron"}},{"type":2,"style":2,"label":"Hardcore Ironman","custom_id":"apply:pick:hc","emoji":{"id":"1558644444654473256","name":"hardcore_iron"}},{"type":2,"style":2,"label":"Ultimate Ironman","custom_id":"apply:pick:ult","emoji":{"id":"1558644481350303874","name":"ultimate_iron"}}]},{"type":1,"components":[{"type":2,"style":2,"label":"Group Ironman","custom_id":"apply:pick:gim","emoji":{"id":"1558644518184685628","name":"group_iron"}},{"type":2,"style":2,"label":"Unranked Group Ironman","custom_id":"apply:pick:ugim","emoji":{"id":"1558644555182768259","name":"unranked_iron"}},{"type":2,"style":2,"label":"Hardcore Group Ironman","custom_id":"apply:pick:hcgim","emoji":{"id":"1558644592352436344","name":"hc_group_iron"}},{"type":2,"style":2,"label":"Not sure","custom_id":"apply:pick:auto"}]}]}},
  badgePick: {"name":"Become a Member — Badge Pick (template)","payload":{"content":"What kind of iron are you?","components":[{"type":1,"components":[{"type":2,"style":2,"label":"Ironman","custom_id":"member:pick:ironman","emoji":{"id":"1558644677886869604","name":"standard_iron"}},{"type":2,"style":2,"label":"Hardcore Ironman","custom_id":"member:pick:hc","emoji":{"id":"1558644444654473256","name":"hardcore_iron"}},{"type":2,"style":2,"label":"Ultimate Ironman","custom_id":"member:pick:ult","emoji":{"id":"1558644481350303874","name":"ultimate_iron"}}]},{"type":1,"components":[{"type":2,"style":2,"label":"Group Ironman","custom_id":"member:pick:gim","emoji":{"id":"1558644518184685628","name":"group_iron"}},{"type":2,"style":2,"label":"Unranked Group Ironman","custom_id":"member:pick:ugim","emoji":{"id":"1558644555182768259","name":"unranked_iron"}},{"type":2,"style":2,"label":"Hardcore Group Ironman","custom_id":"member:pick:hcgim","emoji":{"id":"1558644592352436344","name":"hc_group_iron"}},{"type":2,"style":2,"label":"Not sure","custom_id":"member:pick:auto"}]}]}},
  holdAction: { name: 'Owner Controls — Seniority Hold Action (template)', payload: { content: '[Member name] is [Hold state] right now.', components: [{ type: 1, components: [{ type: 2, custom_id: 'octl:hold:set:[Member ID]:1', label: 'Hold Rank', style: 2 }, { type: 2, custom_id: 'octl:hold:set:[Member ID]:0', label: 'Release Hold', style: 2 }] }] } },
  keyPick: { name: 'Owner Controls — Panel Text Key Pick (template)', payload: { content: 'Pick the text.', components: [{ type: 1, components: [{ type: 3, custom_id: 'octl:paneltext:key', placeholder: 'Pick the text', options: [{ label: '[Text key]', value: '[Text key]' }] }] }] } },
};

// ---- Modmail — Opening DM --------------------------------------------------
test('Opening DM: empty store returns the built card unchanged (both engines)', () => {
  reset();
  const a = modmail.buildOpenedDmPayload({ guildName: 'Oath Forsaken' });
  assert.ok(isBuilt(a));
  sameIgnoringTime(a, modmail.embedToCardPayload(modmail.buildOpenedDmEmbed({ guildName: 'Oath Forsaken' })));
  const b = conversations.buildOpenedDmPayload({ name: 'Oath Forsaken' });
  assert.ok(isBuilt(b));
  assert.strictEqual(health.length, 0);
});
test('Opening DM: the pack template posts with [Date] the foot\'s own time', () => {
  reset();
  store(T.openingDm);
  const p = conversations.buildOpenedDmPayload({ name: 'Oath Forsaken' });
  assert.ok(isStored(p));
  assert.strictEqual(p.flags & (1 << 15), 1 << 15);
  const t = texts(p);
  assert.strictEqual(t[0], '**Oath Forsaken**');
  assertRecentUnix(t[2], /^-# <t:(\d+):R>$/);
  noMarkers(p);
  assert.ok(isStored(modmail.buildOpenedDmPayload({ guildName: 'Oath Forsaken' })), 'the legacy engine takes it too');
  assert.strictEqual(health.length, 0);
});

// ---- Modmail — Thread Header -----------------------------------------------
const headerArgs = () => ({
  user: { id: '111', username: 'Ann', avatarUrl: 'https://cdn.example.com/a.png' },
  standing: { standing: 'Member', at: Date.now() - 86400000 },
  standingFailed: false,
  history: { count: 2, lastClosedAt: Date.now() - 3600000 },
  showLastClose: true,
});
test('Thread Header: empty store returns the built header unchanged', () => {
  reset();
  const rows = [conversations.headerRow('th-9', {})];
  const p = modmail.buildHeaderPayload(headerArgs(), rows);
  assert.ok(isBuilt(p));
  sameIgnoringTime(p, modmail.embedToCardPayload(modmail.buildHeaderEmbed(headerArgs()), { rows, authorWithTitle: true }));
});
test('Thread Header: the pack template posts with the member, picture, ids and thread buttons filled', () => {
  reset();
  store(T.header);
  const args = headerArgs();
  const p = modmail.buildHeaderPayload(args, [conversations.headerRow('th-9', {})]);
  assert.ok(isStored(p), JSON.stringify(health));
  assert.deepStrictEqual(ids(p), ['conv:close:th-9', 'conv:notes:th-9', 'conv:replyas:th-9']);
  const t = texts(p);
  assert.ok(t.includes('**Ann**'));
  assert.ok(t.includes('**Member**\n<@111>'));
  // Three different times stand on the card: the standing's own
  // date ([Standing since]), the last close ([Last closed date])
  // and the footer's time ([Date]). None borrows another's.
  const since = Math.floor(args.standing.at / 1000);
  const lastClosed = Math.floor(args.history.lastClosedAt / 1000);
  assert.ok(t.includes(`**Standing**\nMember since <t:${since}:D>`), JSON.stringify(t));
  assert.ok(t.includes(`**Past modmails**\n2, last closed <t:${lastClosed}:D>`), JSON.stringify(t));
  const foot = /^-# <t:(\d+):R>$/.exec(t[t.length - 1]);
  assert.ok(foot, JSON.stringify(t));
  assert.ok(Number(foot[1]) > lastClosed && Number(foot[1]) > since, 'the footer carries its own time');
  assert.strictEqual(p.components[0].components[0].accessory.media.url, 'https://cdn.example.com/a.png');
  noMarkers(p);
});
test('Thread Header: a named Replying As setting keeps the built header (the template\'s button reads Staff)', () => {
  reset();
  store(T.header);
  const p = modmail.buildHeaderPayload(headerArgs(), [conversations.headerRow('th-9', { replyAs: { staffId: '5', name: 'Kay' } })]);
  assert.ok(isBuilt(p));
});
test('Thread Header: the legacy lane\'s modmail:close header is refused by the routing check, built-in posts', () => {
  reset();
  store(T.header);
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('modmail:close:111').setLabel('Close').setStyle(ButtonStyle.Danger));
  const p = modmail.buildHeaderPayload(headerArgs(), [row]);
  assert.ok(isBuilt(p));
  assert.ok(health.some((h) => /Thread Header was refused/.test(h.text)), JSON.stringify(health));
});

// ---- Modmail — Kind Card ---------------------------------------------------
test('Kind Card: the Report card takes the template with the ping line in [Role ping]; the mentions still ping', () => {
  reset();
  const built = conversations.buildOpeningPing({ kind: 'report', userId: 'u-kind' });
  assert.ok(isBuilt(built));
  store(T.kindCard);
  const p = conversations.buildOpeningPing({ kind: 'report', userId: 'u-kind' });
  const lead = texts(built)[0];
  if (built.allowedMentions && built.allowedMentions.roles && built.allowedMentions.roles.length) {
    assert.ok(isStored(p), JSON.stringify(health));
    assert.strictEqual(texts(p)[0], lead);
    assert.deepStrictEqual(p.allowedMentions, built.allowedMentions);
  } else {
    // No staff roles in this config: the ping block comes out.
    assert.ok(isStored(p));
    assert.strictEqual(texts(p)[0], '## ⚠️ Report');
  }
  noMarkers(p);
  assert.ok(isBuilt(conversations.buildOpeningPing({ kind: 'inquiry', userId: 'u-kind' })), 'Inquiry keeps its own words');
});

// ---- Modmail — Message Mirror to Staff -------------------------------------
test('Mirror to Staff: empty store returns the built card unchanged', () => {
  reset();
  const args = { user: { id: '222', username: 'Bo', avatarUrl: 'https://cdn.example.com/b.png' }, text: 'hello staff' };
  const p = modmail.buildUserRelayPayload(args);
  assert.ok(isBuilt(p));
  sameIgnoringTime(p, modmail.embedToCardPayload(modmail.buildUserRelayEmbed(args)));
});
test('Mirror to Staff: the pack template posts the member\'s words exactly as the built card shows them', () => {
  reset();
  store(T.toStaff);
  const words = 'hello staff\n**bold** and <@1> and [brackets] stay';
  const args = { user: { id: '222', username: 'Bo', avatarUrl: 'https://cdn.example.com/b.png' }, text: words };
  const built = modmail.embedToCardPayload(modmail.buildUserRelayEmbed(args));
  const p = modmail.buildUserRelayPayload(args);
  assert.ok(isStored(p), JSON.stringify(health));
  const t = texts(p);
  assert.strictEqual(t[0], '**Bo**');
  assert.strictEqual(t[1], texts(built)[1], 'the [Message] slot is the built card\'s body');
  assertRecentUnix(t[2], /^-# User ID: 222 • <t:(\d+):R>$/);
  assert.strictEqual(p.components[0].components[0].accessory.media.url, 'https://cdn.example.com/b.png');
  assert.deepStrictEqual(p.allowedMentions, { parse: [] });
});
test('Mirror to Staff: a member with no picture leaves [Picture] unusable, so the built card posts', () => {
  reset();
  store(T.toStaff);
  const p = modmail.buildUserRelayPayload({ user: { id: '222', username: 'Bo' }, text: 'hi' });
  assert.ok(isBuilt(p));
  assert.ok(health.some((h) => /Message Mirror to Staff was refused/.test(h.text)));
});

// ---- Modmail — Mod-Log Transcript Post ---------------------------------------
test('Transcript Post: the card and file post as one; with the template the file slot is the attachment', async () => {
  reset();
  const sent = [];
  const channel = { send: async (p) => { sent.push(p); } };
  const { AttachmentBuilder } = require('discord.js');
  const OPENED = 1798500000000;
  const CLOSED = OPENED + 3600000;
  const go = () => modmail.sendTranscript(channel, {
    username: 'Ann', userId: '111', openedAt: OPENED, closedAt: CLOSED, closedBy: 'Kay',
    buildPayload: () => modmail.buildClosingLogPayload({ username: 'Ann', userId: '111', openedAt: OPENED, closedAt: CLOSED, closedBy: 'Kay' }),
    buildFile: () => new AttachmentBuilder(Buffer.from('x'), { name: 'modmail-Ann-2026-12-28.md' }),
  });
  await go();
  assert.ok(isBuilt(sent[0]));
  store(T.transcript);
  await go();
  const p = sent[1];
  assert.ok(isStored(p), JSON.stringify(health));
  assert.strictEqual(p.files.length, 1);
  const fileComp = p.components[0].components.find((c) => c.type === 13);
  assert.strictEqual(fileComp.file.url, 'attachment://modmail-Ann-2026-12-28.md');
  assert.ok(texts(p).includes('**Closed by**\nKay'));
  // The opened time stands in the Opened spot and the closed time
  // in the Closed spot: [Opened date] does not borrow [Date].
  assert.ok(texts(p).includes(`**Opened**\n<t:${Math.floor(OPENED / 1000)}:R>`), JSON.stringify(texts(p)));
  assert.ok(texts(p).includes(`**Closed**\n<t:${Math.floor(CLOSED / 1000)}:R>`), JSON.stringify(texts(p)));
  noMarkers(p);
});
test('Transcript Post: a stored Closing Post alone still carries the file inside the card', async () => {
  reset();
  store(T.closingLog);
  const sent = [];
  const { AttachmentBuilder } = require('discord.js');
  await modmail.sendTranscript({ send: async (p) => { sent.push(p); } }, {
    username: 'Ann', userId: '111', openedAt: Date.now() - 60000, closedAt: Date.now(), closedBy: 'Kay',
    buildPayload: () => modmail.buildClosingLogPayload({ username: 'Ann', userId: '111', openedAt: Date.now() - 60000, closedAt: Date.now(), closedBy: 'Kay' }),
    buildFile: () => new AttachmentBuilder(Buffer.from('x'), { name: 't.md' }),
  });
  assert.ok(isStored(sent[0]));
  assert.ok(sent[0].components[0].components.some((c) => c.type === 13 && c.file.url === 'attachment://t.md'));
});

// ---- Modmail — Person Picker / Start Confirm / Started Card -------------------
test('Person Picker: the template posts with the live member menu, still ephemeral', () => {
  reset();
  assert.ok(isBuilt(modmail.pickerPayload()));
  store(T.picker);
  const p = modmail.pickerPayload();
  assert.ok(isStored(p), JSON.stringify(health));
  assert.strictEqual(p.ephemeral, true);
  assert.deepStrictEqual(ids(p), ['modmail:pick']);
});
const pickedMember = { id: '333', displayName: 'Cy', user: { username: 'cy' } };
test('Start Confirm Card: empty store returns the built card unchanged', () => {
  reset();
  const p = conversations.startConfirmPayload(pickedMember);
  assert.ok(isBuilt(p));
  assert.deepStrictEqual(ids(p), ['modmail:confirm:333', 'modmail:cancel']);
});
test('Start Confirm Card: the template posts with the picked member named and the confirm button routed to them', () => {
  reset();
  store(T.startConfirm);
  const p = conversations.startConfirmPayload(pickedMember);
  assert.ok(isStored(p), JSON.stringify(health));
  assert.deepStrictEqual(ids(p), ['modmail:confirm:333', 'modmail:cancel']);
  assert.ok(texts(p)[1].includes('**Cy**'));
  assert.strictEqual(p.ephemeral, true);
  assert.deepStrictEqual(p.allowedMentions, { parse: [] });
  noMarkers(p);
});
test('Started Card: success takes the template; a failed open keeps the built card', () => {
  reset();
  store(T.started);
  const ok = modmail.buildStartedCardPayload({ username: 'cy', threadId: '444' });
  assert.ok(isStored(ok), JSON.stringify(health));
  assert.strictEqual(texts(ok)[1], 'Modmail started with **cy**: <#444>');
  const bad = modmail.buildStartedCardPayload({ username: 'cy', failed: true, sentFirst: false });
  assert.ok(isBuilt(bad));
  assert.ok(isBuilt(modmail.buildStartedCardPayload({ username: 'cy', threadId: '444', mirror: 'fallback' })));
});

// ---- Application Review Card --------------------------------------------------
const reviewArgs = (over = {}) => ({
  userTag: 'ann#0001', userId: '555', typeLabel: 'Ironman', questions: [{ id: 'rsn', label: 'RSN' }, { id: 'why', label: 'Why join' }],
  answers: { rsn: 'Ann Iron', why: 'friends\nand bossing' }, ageDays: 45, ageOk: true, minAgeDays: 30, linkState: 'ok', droppedCount: 0, ...over,
});
test('Review Card: empty store returns the built card unchanged', () => {
  reset();
  const embed = recruit.buildReviewEmbed(reviewArgs());
  const p = recruit.reviewCardPayload(embed, '555', 'iron', 'b2');
  assert.ok(isBuilt(p));
  assert.deepStrictEqual(ids(p), ['apply:approve:555:iron:b2', 'apply:denyreason:555:iron:b2', 'apply:deny:555:iron:b2']);
});
test('Review Card: the template posts with every answer line, the ids routed, and the stamp still edits it', () => {
  reset();
  store(T.review);
  const embed = recruit.buildReviewEmbed(reviewArgs());
  const p = recruit.reviewCardPayload(embed, '555', 'iron', 'b2');
  assert.ok(isStored(p), JSON.stringify(health));
  assert.deepStrictEqual(ids(p), ['apply:approve:555:iron:b2', 'apply:denyreason:555:iron:b2', 'apply:deny:555:iron:b2']);
  const t = texts(p);
  assert.strictEqual(t[0], '## Application - ann#0001');
  // The words carry the type's display label ([Application type
  // label]); the routing key stays in the button ids alone.
  assert.strictEqual(t[1], embed.toJSON().description, 'the answers read as the built card\'s, label and all');
  assert.ok(t.includes('**User**\n<@555> (ann#0001)'));
  // The age (45) and the minimum (30) stand in their own spots:
  // [Count] is the age, [Minimum days] the minimum.
  assert.ok(t.includes('**Account age**\n✅ 45 days (meets 30-day minimum)'), JSON.stringify(t));
  assert.ok(t.includes('**Link state**\nLinks on approval'));
  assertRecentUnix(t[t.length - 1], /^-# <t:(\d+):R>$/);
  noMarkers(p);
  // The decision stamp edits the posted (stored) card.
  const stamped = recruit.stampedCardPayload(toJson(p.components), [{ name: 'Decision', value: 'Accepted by Kay' }]);
  assert.ok(stamped && stamped.flags === p.flags, 'same message style');
  assert.deepStrictEqual(ids(stamped), [], 'the decision buttons come off');
  assert.ok(texts(stamped).includes('**Decision**\nAccepted by Kay'));
  assert.ok(checkLimits(stamped, new Set()).ok);
});
test('Review Card: an under-age account keeps the built card and its warning', () => {
  reset();
  store(T.review);
  const p = recruit.reviewCardPayload(recruit.buildReviewEmbed(reviewArgs({ ageDays: 3, ageOk: false })), '555', 'iron', 'b2');
  assert.ok(isBuilt(p));
});

// ---- Application — Mode Pick / Become a Member — Badge Pick -------------------
test('Mode Pick: empty store returns the built screen unchanged', () => {
  reset();
  const p = recruit.modePickPayload();
  assert.ok(isBuilt(p));
  sameIgnoringTime(p, recruit.buildModePick());
});
// The pack's pick templates (v3) carry the server emoji with their
// ids. A copy with the ids stripped names the emoji by word alone,
// which Discord rejects, so the store refuses that copy and the
// built-in screen posts.
function withoutEmojiIds(t) {
  const c = JSON.parse(JSON.stringify(t));
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (o.emoji && o.emoji.id) delete o.emoji.id;
    Object.values(o).forEach(walk);
  };
  walk(c);
  return c;
}
test('Mode Pick: a template copy with the emoji ids stripped is refused and the built screen posts', () => {
  reset();
  store(withoutEmojiIds(T.modePick));
  const p = recruit.modePickPayload();
  assert.ok(isBuilt(p));
  assert.match(JSON.stringify(health), /button emoji is not a usable emoji/);
});
test('Mode Pick: the template posts with the seven routed picks', () => {
  reset();
  store(T.modePick);
  const p = recruit.modePickPayload();
  assert.ok(isStored(p), JSON.stringify(health));
  assert.strictEqual(p.content, 'What kind of iron are you?');
  assert.deepStrictEqual(ids(p), ['apply:pick:ironman', 'apply:pick:hc', 'apply:pick:ult', 'apply:pick:gim', 'apply:pick:ugim', 'apply:pick:hcgim', 'apply:pick:auto']);
});
function kindTap() {
  const i = { customId: 'member:kind:ironman', user: { id: 'u-tix' }, replies: [], update: async (p) => { i.replies.push(p); }, reply: async (p) => { i.replies.push(p); } };
  return i;
}
test('Badge Pick: empty store, and a stored Application Mode Pick alone, leave the member flow\'s screen built-in', async () => {
  reset();
  const a = kindTap();
  await tickets.handleMemberButton(a);
  assert.ok(isBuilt(a.replies[0]));
  store(T.modePick);
  const b = kindTap();
  await tickets.handleMemberButton(b);
  assert.ok(isBuilt(b.replies[0]), 'the application\'s layout does not leak into Become a Member');
  assert.strictEqual(ids(b.replies[0])[0], 'member:pick:ironman');
});
test('Badge Pick: the Become a Member template posts with the member:pick ids', async () => {
  reset();
  store(T.badgePick);
  const i = kindTap();
  await tickets.handleMemberButton(i);
  const p = i.replies[0];
  assert.ok(isStored(p), JSON.stringify(health));
  assert.deepStrictEqual(ids(p), ['member:pick:ironman', 'member:pick:hc', 'member:pick:ult', 'member:pick:gim', 'member:pick:ugim', 'member:pick:hcgim', 'member:pick:auto']);
});

// ---- Owner Controls — Seniority Hold Action / Panel Text Key Pick ---------------
const holdTarget = { id: '666', tag: 'dee' };
test('Seniority Hold Action: empty store returns the built screen unchanged', () => {
  reset();
  const p = ownerControls.holdActionPayload(holdTarget, true);
  assert.ok(isBuilt(p));
  assert.strictEqual(p.content, 'dee is on hold right now.');
});
test('Seniority Hold Action: the template posts with the member, hold state and routed buttons filled', () => {
  reset();
  store(T.holdAction);
  const p = ownerControls.holdActionPayload(holdTarget, false);
  assert.ok(isStored(p), JSON.stringify(health));
  assert.strictEqual(p.content, 'dee is not on hold right now.');
  assert.deepStrictEqual(ids(p), ['octl:hold:set:666:1', 'octl:hold:set:666:0']);
  assert.strictEqual(p.ephemeral, true);
  noMarkers(p);
});
test('Panel Text Key Pick: the template\'s [Text key] option is replaced by the live keys', () => {
  reset();
  store(T.keyPick);
  const p = ownerControls.panelTextKeyPayload({ keys: ['rules.title', 'rules.intro'] });
  assert.ok(isStored(p), JSON.stringify(health));
  assert.deepStrictEqual(p.components[0].components[0].options.map((o) => o.value), ['rules.title', 'rules.intro']);
  noMarkers(p);
  assert.strictEqual(health.length, 0);
});

(async () => {
  for (const run of queue) await run();
  layouts._setStoreDirForTest(null);
  layouts._setHealthSinkForTest(null);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`Results: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
