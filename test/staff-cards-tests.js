'use strict';

// Staff thread panel cards (Dec 19, 2026: "Build it").
// The five staff panels render as cards in the Staff Hub's form:
// names once, waits in plain words, numbered entries matching the
// numbered buttons, and an embed fallback when the card service is
// down. These tests pin the payload shaping and the fallback merge.

const assert = require('node:assert');
const staffCard = require('../src/staff/staff-card');
const cc = require('../src/cc-checklist');

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

const NOW = Date.UTC(2026, 11, 19, 21, 0, 0); // Dec 19, 2026 21:00 UTC
const DAY = 24 * 60 * 60 * 1000;

// ---- cleanWho -----------------------------------------------------------------
{
  assert.strictEqual(staffCard.cleanWho('Gamma [Bud Curzon]', 'Bud Curzon'), 'Gamma [Bud Curzon]');
  assert.strictEqual(staffCard.cleanWho('Odin [Bax Da Boy]', 'Bax da boy'), 'Odin [Bax da boy]',
    'the bracket carries the list text exactly as the shared list render produces it, so the card and the embed rows agree word for word (Dec 23, 2026: the filed-casing bracket this pin used to expect made the two disagree)');
  assert.strictEqual(staffCard.cleanWho('Ben Lad Iron [Ben Lad Iron]', 'Ben Lad Iron'), 'Ben Lad Iron',
    'a name that is the RSN shows once, bracket dropped');
  assert.strictEqual(staffCard.cleanWho('Gamma [Bud Curzon] [Bud Curzon]', 'Bud Curzon'), 'Gamma [Bud Curzon]');
  assert.strictEqual(staffCard.cleanWho('haaqo', 'haaqo'), 'haaqo');
  assert.strictEqual(staffCard.cleanWho('Katie', 'Lawdawg'), 'Katie [Lawdawg]');
  assert.strictEqual(staffCard.cleanWho('', 'Solo'), 'Solo');
  assert.strictEqual(staffCard.cleanWho(null, null), 'Someone');
  ok('cleanWho: a name shows once, the RSN in brackets once');
}
{
  // One bracket group with the full list (Dec 23, 2026), the
  // live shapes from the Reminders screenshot: a name bracket
  // that repeats the active RSN, and one that is not the RSN at
  // all, both used to print alongside the list bracket.
  assert.strictEqual(
    staffCard.cleanWho('Casval [casval8]', 'casval8 (active), Casval7'),
    'Casval [casval8 (active), Casval7]',
  );
  assert.strictEqual(staffCard.cleanWho('Pearls [Dr.Tim]', 'PearlsToo'), 'Pearls [PearlsToo]');
  assert.strictEqual(staffCard.cleanWho('Pearls [Dr.Tim]', null), 'Pearls [Dr.Tim]',
    'no list follows, so the name keeps its own bracket');
  ok('cleanWho: one bracket group per row, carrying the full list');
}
{
  // Dates of instants render on the house clock (Dec 23, 2026
  // fix): an 8 PM ET mark is that evening's date, not the UTC
  // day that has already rolled over.
  const eveningET = Date.parse('2026-12-24T01:00:00Z'); // Dec 23, 2026, 8:00 PM ET
  assert.strictEqual(staffCard.longDay(eveningET), 'December 23, 2026');
  const rows = {
    notApplied: [], guests: [],
    // Resurfaced past the handled mark (marked at 30, now at 60):
    // at the handled mark itself the panel no longer renders the
    // row at all (Dec 24, 2026, visibleRows in reminder-panel).
    goneQuiet: [{ userId: 'u4', name: 'Huddy', rsn: 'HooliganHud', mark: 60, days: 65, standing: 'Member', lastActive: null }],
  };
  const card = staffCard.goneQuietCard(rows, { 'gq:u4': { stage: 30, at: eveningET } }, Date.parse('2026-12-24T02:00:00Z'));
  const entry = card.sections[0].groups[0].entries[0];
  assert.ok(entry.facts.includes('Contacted December 23, 2026'), entry.facts);
  ok('longDay/goneQuietCard: a contacted mark shows its local (ET) date');
}

