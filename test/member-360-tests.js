// Tests for Member 360 (src/staff/member-360.js, Dec 19, 2026): the pure
// card builder against fixture readers, the staff gate on every
// handler, and the card's two buttons carrying the picked ID into
// the notes view and the modmail start door (the confirm card
// naming the person since Dec 26, 2026; no form opens). The card
// itself is the drawn picture since Dec 27, 2026: the pick test
// stubs the card service both ways, picture and text fallback.
// Run with: node test/member-360-tests.js
// Stubs only: in-memory JSON store in place of the data files, fake
// guild/interactions. No Discord, no real data/ writes.
const assert = require('node:assert');
// Surface 8 (new card style): a reply payload carries one container;
// its type-10 parts are the texts, its type-1 parts the rows.
function contJson(p) { return p.components[0].toJSON(); }
function contTexts(p) { return contJson(p).components.filter((c) => c.type === 10).map((c) => c.content); }
function contText(p) { return contTexts(p).join('\n'); }
function contRows(p) { return contJson(p).components.filter((c) => c.type === 1); }
function contMenu(p) { return contRows(p)[0].components[0]; }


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
  getMembership: () => ({}),
};

const { Collection } = require('discord.js');
const config = require('../src/config');
const m360 = require('../src/staff/member-360');
const notes = require('../src/staff/notes');
const { MONTH_MS } = require('../src/utils');

const STAFF_ROLE = config.roles.staff[0];
const FRIEND_ROLE = config.roles.friend;
const ZEALOT = (config.seniorityRanks || []).find((r) => r.name === 'Zealot');
const NOW = Date.parse('2026-12-19T12:00:00Z');

const STAFF = { id: '111111111111111111', tag: 'staffer#0001', username: 'staffer' };
const TARGET = { id: '333333333333333333', tag: 'memberone#0003', username: 'memberone' };
const NONSTAFF = { id: '444444444444444444', tag: 'regular#0004', username: 'regular' };

let passed = 0;
function ok(msg) { passed += 1; console.log(`  ok - ${msg}`); }

// ─── Fixture readers ────────────────────────────────────────────────
function richReaders() {
  return {
    now: () => NOW,
    standingRecord: () => ({ standing: 'member', at: Date.parse('2026-06-01T15:00:00Z'), via: 'approval' }),
    member: () => ({ roleIds: new Set([ZEALOT.roleId]), joinedAt: Date.parse('2026-05-30T15:00:00Z') }),
    links: () => ({ [TARGET.id]: { rsns: ['Alt Iron', 'Main Guy'], active: 'Main Guy', verified: ['Main Guy'] } }),
    badgeFor: (uid, rsn) => (rsn === 'Main Guy' ? 'main' : 'hc'),
    tenureRecord: () => ({ bankedMs: 0, stretchStart: new Date(NOW - 6.5 * MONTH_MS).toISOString(), stretches: [] }),
    notes: () => [
      { id: 3, text: 'Older note', at: Date.parse('2026-09-01T15:00:00Z') },
      { id: 9, text: 'Helped run the comp\nsecond line', at: Date.parse('2026-12-10T15:00:00Z') },
    ],
    modmailHistory: () => ({ count: 2, lastClosedAt: Date.parse('2026-11-20T15:00:00Z') }),
    departedEntry: () => null,
    activity: () => ({ cc: { all: 1234, lastActive: '2026-12-17' }, discordLastDay: '2026-12-18' }),
  };
}

