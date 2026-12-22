// Regression test for the Dec 15, 2026 deep-review bug B11:
// modmail opens were serialized through mutateModmail but closes
// were not. An open loads the whole state, awaits thread creation,
// then saves the whole state - a close landing inside that window
// was overwritten by the open's stale save, resurrecting the closed
// conversation. Closes (and panel-id writes) now ride the same
// queue, so the close runs after the open lands and re-reads state.
// Stubs only; state writes land in the sandbox data/ under
// tools/run-suites.sh. Run with: node test/modmail-close-race-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// deleteThreadNotification would fetch real channel messages; stub
// it out (same pattern as modmail-thread-add-tests).
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, deleteThreadNotification: async () => {} };

const modmail = require('../src/conversations/modmail');
const config = require('../src/config');
const PARENT_ID = config.modmail.parentChannelId;
const GUILD_ID = config.guildId;
const STATE_FILE = path.join(__dirname, '..', 'data', 'modmail.json');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

function makeUser(id, username) {
  return { id, username, globalName: username, createdTimestamp: 1700000000000, displayAvatarURL: () => null };
}

test('a close landing during an in-flight open is not overwritten by the open save', async () => {
  const hadState = fs.existsSync(STATE_FILE);
  const oldState = hadState ? fs.readFileSync(STATE_FILE, 'utf8') : null;
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({
      panelMessageId: null,
      conversations: { userB: { threadId: 'threadB', openedAt: 1, openedBy: 'dm' } },
    }));

    let releaseCreate;
    let createEntered = false;
    const gate = new Promise((res) => { releaseCreate = res; });
    const thread = {
      id: 'threadA',
      archived: false,
      send: async () => ({ id: 'm1' }),
      members: { fetch: async () => new Map(), add: async () => {} },
      setArchived: async () => {},
    };
    const parent = {
      id: PARENT_ID,
      threads: {
        create: async () => { createEntered = true; await gate; return thread; },
      },
    };
    const guild = {
      id: GUILD_ID,
      name: 'Oath Forsaken',
      iconURL: () => null,
      roles: { cache: { get: () => undefined } },
      members: { fetch: async (id) => ({ id, joinedTimestamp: 1700000000000, roles: { cache: new Map() } }) },
    };
    const client = {
      channels: { fetch: async (id) => (id === PARENT_ID ? parent : null) },
      guilds: { cache: { get: (id) => (id === GUILD_ID ? guild : undefined) } },
      users: { fetch: async (id) => makeUser(id, 'someone') },
    };

    const openPromise = modmail.openConversation(client, makeUser('userA', 'alice'), 'dm');
    // Wait until the open is parked inside thread creation, holding
    // its stale copy of the state (which still contains userB).
    for (let i = 0; i < 100 && !createEntered; i++) await new Promise((r) => setImmediate(r));
    assert.ok(createEntered, 'the open reached thread creation');

    const closePromise = modmail.closeConversation(client, 'userB', 'Staff');
    releaseCreate();
    const [, closed] = await Promise.all([openPromise, closePromise]);
    assert.ok(closed, 'the close found and closed userB');

    const final = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    assert.ok(final.conversations.userA, 'the opened conversation is recorded');
    assert.ok(!final.conversations.userB, 'the closed conversation stays closed (not resurrected)');
  } finally {
    if (hadState) fs.writeFileSync(STATE_FILE, oldState);
    else if (fs.existsSync(STATE_FILE)) fs.unlinkSync(STATE_FILE);
  }
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
