// Front room sync (Dec 25, 2026): the new-member copies of the
// standing Rules and Clan-Ranks stay one for one with the standing
// channels. These tests run the module against fake channels: a
// reconcile that seeds and agrees, drift repaired by edit, by
// post, by delete, and by tail rebuild; the event legs; and the
// one-alert-per-spell rule for a repair that cannot complete.
const assert = require('node:assert');

const sync = require('../src/applications/front-room-sync');

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log(`ok - ${name}`); })
    .catch((e) => { console.error(`FAIL - ${name}: ${e.message}`); process.exitCode = 1; });
}

// ─── Fakes ────────────────────────────────────────────────────────

let nextId = 1000;
const nid = () => String(nextId++);

function fakeMessage(channel, { content = '', embeds = [], attachments = [], components = [] } = {}) {
  const msg = {
    id: nid(),
    channelId: channel.id,
    content,
    embeds: embeds.map((e) => ({ toJSON: () => e, ...e })),
    attachments: new Map(attachments.map((a) => [nid(), a])),
    components,
    async edit(payload) {
      msg.content = payload.content || '';
      msg.embeds = (payload.embeds || []).map((e) => ({ toJSON: () => e, ...e }));
      msg.attachments = new Map((payload.files || []).map((f) => [nid(), {
        name: f.name,
        size: Buffer.isBuffer(f.attachment) ? f.attachment.length : 0,
        url: `fake://${f.name}`,
      }]));
      msg.components = payload.components || [];
      return msg;
    },
    async delete() { channel._remove(msg.id); },
  };
  return msg;
}

function fakeChannel(id) {
  const list = []; // oldest first
  const channel = {
    id,
    _list: list,
    _remove(mid) {
      const i = list.findIndex((m) => m.id === mid);
      if (i >= 0) list.splice(i, 1);
    },
    messages: {
      async fetch(arg) {
        if (typeof arg === 'string') {
          const m = list.find((x) => x.id === arg);
          if (!m) throw new Error('Unknown Message');
          return m;
        }
        const { limit = 50, before } = arg || {};
        let pool = [...list].reverse(); // newest first, like Discord
        if (before) {
          const idx = pool.findIndex((m) => m.id === before);
          pool = idx >= 0 ? pool.slice(idx + 1) : [];
        }
        return new Map(pool.slice(0, limit).map((m) => [m.id, m]));
      },
    },
    async send(payload) {
      const msg = fakeMessage(channel, {});
      await msg.edit(payload);
      list.push(msg);
      return msg;
    },
    post(spec) { // a hand-kept standing post, or a pre-built copy post
      const msg = fakeMessage(channel, spec);
      list.push(msg);
      return msg;
    },
    texts() { return list.map((m) => m.content); },
  };
  return channel;
}

const CFG = { channels: { rules: 'S1', rulesCopy: 'C1', clanRanks: 'S2', clanRanksCopy: 'C2' } };

function makeDeps(channels, state = { pairs: {}, alertSig: null }) {
  const alerts = [];
  return {
    alerts,
    state,
    deps: {
      config: CFG,
      resolveChannel: async (id) => channels[id] || null,
      loadState: () => state,
      saveState: (s) => { Object.assign(state, s); },
      fetchBuffer: async () => Buffer.from('img'),
      alert: async (text) => { alerts.push(text); return true; },
    },
  };
}

// ─── Tests ────────────────────────────────────────────────────────

