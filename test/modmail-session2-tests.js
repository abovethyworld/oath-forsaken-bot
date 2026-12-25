// Regression tests for the modmail pass session 2 fixes (Dec 19,
// 2026) - one or more per class in
// ~/workspace/perf-improvement/modmail-reconciled-inventory.md.
// Each test is built from the class's original failure: the exact
// throw / state that used to drop a message in silence must now
// surface. Stubs only; state writes land in the sandbox data/
// under tools/run-suites.sh. Run with:
// node test/modmail-session2-tests.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ChannelType, Collection } = require('discord.js');
process.env.MODMAIL_OWNER_USER_ID = '100000000000000001'; // synthetic fixture owner (real id lives in env, Dec 23, 2026)

const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = { ...realUtils, deleteThreadNotification: async () => {} };

const modmail = require('../src/conversations/modmail');
const config = require('../src/config');
const { TEXT } = modmail;

const DATA = path.join(__dirname, '..', 'data');
const STATE_FILE = path.join(DATA, 'modmail.json');
const LOG_FILE = path.join(DATA, 'modmail-log.json');
const MEMBERSHIP_FILE = path.join(DATA, 'membership.json');
const PARENT_ID = config.modmail.parentChannelId;
const LOG_CHANNEL_ID = config.modmail.logChannelId;
const GUILD_ID = config.guildId;
const STAFF_ROLE = config.roles.staff[0];

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); }
  catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); }
});

