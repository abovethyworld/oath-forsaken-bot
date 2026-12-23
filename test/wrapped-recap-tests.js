'use strict';

// Comp recap deck (Dec 19, 2026, Owner: "build it with claude").
// Fixtures follow the finished BOTW week (WOM comps 169934 HT Zulrah
// and 169731 LT Barrows, Dec 11 to 18, 2026): Bax Da Boy 76 Zulrah
// KC, InventedIron 4, Ben Lad Iron 6 Barrows chests, 32 in each tier. The
// drop and death posts are fixtures in the gallery post shape the
// readers parse; every expected number below is counted from these
// fixtures, never typed in as the answer.

const assert = require('assert');
const config = require('../src/config');
const wom = require('../src/cards/wom');
const staffCard = require('../src/staff/staff-card');
const demo = require('../src/competitions/wrapped-demo');
const wr = require('../src/competitions/wrapped-recap');

const START = '2026-12-11T15:00:00.000Z';
const END = '2026-12-18T15:00:00.000Z';
const ROSTER = ['Bax Da Boy', 'InventedIron', 'Ben Lad Iron'];
while (ROSTER.length < 32) ROSTER.push(`Zero${ROSTER.length}`);

function rawComp(title, gains, id) {
  return {
    id, title, startsAt: START, endsAt: END,
    participations: ROSTER.map((displayName) => ({
      player: { username: displayName.toLowerCase(), displayName },
      progress: { gained: gains[displayName] || 0 },
    })),
  };
}
const RAW_HIGH = rawComp('Oath Forsaken HT BOTW Zulrah', { 'Bax Da Boy': 76, InventedIron: 4 }, 169934);
const RAW_LOW = rawComp('Oath Forsaken LT BOTW Barrows', { 'Ben Lad Iron': 6 }, 169731);
const high = demo.compModel(RAW_HIGH);
const low = demo.compModel(RAW_LOW);

const SNAPS = [
  { compId: 169934, at: '2026-12-11T15:23:17.115Z', ranks: { InventedIron: { gained: 0 }, 'Bax Da Boy': { gained: 0 } } },
  { compId: 169934, at: '2026-12-13T19:36:56.919Z', ranks: { InventedIron: { gained: 4 }, 'Bax Da Boy': { gained: 0 } } },
  { compId: 169934, at: '2026-12-14T06:49:09.979Z', ranks: { InventedIron: { gained: 4 }, 'Bax Da Boy': { gained: 1 } } },
  { compId: 169934, at: '2026-12-17T20:00:00.000Z', ranks: { InventedIron: { gained: 4 }, 'Bax Da Boy': { gained: 60 } } },
];

let seq = 0;
// Fixtures carry the real DropTracker post layout (checked live
// Dec 19, 2026): player as the content link text, item in the embed
// title behind an item emoji, value in the embed description, the
// source boss in the screenshot file name.
function post(at, { content = '', title = null, description = '', fields = [], attachments = [], bot = true } = {}) {
  seq += 1;
  return {
    id: String(1000 + seq),
    createdTimestamp: Date.parse(at),
    author: { bot },
    webhookId: null,
    content,
    embeds: [{ title, description, author: null, fields: fields.map(([name, value]) => ({ name, value })) }],
    attachments,
  };
}
function lootPost(at, player, item, value, source) {
  const slug = (t) => t.replace(/[^A-Za-z0-9]+/g, '_');
  return post(at, {
    content: `[${player}](https://www.droptracker.io/players/1) received a drop:`,
    title: `<:item_x:1> ${item}`,
    description: `G/E Value: \`${value}\``,
    fields: [['Player Stats', 'December total: `1`'], ['Group Stats', 'Players tracked: `14`']],
    attachments: source ? [{ name: `${slug(source)}_${slug(item)}_deadbeef.png` }] : [],
  });
}
function deathPost(at, player, killedBy, location = 'Poison Waste') {
  const fields = [['Location', location], ['Value Lost', '120,000']];
  if (killedBy) fields.unshift(['Killed By', killedBy]);
  return post(at, {
    content: `[${player}](https://www.droptracker.io/players/1) has died!`,
    title: 'Player Death',
    description: `[${player}](https://www.droptracker.io/players/1) has died.`,
    fields,
    attachments: [{ name: 'death_shot_deadbeef.jpg' }],
  });
}

