// Tests for the shared panel header door (src/staff/
// panel-header.js, Dec 26, 2026, the header set): the door the
// CC Rank Checklist, Reminders, Gone Quiet and WOM Sync panels
// keep their header posts through, in the shape the Modmail
// panel and the Mod-And-Notes dashboard settled:
//  - a standing header is adopted untouched (re-pinned if its
//    pin came off), a missing one is posted from the shipped art
//    and pinned, and its id is handed back the moment it lands;
//  - only a 10008 proves a tracked header gone: a transient
//    fetch error, or a failed post, reads as unknown and the
//    caller posts nothing that pass;
//  - a tracked id equal to the panel's own post is no header at
//    all (the settled panels' seed-collision guard);
//  - every pin deletes the pin notice it caused in the same
//    pass, so no "pinned a message" system post stands;
//  - the order check reads timestamps only and never forces a
//    re-post on a guess.
// Run with: node test/panel-header-tests.js
// Stubs only: a fake channel. No Discord, no store, no writes.
const assert = require('node:assert');

const panelHeader = require('../src/staff/panel-header');

const BOT_ID = 'bot-1';
const ART_FILE = '/tmp/no-such-art.png'; // the payload carries the path; nothing reads it here
const ART_NAME = 'Some-Header-v1.png';

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

// A fake channel whose pin() answers the way Discord does: the
// pin lands and a type-6 system post appears in the channel.
function makeChannel() {
  const msgs = new Map();
  const log = { sent: [], deleted: [] };
  let seq = 0;
  let clock = 1000;
  const channel = {
    _msgs: msgs,
    _log: log,
    send: async (payload) => {
      const msg = {
        id: `m${++seq}`,
        type: 0,
        author: { id: BOT_ID },
        payload,
        pinned: false,
        createdTimestamp: clock++,
        pin: async () => {
          msg.pinned = true;
          const notice = {
            id: `m${++seq}`,
            type: 6,
            author: { id: BOT_ID },
            createdTimestamp: clock++,
            delete: async () => { log.deleted.push(notice.id); msgs.delete(notice.id); },
          };
          msgs.set(notice.id, notice);
        },
        delete: async () => { log.deleted.push(msg.id); msgs.delete(msg.id); },
      };
      msgs.set(msg.id, msg);
      log.sent.push(msg);
      return msg;
    },
    messages: {
      fetch: async (arg) => {
        if (arg && typeof arg === 'object') {
          const all = [...msgs.values()];
          const recent = all.slice(-(arg.limit || 50));
          return new Map(recent.map((m) => [m.id, m]));
        }
        if (msgs.has(arg)) return msgs.get(arg);
        throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      },
    },
  };
  return channel;
}

function ensure(channel, over = {}) {
  const recorded = [];
  return {
    recorded,
    run: () => panelHeader.ensurePanelHeader({
      channel,
      botId: BOT_ID,
      tag: 'panel-header-tests',
      artFile: ART_FILE,
      artName: ART_NAME,
      headerPostId: null,
      panelPostId: 'panel-1',
      recordHeaderPostId: (id) => { recorded.push(id); },
      ...over,
    }),
  };
}

test('no tracked id: the header posts from the art, is recorded, pinned, and its pin notice is deleted in the pass', async () => {
  const channel = makeChannel();
  const { recorded, run } = ensure(channel);
  const res = await run();
  assert.strictEqual(res.posted, true, 'the pass posted the header');
  assert.strictEqual(channel._log.sent.length, 1, 'one post lands');
  const msg = channel._log.sent[0];
  assert.strictEqual(msg.payload.files.length, 1, 'the payload is the art alone');
  assert.strictEqual(msg.payload.files[0].name, ART_NAME, 'the art rides under its shipped name');
  assert.deepStrictEqual(msg.payload.allowedMentions, { parse: [] }, 'the header pings nobody');
  assert.deepStrictEqual(recorded, [msg.id], 'the id is recorded the moment it lands');
  assert.strictEqual(msg.pinned, true, 'the header is pinned');
  const standing = [...channel._msgs.values()];
  assert.strictEqual(standing.filter((m) => m.type === 6).length, 0, 'no pin notice stands');
  assert.strictEqual(channel._log.deleted.length, 1, 'the notice was deleted in the same pass');
});