// Save/restore a data file around a test.
function withFile(file, content, fn) {
  return async () => {
    const had = fs.existsSync(file);
    const old = had ? fs.readFileSync(file, 'utf8') : null;
    try {
      if (content === null) { if (had) fs.unlinkSync(file); }
      else fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
      await fn();
    } finally {
      if (had) fs.writeFileSync(file, old);
      else if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  };
}

function logLinesFor(userId) {
  if (!fs.existsSync(LOG_FILE)) return [];
  return JSON.parse(fs.readFileSync(LOG_FILE, 'utf8'))[userId] || [];
}

function makeUser(id, username, { dmFails = false } = {}) {
  const u = {
    id, username, bot: false,
    displayAvatarURL: () => null,
    sent: [],
    send: async (p) => { if (dmFails) throw new Error('Cannot send messages to this user'); u.sent.push(p); return { id: 'dm' }; },
  };
  return u;
}

function makeThread(id, knobs = {}) {
  const t = {
    id, archived: !!knobs.archived, sent: [],
    send: async (p) => {
      if (knobs.sendThrows && knobs.sendThrows(p)) throw new Error('send failed (injected)');
      t.sent.push(p); return { id: `tm${t.sent.length}` };
    },
    members: { fetch: async () => new Map(), add: async () => {} },
    setArchived: knobs.setArchived || (async (v) => { t.archived = v; }),
    isThread: () => true,
    parentId: PARENT_ID,
  };
  return t;
}

function makeWorld({ targets = [], threadKnobs = {}, createThrows = false } = {}) {
  const directory = new Map(targets.map((u) => [u.id, u]));
  const thread = makeThread('thread1', threadKnobs);
  const parent = {
    id: PARENT_ID, created: [],
    threads: { create: async (opts) => { parent.created.push(opts); if (createThrows) throw new Error('Missing Permissions'); return thread; } },
  };
  const guild = {
    id: GUILD_ID, name: 'Oath Forsaken', iconURL: () => null,
    roles: { cache: { get: () => ({ members: new Map() }) } },
    members: {
      cache: new Collection(),
      fetch: async (id) => {
        const user = directory.get(String(id));
        if (!user) throw new Error('Unknown Member');
        return { id: user.id, user, joinedTimestamp: 1700000000000, roles: { cache: new Map() } };
      },
    },
  };
  const client = {
    channels: {
      fetch: async (id) => {
        if (id === PARENT_ID) return parent;
        if (id === thread.id) return thread;
        throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
      },
    },
    guilds: { cache: { get: (id) => (id === GUILD_ID ? guild : undefined) } },
    users: { fetch: async (id) => { const u = directory.get(String(id)); if (!u) throw new Error('Unknown User'); return u; } },
  };
  return { client, guild, parent, thread, directory };
}

function dmMessage(user, client, extra = {}) {
  return {
    author: user,
    channel: { type: ChannelType.DM },
    attachments: new Map(),
    content: '',
    client,
    ...extra,
  };
}

function staffMember() {
  return {
    id: '100000000000000001',
    user: { id: '100000000000000001', username: 'staffer' },
    roles: { cache: new Collection([[STAFF_ROLE, { id: STAFF_ROLE }]]) },
    permissions: { has: () => false },
  };
}

function threadMessage(thread, client, guild, extra = {}) {
  return {
    author: { id: '100000000000000001', bot: false, username: 'staffer', displayAvatarURL: () => null },
    channel: thread,
    attachments: new Map(),
    content: '',
    client, guild,
    member: staffMember(),
    delete: async () => {},
    ...extra,
  };
}

const isHeaderPayload = (p) => partsOf(p).includes(`## ${TEXT.headerTitle}`);
const isPingPayload = (p) => typeof p.content === 'string' && p.content.includes('New modmail from');
// Surface 12: payloads are Components V2 containers; partsOf lists
// every text part in order.
function partsOf(p) {
  if (!p || !p.components) return [];
  const out = [];
  const walk = (c) => {
    const j = c && typeof c.toJSON === 'function' ? c.toJSON() : c;
    if (!j) return;
    if (j.type === 10) out.push(j.content);
    for (const k of j.components || []) walk(k);
  };
  p.components.forEach(walk);
  return out;
}

// ─── Class 1: staff -> DM relay failure surfaces in the thread ───
test('class 1: a failed DM relay posts the not-delivered notice in the thread and logs it', async () => {
  const member = makeUser('200000000000000101', 'memberone', { dmFails: true });
  await withFile(STATE_FILE, { panelMessageId: null, conversations: { [member.id]: { threadId: 'thread1', openedAt: Date.now(), openedBy: 'user' } } }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const { client, guild, thread } = makeWorld({ targets: [member] });
      const msg = threadMessage(thread, client, guild, { content: 'hello, are you there' });
      let mirrored = false;
      msg.delete = async () => { mirrored = true; };
      await modmail.handleModmailMessage(msg);
      const notices = thread.sent.filter((p) => p.content === TEXT.dmNotDelivered);
      assert.strictEqual(notices.length, 1, 'the thread got the not-delivered notice');
      assert.strictEqual(mirrored, false, 'an undelivered message is not mirrored');
      assert.ok(logLinesFor(member.id).some((l) => l.from === 'system' && l.text.includes('was not delivered')), 'the transcript notes the failed delivery');
    })();
  })();
});

// ─── Class 2: post-open thread post failure runs the trio ────────
test('class 2: open succeeds but the relay post fails - member gets the failure notice', async () => {
  const member = makeUser('200000000000000102', 'membertwo');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      // Header posts fine; the relay embed post throws.
      const { client } = makeWorld({ targets: [member], threadKnobs: { sendThrows: (p) => !isHeaderPayload(p) && !isPingPayload(p) && !!p.components } });
      await modmail.handleModmailMessage(dmMessage(member, client, { content: 'help me please' }));
      assert.ok(member.sent.some((p) => p.content === TEXT.openFailedDmBody), 'the member got the failure notice');
      assert.ok(logLinesFor(member.id).some((l) => l.from === 'system' && l.text.includes('could not be posted into it')), 'the transcript notes the failed post');
    })();
  })();
});