// The week's Loot-Tracker posts (design section 5), plus one post
// before the window and one member-typed post that must not count.
const LOOT_MSGS = [
  lootPost('2026-12-13T10:00:00Z', 'Whuki', 'Dragon warhammer', '12,600,000 gp', 'Lizardman shaman'),
  lootPost('2026-12-14T10:00:00Z', 'Whuki', 'Crystal armour seed', '4,600,000 gp', 'Zalcano'),
  lootPost('2026-12-16T10:00:00Z', 'InventedIron', 'Basilisk jaw', '10,300,000 gp', 'Basilisk Knight'),
  lootPost('2026-12-17T10:00:00Z', 'InventedIron', 'Noxious blade', '10,100,000 gp', 'Araxxor'),
  lootPost('2026-12-12T10:00:00Z', 'Bax Da Boy', 'Fire element staff crown', '3,100,000 gp', 'Tempoross'),
  lootPost('2026-12-16T12:00:00Z', 'Bax Da Boy', 'Uncut onyx', '2,100,000 gp', null),
  lootPost('2026-12-16T13:00:00Z', 'aqui', "Bryophyta's essence", '4,900,000 gp', 'Bryophyta'),
  lootPost('2026-12-15T13:00:00Z', 'aqui', 'Rune platebody', '38,000 gp', 'Hill giant'),
  lootPost('2026-12-09T10:00:00Z', 'Whuki', 'Twisted bow', '1,400,000,000 gp', 'Chambers of Xeric'),
  post('2026-12-15T10:00:00Z', { content: 'Prankster typed a fake drop', bot: false }),
];

// Sacrifices: 13 Zulrah deaths for Bax inside the window, one Bax
// post with no Killed By (Dec 14), a Chambers death with no killer,
// a death at another boss, a Zulrah death after the window, and a
// Barrows brother death for Ben.
const DEATH_MSGS = [];
for (let i = 0; i < 13; i += 1) {
  const day = 12 + (i % 5);
  DEATH_MSGS.push(deathPost(`2026-12-${day}T0${i % 9}:00:00Z`, 'Bax Da Boy', 'Zulrah', i % 2 ? 'Clan Wars' : 'Wilderness'));
}
DEATH_MSGS.push(deathPost('2026-12-14T09:30:00Z', 'Bax Da Boy', null));
DEATH_MSGS.push(deathPost('2026-12-15T09:30:00Z', 'InventedIron', null, 'Chambers of Xeric'));
DEATH_MSGS.push(deathPost('2026-12-15T11:30:00Z', 'InventedIron', 'Great Olm', 'Zulrah shrine'));
DEATH_MSGS.push(deathPost('2026-12-19T04:06:00Z', 'Bax Da Boy', 'Zulrah'));
DEATH_MSGS.push(deathPost('2026-12-16T18:00:00Z', 'Ben Lad Iron', 'Verac the Defiled', 'Barrows'));
DEATH_MSGS.push(deathPost('2026-12-08T18:00:00Z', 'Someone', 'Zulrah'));

const DROPS = { records: LOOT_MSGS.map(wr.dropFromMessage).filter(Boolean), reachedStart: true };
const DEATHS = { records: DEATH_MSGS.map(wr.deathFromMessage).filter(Boolean), reachedStart: true };
const WIN = { start: Date.parse(START), end: Date.parse(END) };

// Personal-Best fixtures: Bax Da Boy's Zulrah arc inside the
// window, plus noise (one post, another boss, outside).
const PBS = {
  reachedStart: true,
  records: [
    { id: 'pb1', at: WIN.start + 1000, player: 'Bax Da Boy', boss: 'Zulrah', seconds: 128.4 },
    { id: 'pb2', at: WIN.start + 2000, player: 'Bax Da Boy', boss: 'Zulrah', seconds: 112.8 },
    { id: 'pb3', at: WIN.end - 1000, player: 'Bax Da Boy', boss: 'Zulrah', seconds: 67.2 },
    { id: 'pb4', at: WIN.start + 3000, player: 'InventedIron', boss: 'Zulrah', seconds: 300.0 },
    { id: 'pb5', at: WIN.start + 3000, player: 'Bax Da Boy', boss: 'Shellbane Gryphon', seconds: 88.2 },
    { id: 'pb6', at: WIN.start - 5000, player: 'Bax Da Boy', boss: 'Zulrah', seconds: 999.0 },
  ],
};