test('a standing pinned header is adopted untouched: nothing posts, nothing deletes', async () => {
  const channel = makeChannel();
  const { run } = ensure(channel);
  const first = await run();
  const sendsBefore = channel._log.sent.length;
  const deletesBefore = channel._log.deleted.length;
  const second = await panelHeader.ensurePanelHeader({
    channel, botId: BOT_ID, tag: 'panel-header-tests',
    artFile: ART_FILE, artName: ART_NAME,
    headerPostId: first.msg.id, panelPostId: 'panel-1',
    recordHeaderPostId: () => { throw new Error('an adopted header is never re-recorded'); },
  });
  assert.strictEqual(second.standing, true, 'the standing header is adopted');
  assert.strictEqual(second.msg, first.msg, 'the same post stands');
  assert.strictEqual(channel._log.sent.length, sendsBefore, 'nothing new posts');
  assert.strictEqual(channel._log.deleted.length, deletesBefore, 'nothing is deleted');
});

test('a standing header whose pin came off is re-pinned, notice cleaned', async () => {
  const channel = makeChannel();
  const { run } = ensure(channel);
  const first = await run();
  first.msg.pinned = false; // the pin came off by hand
  const second = await panelHeader.ensurePanelHeader({
    channel, botId: BOT_ID, tag: 'panel-header-tests',
    artFile: ART_FILE, artName: ART_NAME,
    headerPostId: first.msg.id, panelPostId: 'panel-1',
    recordHeaderPostId: () => {},
  });
  assert.strictEqual(second.standing, true);
  assert.strictEqual(first.msg.pinned, true, 'the pin is restored');
  assert.strictEqual(channel._log.sent.length, 1, 'no new header posts');
  assert.strictEqual([...channel._msgs.values()].filter((m) => m.type === 6).length, 0, 'no pin notice stands');
});

test('a tracked id that 10008s is proven gone: a fresh header posts and is recorded', async () => {
  const channel = makeChannel();
  const { recorded, run } = ensure(channel, { headerPostId: 'gone-1' });
  const res = await run();
  assert.strictEqual(res.posted, true);
  assert.deepStrictEqual(recorded, [res.msg.id], 'the fresh id replaces the dead one');
});

test('a transient fetch error reads as unknown: nothing posts, nothing is recorded', async () => {
  const channel = makeChannel();
  channel.messages.fetch = async () => { throw Object.assign(new Error('Service Unavailable'), { code: 0 }); };
  const { recorded, run } = ensure(channel, { headerPostId: 'h-1' });
  const res = await run();
  assert.strictEqual(res.unknown, true, 'the pass learns nothing and posts nothing');
  assert.strictEqual(channel._log.sent.length, 0, 'no duplicate header is risked');
  assert.deepStrictEqual(recorded, [], 'the stored id is kept');
});

test('a tracked id equal to the panel post is no header: a real one posts', async () => {
  const channel = makeChannel();
  const { recorded, run } = ensure(channel, { headerPostId: 'panel-1', panelPostId: 'panel-1' });
  const res = await run();
  assert.strictEqual(res.posted, true, 'the collision is treated as missing, never adopted');
  assert.deepStrictEqual(recorded, [res.msg.id]);
});

test('a failed post reads as unknown: nothing is recorded, the next pass retries', async () => {
  const channel = makeChannel();
  channel.send = async () => { throw new Error('Missing Permissions'); };
  const { recorded, run } = ensure(channel);
  const res = await run();
  assert.strictEqual(res.unknown, true);
  assert.deepStrictEqual(recorded, [], 'no id is recorded for a post that never landed');
});

test('headerBelowPanel reads timestamps only', async () => {
  const older = { createdTimestamp: 100 };
  const newer = { createdTimestamp: 200 };
  assert.strictEqual(panelHeader.headerBelowPanel(newer, older), true, 'a header newer than the panel means the panel is owed a re-post');
  assert.strictEqual(panelHeader.headerBelowPanel(older, newer), false, 'a header older than the panel stands in order');
  assert.strictEqual(panelHeader.headerBelowPanel({}, newer), false, 'an unreadable time never forces a re-post');
  assert.strictEqual(panelHeader.headerBelowPanel(newer, null), false, 'no panel, no re-post owed');
  assert.strictEqual(panelHeader.headerBelowPanel(null, older), false, 'no header, no re-post owed');
});

(async () => {
  for (const fn of queue) await fn();
  console.log(`\npanel-header: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