// ─── Class 3a: unusable kept thread fails the open ───────────────
test('class 3a: an archived thread that cannot unarchive fails the open with notice, record kept', async () => {
  const member = makeUser('200000000000000103', 'memberthree');
  const state = { panelMessageId: null, conversations: { [member.id]: { threadId: 'thread1', openedAt: Date.now(), openedBy: 'user' } } };
  await withFile(STATE_FILE, state, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const { client } = makeWorld({
        targets: [member],
        threadKnobs: { archived: true, setArchived: async () => { throw new Error('Missing Permissions'); } },
      });
      await modmail.handleModmailMessage(dmMessage(member, client, { content: 'anyone there' }));
      assert.ok(member.sent.some((p) => p.content === TEXT.openFailedDmBody), 'the member got the failure notice');
      const after = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      assert.ok(after.conversations[member.id], 'the conversation record is kept');
    })();
  })();
});

// ─── Class 3b: permanent fetch error drops the record, reopens ───
test('class 3b: a 50001 fetch error drops the dead record and opens a fresh thread', async () => {
  const member = makeUser('200000000000000104', 'memberfour');
  const state = { panelMessageId: null, conversations: { [member.id]: { threadId: 'gone-thread', openedAt: 1, openedBy: 'user' } } };
  await withFile(STATE_FILE, state, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const { client, parent, thread } = makeWorld({ targets: [member] });
      const realFetch = client.channels.fetch;
      client.channels.fetch = async (id) => {
        if (id === 'gone-thread') throw Object.assign(new Error('Missing Access'), { code: 50001 });
        return realFetch(id);
      };
      await modmail.handleModmailMessage(dmMessage(member, client, { content: 'hello again' }));
      assert.strictEqual(parent.created.length, 1, 'a fresh thread was created');
      const after = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      assert.strictEqual(after.conversations[member.id].threadId, 'thread1', 'the record points at the fresh thread');
      assert.ok(thread.sent.some((p) => partsOf(p).includes('hello again')), 'the message relayed into the fresh thread');
    })();
  })();
});

// ─── Class 4: header post failure does not kill the open ─────────
test('class 4: a failed header post still opens, pings, and relays', async () => {
  const member = makeUser('200000000000000105', 'memberfive');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const { client, thread } = makeWorld({ targets: [member], threadKnobs: { sendThrows: isHeaderPayload } });
      await modmail.handleModmailMessage(dmMessage(member, client, { content: 'first words' }));
      assert.ok(thread.sent.some(isPingPayload), 'the opening ping still posted');
      assert.ok(member.sent.some((p) => p.components), 'the opening DM still went to the member');
      assert.ok(thread.sent.some((p) => partsOf(p).includes('first words')), 'the member message still relayed');
    })();
  })();
});

// ─── Class 5: non-text DMs relay or notify, never vanish ─────────
test('class 5a: a sticker-only DM relays as a sticker line', async () => {
  const member = makeUser('200000000000000106', 'membersix');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const { client, thread } = makeWorld({ targets: [member] });
      const stickers = new Collection([['s1', { id: 's1', name: 'wave' }]]);
      await modmail.handleModmailMessage(dmMessage(member, client, { stickers }));
      assert.ok(thread.sent.some((p) => partsOf(p).includes('[Sticker: wave]')), 'the sticker reached the thread as a line');
    })();
  })();
});

test('class 5b: a forwarded DM relays the snapshot words', async () => {
  const member = makeUser('200000000000000107', 'memberseven');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const { client, thread } = makeWorld({ targets: [member] });
      const snaps = new Collection([['snap1', { content: 'look at this drop', attachments: [] }]]);
      await modmail.handleModmailMessage(dmMessage(member, client, { messageSnapshots: snaps }));
      assert.ok(thread.sent.some((p) => partsOf(p).includes('look at this drop')), 'the forwarded words reached the thread');
    })();
  })();
});