const model = wr.buildRecap({ comps: [high, low], snapshots: SNAPS, drops: DROPS, deaths: DEATHS });
const byId = (m, id) => m.slides.find((s) => s.id === id);
let groups = 0;
function group(name, fn) { fn(); groups += 1; console.log(`ok - ${name}`); }

group('deck order follows the design', () => {
  assert.deepStrictEqual(model.slides.map((s) => s.id),
    ['cover', 'winners', 'week', 'drops', 'toll', 'close']);
  model.slides.forEach((s, i) => {
    assert.strictEqual(s.theme, 'osrs');
    assert.ok(s.footer.endsWith(`SLIDE ${i + 1} OF ${model.slides.length}`), s.footer);
  });
  assert.strictEqual(byId(model, 'cover').kind, 'cover');
  assert.ok(!model.slides.some((x) => x.id === 'guess'), 'no guess slide (Dec 20, 2026)');
  assert.strictEqual(byId(model, 'drops').kind, 'drops');
  assert.strictEqual(byId(model, 'toll').kind, 'toll');
  assert.strictEqual(byId(model, 'toll').color, 'gold', 'the toll wears gold (per-slide colours, Dec 20, 2026)');
  assert.ok(byId(model, 'cover').note.includes('Dec 11 to Dec 18, 2026'), byId(model, 'cover').note);
});

group('numbers match the fixtures behind them', () => {
  const sum = (raw) => raw.participations.reduce((a, p) => a + p.progress.gained, 0);
  const max = (raw) => Math.max(...raw.participations.map((p) => p.progress.gained));
  const w = byId(model, 'winners');
  assert.strictEqual(w.hero.value, String(max(RAW_HIGH)));
  assert.strictEqual(w.second.value, String(max(RAW_LOW)));
  assert.ok(w.hero.sub.includes('Bax Da Boy') && w.second.sub.includes('Ben Lad Iron'));
  const wk = byId(model, 'week');
  assert.strictEqual(wk.hero.value, String(sum(RAW_HIGH)));
  assert.ok(wk.tiles.some((t) => t.value === String(sum(RAW_LOW))), JSON.stringify(wk.tiles));
  assert.ok(wk.tiles.some((t) => t.value === String(ROSTER.length) && t.label === 'in the comp'));
  assert.ok(wk.tiles.some((t) => t.value === '3' && t.label === 'scored'));
  // No PB posts are passed to the base model: no PB slide.
  assert.ok(!model.slides.some((x) => x.id === 'pb'), 'no pb slide without the posts');

  // Drops (Dec 20, 2026: only drops from the comp's own
  // bosses show). No fixture post names Zulrah or Barrows as its
  // source, so the slide is the dry chase: no drop is crowned, and
  // the week's biggest off-boss drops never appear.
  const d = byId(model, 'drops');
  assert.strictEqual(d.item, null);
  assert.strictEqual(d.headline, 'No unique this week.');
  assert.strictEqual(d.hero.value, String(sum(RAW_HIGH)));
  assert.ok(d.hero.sub.includes(`${sum(RAW_HIGH)} Zulrah kills, no unique. At 1 in 128`), d.hero.sub);
  assert.ok(d.note.includes(`${sum(RAW_LOW)} Barrows chests, no unique. At 1 in 15`), d.note);
  assert.ok(!JSON.stringify(d).includes('Dragon warhammer'), 'a Lizardman drop stays out');
  assert.ok(!JSON.stringify(d).includes('Basilisk jaw'), 'a Basilisk drop stays out');
  assert.ok(!JSON.stringify(d).includes('Twisted bow'), 'a drop before the window stays out');
  assert.ok(!JSON.stringify(d).includes('Prankster'), 'a typed member post is never read');

  // Toll: counted from the fixture posts, not written in code.
  const expected = DEATHS.records.filter((x) => x.at >= WIN.start && x.at <= WIN.end
    && /\b(zulrah|ahrim|dharok|guthan|karil|torag|verac)\b/i.test(x.killedBy || '')).length;
  const t = byId(model, 'toll');
  assert.strictEqual(expected, 14);
  assert.strictEqual(t.hero.value, String(expected));
  assert.strictEqual(t.headline, '14 deaths at the comp bosses.');
  assert.ok(t.hero.sub.includes('Zulrah 13') && t.hero.sub.includes('Barrows 1'), t.hero.sub);
  assert.ok(t.tiles[0].value === '13' && t.tiles[0].label.startsWith('Bax Da Boy'), JSON.stringify(t.tiles));

  const c = byId(model, 'close');
  assert.strictEqual(c.hero.value, '2nd');
  assert.strictEqual(c.who, 'InventedIron');
  assert.ok(c.hero.sub.includes('72 behind Bax Da Boy'), c.hero.sub);
});

