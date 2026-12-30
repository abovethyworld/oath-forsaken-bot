// Tests for the Staff Hub change-driven refresh (Dec 24, 2026):
// the store's store-change door (every atomicWrite notifies with
// the store's name, a listener failure never reaches the writer),
// the hub's armed refresh (a write to a feeding store re-renders
// the hub on the debounce; a write to any other store does not),
// the unchanged-post guard (a poke whose counts match the last
// render makes no edit; a moved count edits; a plain refresh
// always renders), and the hub's count basis (Reminders and Gone Quiet
// count the cards' visible view - handled names are out). The last
// groups cover the Refresh button's all-cards chain (Dec 30, 2026):
// the shared chain door in needs-attention (order, failure
// isolation, honest counts) and the button path itself, with every
// panel's refresh door stubbed at its module so the recorders
// stand where the real doors stand. Group 7b covers the
// already-current answer (Dec 30, 2026): a door whose contract
// calls false "silent" (the WOM Sync panel) counts as checked,
// never failed, and posts no failure note.
// The waits after a poke poll on a deadline instead of sleeping a
// fixed span: the debounce is 1.5s, and a loaded machine can land
// its timers seconds late (the VM running this suite showed bare
// timer stalls of ~2s while idle), so a fixed sleep measures the
// machine, not the chain. The assertions are unchanged - the post
// must land, and land exactly once.
// Run with: node test/hub-refresh-tests.js
// The store runs against a temp data dir (db.setDataDir); the
// Discord side is a fake channel. No real data/ reads or writes.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-refresh-'));
const db = require('../src/db');
db.setDataDir(tmp);
const store = require('../src/store');
const hub = require('../src/staff/staff-hub');
const na = require('../src/staff/needs-attention');
const config = require('../src/config');

const GUILD = config.guildId;
const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Poll until cond holds or the deadline passes; returns cond's
// last value. Used wherever a check waits on the debounce firing.
async function waitFor(cond, deadlineMs) {
  const end = Date.now() + deadlineMs;
  for (;;) {
    if (cond()) return true;
    if (Date.now() >= end) return cond();
    await sleep(50);
  }
}

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function fakeHub() {
  const homeId = config.staffControls.parentChannelId;
  const sent = []; const edits = []; const pins = [];
  const msgs = new Map();
  let n = 0;
  // A real message carries its components as data; the fake
  // mirrors that (the hub's keeping check reads the shape), kept
  // in step with the payload on every edit.
  const shapeOf = (p) => (p.components || []).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c));
  const makeMsg = (payload) => {
    const id = `m${++n}`;
    const m = {
      id, payload, components: shapeOf(payload),
      pin: async () => { pins.push(id); m.pinned = true; },
      edit: async (p) => { edits.push({ id, p }); m.payload = p; m.components = shapeOf(p); return m; },
    };
    msgs.set(id, m);
    return m;
  };
  const channel = {
    id: homeId,
    send: async (p) => { const m = makeMsg(p); sent.push(m); return m; },
    messages: {
      fetch: async (id) => {
        if (msgs.has(id)) return msgs.get(id);
        const e = new Error('Unknown Message'); e.code = 10008; throw e;
      },
    },
  };
  const guild = { id: GUILD, members: { cache: new Map(), fetch: async () => new Map() } };
  const client = {
    guilds: { cache: new Map([[GUILD, guild]]) },
    users: { cache: new Map() },
    channels: { fetch: async (id) => (id === homeId ? channel : null) },
  };
  return { client, sent, edits, pins };
}

function queueFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-refresh-q-'));
  const qfiles = {};
  for (const k of Object.keys(na.FILES)) {
    qfiles[k] = path.join(dir, `${k}.json`);
    fs.writeFileSync(qfiles[k], JSON.stringify({ [GUILD]: {} }));
  }
  return qfiles;
}