function runPure() {
  console.log('buildCardData');
  {
    const d = m360.buildCardData(TARGET.id, richReaders());
    const f = d.fields;
    assert.strictEqual(f.standing.value, 'Member (recorded Jun 1, 2026)');
    assert.strictEqual(f.rsns.list[0].rsn, 'Main Guy', 'active RSN first');
    assert.strictEqual(f.rsns.value, 'Main Guy (active, main)\nAlt Iron (alt, iron)');
    assert.strictEqual(f.rank.rank, 'Zealot');
    assert.strictEqual(f.rank.value, 'Zealot — member for 6 months');
    assert.strictEqual(f.notes.count, 2);
    assert.strictEqual(f.notes.value, '2 notes · latest Dec 10, 2026: Helped run the comp');
    assert.strictEqual(f.modmail.count, 2);
    assert.strictEqual(f.modmail.value, '2 · last closed Nov 20, 2026');
    assert.strictEqual(f.status.status, 'in');
    assert.strictEqual(f.status.value, 'In the server (joined May 30, 2026)');
    assert.strictEqual(f.activity.value, '1,234 clan-chat lines · last active Dec 18, 2026');
    assert.ok(Object.values(f).every((x) => x.ok), 'every field read');
    ok('member with RSNs, notes and modmail history: every field filled');
  }
  {
    const d = m360.buildCardData(TARGET.id, {
      now: () => NOW,
      standingRecord: () => null,
      member: () => ({ roleIds: new Set([FRIEND_ROLE]), joinedAt: null }),
    });
    assert.strictEqual(d.fields.standing.standing, 'friend');
    assert.strictEqual(d.fields.standing.source, 'role');
    assert.strictEqual(d.fields.standing.value, 'Friend of the Clan');
    assert.strictEqual(d.fields.status.value, 'In the server');
    ok('Friend of the Clan: standing from the role, no membership record');
  }
  {
    const d = m360.buildCardData(TARGET.id, {
      now: () => NOW,
      standingRecord: () => ({ standing: 'left', at: Date.parse('2026-12-02T15:00:00Z'), via: 'leave' }),
      member: () => null,
      departedEntry: () => ({ name: 'memberone', rsns: ['Main Guy'], at: Date.parse('2026-12-01T15:00:00Z'), via: 'leave' }),
      tenureRecord: () => ({ bankedMs: 2 * MONTH_MS + 1000, stretchStart: null, stretches: [] }),
    });
    assert.strictEqual(d.fields.status.status, 'departed');
    assert.strictEqual(d.fields.status.value, 'Departed (left the server Dec 1, 2026)');
    assert.strictEqual(d.fields.standing.value, 'Left (recorded Dec 2, 2026)');
    assert.strictEqual(d.fields.rank.value, 'No rank held — member for 2 months (clock paused: not in the clan chat)');
    const removed = m360.buildCardData(TARGET.id, {
      member: () => ({ roleIds: new Set(), joinedAt: null }),
      departedEntry: () => ({ at: Date.parse('2026-12-01T15:00:00Z'), via: 'panel' }),
    });
    assert.strictEqual(removed.fields.status.value, 'In the server · departed (removed from the clan by staff Dec 1, 2026)');
    const leftOnly = m360.buildCardData(TARGET.id, {
      standingRecord: () => ({ standing: 'left', at: Date.parse('2026-12-02T15:00:00Z') }),
    });
    assert.strictEqual(leftOnly.fields.status.value, 'Left (recorded Dec 2, 2026)');
    ok('departed member: status and date (leave, staff removal, record-only left)');
  }
  {
    let d;
    assert.doesNotThrow(() => { d = m360.buildCardData(TARGET.id, { now: () => NOW }); });
    const v = Object.fromEntries(Object.entries(d.fields).map(([k, f]) => [k, f.value]));
    assert.deepStrictEqual(v, {
      standing: 'No record',
      rsns: 'No RSNs linked',
      rank: 'No rank held, no time banked',
      notes: 'No notes',
      modmail: 'None',
      status: 'Not in the server',
      activity: 'No activity recorded',
    });
    assert.doesNotThrow(() => m360.buildCardData(TARGET.id, undefined));
    assert.doesNotThrow(() => m360.buildCardData(TARGET.id, {
      notes: () => null, links: () => null, modmailHistory: () => null, activity: () => null,
    }));
    ok('nothing recorded: every field falls back plainly, no throw');
  }
  {
    const boom = () => { throw new Error('store unreadable'); };
    for (const [reader, field] of [
      ['notes', 'notes'], ['modmailHistory', 'modmail'], ['links', 'rsns'],
      ['tenureRecord', 'rank'], ['departedEntry', 'status'], ['activity', 'activity'],
      ['standingRecord', 'standing'],
    ]) {
      const readers = { ...richReaders(), [reader]: boom };
      const d = m360.buildCardData(TARGET.id, readers);
      assert.strictEqual(d.fields[field].ok, false, `${reader} -> ${field} degraded`);
      assert.strictEqual(d.fields[field].value, m360.TEXT.unavailable);
      const others = Object.entries(d.fields).filter(([k]) => k !== field);
      assert.ok(others.every(([, f]) => f.ok), `${reader}: only ${field} degraded`);
    }
    // A badge read failing only drops that RSN's mark.
    const d = m360.buildCardData(TARGET.id, { ...richReaders(), badgeFor: boom });
    assert.strictEqual(d.fields.rsns.value, 'Main Guy (active)\nAlt Iron (alt)');
    ok('one store reader throwing: only its own field degrades');
  }
  {
    assert.strictEqual(m360.durationWords(0), null);
    assert.strictEqual(m360.durationWords(3 * 24 * 3600 * 1000), '3 days');
    assert.strictEqual(m360.durationWords(3.2 * MONTH_MS), '3 months');
    assert.strictEqual(m360.durationWords(14.5 * MONTH_MS), '1 year 2 months');
    assert.strictEqual(m360.durationWords(24.1 * MONTH_MS), '2 years');
    ok('time in clan reads in plain words');
  }
}