group('toll filter: the four cases', () => {
  const comps = [high, low];
  const zulrah = { at: Date.parse('2026-12-14T00:00:00Z'), player: 'A', killedBy: 'Zulrah' };
  const noKiller = { at: Date.parse('2026-12-14T00:00:00Z'), player: 'A', killedBy: null };
  const otherBoss = { at: Date.parse('2026-12-14T00:00:00Z'), player: 'A', killedBy: 'Vorkath' };
  const outside = { at: Date.parse('2026-12-19T00:00:00Z'), player: 'A', killedBy: 'Zulrah' };
  assert.strictEqual(wr.tollOf([zulrah], WIN, comps).total, 1, 'a Zulrah death counts');
  assert.strictEqual(wr.tollOf([noKiller], WIN, comps).total, 0, 'no Killed By never counts');
  assert.strictEqual(wr.tollOf([otherBoss], WIN, comps).total, 0, 'a death at another boss does not count');
  assert.strictEqual(wr.tollOf([outside], WIN, comps).total, 0, 'a post outside the window does not count');
  // Location is never read: a Zulrah location with another killer stays out.
  const parsed = wr.deathFromMessage(deathPost('2026-12-14T00:00:00Z', 'A', 'Vorkath', 'Zulrah'));
  assert.strictEqual(wr.tollOf([parsed], WIN, comps).total, 0);
  // Each Barrows brother counts by name, whole words only.
  for (const b of ['Ahrim the Blighted', 'Dharok the Wretched', 'Guthan the Infested', 'Karil the Tainted', 'Torag the Corrupted', 'Verac the Defiled']) {
    assert.strictEqual(wr.tollOf([{ ...zulrah, killedBy: b }], WIN, comps).total, 1, b);
  }
  assert.strictEqual(wr.killerBoss('Zulrahx', [{ name: 'Zulrah', boss: 'Zulrah' }]), null);
  const t = wr.tollOf([zulrah, noKiller, otherBoss, outside], WIN, comps);
  assert.strictEqual(t.noKiller, 1);
  assert.strictEqual(t.postsInWindow, 3);
});

group('the deck shrinks when a slide\'s data is absent', () => {
  const ids = (m) => m.slides.map((s) => s.id);
  const noGallery = wr.buildRecap({ comps: [high, low], snapshots: SNAPS, drops: null, deaths: null });
  assert.deepStrictEqual(ids(noGallery), ['cover', 'winners', 'week', 'close']);
  assert.ok(noGallery.slides[3].footer.endsWith('SLIDE 4 OF 4'));
  const outsideOnly = { records: DROPS.records.filter((d) => d.at < WIN.start), reachedStart: true };
  assert.ok(!ids(wr.buildRecap({ comps: [high, low], snapshots: SNAPS, drops: outsideOnly, deaths: DEATHS })).includes('drops'),
    'no drop posts in the window: no drops slide');
  const partial = { records: DROPS.records, reachedStart: false };
  assert.ok(!ids(wr.buildRecap({ comps: [high, low], snapshots: SNAPS, drops: partial, deaths: partial })).includes('drops'),
    'posts that do not reach back to the window start: no drops slide');
  const twoAtOnce = [{ compId: 169934, at: '2026-12-12T00:00:00Z', ranks: { InventedIron: { gained: 2 }, 'Bax Da Boy': { gained: 3 } } }];
  assert.strictEqual(wr.firstScorer(twoAtOnce, 169934), null);
  assert.ok(!ids(wr.buildRecap({ comps: [high, low], snapshots: SNAPS, drops: DROPS, deaths: DEATHS, pbs: { records: [], reachedStart: true } })).includes('pb'),
    'no PB posts in the window: no pb slide');
  assert.ok(!ids(wr.buildRecap({ comps: [high, low], snapshots: SNAPS, drops: DROPS, deaths: DEATHS, pbs: { records: PBS.records, reachedStart: false } })).includes('pb'),
    'PB posts that do not reach back to the window start: no pb slide');
  const solo = demo.compModel(rawComp('Oath Forsaken HT BOTW Zulrah', { 'Bax Da Boy': 76 }, 169934));
  assert.ok(!ids(wr.buildRecap({ comps: [solo, low], snapshots: SNAPS })).includes('close'), 'no second scorer: no close calls');
  const zeroDeaths = wr.buildRecap({ comps: [high, low], deaths: { records: [], reachedStart: true } });
  assert.strictEqual(byId(zeroDeaths, 'toll').hero.value, '0', 'a covered window with no boss deaths says 0');
});

