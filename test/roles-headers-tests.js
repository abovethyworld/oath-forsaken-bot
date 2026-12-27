// Tests for the Roles panel pictures keeper (src/staff/
// roles-headers.js, Dec 26, 2026, the header set's ship): the two
// picture posts above the Roles panels are pinned and kept, with
// no shipped asset behind them:
//  - a standing picture is adopted untouched; an unpinned one is
//    re-pinned and its pin notice deleted in the same pass;
//  - a picture proven gone (10008) fires the Bot Health alert and
//    is never re-posted (the bot holds no copy);
//  - a transient fetch error proves nothing: no pin, no alert;
//  - a tracked id equal to the panel's own post reads as gone
//    (the settled seed-collision guard), never as the picture.
// Run with: node test/roles-headers-tests.js
// Stubs only: a fake channel and a fake alert. No Discord.
const assert = require('node:assert');

const { keepRolesHeader, rolesHeaderPairs } = require('../src/staff/roles-headers');
const config = require('../src/config');

const BOT_ID = 'bot-1';

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

function makeChannel(seed = []) {
  const msgs = new Map();
  const log = { deleted: [] };
  let seq = 100;
  for (const m of seed) msgs.set(m.id, m);
  const channel = {
    _msgs: msgs,
    _log: log,
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') {
          const all = [...msgs.values()];
          return new Map(all.slice(-(arg.limit || 50)).map((m) => [m.id, m]));
        }
        if (msgs.has(arg)) return msgs.get(arg);
        throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      },
    },
    _addPin: (msg) => {
      const notice = {
        id: `n${++seq}`,
        type: 6,
        author: { id: BOT_ID },
        delete: async () => { log.deleted.push(notice.id); msgs.delete(notice.id); },
      };
      msgs.set(notice.id, notice);
    },
  };
  return channel;
}

function makePicture(channel, id, pinned) {
  const msg = {
    id,
    type: 0,
    author: { id: 'someone-1' },
    pinned,
    createdTimestamp: 500,
    pin: async () => { msg.pinned = true; channel._addPin(msg); },
  };
  channel._msgs.set(id, msg);
  return msg;
}

test('config carries both standing picture and panel ids', async () => {
  const pairs = rolesHeaderPairs();
  assert.strictEqual(pairs.length, 2);
  assert.strictEqual(pairs[0].pictureId, config.rolesHeaders.pvmPictureMessageId);
  assert.strictEqual(pairs[1].pictureId, config.rolesHeaders.skillingPictureMessageId);
});

test('a standing pinned picture is adopted untouched', async () => {
  const channel = makeChannel();
  makePicture(channel, 'pic-1', true);
  let alerts = 0;
  const res = await keepRolesHeader({
    channel, botId: BOT_ID, pictureId: 'pic-1', panelId: 'panel-1', name: 'PvM',
    alert: async () => { alerts++; },
  });
  assert.strictEqual(res.standing, true);
  assert.strictEqual(alerts, 0);
});

test('an unpinned picture is re-pinned and the pin notice deleted in the same pass', async () => {
  const channel = makeChannel();
  const pic = makePicture(channel, 'pic-1', false);
  const res = await keepRolesHeader({
    channel, botId: BOT_ID, pictureId: 'pic-1', panelId: 'panel-1', name: 'PvM',
    alert: async () => { throw new Error('must not alert'); },
  });
  assert.strictEqual(res.standing, true);
  assert.strictEqual(pic.pinned, true);
  assert.strictEqual(channel._log.deleted.length, 1, 'the pin notice was deleted');
  const standing = [...channel._msgs.values()].filter((m) => m.type === 6);
  assert.strictEqual(standing.length, 0, 'no pin notice stands');
});

test('a picture proven gone fires the alert and posts nothing', async () => {
  const channel = makeChannel();
  const seen = [];
  const res = await keepRolesHeader({
    channel, botId: BOT_ID, pictureId: 'pic-gone', panelId: 'panel-1', name: 'Skilling',
    alert: async (key, text) => { seen.push([key, text]); },
  });
  assert.strictEqual(res.missing, true);
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0][0], 'roles-header-gone');
  assert.ok(seen[0][1].includes('Skilling'));
});

test('a transient fetch error proves nothing: no alert, no standing claim', async () => {
  const channel = makeChannel();
  channel.messages.fetch = async () => { throw new Error('socket hang up'); };
  let alerts = 0;
  const res = await keepRolesHeader({
    channel, botId: BOT_ID, pictureId: 'pic-1', panelId: 'panel-1', name: 'PvM',
    alert: async () => { alerts++; },
  });
  assert.strictEqual(res.unknown, true);
  assert.strictEqual(alerts, 0);
});

test('a tracked id equal to the panel post reads as gone, never adopted', async () => {
  const channel = makeChannel();
  makePicture(channel, 'panel-1', true);
  const seen = [];
  const res = await keepRolesHeader({
    channel, botId: BOT_ID, pictureId: 'panel-1', panelId: 'panel-1', name: 'PvM',
    alert: async (key) => { seen.push(key); },
  });
  assert.strictEqual(res.missing, true);
  assert.deepStrictEqual(seen, ['roles-header-gone']);
});

(async () => {
  for (const f of queue) await f();
  console.log(`\nroles-headers: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