test('class 5c: a staff sticker in the thread gets the not-relayable notice', async () => {
  const member = makeUser('200000000000000108', 'membereight');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: { [member.id]: { threadId: 'thread1', openedAt: Date.now(), openedBy: 'user' } } }, async () => {
    const { client, guild, thread } = makeWorld({ targets: [member] });
    const stickers = new Collection([['s1', { id: 's1', name: 'wave' }]]);
    await modmail.handleModmailMessage(threadMessage(thread, client, guild, { stickers }));
    assert.ok(thread.sent.some((p) => p.content === TEXT.notRelayable), 'the staffer was told in the thread');
    assert.strictEqual(member.sent.length, 0, 'nothing was sent to the member');
  })();
});

// ─── Class 6: unknown "!" DMs reach modmail via the router ───────
test('class 6: an unknown ! DM handed over by the router opens a conversation; without the hand-over it does not', async () => {
  const member = makeUser('200000000000000109', 'membernine');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const w1 = makeWorld({ targets: [member] });
      await modmail.handleModmailMessage(dmMessage(member, w1.client, { content: '!help i need a staff member' }));
      assert.strictEqual(w1.parent.created.length, 0, 'the bare ! filter still holds without the router hand-over');
      const w2 = makeWorld({ targets: [member] });
      await modmail.handleModmailMessage(dmMessage(member, w2.client, { content: '!help i need a staff member' }), { viaRouter: true });
      assert.strictEqual(w2.parent.created.length, 1, 'the router hand-over opens the conversation');
      const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
      assert.ok(src.includes('viaRouter: true'), 'the index.js router carries the fall-through');
    })();
  })();
});

// ─── Class 7: mirror fallback keeps the words in the thread ──────
test('class 7: when the mirror embed fails after the delete, the words survive as a plain line', async () => {
  const sent = [];
  const message = {
    author: { username: 'staffer', displayAvatarURL: () => null },
    content: 'the words that must survive',
    attachments: new Map(),
    delete: async () => {},
    channel: {
      send: async (p) => {
        if (p.components) throw new Error('embed post failed (injected)');
        sent.push(p); return { id: 'fb1' };
      },
    },
  };
  const result = await modmail.replaceWithStaffEmbed(message);
  assert.strictEqual(result, 'fallback');
  assert.strictEqual(sent.length, 1, 'the fallback line posted');
  assert.ok(sent[0].content.includes('the words that must survive'), 'the words are in the thread');
});

// ─── Class 8: opening ping failure does not break the open ───────
test('class 8: a failed opening ping still opens and relays', async () => {
  const member = makeUser('200000000000000110', 'memberten');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const { client, thread } = makeWorld({ targets: [member], threadKnobs: { sendThrows: isPingPayload } });
      await modmail.handleModmailMessage(dmMessage(member, client, { content: 'ping test' }));
      const after = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      assert.ok(after.conversations[member.id], 'the conversation is recorded');
      assert.ok(thread.sent.some((p) => partsOf(p).includes('ping test')), 'the message relayed');
    })();
  })();
});

// ─── Classes 9+10: staff start - mirror fallback, open-failure card ─
function modalInteraction(world, rec, userId, firstMessage) {
  return {
    customId: `modmail:start:${userId}`,
    user: { id: '100000000000000001', username: 'staffer', displayAvatarURL: () => null },
    member: staffMember(),
    guild: world.guild,
    client: world.client,
    fields: { getTextInputValue: () => firstMessage },
    ...rec,
  };
}
function recorder() {
  const calls = { reply: [], deferReply: [], editReply: [], showModal: [] };
  return {
    calls,
    reply: async (p) => { calls.reply.push(p); },
    deferReply: async (p) => { calls.deferReply.push(p); },
    editReply: async (p) => { calls.editReply.push(p); },
    showModal: async (p) => { calls.showModal.push(p); },
  };
}