// ---- reminderCard -----------------------------------------------------------------
{
  const rows = {
    notApplied: [{ userId: 'u1', name: 'Grub', rsn: null, stage: 1, since: NOW - DAY }],
    guests: [
      { userId: 'u2', name: 'Gamma [Bud Curzon]', rsn: 'Bud Curzon', stage: 14, since: NOW - 15 * DAY },
      { userId: 'u3', name: 'Katie', rsn: 'Lawdawg', stage: 1, since: NOW - 2 * 60 * 60 * 1000 },
    ],
    goneQuiet: [
      { userId: 'u4', name: 'Huddy', rsn: 'HooliganHud', mark: 30, days: 43, standing: 'Friend of the Clan', lastActive: null },
      { userId: 'u5', name: 'Ghost', rsn: null, mark: 0, days: 90, standing: 'Member', lastActive: null },
    ],
  };
  const contacted = { 'guest:u2': { stage: 7, at: NOW - 8 * DAY } };
  const card = staffCard.reminderCard(rows, contacted, NOW);
  assert.strictEqual(card.title, 'Reminders');
  assert.strictEqual(card.verdict, '1 Not Applied, 2 Guests To Check In With.');
  const groups = card.sections[0].groups;
  assert.deepStrictEqual(groups.map((g) => g.label), ['Not Applied Yet', 'Guests To Check In With']);
  assert.strictEqual(groups[0].entries[0].name, '1. Grub');
  assert.strictEqual(groups[1].entries[0].name, '2. Gamma [Bud Curzon]');
  assert.strictEqual(groups[1].entries[1].name, '3. Katie [Lawdawg]');
  assert.ok(groups[1].entries[0].facts.includes('Contacted December 11, 2026'), 'contacted note rides the guest entry');
  assert.deepStrictEqual(groups[1].entries[0].chip, { text: 'Day 14', tone: 'overdue' });
  assert.deepStrictEqual(groups[1].entries[1].chip, { text: 'Day 1', tone: 'today' });
  assert.strictEqual(card.footer, 'The named buttons match the people above.', 'a populated card keeps its footer');
  ok('reminderCard: numbered entries, contacted note, stage rows only');
}
{
  // The split (Dec 24, 2026): the quiet rows live on their own
  // card, filtered to mark > 0 and sorted longest-quiet first.
  const rows = {
    notApplied: [{ userId: 'u1', name: 'Grub', rsn: null, stage: 1, since: NOW - DAY }],
    guests: [],
    goneQuiet: [
      { userId: 'u4', name: 'Huddy', rsn: 'HooliganHud', mark: 30, days: 43, standing: 'Friend of the Clan', lastActive: null },
      { userId: 'u5', name: 'Ghost', rsn: null, mark: 0, days: 90, standing: 'Member', lastActive: null },
    ],
  };
  const card = staffCard.goneQuietCard(rows, {}, NOW);
  assert.strictEqual(card.title, 'Gone Quiet');
  assert.strictEqual(card.verdict, '1 Gone Quiet.');
  const groups = card.sections[0].groups;
  assert.deepStrictEqual(groups.map((g) => g.label), ['Gone Quiet']);
  assert.strictEqual(groups[0].entries.length, 1, 'mark 0 quiet rows stay off the card');
  assert.strictEqual(groups[0].entries[0].name, 'Huddy [HooliganHud]');
  assert.strictEqual(groups[0].entries[0].facts, 'Friend of the Clan, Never Active');
  assert.deepStrictEqual(groups[0].entries[0].chip, { text: '43 Days Quiet', tone: 'overdue' });
  assert.strictEqual(card.footer, 'The named buttons match the people above.', 'a populated card keeps its footer');
  ok('goneQuietCard: quiet rows only, filtered and sorted');
}
{
  const card = staffCard.goneQuietCard({ notApplied: [], guests: [], goneQuiet: [] }, {}, NOW);
  assert.strictEqual(card.verdict, 'Nobody Is On The Quiet List.');
  assert.strictEqual(card.sections[0].calm, 'Nobody Is On The Quiet List.');
  assert.ok(!card.footer, 'an empty card carries no named-buttons footer line');
  ok('goneQuietCard: empty state is one calm line');
}
{
  const card = staffCard.reminderCard({ notApplied: [], guests: [], goneQuiet: [] }, {}, NOW);
  assert.strictEqual(card.verdict, 'Nothing Waiting On Reminders.');
  assert.strictEqual(card.sections[0].calm, 'Nothing Waiting On Reminders.');
  assert.ok(!card.footer, 'an empty card carries no named-buttons footer line');
  ok('reminderCard: empty state is one calm line');
}
{
  // The new clan rules' groups (Dec 30, 2026): the guest
  // extension check-in and the member reach-out draw on the
  // Reminders card under their own labels, numbered in the one
  // panel-wide run, and the verdict counts them.
  const rows = {
    notApplied: [],
    guests: [{ userId: 'u2', name: 'Gamma [Bud Curzon]', rsn: 'Bud Curzon', stage: 30, since: NOW - 31 * DAY }],
    guestExt: [{ userId: 'u6', name: 'Busy', rsn: null, stage: 1, since: NOW - 20 * DAY, extendedUntil: NOW + 2 * DAY, spell: `x:${NOW + 2 * DAY}` }],
    memberReach: [{ userId: 'u7', name: 'Quiet', rsn: null, stage: 90, days: 104, standing: 'Friend of the Clan', lastActive: null, spell: 'a:1', since: NOW - 104 * DAY }],
    goneQuiet: [],
  };
  const card = staffCard.reminderCard(rows, {}, NOW);
  assert.strictEqual(card.verdict, '1 Guest To Check In With, 1 Guest Extension, 1 Member Reach-Out.');
  const groups = card.sections[0].groups;
  assert.deepStrictEqual(groups.map((g) => g.label), ['Guests To Check In With', 'Guest Extensions', 'Member Reach-Outs']);
  assert.strictEqual(groups[1].entries[0].name, '2. Busy');
  assert.ok(groups[1].entries[0].facts.includes('Extended Time Ends'), groups[1].entries[0].facts);
  assert.strictEqual(groups[2].entries[0].name, '3. Quiet');
  assert.deepStrictEqual(groups[2].entries[0].chip, { text: '104 Days Inactive', tone: 'overdue' });
  ok('reminderCard: the new rules groups draw with the panel-wide numbering');
}
{
  // The CC-pattern paging (Dec 23, 2026): the card shows one page of
  // the panel's list, numbered panel-wide, while the verdict still
  // counts everyone and names the page, checklist-card style.
  const rows = {
    notApplied: ['A', 'B', 'C', 'D', 'E', 'F'].map((name, i) => ({
      userId: `u${i}`, name, rsn: null, stage: 1, since: NOW - DAY,
    })),
    guests: [],
    goneQuiet: [],
  };
  const card0 = staffCard.reminderCard(rows, {}, NOW, 0);
  assert.strictEqual(card0.verdict, '6 Not Applied. Page 1 of 2.');
  assert.deepStrictEqual(
    card0.sections[0].groups[0].entries.map((e) => e.name),
    ['1. A', '2. B', '3. C', '4. D', '5. E']);
  const card1 = staffCard.reminderCard(rows, {}, NOW, 1);
  assert.strictEqual(card1.verdict, '6 Not Applied. Page 2 of 2.');
  assert.deepStrictEqual(card1.sections[0].groups[0].entries.map((e) => e.name), ['6. F']);
  // An out-of-range page clamps to the last page instead of blanking.
  assert.strictEqual(staffCard.reminderCard(rows, {}, NOW, 9).verdict, '6 Not Applied. Page 2 of 2.');
  ok('reminderCard: pages like the panel, verdict counts the full list');
}
{
  const rows = {
    notApplied: [], guests: [],
    // Resurfaced past the handled mark (marked at 30, now at 60):
    // at the handled mark itself the panel no longer renders the
    // row at all (Dec 24, 2026, visibleRows in reminder-panel).
    goneQuiet: [{ userId: 'u9', name: 'Huddy', rsn: null, mark: 60, days: 65, standing: 'Member', lastActive: null, spell: 'l:x' }],
  };
  const contacted = { 'gq:u9': { stage: 30, at: NOW - 3 * DAY, spell: 'l:x' } };
  const card = staffCard.goneQuietCard(rows, contacted, NOW);
  assert.ok(card.sections[0].groups[0].entries[0].facts.includes('Contacted December 16, 2026'),
    'a marked gone-quiet entry shows its contacted note on the card');
  ok('goneQuietCard: gone-quiet contacted note rides the entry');
}