group('drops: a noted drop wears its clog luck (Dec 20, 2026)', () => {
  // The onyx post carries a drop note in the drop-notes store
  // (data/drop-notes.json, read off the player's own drop
  // screenshot): score, KC line and icon ride the slide and its
  // card payload; the drop id itself stays home. The fixture note
  // is written into the sandbox data dir for this group and the
  // real file is restored after.
  const fs = require('node:fs');
  const path = require('node:path');
  const notesFile = path.join(__dirname, '..', 'data', 'drop-notes.json');
  const savedNotes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : null;
  fs.writeFileSync(notesFile, JSON.stringify({
    '1582894495731556593': { score: 95, kcLine: 'AT 25 KC', icon: `data:image/png;base64,${'A'.repeat(256)}` },
  }));
  const noted = wr.dropFromMessage(lootPost('2026-12-16T12:30:00Z', 'Bax Da Boy', 'Uncut onyx', '2,100,000 gp', 'Zulrah'));
  noted.id = '1582894495731556593';
  const m = wr.buildRecap({ comps: [high, low], drops: { records: [noted], reachedStart: true } });
  const d = byId(m, 'drops');
  assert.strictEqual(d.score, 95);
  assert.strictEqual(d.kcLine, 'AT 25 KC');
  assert.ok(typeof d.icon === 'string' && d.icon.length > 100, 'the item icon rides the slide');
  const p = wr.cardPayload(d);
  assert.strictEqual(p.score, 95, 'the luck reaches the card');
  assert.strictEqual(p.dropId, undefined, 'the drop id never reaches the card');
  // An unnoted drop carries none of it.
  const plain = wr.dropFromMessage(lootPost('2026-12-15T12:00:00Z', 'Bax Da Boy', 'Tanzanite fang', '1,800,000 gp', 'Zulrah'));
  const m2 = wr.buildRecap({ comps: [high, low], drops: { records: [plain], reachedStart: true } });
  const d2 = byId(m2, 'drops');
  assert.strictEqual(d2.score, undefined);
  assert.strictEqual(d2.icon, undefined);
  if (savedNotes !== null) fs.writeFileSync(notesFile, savedNotes);
  else fs.unlinkSync(notesFile);
});

group('drops: a real comp unique is crowned with its rate', () => {
  const fang = wr.dropFromMessage(lootPost('2026-12-15T12:00:00Z', 'Bax Da Boy', 'Tanzanite fang', '1,800,000 gp', 'Zulrah'));
  const onyx = wr.dropFromMessage(lootPost('2026-12-16T12:30:00Z', 'Bax Da Boy', 'Uncut onyx', '1,500,000 gp', 'Zulrah'));
  const m = wr.buildRecap({ comps: [high, low], drops: { records: [...DROPS.records, fang, onyx], reachedStart: true } });
  const d = byId(m, 'drops');
  assert.strictEqual(d.headline, 'Bax Da Boy hit the 1 in 512.');
  assert.strictEqual(d.who, 'Bax Da Boy');
  assert.ok(d.hero.sub.includes('December 15'), d.hero.sub);
  // Under the crown, only other comp-boss drops ride as tiles. The
  // week's biggest off-boss drop never shows (Dec 20, 2026).
  assert.ok(d.tiles.some((t) => t.label.includes('Uncut onyx')), JSON.stringify(d.tiles));
  assert.ok(!JSON.stringify(d).includes('Dragon warhammer'), JSON.stringify(d.tiles));
  // A unique item with no source, or another source, is not a comp unique.
  assert.strictEqual(wr.uniqueRate({ item: 'Uncut onyx', source: null }, high), null);
  assert.strictEqual(wr.uniqueRate({ item: 'Uncut onyx', source: 'Zulrah' }, high), 512);
  assert.strictEqual(wr.uniqueRate({ item: "Verac's flail", source: 'Barrows' }, low), 350);
  assert.strictEqual(wr.uniqueRate({ item: "Verac's flail", source: 'Barrows' }, high), null);
});