test('class 10: staff start with a delivered first message and a failed open - the card says the message was sent', async () => {
  const target = makeUser('200000000000000111', 'member11');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [target], createThrows: true });
      const rec = recorder();
      await modmail.handleModmailModal(modalInteraction(world, rec, target.id, 'first words for you'));
      assert.strictEqual(target.sent.length, 1, 'the first message reached the member');
      const card = partsOf(rec.calls.editReply[0]).join('\n');
      assert.ok(card.includes('Your message was sent'), 'the card says the message was sent');
      assert.ok(card.includes('could not be opened'), 'the card says the thread failed');
    })();
  })();
});

test('class 10b: staff start with no first message and a failed open - the plain failed card', async () => {
  const target = makeUser('200000000000000112', 'member12');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [target], createThrows: true });
      const rec = recorder();
      await modmail.handleModmailModal(modalInteraction(world, rec, target.id, ''));
      const card = partsOf(rec.calls.editReply[0]).join('\n');
      assert.ok(card.includes('Could not open the modmail thread'), 'the plain failed text');
      assert.ok(!card.includes('Your message was sent'), 'nothing claims a send that never happened');
    })();
  })();
});

test('class 9: staff start mirror failure posts the first message as a plain line', async () => {
  const target = makeUser('200000000000000113', 'member13');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      // Embed posts into the thread fail (header included); plain
      // content posts succeed.
      const world = makeWorld({ targets: [target], threadKnobs: { sendThrows: (p) => !!p.components } });
      const rec = recorder();
      await modmail.handleModmailModal(modalInteraction(world, rec, target.id, 'opening words here'));
      assert.ok(world.thread.sent.some((p) => typeof p.content === 'string' && p.content.includes('opening words here')), 'the first message is in the thread as a plain line');
      const card = partsOf(rec.calls.editReply[0]).join('\n');
      assert.ok(card.includes('Modmail started'), 'the card still confirms the start');
    })();
  })();
});

// ─── Classes 11+16: close outcomes are told to the closer ────────
function closeInteraction(world, thread, userId) {
  const rec = recorder();
  return {
    customId: `modmail:close:${userId}`,
    user: { id: '100000000000000001', username: 'staffer' },
    member: staffMember(),
    client: world.client,
    channel: thread,
    ...rec,
    calls: rec.calls,
  };
}

test('class 16: closing with nothing open says so, with the real name, and archives the thread', async () => {
  const member = makeUser('200000000000000114', 'member14');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    const world = makeWorld({ targets: [member] });
    let archived = false;
    world.thread.setArchived = async () => { archived = true; };
    const interaction = closeInteraction(world, world.thread, member.id);
    await modmail.handleModmailButton(interaction);
    assert.strictEqual(interaction.calls.reply.length, 1);
    assert.strictEqual(interaction.calls.reply[0].content, TEXT.closedNone('member14'), 'the reply names the member and says nothing was open');
    assert.strictEqual(interaction.calls.reply[0].ephemeral, true, 'the nothing-open answer is ephemeral');
    assert.ok(archived, 'the still-open thread was archived');
  })();
});

test('class 11a: a failed archive is told to the closer', async () => {
  const member = makeUser('200000000000000115', 'member15');
  const state = { panelMessageId: null, conversations: { [member.id]: { threadId: 'thread1', openedAt: Date.now(), openedBy: 'user' } } };
  await withFile(STATE_FILE, state, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [member] });
      world.thread.setArchived = async () => { throw new Error('Missing Permissions'); };
      // The Mod-Log post works in this world? channels.fetch throws
      // for the log channel, which would ALSO flag the transcript -
      // give the world a log channel so only the archive fails.
      const logChannel = { id: LOG_CHANNEL_ID, send: async () => ({ id: 'logmsg' }) };
      const realFetch = world.client.channels.fetch;
      world.client.channels.fetch = async (id) => (id === LOG_CHANNEL_ID ? logChannel : realFetch(id));
      const interaction = closeInteraction(world, world.thread, member.id);
      await modmail.handleModmailButton(interaction);
      const reply = interaction.calls.reply[0].content;
      assert.ok(reply.includes('Closed the modmail with member15.'), 'the close itself is confirmed');
      assert.ok(reply.includes('could not be archived'), 'the archive failure is in the reply');
      assert.ok(!reply.includes('transcript could not be posted'), 'the transcript posted fine and is not flagged');
    })();
  })();
});