// ---- womCard -----------------------------------------------------------------
{
  const headings = [['remove', 'Left, still in the group'], ['missing', 'Missing from the group']];
  const cases = [
    { key: 'k1', kind: 'remove', line: 'Wolf (Rolitin). Remove from the group by hand.' },
    { key: 'k2', kind: 'missing', line: 'Sara (Sara PvM). Add to the group by hand.' },
  ];
  const sent = { k1: NOW - 17 * 60 * 60 * 1000, k2: NOW - 2 * DAY };
  const card = staffCard.womCard(cases, 0, 5, sent, NOW, headings);
  assert.strictEqual(card.verdict, '2 Cases Open.');
  const groups = card.sections[0].groups;
  assert.deepStrictEqual(groups.map((g) => g.label), ['Left, still in the group', 'Missing from the group']);
  assert.strictEqual(groups[0].entries[0].name, '1. Wolf [Rolitin]');
  assert.strictEqual(groups[0].entries[0].facts, 'Remove from the group by hand.');
  assert.deepStrictEqual(groups[0].entries[0].chip, { text: 'Waiting 17 Hours', tone: 'today' });
  assert.deepStrictEqual(groups[1].entries[0].chip, { text: 'Waiting 2 Days', tone: 'days' });
  const empty = staffCard.womCard([], 0, 5, {}, NOW, headings);
  assert.ok(empty.sections[0].calm.includes('Nothing Open'));
  ok('womCard: cases split into name and action, waits from the sent map');
}

