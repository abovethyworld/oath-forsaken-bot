// Tests for the Dec 14, 2026 command restructure: twelve slash
// commands remained; /pb was retired Dec 16, 2026 (eleven remain);
// /note returned Dec 19, 2026 at the owner's order (twelve again);
// /comp was added Dec 19, 2026 and /character returned Dec 21,
// 2026 (fourteen); /poll was rebuilt Dec 30, 2026 at the owner's
// order (fifteen).
// The other removed commands' work lives on buttons
// (Staff Controls, Owner Controls, the /profile card, the
// /leaderboard card's Roster view).
const assert = require('node:assert');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

test('exactly the fifteen commands register', () => {
  const { commands } = require('../src/commands');
  const names = commands.map((c) => c.data.name).sort();
  assert.deepStrictEqual(names, ['activity', 'character', 'clog', 'comp', 'compare', 'dry', 'gains', 'help', 'kc', 'leaderboard', 'note', 'poll', 'profile', 'skills', 'total']);
});

test('removed modules export no slash commands', () => {
  for (const m of ['conversations/modmail', 'ranks/seniority', 'website/plugin-connect', 'community/roster']) {
    assert.deepStrictEqual(require(`../src/${m}`).commands, [], `${m}.commands must be empty`);
  }
  assert.deepStrictEqual(require('../src/staff/notes').commands.map((c) => c.data.name), ['note'], 'notes registers /note again (Dec 19, 2026)');
  const guide = require('../src/guide/guide');
  assert.deepStrictEqual(guide.commands.map((c) => c.data.name), ['help'], 'guide registers only /help');
});

test('staff controls carry comp roster + force unlink buttons and lines', () => {
  const sc = require('../src/staff/staff-controls');
  const ids = sc.buildButtons().flatMap((r) => r.components.map((b) => b.data.custom_id));
  assert.ok(ids.includes('sctl:comproster'), 'comp roster button');
  assert.ok(ids.includes('sctl:forceunlink'), 'force unlink button');
  const text = sc.buildEmbed().data.description;
  assert.ok(text.includes('Comp Roster - '), 'comp roster line');
  assert.ok(text.includes('Force Unlink - Clears an RSN link for a member.'), 'force unlink line reuses the staff-help wording');
  assert.ok(text.includes('RSN Lookup - '), 'rsn lookup line (restored Dec 27, 2026)');
  const lookupBtn = sc.buildButtons()
    .flatMap((r) => r.components.map((b) => b.toJSON()))
    .find((b) => b.label === 'RSN Lookup');
  assert.ok(lookupBtn, 'rsn lookup button stands');
  assert.strictEqual(lookupBtn.style, 5, 'the rsn lookup button is a link button');
  assert.ok(lookupBtn.url.includes('/channels/'), 'the link button carries a channel jump');
});

test('owner controls carry seniority hold + panel text buttons and lines', () => {
  const oc = require('../src/staff/owner-controls');
  const ids = oc.buildButtons().flatMap((r) => r.components.map((b) => b.data.custom_id));
  assert.ok(ids.includes('octl:hold'), 'hold button');
  assert.ok(ids.includes('octl:paneltext'), 'panel text button');
  const text = oc.buildEmbed().data.description;
  assert.ok(text.includes("**Seniority Hold** — Puts a hold on a member's seniority rank, or releases it."), 'hold line reuses the staff-help wording');
  assert.ok(text.includes('**Panel Text** — '), 'panel text line');
  assert.ok(text.includes('Applications'), 'repost line names the setup panels');
});

test('panel text groups cover the whole registry at 25 options or fewer', () => {
  const oc = require('../src/staff/owner-controls');
  const panelText = require('../src/guide/panel-text').createPanelText();
  const groups = oc.panelTextGroups(panelText);
  const covered = groups.flatMap((g) => g.keys);
  const reg = panelText.registry();
  for (const g of groups) assert.ok(g.keys.length <= 25, `${g.id} fits one select menu`);
  assert.strictEqual(new Set(covered).size, covered.length, 'no key appears twice');
  assert.deepStrictEqual([...covered].sort(), [...reg.panels, ...reg.guide].sort(), 'every registry key is reachable');
});

test('leaderboard state round-trips the roster view', () => {
  const so = require('../src/cards/showoff');
  const st = so.lbDecode(so.lbEncode({ v: 'roster', k: null, p: 0, cat: null, cp: 0, ctab: null, cpg: 0, gk: 'xp', gd: 'week', var: null }));
  assert.strictEqual(st.v, 'roster');
});

test('roster board lists every name alphabetically', () => {
  const so = require('../src/cards/showoff');
  const board = so.lbBuildBoard({ v: 'roster', k: null }, ['Zebra', 'apple', 'Mango']);
  assert.strictEqual(board.title, 'Clan Roster');
  assert.deepStrictEqual(board.rows.map((r) => r.name), ['apple', 'Mango', 'Zebra']);
});

test('unlink button shows only on the viewer\'s own profile', () => {
  const so = require('../src/cards/showoff');
  // A user id with no links anywhere: no unlink button.
  const row = so.hubBranchRow({ tab: 'overview', rsn: 'Somebody Else', sub: '', ui: '', owner: '1', mode: '' }, '999999999999999999');
  const ids = row.components.map((b) => b.data.custom_id);
  assert.ok(!ids.some((i) => i.includes('unlink')), 'no unlink button for a stranger\'s profile');
});

test('force unlink gate is the old slash gate (Administrator)', async () => {
  const pc = require('../src/website/plugin-connect');
  let replied = null;
  await pc.openForceUnlink({
    memberPermissions: { has: () => false },
    reply: async (o) => { replied = o; },
  });
  assert.ok(replied && replied.content === 'Staff only.', 'non-admin is refused with the old wording');
  let opened = null;
  await pc.openForceUnlink({
    memberPermissions: { has: () => true },
    reply: async (o) => { opened = o; },
  });
  assert.ok(opened && opened.components.length === 1, 'admin gets the member picker');
  const menu = opened.components[0].components[0];
  assert.strictEqual(menu.data.custom_id, 'forceunlink:member', 'picker is a user select, never a typed id');
});

test('seniority hold helpers: empty list text and result wording', async () => {
  const sen = require('../src/ranks/seniority');
  const text = await sen.holdsText({ id: '000000000000000000', members: { fetch: async () => { throw new Error('x'); } }, client: { users: { fetch: async () => { throw new Error('x'); } } } });
  assert.strictEqual(text, 'No seniority holds right now.');
  assert.strictEqual(sen.holdResultText('a@b', true), "a@b's seniority rank is now held. Sync will skip them.");
  assert.strictEqual(sen.holdResultText('a@b', false), "a@b's seniority hold is released. Sync will resume.");
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