test('class 11b: a failed transcript post is told to the closer', async () => {
  const member = makeUser('200000000000000116', 'member16');
  const state = { panelMessageId: null, conversations: { [member.id]: { threadId: 'thread1', openedAt: Date.now(), openedBy: 'user' } } };
  await withFile(STATE_FILE, state, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [member] }); // channels.fetch throws for the log channel
      const interaction = closeInteraction(world, world.thread, member.id);
      await modmail.handleModmailButton(interaction);
      const reply = interaction.calls.reply[0].content;
      assert.ok(reply.includes('Closed the modmail with member16.'), 'the close itself is confirmed');
      assert.ok(reply.includes('The transcript could not be posted to Mod-Log.'), 'the transcript failure is in the reply');
    })();
  })();
});

// ─── Class 12: no "(no text)" when an image carries the message ──
test('class 12: image-only relays carry no placeholder description', () => {
  const img = [{ url: 'https://cdn.example/pic.png', contentType: 'image/png' }];
  const userEmbed = modmail.buildUserRelayEmbed({ user: { id: '1', username: 'm', avatarUrl: undefined }, text: '', attachments: img });
  assert.strictEqual(userEmbed.data.description, undefined, 'user relay: no placeholder');
  assert.ok(userEmbed.data.image, 'user relay: the image is on the embed');
  const dmEmbed = modmail.buildStaffDmEmbed({ guildName: 'Oath Forsaken', text: '', attachments: img });
  assert.strictEqual(dmEmbed.data.description, undefined, 'staff DM: no placeholder');
  const withWords = modmail.buildUserRelayEmbed({ user: { id: '1', username: 'm' }, text: 'words', attachments: img });
  assert.strictEqual(withWords.data.description, 'words', 'words still show with an image');
});

// ─── Class 13: standing lookup failure is marked, not "No record" ─
test('class 13a: the header marks a failed standing lookup', () => {
  const failed = modmail.buildHeaderEmbed({ user: { id: '1', username: 'm' }, standing: null, standingFailed: true, history: { count: 0, lastClosedAt: null } });
  assert.strictEqual(failed.data.fields.find((f) => f.name === 'Standing').value, 'Lookup failed');
  const none = modmail.buildHeaderEmbed({ user: { id: '1', username: 'm' }, standing: null, history: { count: 0, lastClosedAt: null } });
  assert.strictEqual(none.data.fields.find((f) => f.name === 'Standing').value, 'No record');
  const real = modmail.buildHeaderEmbed({ user: { id: '1', username: 'm' }, standing: { standing: 'member', at: 1700000000000 }, history: { count: 0, lastClosedAt: null } });
  assert.ok(real.data.fields.find((f) => f.name === 'Standing').value.startsWith('member'), 'a real standing still shows');
});

test('class 13b: a corrupt membership file produces the Lookup failed header on a live open', async () => {
  const member = makeUser('200000000000000117', 'member17');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      await withFile(MEMBERSHIP_FILE, '{corrupt json', async () => {
        const { client, thread } = makeWorld({ targets: [member] });
        await modmail.handleModmailMessage(dmMessage(member, client, { content: 'standing check' }));
        const header = thread.sent.find(isHeaderPayload);
        assert.ok(header, 'the header posted');
        assert.strictEqual(partsOf(header).find((x) => x.startsWith('**Standing**')).split('\n')[1], 'Lookup failed');
      })();
    })();
  })();
});