// ─── Fake Discord surface ───────────────────────────────────────────
function fakeMember(user, staff, roleIds = []) {
  const roles = roleIds.map((id) => [id, { id }]);
  if (staff) roles.push([STAFF_ROLE, { id: STAFF_ROLE }]);
  return {
    id: user.id,
    user,
    roles: { cache: new Collection(roles) },
    permissions: { has: () => false },
    joinedTimestamp: Date.parse('2026-05-30T15:00:00Z'),
  };
}

const target = fakeMember(TARGET, false);
const guild = {
  id: 'guild1',
  members: {
    cache: new Map([[TARGET.id, target]]),
    fetch: async (id) => { if (String(id) === TARGET.id) return target; throw new Error('unknown'); },
  },
  channels: { cache: new Map(), fetch: async () => null },
};
const client = { users: { fetch: async (id) => ({ id, tag: id === TARGET.id ? TARGET.tag : `u${id}` }) } };

function ix({ user, staff, customId, values }) {
  const i = {
    user,
    member: fakeMember(user, staff),
    guild,
    guildId: 'guild1',
    client,
    customId,
    values,
    replies: [],
    updates: [],
    modals: [],
    replied: false,
    deferred: false,
    reply: async function (p) { i.replies.push(p); return p; },
    update: async function (p) { i.updates.push(p); return p; },
    showModal: async function (m) { i.modals.push(m); },
  };
  return i;
}