async function runTests() {
  // ---- 1. the store-change door ------------------------------------------------
  {
    const seen = [];
    const listener = (name) => seen.push(name);
    store.addStoreChangeListener(listener);
    store.addStoreChangeListener(() => { throw new Error('listener boom'); });
    store.atomicWrite(path.join(tmp, 'cc-checklist.json'), { entries: [] });
    store.atomicWrite(path.join(tmp, 'job-status.json'), { jobs: {} });
    store.atomicWrite(path.join(os.tmpdir(), 'outside-the-data-dir.json'), { x: 1 });
    assert.deepStrictEqual(seen, ['cc-checklist', 'job-status'],
      'every named store write notifies with its name; a file outside the data dir does not; a throwing listener neither breaks the write nor starves the others');
    store.removeStoreChangeListener(listener);
    store.atomicWrite(path.join(tmp, 'cc-checklist.json'), { entries: [1] });
    assert.deepStrictEqual(seen, ['cc-checklist', 'job-status'], 'a removed listener hears nothing more');
    fs.rmSync(path.join(os.tmpdir(), 'outside-the-data-dir.json'), { force: true });
    ok('store-change door: atomicWrite notifies by store name, fire-and-forget, removable');
  }

  // ---- 2. the feeding set --------------------------------------------------------
  {
    assert.deepStrictEqual([...hub.HUB_FEED_STORES].sort(), [
      'activity', 'application-stats', 'applications', 'bounty-controls-panel', 'cc-checklist',
      'conversations', 'join-dates', 'membership', 'modmail',
      'modnotes-dashboard', 'reminder-panel', 'rsn-links', 'staff-controls-panel',
      'wom-sync-alerts',
    ]);
    ok('feeding set: exactly the stores the hub reads, named once (modnotes-dashboard, staff-controls-panel and bounty-controls-panel feed only their link destinations; the notes store no longer feeds the hub since its row went plain; the rsn-lookup store stopped feeding the hub when its row came off)');
  }

  // ---- 3. the armed refresh -------------------------------------------------------
  {
    const { client, sent } = fakeHub();
    hub.armHubRefresh(client);
    store.atomicWrite(path.join(tmp, 'job-status.json'), { jobs: {} });
    await sleep(1900);
    assert.strictEqual(sent.length, 0, 'a write to a store the hub does not read pokes nothing');
    store.atomicWrite(path.join(tmp, 'cc-checklist.json'), { entries: [] });
    store.atomicWrite(path.join(tmp, 'membership.json'), {});
    store.atomicWrite(path.join(tmp, 'rsn-links.json'), {});
    await waitFor(() => sent.length >= 2, 15000);
    assert.strictEqual(sent.length, 2, 'a burst of feeding writes lands as one refresh: the header post, then the hub post');
    await sleep(600);
    assert.strictEqual(sent.length, 2, 'the burst still stands as exactly one refresh once it settles');
    ok('armed refresh: feeding writes re-render the hub on the debounce, other writes do not');
  }

  // ---- 4. the unchanged-post guard --------------------------------------------------
  {
    const { client, sent, edits } = fakeHub();
    const qfiles = queueFiles();
    let rows = {
      notApplied: [{ userId: 'u1', name: 'Grub', since: NOW - 86400000, stage: 3 }],
      guests: [],
      goneQuiet: [],
    };
    const loadRows = async () => ({ rows });
    const png = Buffer.from([137, 80, 78, 71]);
    const goodCard = async () => png;
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard }), true);
    assert.strictEqual(sent.length, 2, 'first refresh posts the header and the hub post');
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard, guarded: true }), true);
    assert.strictEqual(edits.length, 0, 'a change-driven refresh whose counts match the last render makes no edit');
    rows = { notApplied: [], guests: [], goneQuiet: [] };
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard, guarded: true }), true);
    assert.strictEqual(edits.length, 1, 'a moved count edits the post');
    assert.strictEqual(await hub.refresh(client, { files: qfiles, now: NOW, loadRows, fetchCard: goodCard }), true);
    assert.strictEqual(edits.length, 2, 'a plain refresh (the button, the timer) re-renders even when nothing moved');
    fs.rmSync(path.dirname(qfiles.checklist), { recursive: true, force: true });
    ok('unchanged-post guard: same counts, no edit; moved counts, one edit; plain refresh always renders');
  }

  // ---- 5. the count basis ------------------------------------------------------------
  {
    const base = {
      applications: {}, appStats: [], membership: {},
      checklist: { entries: [] }, wom: null, modmail: null, conversations: null,
      reminderRows: {
        notApplied: [{ userId: 'n1', name: 'Grub', since: NOW - 86400000, stage: 3 }],
        guests: [{ userId: 'g1', name: 'deth', since: NOW - 7 * 86400000, stage: 7 }],
        goneQuiet: [{ userId: 'q1', name: 'Huddy', mark: 30, days: 40, standing: 'member', spell: 's1' }],
      },
    };
    const ctx = { guildId: GUILD, now: NOW, nameFor: () => null };
    const raw = na.computeCounts({ ...base, reminderPanel: { contacted: {} } }, ctx);
    assert.strictEqual(raw.find((r) => r.key === 'reminders').count, 2, 'no contacted records: both rows count');
    assert.strictEqual(raw.find((r) => r.key === 'gonequiet').count, 1, 'no contacted records: the quiet row counts');
    const handled = na.computeCounts({
      ...base,
      reminderPanel: { contacted: { 'guest:g1': { stage: 7 }, 'gq:q1': { stage: 30, spell: 's1' } } },
    }, ctx);
    assert.strictEqual(handled.find((r) => r.key === 'reminders').count, 1,
      'a guest handled at her stage leaves the hub count, as she left the card');
    assert.strictEqual(handled.find((r) => r.key === 'gonequiet').count, 0,
      'a quiet name handled at his mark leaves the hub count, as he left the card');
    const resurfaced = na.computeCounts({
      ...base,
      reminderPanel: { contacted: { 'guest:g1': { stage: 3 } } },
    }, ctx);
    assert.strictEqual(resurfaced.find((r) => r.key === 'reminders').count, 2,
      'a guest handled at an earlier stage counts again at the next stage, as on the card');
    ok('count basis: the hub counts the cards\' visible view, handled names out, resurfaced names back');
  }

  // ---- 6. the time-driven check ---------------------------------------------------
  {
    // Pure crossing logic first.
    const snap = (rows) => hub.stageMarkSnapshot(rows);
    const base = snap({
      notApplied: [{ userId: 'u1', stage: 1 }],
      guests: [{ userId: 'g1', stage: 3 }],
      goneQuiet: [{ userId: 'q1', mark: 14, spell: 's1' }],
    });
    assert.strictEqual(hub.timeMovementCrossed(null, base), false, 'no previous snapshot: nothing crossed');
    assert.strictEqual(hub.timeMovementCrossed(base, snap({
      notApplied: [{ userId: 'u1', stage: 1 }],
      guests: [{ userId: 'g1', stage: 3 }],
      goneQuiet: [{ userId: 'q1', mark: 14, spell: 's1' }],
    })), false, 'the same stages and marks: nothing crossed');
    assert.strictEqual(hub.timeMovementCrossed(base, snap({
      notApplied: [{ userId: 'u1', stage: 3 }],
      guests: [{ userId: 'g1', stage: 3 }],
      goneQuiet: [{ userId: 'q1', mark: 14, spell: 's1' }],
    })), true, 'a stage that rose crossed a boundary');
    assert.strictEqual(hub.timeMovementCrossed(base, snap({
      notApplied: [{ userId: 'u1', stage: 1 }],
      guests: [{ userId: 'g1', stage: 3 }],
      goneQuiet: [{ userId: 'q1', mark: 30, spell: 's1' }],
    })), true, 'a mark that rose crossed a boundary');
    assert.strictEqual(hub.timeMovementCrossed(base, snap({
      notApplied: [{ userId: 'u1', stage: 1 }, { userId: 'u2', stage: 7 }],
      guests: [{ userId: 'g1', stage: 3 }],
      goneQuiet: [{ userId: 'q1', mark: 14, spell: 's1' }],
    })), true, 'a person newly standing past a boundary crossed one');

    // The wired check: the first look seeds, a quiet look pokes
    // nothing, a crossed stage pokes the guarded refresh and the
    // hub post moves.
    const { client, sent, edits } = fakeHub();
    hub.armHubRefresh(client);
    let rows = {
      notApplied: [{ userId: 'u1', name: 'Grub', since: NOW - 86400000, stage: 1 }],
      guests: [],
      goneQuiet: [],
    };
    const loadRows = async () => ({ rows });
    assert.strictEqual(await hub.checkTimeMovement(client, { now: NOW, loadRows }), false, 'the first check seeds the snapshot');
    assert.strictEqual(await hub.checkTimeMovement(client, { now: NOW, loadRows }), false, 'no movement: no poke');
    await sleep(200);
    const beforeCount = sent.length + edits.length;
    rows = {
      notApplied: [{ userId: 'u1', name: 'Grub', since: NOW - 86400000, stage: 3 }],
      guests: [],
      goneQuiet: [],
    };
    assert.strictEqual(await hub.checkTimeMovement(client, { now: NOW, loadRows }), true, 'a crossed stage is reported');
    await waitFor(() => sent.length + edits.length > beforeCount, 15000);
    assert.ok(sent.length + edits.length > beforeCount, 'the poke re-rendered the hub post');
    ok('time-driven check: a crossed stage or mark pokes the same guarded refresh; quiet minutes poke nothing');
  }

  // ---- 7. the all-cards chain -----------------------------------------------------
  {
    const calls = [];
    const failures = [];
    const steps = [
      { names: ['One'], run: async () => { calls.push('One'); return true; } },
      { names: ['Two', 'Three'], run: async () => { calls.push('TwoThree'); return true; } },
      { names: ['Four'], run: async () => { calls.push('Four'); throw new Error('boom'); } },
      { names: ['Five'], run: async () => { calls.push('Five'); return false; } },
      { names: ['Six'], run: async () => { calls.push('Six'); return true; } },
    ];
    const res = await na.runRefreshChain(steps, {
      onFailure: async ({ names, error }) => { failures.push({ names, error: error ? error.message : null }); },
    });
    assert.deepStrictEqual(calls, ['One', 'TwoThree', 'Four', 'Five', 'Six'],
      'every door runs, in order, even after a throw and a false');
    assert.deepStrictEqual(res, { total: 6, done: ['One', 'Two', 'Three', 'Six'], failed: ['Four', 'Five'] },
      'a two-card step counts both cards; a throw and a false both count as failed');
    assert.deepStrictEqual(failures, [{ names: ['Four'], error: 'boom' }, { names: ['Five'], error: null }],
      'onFailure hears about each failed step once, with the error when there is one');
    assert.strictEqual(hub.refreshAllLine({ total: 10, done: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], failed: [] }),
      'Refreshed all 10 staff cards.');
    assert.strictEqual(hub.refreshAllLine({ total: 10, done: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], failed: ['Reminders'] }),
      'Refreshed 9 of 10 staff cards. Reminders failed, it is logged.');
    ok('all-cards chain: doors run in order, one failure never stops the chain, the answer line counts honestly');
  }

  // ---- 7b. the already-current answer ------------------------------------------------
  {
    // A door whose documented contract answers false for
    // "already current" (the WOM Sync panel's silent answer)
    // counts its cards done on false, and onFailure - the
    // Bot-Health door in the hub's wiring - never hears about
    // it. The same false from a door without the flag still
    // fails, and a throw fails even a flagged step.
    const failures = [];
    const steps = [
      { names: ['Current'], falseMeansCurrent: true, run: async () => false },
      { names: ['Edited'], falseMeansCurrent: true, run: async () => true },
      { names: ['Flagged Throw'], falseMeansCurrent: true, run: async () => { throw new Error('boom'); } },
      { names: ['Plain False'], run: async () => false },
    ];
    const res = await na.runRefreshChain(steps, {
      onFailure: async ({ names, error }) => { failures.push({ names, error: error ? error.message : null }); },
    });
    assert.deepStrictEqual(res, { total: 4, done: ['Current', 'Edited'], failed: ['Flagged Throw', 'Plain False'] },
      'an already-current false counts as done; an unflagged false and a flagged throw still count as failed');
    assert.deepStrictEqual(failures, [{ names: ['Flagged Throw'], error: 'boom' }, { names: ['Plain False'], error: null }],
      'onFailure hears only about the real failures: no Bot-Health note for a panel that was already current');
    ok('already-current answer: a documented silent false counts as checked, posts no failure note, and real failures still count');
  }

  // ---- 8 + 9. the Refresh button runs every staff card -----------------------------
  {
    const { Collection } = require('discord.js');
    const recruit = require('../src/applications/recruit');
    const ccChecklist = require('../src/cc-checklist');
    const reminderPanel = require('../src/reminders/reminder-panel');
    const womSync = require('../src/wom-sync/wom-sync-alerts');
    const modmail = require('../src/conversations/modmail');
    const modnotes = require('../src/staff/modnotes-dashboard');
    const controls = require('../src/staff/staff-controls');
    const bounty = require('../src/staff/bounty-controls');

    function interaction({ staff, client }) {
      const STAFF_ROLE = config.roles.staff[0];
      const it = {
        customId: 'hub:refresh',
        member: {
          roles: { cache: new Collection(staff ? [[STAFF_ROLE, { id: STAFF_ROLE }]] : []) },
          permissions: { has: () => false },
        },
        client,
        replies: [], deferred: [], edits: [],
        reply: async (p) => { it.replies.push(p); },
        deferReply: async (p) => { it.deferred.push(p); },
        editReply: async (p) => { it.edits.push(p); },
      };
      return it;
    }

    // Patch each panel's own refresh door with a recorder. The
    // hub's steps read the doors off their modules as they run,
    // so the recorders stand exactly where the real doors stand.
    function stubDoors(behaviour, onFirst) {
      const order = [];
      const saved = [];
      const patch = (mod, fn, name) => {
        saved.push([mod, fn, mod[fn]]);
        mod[fn] = async () => {
          order.push(name);
          if (onFirst && order.length === 1) onFirst();
          const b = behaviour[name];
          if (b === 'throw') throw new Error(`${name} boom`);
          return b !== 'false';
        };
      };
      patch(recruit, 'repostApplicationPanel', 'Applications');
      patch(ccChecklist, 'refreshChecklist', 'CC Rank Checklist');
      patch(reminderPanel, 'sweepReminders', 'Reminders');
      patch(womSync, 'refreshPanel', 'WOM Sync');
      patch(modmail, 'refreshModmailPanel', 'Modmail');
      patch(modnotes, 'refreshDashboard', 'Mod And Notes');
      patch(controls, 'refresh', 'Staff Controls');
      patch(bounty, 'refresh', 'Bounty Controls');
      return { order, restore: () => { for (const [m, f, v] of saved) m[f] = v; } };
    }

    // The steps stand in the settled order, hub first.
    {
      const { client } = fakeHub();
      const guild = client.guilds.cache.get(GUILD);
      assert.deepStrictEqual(hub.refreshAllSteps(client, guild).flatMap((s) => s.names), [
        'Staff Hub', 'Applications', 'CC Rank Checklist', 'Reminders', 'Gone Quiet',
        'WOM Sync', 'Modmail', 'Mod And Notes', 'Staff Controls', 'Bounty Controls',
      ], 'the chain names all ten cards in the settled order');
      assert.deepStrictEqual(hub.refreshAllSteps(client, guild).filter((s) => s.falseMeansCurrent).map((s) => s.key),
        ['wom-sync'], 'the WOM Sync step alone carries the already-current flag: every other door resolves true on no change');
    }

    // Every door answers: the tap refreshes all ten cards.
    {
      const { client, sent } = fakeHub();
      let sentAtFirstDoor = null;
      const { order, restore } = stubDoors({}, () => { sentAtFirstDoor = sent.length; });
      try {
        const staffer = interaction({ staff: true, client });
        await hub.handleStaffHubButton(staffer);
        assert.deepStrictEqual(order, [
          'Applications', 'CC Rank Checklist', 'Reminders', 'WOM Sync',
          'Modmail', 'Mod And Notes', 'Staff Controls', 'Bounty Controls',
        ], 'every panel door ran, in the settled order');
        assert.ok(sentAtFirstDoor >= 1, 'the hub itself refreshed before the first panel door ran');
        assert.deepStrictEqual(staffer.edits, ['Refreshed all 10 staff cards.'],
          'the answer names the whole set when every card refreshed');
      } finally { restore(); }
    }

    // WOM Sync answering its real already-current false (the
    // panel stands word for word as the door would post it):
    // the tap counts all ten cards, the defect the live proof
    // of the first build found.
    {
      const { client } = fakeHub();
      const { order, restore } = stubDoors({ 'WOM Sync': 'false' });
      try {
        const staffer = interaction({ staff: true, client });
        await hub.handleStaffHubButton(staffer);
        assert.ok(order.includes('WOM Sync'), 'the WOM Sync door ran');
        assert.deepStrictEqual(staffer.edits, ['Refreshed all 10 staff cards.'],
          'an already-current WOM Sync panel counts as refreshed, not failed');
      } finally { restore(); }
    }

    // Two failures: the chain carries on and the answer names them.
    {
      const { client } = fakeHub();
      const { order, restore } = stubDoors({ Reminders: 'false', 'WOM Sync': 'throw' });
      try {
        const staffer = interaction({ staff: true, client });
        await hub.handleStaffHubButton(staffer);
        assert.deepStrictEqual(order.slice(-2), ['Staff Controls', 'Bounty Controls'],
          'the doors after the failures still ran');
        assert.deepStrictEqual(staffer.edits, ['Refreshed 7 of 10 staff cards. Reminders, Gone Quiet and WOM Sync failed, they are logged.'],
          'the sweep names both its cards failed; the count is honest');
        const outsider = interaction({ staff: false, client });
        const ranBefore = order.length;
        await hub.handleStaffHubButton(outsider);
        assert.deepStrictEqual(outsider.replies, [{ content: hub.TEXT.staffOnly, ephemeral: true }]);
        assert.strictEqual(order.length, ranBefore, 'a non-staff tap runs no door at all');
      } finally { restore(); }
    }
    ok('refresh button: one tap refreshes all ten staff cards in order; failures are named, counted, and never stop the chain; the staff gate is unchanged');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nhub-refresh-tests: ${passed} groups passed`);
}

runTests().then(() => process.exit(0)).catch((err) => {
  console.error('hub-refresh-tests FAILED:', err);
  process.exit(1);
});