// ─── Class 14: quarantined log reads as unavailable ──────────────
test('class 14: the header says Log unavailable when the transcript log is corrupt', async () => {
  const member = makeUser('200000000000000118', 'member18');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, '{corrupt json', async () => {
      assert.strictEqual(modmail.logAvailable(), false, 'logAvailable reports the corrupt log');
      const { client, thread } = makeWorld({ targets: [member] });
      await modmail.handleModmailMessage(dmMessage(member, client, { content: 'history check' }));
      const header = thread.sent.find(isHeaderPayload);
      assert.ok(header, 'the header posted');
      assert.strictEqual(partsOf(header).find((x) => x.startsWith('**Past modmails**')).split('\n')[1], 'Log unavailable');
    })();
    assert.strictEqual(modmail.logAvailable(), true, 'a healthy log reads as available');
  })();
});

// ─── Class 15: missing openedAt falls back to the log ────────────
test('class 15: a close with no openedAt derives it from the log and scopes the transcript', async () => {
  const member = makeUser('200000000000000119', 'member19');
  const T_OLD = 1700000000000;
  const T_NEW = 1750000000000;
  const log = {
    [member.id]: [
      { at: T_OLD, from: 'system', text: 'Conversation opened (by user).' },
      { at: T_OLD + 1000, from: 'user', text: 'OLD conversation words' },
      { at: T_OLD + 2000, from: 'system', text: 'Conversation closed by staff.' },
      { at: T_NEW, from: 'system', text: 'Conversation opened (by user).' },
      { at: T_NEW + 1000, from: 'user', text: 'NEW conversation words' },
    ],
  };
  const state = { panelMessageId: null, conversations: { [member.id]: { threadId: 'thread1', openedBy: 'user' } } };
  await withFile(STATE_FILE, state, async () => {
    await withFile(LOG_FILE, log, async () => {
      const world = makeWorld({ targets: [member] });
      const logSends = [];
      const logChannel = { id: LOG_CHANNEL_ID, send: async (p) => { logSends.push(p); return { id: 'logmsg' }; } };
      const realFetch = world.client.channels.fetch;
      world.client.channels.fetch = async (id) => (id === LOG_CHANNEL_ID ? logChannel : realFetch(id));
      const closed = await modmail.closeConversation(world.client, member.id, 'staffer');
      assert.ok(closed, 'the close ran');
      assert.strictEqual(closed.openedAt, T_NEW, 'openedAt came from the log open line');
      assert.strictEqual(logSends.length, 1, 'the transcript posted');
      const fileText = logSends[0].files[0].attachment.toString('utf8');
      assert.ok(fileText.includes('NEW conversation words'), 'the transcript holds the current conversation');
      assert.ok(!fileText.includes('OLD conversation words'), 'the transcript does NOT sweep in the older conversation');
      const openedValue = partsOf(logSends[0]).find((x) => x.startsWith('**Opened**')).split('\n')[1];
      assert.notStrictEqual(openedValue, 'Unknown', 'the close record names the open time');
    })();
  })();
});

// ─── Classes 17-19: archive, fail-closed parent, badUser ─────────
test('class 17: the dead slash handler and resolver are out of the live module and boxed off main', () => {
  assert.strictEqual(modmail.modmailCommand, undefined, 'modmailCommand is not exported by the live module');
  assert.strictEqual(modmail.resolveStartTarget, undefined, 'resolveStartTarget is not exported by the live module');
  assert.deepStrictEqual(modmail.commands, [], 'the command list is still empty');
  // Dec 22, 2026 cleanup: the archive file moved to the box (the
  // archive/scrapped-2026-12 branch); main keeps only live code.
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'src', 'modmail-archive.js')), 'the archive handler is not in src/');
});

test('class 18: the parent lookup has no Mod-And-Notes fallback left in code', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'conversations', 'modmail.js'), 'utf8');
  assert.ok(!src.includes('|| (config.channels && config.channels.modLog)'), 'the fallback expression is gone');
});

test('class 19: the bad-user wording matches the picker door', () => {
  assert.strictEqual(TEXT.badUser, 'That member could not be found. They may have just left the server.');
});

(async () => { for (const t of queue) await t(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); })();