group('drops: only comp-boss drops count as valuable', () => {
  const at = Date.parse('2026-12-14T00:00:00Z');
  const offBoss = { at, player: 'A', item: 'Dragon warhammer', value: 12600000, source: 'Lizardman shaman' };
  const noSource = { at, player: 'A', item: 'Crystal armour seed', value: 4600000, source: null };
  const atBoss = { at, player: 'A', item: "Zulrah's scales", value: 600000, source: 'Zulrah' };
  const out = wr.dropsOf([offBoss, noSource, atBoss], WIN, [high, low]);
  assert.strictEqual(out.inside.length, 3);
  assert.deepStrictEqual(out.atBoss.map((d) => d.item), ["Zulrah's scales"]);
  assert.deepStrictEqual(out.valuable.map((d) => d.item), ["Zulrah's scales"]);
  assert.strictEqual(wr.dropBoss(offBoss, [high, low]), null);
  assert.strictEqual(wr.dropBoss(noSource, [high, low]), null);
  assert.strictEqual(wr.dropBoss(atBoss, [high, low]), 'Zulrah');
  assert.strictEqual(wr.dropBoss({ ...atBoss, source: 'Barrows' }, [high, low]), 'Barrows');
});

group('guess votes: first tap counts', () => {
  const votes = {};
  const first = wr.recordVote(votes, 169934, 'user-a', 'Bax Da Boy', true, 1000);
  assert.strictEqual(first.recorded, true);
  assert.deepStrictEqual(first.vote, { pick: 'Bax Da Boy', correct: true, at: 1000 });
  const second = wr.recordVote(votes, 169934, 'user-a', 'InventedIron', false, 2000);
  assert.strictEqual(second.recorded, false, 'a later tap changes nothing');
  assert.strictEqual(second.vote.pick, 'Bax Da Boy');
  wr.recordVote(votes, 169934, 'user-b', 'InventedIron', false, 3000);
  wr.recordVote(votes, 169731, 'user-a', 'Ben Lad Iron', true, 4000);
  assert.deepStrictEqual(wr.voteTally(votes, 169934), { total: 2, right: 1 });
  assert.deepStrictEqual(wr.voteTally(votes, 169731), { total: 1, right: 1 });
  assert.deepStrictEqual(wr.voteTally(votes, 999), { total: 0, right: 0 });
});


group('personal best: the fastest arc at a comp boss', () => {
  const pb = wr.pbOf(PBS.records, WIN, [high, low]);
  assert.strictEqual(pb.player, 'Bax Da Boy');
  assert.strictEqual(pb.boss, 'Zulrah');
  assert.strictEqual(pb.runs, 3);
  assert.strictEqual(wr.shortPb(pb.first.seconds), '2:08');
  assert.strictEqual(wr.shortPb(pb.last.seconds), '1:07');
  assert.strictEqual(wr.pbOf([PBS.records[0]], WIN, [high, low]), null, 'one post is not an arc');
  const withPb = wr.buildRecap({ comps: [high, low], snapshots: SNAPS, drops: DROPS, deaths: DEATHS, pbs: PBS });
  const slide = withPb.slides.find((x) => x.id === 'pb');
  assert.ok(slide, 'the pb slide builds');
  assert.strictEqual(slide.headline, 'Bax Da Boy set a new Zulrah best.');
  assert.strictEqual(slide.hero.value, '1:07');
  assert.strictEqual(slide.hero.label, 'NEW ZULRAH BEST');
  assert.strictEqual(slide.hero.sub, 'The old best was 2:08.');
  assert.deepStrictEqual(withPb.slides.map((x) => x.id),
    ['cover', 'winners', 'week', 'pb', 'drops', 'toll', 'close']);
});