(async () => {
  await test('pairs come from config, standing and copy together', () => {
    assert.deepStrictEqual(sync.pairs(CFG), [
      { name: 'rules', standingId: 'S1', copyId: 'C1' },
      { name: 'clan-ranks', standingId: 'S2', copyId: 'C2' },
    ]);
    assert.strictEqual(sync.pairForChannel('S2', CFG).copyId, 'C2');
    assert.strictEqual(sync.pairForChannel('elsewhere', CFG), null);
  });

  await test('signature: same words match, an edit breaks the match', () => {
    const ch = fakeChannel('X');
    const a = fakeMessage(ch, { content: 'hello', embeds: [{ title: 'Rules' }] });
    const b = fakeMessage(ch, { content: 'hello', embeds: [{ title: 'Rules' }] });
    assert.strictEqual(sync.signatureOf(a), sync.signatureOf(b));
    b.content = 'hello again';
    assert.notStrictEqual(sync.signatureOf(a), sync.signatureOf(b));
  });

  await test('reconcile seeds an untouched pair by order and reports no drift', async () => {
    const s = fakeChannel('S1'); const c = fakeChannel('C1');
    s.post({ content: 'one' }); s.post({ content: 'two' });
    c.post({ content: 'one' }); c.post({ content: 'two' });
    const { deps, state } = makeDeps({ S1: s, C1: c });
    const r = await sync.reconcileFrontRoom({}, { ...deps, config: { channels: { rules: 'S1', rulesCopy: 'C1' } } });
    assert.strictEqual(r.failure, null);
    assert.deepStrictEqual(r.pairs[0].actions, []);
    const map = state.pairs.S1.map;
    assert.strictEqual(Object.keys(map).length, 2);
    assert.strictEqual(map[s._list[0].id], c._list[0].id);
    assert.strictEqual(map[s._list[1].id], c._list[1].id);
  });

  await test('reconcile edits a drifted copy post in place', async () => {
    const s = fakeChannel('S1'); const c = fakeChannel('C1');
    s.post({ content: 'the rule, edited' });
    c.post({ content: 'the rule, old words' });
    const { deps } = makeDeps({ S1: s, C1: c });
    const r = await sync.reconcileFrontRoom({}, { ...deps, config: { channels: { rules: 'S1', rulesCopy: 'C1' } } });
    assert.strictEqual(r.failure, null);
    assert.deepStrictEqual(c.texts(), ['the rule, edited']);
    assert.ok(r.pairs[0].actions.some((a) => a.startsWith('edited copy of')));
  });

  await test('reconcile posts a missing end post and removes an extra copy post', async () => {
    const s = fakeChannel('S1'); const c = fakeChannel('C1');
    s.post({ content: 'one' }); s.post({ content: 'two' }); s.post({ content: 'three' });
    c.post({ content: 'one' }); c.post({ content: 'two' }); c.post({ content: 'stray' });
    const { deps, state } = makeDeps({ S1: s, C1: c });
    state.pairs.S1 = { copyId: 'C1', map: { [s._list[0].id]: c._list[0].id, [s._list[1].id]: c._list[1].id } };
    const r = await sync.reconcileFrontRoom({}, { ...deps, config: { channels: { rules: 'S1', rulesCopy: 'C1' } } });
    assert.strictEqual(r.failure, null);
    assert.deepStrictEqual(c.texts(), ['one', 'two', 'three']);
  });

  await test('reconcile rebuilds the tail when a post lands mid-list', async () => {
    const s = fakeChannel('S1'); const c = fakeChannel('C1');
    const a = s.post({ content: 'A' }); const b = s.post({ content: 'B' });
    const aC = c.post({ content: 'A' }); const bC = c.post({ content: 'B' });
    // a new standing post appears between A and B (order as fetched)
    const x = fakeMessage(s, { content: 'X' });
    s._list.splice(1, 0, x);
    const { deps, state } = makeDeps({ S1: s, C1: c });
    state.pairs.S1 = { copyId: 'C1', map: { [a.id]: aC.id, [b.id]: bC.id } };
    const r = await sync.reconcileFrontRoom({}, { ...deps, config: { channels: { rules: 'S1', rulesCopy: 'C1' } } });
    assert.strictEqual(r.failure, null);
    assert.deepStrictEqual(c.texts(), ['A', 'X', 'B']);
    assert.strictEqual(state.pairs.S1.map[x.id], c._list[1].id);
  });

  await test('event legs: create appends, update edits, delete removes', async () => {
    const s = fakeChannel('S1'); const c = fakeChannel('C1');
    const { deps, state } = makeDeps({ S1: s, C1: c });
    const msg = s.post({ content: 'fresh post' });
    await sync.onMessageCreate({}, msg, deps);
    assert.deepStrictEqual(c.texts(), ['fresh post']);
    assert.strictEqual(state.pairs.S1.map[msg.id], c._list[0].id);

    msg.content = 'fresh post, edited';
    await sync.onMessageUpdate({}, null, msg, deps);
    assert.deepStrictEqual(c.texts(), ['fresh post, edited']);

    await sync.onMessageDelete({}, msg, deps);
    assert.deepStrictEqual(c.texts(), []);
    assert.strictEqual(state.pairs.S1.map[msg.id], undefined);
  });

  await test('event legs ignore other channels', async () => {
    const s = fakeChannel('S9'); const c = fakeChannel('C1');
    const { deps } = makeDeps({ S9: s, C1: c });
    const msg = s.post({ content: 'not a standing channel' });
    await sync.onMessageCreate({}, msg, deps);
    assert.deepStrictEqual(c.texts(), []);
  });

  await test('a repair that cannot complete alerts once per spell', async () => {
    const s = fakeChannel('S1');
    s.post({ content: 'one' });
    const { deps, alerts, state } = makeDeps({ S1: s, C1: null });
    const cfg = { channels: { rules: 'S1', rulesCopy: 'C1' } };
    const r1 = await sync.reconcileFrontRoom({}, { ...deps, config: cfg });
    assert.ok(r1.failure && r1.failure.includes('rules'));
    assert.strictEqual(alerts.length, 1);
    const r2 = await sync.reconcileFrontRoom({}, { ...deps, config: cfg });
    assert.ok(r2.failure);
    assert.strictEqual(alerts.length, 1, 'the same spell does not re-alert');
    // the copy channel appears; the next walk repairs and re-arms
    const c = fakeChannel('C1');
    deps.resolveChannel = async (id) => ({ S1: s, C1: c })[id] || null;
    const r3 = await sync.reconcileFrontRoom({}, { ...deps, config: cfg });
    assert.strictEqual(r3.failure, null);
    assert.deepStrictEqual(c.texts(), ['one']);
    assert.strictEqual(state.alertSig, null);
  });

  console.log(`front-room-sync: ${passed} passed`);
})();