async function runHandlers() {
  console.log('handlers');
  {
    const steps = [
      (i) => m360.openMember360Picker(i),
      (i) => m360.handleMember360Select(i),
      (i) => m360.handleMember360Button(i),
    ];
    const cases = [
      { customId: 'm360:open' },
      { customId: 'm360:pick', values: [TARGET.id] },
      { customId: 'm360:open' },
      { customId: `m360:notes:${TARGET.id}` },
      { customId: `m360:mm:${TARGET.id}` },
    ];
    const runs = [
      [steps[0], cases[0]], [steps[1], cases[1]], [steps[2], cases[2]], [steps[2], cases[3]], [steps[2], cases[4]],
    ];
    for (const [step, c] of runs) {
      const i = ix({ user: NONSTAFF, staff: false, ...c });
      await step(i);
      assert.strictEqual(i.replies.length, 1, `${c.customId}: one refusal`);
      assert.strictEqual(i.replies[0].ephemeral, true, `${c.customId}: refusal is ephemeral`);
      assert.strictEqual(i.replies[0].content, m360.TEXT.staffOnly);
      assert.strictEqual(i.updates.length, 0, `${c.customId}: no card shown`);
      assert.strictEqual(i.modals.length, 0, `${c.customId}: no modal opened`);
      assert.ok(!i.replies[0].embeds && !i.replies[0].components, `${c.customId}: nothing but the refusal`);
    }
    // No member on the interaction at all (a DM): refused, not thrown.
    const dm = ix({ user: NONSTAFF, staff: false, customId: 'm360:open' });
    dm.member = null;
    await m360.handleMember360Button(dm);
    assert.strictEqual(dm.replies[0].content, m360.TEXT.staffOnly);
    ok('every handler refuses a non-staff user ephemerally');
  }
  {
    const i = ix({ user: STAFF, staff: true, customId: 'm360:open' });
    await m360.handleMember360Button(i);
    const p = i.replies[0];
    assert.strictEqual(p.ephemeral, true);
    const menu = contMenu(p);
    assert.strictEqual(menu.custom_id, 'm360:pick');
    assert.strictEqual(menu.type, 5, 'a native User Select');
    assert.strictEqual(menu.max_values, 1);
    ok('Staff Controls button opens an ephemeral User Select picker (m360:pick)');
  }
  {
    // The pick renders the card in place of the ephemeral picker.
    // The card service is stubbed both ways (the modnotes dashboard
    // tests' shape): answering, the update carries the drawn
    // picture and the renderer got the card's seven fields; silent,
    // the update carries the same words as text, never blank.
    files.clear();
    const showoff = require('../src/cards/showoff');
    const realFetch = showoff.fetchCard;
    let seen = null;
    showoff.fetchCard = async (route, body) => { seen = { route, body }; return Buffer.from([137, 80, 78, 71]); };
    const i = ix({ user: STAFF, staff: true, customId: 'm360:pick', values: [TARGET.id] });
    await m360.handleMember360Select(i);
    assert.strictEqual(i.updates.length, 1);
    const upd = i.updates[0];
    assert.strictEqual(seen.route, '/member-360');
    assert.strictEqual(seen.body.name, TARGET.tag);
    assert.deepStrictEqual(seen.body.fields.map((f) => f.label),
      ['Standing', 'RSNs', 'Rank and time in clan', 'Notes', 'Past modmails', 'Status', 'Activity']);
    const drawn = Object.fromEntries(seen.body.fields.map((f) => [f.label, f.value]));
    assert.strictEqual(drawn.Status, 'In the server (joined May 30, 2026)');
    assert.strictEqual(drawn.Notes, 'No notes');
    assert.strictEqual(upd.files.length, 1);
    assert.strictEqual(upd.files[0].name, 'member-360.png');
    const gallery = contJson(upd).components.find((c) => c.type === 12);
    assert.ok(gallery, 'the picture stands in a media gallery');
    assert.strictEqual(gallery.items[0].media.url, 'attachment://member-360.png');
    assert.deepStrictEqual(contTexts(upd), [], 'no text form stands when the picture does');
    assert.deepStrictEqual(upd.allowedMentions, { parse: [] });
    const ids = contRows(upd)[0].components.map((c) => c.custom_id);
    assert.deepStrictEqual(ids, [`m360:notes:${TARGET.id}`, `m360:mm:${TARGET.id}`]);
    showoff.fetchCard = async () => null;
    const j = ix({ user: STAFF, staff: true, customId: 'm360:pick', values: [TARGET.id] });
    await m360.handleMember360Select(j);
    assert.strictEqual(j.updates.length, 1);
    assert.deepStrictEqual(j.updates[0].files, []);
    const texts = contTexts(j.updates[0]);
    assert.strictEqual(texts[0], `## Member 360: ${TARGET.tag}\n<@${TARGET.id}>`);
    assert.deepStrictEqual(texts.slice(1).map((t) => t.split('\n')[0]),
      ['**Standing**', '**RSNs**', '**Rank and time in clan**', '**Notes**', '**Past modmails**', '**Status**', '**Activity**']);
    const byName = Object.fromEntries(texts.slice(1).map((t) => [t.split('\n')[0].replace(/\*\*/g, ''), t.split('\n').slice(1).join('\n')]));
    assert.strictEqual(byName.Status, 'In the server (joined May 30, 2026)');
    assert.strictEqual(byName.Notes, 'No notes');
    assert.deepStrictEqual(j.updates[0].allowedMentions, { parse: [] });
    const idsDown = contRows(j.updates[0])[0].components.map((c) => c.custom_id);
    assert.deepStrictEqual(idsDown, [`m360:notes:${TARGET.id}`, `m360:mm:${TARGET.id}`]);
    showoff.fetchCard = realFetch;
    // A bad pick value does nothing.
    const bad = ix({ user: STAFF, staff: true, customId: 'm360:pick', values: ['nope'] });
    await m360.handleMember360Select(bad);
    assert.strictEqual(bad.updates.length + bad.replies.length, 0);
    ok('the pick answers with the drawn card and its two buttons carrying the picked ID (the same words as text when the card service is silent)');
  }
  {
    // View notes -> the notes module's own view path.
    const real = notes.handleNoteButton;
    let seen = null;
    notes.handleNoteButton = async (i) => { seen = i.customId; return real(i); };
    files.set(notes.NOTES_FILE, { nextId: 2, byUser: { [TARGET.id]: [{ id: 1, authorTag: 'staffer#0001', text: 'Kept the peace', at: NOW, postId: null, attachmentName: null }] } });
    const i = ix({ user: STAFF, staff: true, customId: `m360:notes:${TARGET.id}` });
    await m360.handleMember360Button(i);
    notes.handleNoteButton = real;
    assert.strictEqual(seen, `note:act:view:${TARGET.id}`);
    assert.strictEqual(i.replies[0].ephemeral, true);
    const notesText = contText(i.replies[0]);
    assert.ok(notesText.startsWith(`## Notes for ${TARGET.tag} (1)`));
    assert.match(notesText, /Kept the peace/);
    ok('View notes routes to the notes view with the picked ID (note:act:view:<id>)');
  }
  {
    // Start modmail -> the conversation engine's start door: the
    // confirm card naming this person, and no form (Dec 26, 2026).
    const i = ix({ user: STAFF, staff: true, customId: `m360:mm:${TARGET.id}` });
    await m360.handleMember360Button(i);
    assert.strictEqual(i.modals.length, 0, 'no form opens');
    assert.strictEqual(i.replies.length, 1, 'one answer: the confirm card');
    assert.ok(contText(i.replies[0]).includes('Are you sure you want to message **memberone**?'), 'the confirm names the person');
    assert.deepStrictEqual(contRows(i.replies[0])[0].components.map((c) => c.custom_id),
      [`modmail:confirm:${TARGET.id}`, 'modmail:cancel'], 'the confirm and cancel buttons');
    // A malformed ID opens nothing.
    const bad = ix({ user: STAFF, staff: true, customId: 'm360:mm:abc' });
    await m360.handleMember360Button(bad);
    assert.strictEqual(bad.modals.length + bad.replies.length, 0);
    ok('Start modmail answers with the confirm card naming the picked person (modmail:confirm:<id>), no form');
  }
  {
    // Merge session 2 (Dec 20, 2026): the history count reads the
    // conversation engine's one reader, which covers both transcript
    // logs and THROWS when either is quarantined - so the field says
    // unavailable, never a false "None".
    const conversations = require('../src/conversations/conversations');
    const real = conversations.historyFor;
    try {
      conversations.historyFor = (id) => { assert.strictEqual(id, TARGET.id); return { count: 3, lastClosedAt: Date.parse('2026-12-01T15:00:00Z') }; };
      let d = m360.buildCardData(TARGET.id, { ...m360.liveReaders('g', null), now: () => NOW });
      assert.strictEqual(d.fields.modmail.value, '3 · last closed Dec 1, 2026');
      conversations.historyFor = () => { throw new Error('conversation log unavailable'); };
      d = m360.buildCardData(TARGET.id, { ...m360.liveReaders('g', null), now: () => NOW });
      assert.strictEqual(d.fields.modmail.ok, false);
      assert.strictEqual(d.fields.modmail.value, m360.TEXT.unavailable);
    } finally {
      conversations.historyFor = real;
    }
    ok('past conversations: read through the engine (both logs); a quarantined log reads unavailable, not None');
  }
  {
    // Fix pass (Dec 20, 2026), session 3 S4 + S5: the history count
    // driven for real, through Member 360's live reader, against real
    // log files in a throwaway copy of src/ (never the real data/).
    const D1 = Date.parse('2026-11-10T15:00:00Z');
    const D2 = Date.parse('2026-12-05T15:00:00Z');
    const D3 = Date.parse('2026-12-12T15:00:00Z');
    const closed = (at) => ({ at, from: 'system', text: 'Conversation closed by staff.' });
    // S4: the engine log counts, alongside the old modmail log.
    let out = runInScratch(`
      const fs = require('fs');
      const conv = require('./src/conversations/conversations');
      const mm = require('./src/conversations/modmail');
      const m360 = require('./src/staff/member-360');
      fs.writeFileSync(mm.LOG_FILE || require('path').join(__dirname, 'data', 'modmail-log.json'), JSON.stringify({ '${TARGET.id}': [${JSON.stringify(closed(D1))}] }));
      fs.writeFileSync(conv.LOG_FILE, JSON.stringify({
        '${TARGET.id}': [{ at: ${D2 - 5000}, from: 'user', text: 'hi', threadId: 't1' }, ${JSON.stringify({ ...closed(D2), threadId: 't1' })}, ${JSON.stringify({ ...closed(D3), threadId: 't2' })}],
        '999999999999999999': [${JSON.stringify(closed(D3))}],
      }));
      const d = m360.buildCardData('${TARGET.id}', { ...m360.liveReaders('g', null), now: () => ${NOW} });
      console.log('RESULT ' + JSON.stringify({ field: d.fields.modmail }));
    `);
    assert.strictEqual(out.field.ok, true);
    assert.strictEqual(out.field.count, 3, 'one old modmail close + two engine closes');
    assert.strictEqual(out.field.value, '3 · last closed Dec 12, 2026', 'the most recent close is the engine one');
    ok('S4: past conversations count the engine log (real files): old modmail + engine closes, latest close across both');

    // S5: a corrupt engine log is quarantined, Member 360 shows no
    // history count ("Unavailable", never a false "None" and never a
    // number), and nothing throws to the caller - also on a second read.
    out = runInScratch(`
      const fs = require('fs'); const path = require('path');
      const conv = require('./src/conversations/conversations');
      const m360 = require('./src/staff/member-360');
      fs.writeFileSync(conv.LOG_FILE, '{ "${TARGET.id}": [ not json');
      const res = {};
      try {
        res.first = m360.buildCardData('${TARGET.id}', { ...m360.liveReaders('g', null), now: () => ${NOW} }).fields.modmail;
        res.files = fs.readdirSync(path.dirname(conv.LOG_FILE));
        res.inPlace = fs.existsSync(conv.LOG_FILE) ? JSON.parse(fs.readFileSync(conv.LOG_FILE, 'utf8')) : null;
        res.second = m360.buildCardData('${TARGET.id}', { ...m360.liveReaders('g', null), now: () => ${NOW} }).fields.modmail;
        // A reader that quarantines first (the transcript build's loadLog)
        // must not turn the log into a false "None" either.
        fs.rmSync(conv.LOG_FILE, { force: true });
        fs.writeFileSync(conv.LOG_FILE, '{ broken');
        conv.loadLog();
        res.afterReaderFirst = m360.buildCardData('${TARGET.id}', { ...m360.liveReaders('g', null), now: () => ${NOW} }).fields.modmail;
        res.threw = false;
      } catch (e) { res.threw = e.message; }
      console.log('RESULT ' + JSON.stringify(res));
    `);
    assert.strictEqual(out.threw, false, 'nothing throws to the caller');
    for (const k of ['first', 'second', 'afterReaderFirst']) {
      assert.strictEqual(out[k].ok, false, `${k}: no history read`);
      assert.strictEqual(out[k].value, m360.TEXT.unavailable, `${k}: shows Unavailable, not None and not a count`);
      assert.strictEqual(out[k].count, undefined, `${k}: no count`);
    }
    assert.ok(out.files.some((f) => f.startsWith('conversations-log.json.corrupt-')), 'the corrupt engine log is quarantined (moved aside)');
    assert.ok(out.inPlace && out.inPlace._quarantinedAt, 'the quarantine marker stands in its place');
    ok('S5: a corrupt engine log is quarantined, reads as Unavailable (no history count), never throws to the caller');
  }
  {
    // Router + Staff Controls wiring.
    const { routeButton } = require('../src/buttons');
    const i = ix({ user: STAFF, staff: true, customId: 'm360:open' });
    await routeButton(i);
    assert.strictEqual(contMenu(i.replies[0]).custom_id, 'm360:pick');
    const sc = require('../src/staff/staff-controls');
    const ids = sc.buildButtons().flatMap((r) => r.components.map((c) => c.toJSON()));
    const btn = ids.find((c) => c.custom_id === 'm360:open');
    assert.ok(btn, 'Staff Controls carries the Member 360 button');
    assert.strictEqual(btn.label, 'Member 360');
    assert.ok(sc.TEXT.lines.some((l) => l.startsWith('Member 360 - ')), 'with its panel line');
    ok('buttons.js routes m360:*, and Staff Controls shows the Member 360 button and line');
  }
}

// Runs a short script against a throwaway copy of src/ (real files,
// never the real data/), printing one RESULT line of JSON.
function runInScratch(script) {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm360-scratch-'));
  try {
    const root = path.join(__dirname, '..');
    fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true });
    for (const f of ['config.json', 'package.json']) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(dir, f));
    if (fs.existsSync(path.join(root, 'node_modules'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'run.js'), script);
    const stdout = execFileSync(process.execPath, ['run.js'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
    if (!line) throw new Error(`scratch run printed no RESULT:\n${stdout}`);
    return JSON.parse(line.slice('RESULT '.length));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

(async () => {
  runPure();
  await runHandlers();
  console.log(`\nmember-360-tests: ${passed} groups passed`);
})().catch((err) => {
  console.error('member-360-tests FAILED:', err);
  process.exit(1);
});