group('personal best posts parse from the feed shape', () => {
  const msg = {
    author: { bot: true, username: 'DropTracker.io' },
    content: '[Bax Da Boy](https://www.droptracker.io/players/123) has achieved a new personal best:',
    embeds: [{ title: ':tada: Zulrah :tada:', description: 'Time achieved: **1:07.2**', fields: [] }],
    createdTimestamp: WIN.start + 5000,
    id: 'pbx',
  };
  const rec = wr.pbFromMessage(msg);
  assert.ok(rec && rec.player === 'Bax Da Boy' && rec.boss === 'Zulrah' && Math.abs(rec.seconds - 67.2) < 0.001, JSON.stringify(rec));
});

group('deck wording: the lines the owner settled', () => {
  assert.strictEqual(byId(model, 'week').headline, '80 Zulrah kills. 6 Barrows chests.');
  assert.strictEqual(byId(model, 'close').headline, '1st place was a runaway.');
  assert.ok(!byId(model, 'cover').note.includes('UTC'), byId(model, 'cover').note);
});

group('receipts name a source and the counts', () => {
  const stat = ['winners', 'week', 'drops', 'toll', 'close'];
  model.slides.forEach((s, i) => {
    const text = wr.receiptsText(model, i + 1);
    if (stat.includes(s.id)) {
      assert.ok(text && /Source: /.test(text) && /\d/.test(text), `${s.id}: ${text}`);
      assert.ok(/Window: Dec 11 to Dec 18, 2026/.test(text), `${s.id} names the window`);
      assert.ok(text.length < 2000);
    } else {
      assert.strictEqual(text, null, `${s.id} carries no receipts`);
    }
  });
  const n = (id) => model.slides.findIndex((s) => s.id === id) + 1;
  const toll = wr.receiptsText(model, n('toll'));
  assert.ok(toll.includes('Sacrifices') && toll.includes('14 name Zulrah or Barrows'), toll);
  assert.ok(toll.includes('2 posts have no Killed By'), toll);
  assert.ok(toll.includes('Bax Da Boy: 13.'), toll);
  assert.ok(toll.includes('Location is never read'), toll);
  const drops = wr.receiptsText(model, n('drops'));
  assert.ok(drops.includes('Loot-Tracker') && drops.includes('8 drop posts inside the window') && drops.includes('Comp uniques posted from Zulrah or Barrows: 0'), drops);
  const win = wr.receiptsText(model, n('winners'));
  assert.ok(win.includes('169934') && win.includes('Bax Da Boy gained 76 Zulrah KC, 1st of 32'), win);
});

group('buttons use the recap: family', () => {
  const all = [];
  model.slides.forEach((s, i) => {
    const rows = wr.components(model, i + 1).map((r) => r.toJSON());
    const ids = rows.flatMap((r) => r.components.map((c) => c.custom_id));
    all.push(...ids);
    assert.deepStrictEqual(ids.slice(0, 2), [`recap:prev:${i + 1}`, `recap:next:${i + 1}`]);
    if (s.receipts) assert.ok(ids.includes(`recap:receipts:${i + 1}`), s.id);
    if (s.id === 'winners') assert.ok(ids.includes('recap:winnercard:high') && ids.includes('recap:winnercard:low'));
    rows.forEach((r) => assert.ok(r.components.length <= 5));
  });
  assert.ok(all.every((id) => id.startsWith('recap:') && id.length <= 100));
  const card = wr.cardPayload(byId(model, 'winners'));
  assert.ok(!('receipts' in card) && !('winnerCards' in card), 'card payloads carry no receipts');
});

group('winner cards', () => {
  const hc = wr.winnerCardPayload(model, 'high');
  assert.strictEqual(hc.headline, 'Bax Da Boy');
  assert.strictEqual(hc.hero.value, '76');
  assert.ok(hc.hero.sub.includes('High Tier') && hc.hero.sub.includes('1st of 32'));
  assert.strictEqual(hc.art, 'zulrah-serpentine');
  assert.strictEqual(wr.winnerCardPayload(model, 'low').art, 'barrows-lineup');
  // The personal card is gone (Dec 20, 2026): no yours
  // slide in the deck and no recap:mine button anywhere.
  assert.ok(!model.slides.some((x) => x.id === 'yours'), 'no yours slide');
});

group('member-facing text carries no em dashes', () => {
  const text = JSON.stringify(model.slides);
  assert.ok(!text.includes('\u2014'), 'no em dashes');
});