// ---- controlsCard -----------------------------------------------------------------
{
  const staff = staffCard.controlsCard({
    title: 'Staff Controls', verdict: 'v', sectionTitle: 'Staff Controls',
    lines: ['Reload bounties - Pulls the latest contracts.', 'Notes - Add or read staff notes on a member.'],
  });
  const entries = staff.sections[0].groups[0].entries;
  assert.deepStrictEqual(entries[0], { name: 'Reload bounties', facts: 'Pulls the latest contracts.' });
  assert.deepStrictEqual(entries[1], { name: 'Notes', facts: 'Add or read staff notes on a member.' });
  const owner = staffCard.controlsCard({
    title: 'Owner Controls', verdict: 'v', sectionTitle: 'Owner Controls',
    lines: ['**Sync seniority** — Assign clan rank roles from join dates.'],
  });
  assert.deepStrictEqual(owner.sections[0].groups[0].entries[0],
    { name: 'Sync seniority', facts: 'Assign clan rank roles from join dates.' });
  ok('controlsCard: both line styles split into name and words');
}

// ---- CC checklist card -----------------------------------------------------------------
{
  const at = Math.floor((NOW - DAY) / 1000);
  const card = cc.buildCard([
    { id: 'e1', userId: '111', name: 'Odin', oldRank: 'Initiate', newRank: 'BOTW Winner', at, held: false },
    { id: 'e2', userId: '222', name: 'Ben Lad Iron', oldRank: 'None', newRank: 'Initiate', at, held: true },
  ], 0, NOW);
  assert.strictEqual(card.verdict, '2 Rank Changes Waiting.');
  const entries = card.sections[0].groups[0].entries;
  assert.strictEqual(entries[0].name, '1. Odin');
  assert.ok(entries[0].facts.startsWith('Initiate to BOTW Winner'), `plain rank names: ${entries[0].facts}`);
  assert.ok(!entries[0].facts.includes('<:'), 'no emoji codes on the card');
  assert.deepStrictEqual(entries[0].chip, { text: 'Waiting 1 Day', tone: 'days' });
  assert.ok(entries[1].facts.startsWith('New to Initiate'), 'a brand-new member reads New');
  assert.ok(entries[1].facts.includes('HELD'), 'a held entry says so');
  const empty = cc.buildCard([], 0, NOW);
  assert.ok(empty.sections[0].calm.includes('All Caught Up'));
  ok('cc buildCard: plain ranks, waiting chips, held marked, calm empty state');
}

// ---- panelMessage merge -----------------------------------------------------------------
{
  const fallback = { embeds: [{ title: 'x' }], components: [{ type: 1 }], allowedMentions: { parse: [] } };
  const withCard = staffCard.panelMessage([{ name: 'a.png' }], [{ type: 1 }], fallback);
  assert.deepStrictEqual(withCard.embeds, []);
  assert.strictEqual(withCard.files.length, 1);
  assert.deepStrictEqual(withCard.attachments, []);
  assert.deepStrictEqual(withCard.components, [{ type: 1 }]);
  const noCard = staffCard.panelMessage(null, [{ type: 1 }], fallback);
  assert.strictEqual(noCard.embeds.length, 1, 'fallback keeps the embed');
  assert.deepStrictEqual(noCard.attachments, [], 'fallback clears any old picture');
  ok('panelMessage: card wins when present, embed fallback clears the picture');
}

console.log(`\nstaff-cards-tests: ${passed} groups passed`);