// Live path with stubbed WOM, card service and Discord: every reply
// and message carries allowedMentions parse [], the gallery readers
// pull the fixture posts through the configured channel ids.
async function liveGroup() {
  const realGet = wom.getCompetition;
  const realCard = staffCard.cardFiles;
  const realCfg = config.wrappedRecap;
  wom.getCompetition = async (id) => (id === 169934 ? RAW_HIGH : RAW_LOW);
  let cardUp = true;
  const payloads = [];
  staffCard.cardFiles = async (name, payload) => { payloads.push(payload); return cardUp ? [{ name }] : null; };
  config.wrappedRecap = { lootTrackerChannelId: '111111111111111111', sacrificesChannelId: '222222222222222222' };
  const coll = (msgs) => {
    const sorted = [...msgs].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
    return { size: sorted.length, values: () => sorted.values(), last: () => sorted[sorted.length - 1] };
  };
  const channels = {
    '111111111111111111': LOOT_MSGS,
    '222222222222222222': DEATH_MSGS,
  };
  const client = {
    channels: {
      fetch: async (id) => ({
        isTextBased: () => true,
        messages: { fetch: async ({ before }) => (before ? coll([]) : coll(channels[id])) },
      }),
    },
  };
  try {
    wr._clearCache();
    const replies = [];
    const edits = [];
    const tap = async (customId) => {
      await wr.handleRecapButton({
        customId, client, user: { id: '1' },
        reply: async (r) => replies.push(r),
        deferUpdate: async () => {},
        message: { edit: async (p) => edits.push(p) },
      });
    };
    const first = await wr.slideMessagePayload(1, client);
    assert.deepStrictEqual(first.allowedMentions, { parse: [] });
    assert.ok(first.content.includes('BOSS OF THE WEEK WINNERS'));
    assert.strictEqual(payloads[0].kind, 'cover');
    await tap('recap:next:1');
    // Find the toll by its receipts: the live deck's length depends
    // on what the snapshots file holds where the suite runs.
    let tollReceipt = null;
    let tollN = 0;
    for (let n = 1; n <= 9 && !tollReceipt; n += 1) {
      const before = replies.length;
      await tap(`recap:receipts:${n}`);
      const r = replies[before];
      if (r && r.content.includes('Sacrifices')) { tollReceipt = r; tollN = n; }
      else replies.splice(before);
    }
    assert.ok(tollReceipt, 'a toll slide with receipts is in the live deck');
    await tap('recap:winnercard:high');
    assert.strictEqual(edits.length, 1);
    assert.deepStrictEqual(edits[0].allowedMentions, { parse: [] });
    assert.ok(edits[0].components.some((r) => r.toJSON().components.some((c) => c.custom_id === 'recap:winnercard:high')), 'slide 2 is the winners slide now');
    assert.strictEqual(replies.length, 2);
    for (const r of replies) {
      assert.strictEqual(r.ephemeral, true);
      assert.deepStrictEqual(r.allowedMentions, { parse: [] });
    }
    assert.ok(tollReceipt.content.includes('14 name'), tollReceipt.content);
    const tollMsg = await wr.slideMessagePayload(tollN, client);
    assert.deepStrictEqual(tollMsg.allowedMentions, { parse: [] });
    assert.ok(payloads.some((p) => p.kind === 'toll' && p.hero.value === '14'), 'the live toll comes from the posts read');
    assert.ok(payloads.some((p) => p.headline === 'Bax Da Boy' && p.footer.includes('HIGH TIER WINNER')));
    // Card down: the demo's fallback shape, a private plain reply.
    cardUp = false;
    await tap('recap:next:2');
    assert.strictEqual(edits.length, 1, 'no edit when the card is down');
    assert.ok(/not loading/.test(replies[replies.length - 1].content));
    assert.deepStrictEqual(replies[replies.length - 1].allowedMentions, { parse: [] });
  } finally {
    wom.getCompetition = realGet;
    staffCard.cardFiles = realCard;
    config.wrappedRecap = realCfg;
    wr._clearCache();
  }
  groups += 1;
  console.log('ok - live path: gallery read through config ids, every reply parse [], card-down fallback');
}

liveGroup().then(() => {
  console.log(`wrapped-recap-tests: ${groups} groups passed`);
}).catch((e) => { console.error(e); process.exit(1); });
