// Tests for the modmail start-flow rework (src/modmail.js, Dec 11,
// 2026): staff never type a name or an ID. The panel Start button
// answers with an ephemeral CARD (house-style embed) carrying
// Discord's user select menu (modmail:pick); the pick opens a modal
// holding only the optional first message (modmail:start:<userId>);
// the /modmail command keeps Discord's user option. Confirmations
// answer as cards, errors as ephemeral pop-ups, and the flow posts
// nothing publicly. The name/RSN resolver survives only as the
// internal fallback (resolveStartTarget over the notes matcher).
// Run with: node test/modmail-picker-tests.js
// Stubs only: fake client/guild/thread/users. State writes land in
// the sandbox data/ when run under tools/run-suites.sh. No Discord.
const assert = require('node:assert');
const { Collection } = require('discord.js');

// deleteThreadNotification would fetch real channel messages; stub
// it to a no-op. Everything else in utils stays real (isStaff gates
// every handler below).
const utilsPath = require.resolve('../src/utils');
const realUtils = require('../src/utils');
require.cache[utilsPath].exports = {
  ...realUtils,
  deleteThreadNotification: async () => {},
};

const modmail = require('../src/modmail');
const config = require('../src/config');
const {
  TEXT,
  pickerPayload,
  buildStartedCard,
  resolveStartTarget,
  candidateLines,
  handleModmailButton,
  handleModmailSelect,
  handleModmailModal,
  commands,
} = modmail;

const STAFF_ROLE = config.roles.staff[0];
const PARENT_ID = config.modmail.parentChannelId;
const GUILD_ID = config.guildId;

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ─── Fakes ──────────────────────────────────────────────────────────
const STAFF_USER = { id: '100000000000000001', username: 'staffer', displayAvatarURL: () => null };

function staffMember(staff = true) {
  return {
    id: STAFF_USER.id,
    user: STAFF_USER,
    roles: { cache: new Collection(staff ? [[STAFF_ROLE, { id: STAFF_ROLE }]] : []) },
    permissions: { has: () => false },
  };
}

function targetUser(id, username) {
  return {
    id,
    username,
    createdTimestamp: 1700000000000,
    displayAvatarURL: () => null,
    sent: [],
    send: null, // set by makeWorld so failures can be injected
  };
}

// One self-contained world per flow test: a directory of target
// users, a guild whose members.fetch resolves them (and throws for
// strangers), a parent channel whose threads.create returns the
// recording thread, and a client tying them together.
function makeWorld(targets, { dmFails = false } = {}) {
  const directory = new Map();
  for (const u of targets) {
    u.send = async (payload) => {
      if (dmFails) throw new Error('Cannot send messages to this user');
      u.sent.push(payload);
      return { id: 'dm1' };
    };
    directory.set(u.id, u);
  }
  const thread = {
    id: 'thread1',
    archived: false,
    sent: [],
    send: async (payload) => { thread.sent.push(payload); return { id: `tm${thread.sent.length}` }; },
    members: {
      fetch: async () => new Map(),
      add: async () => {},
    },
    setArchived: async () => {},
  };
  const parent = {
    id: PARENT_ID,
    created: [],
    threads: {
      create: async (opts) => { parent.created.push(opts); return thread; },
    },
  };
  const guild = {
    id: GUILD_ID,
    name: 'Oath Forsaken',
    iconURL: () => null,
    roles: {
      cache: {
        // Every staff role resolves with an empty member cache, so
        // ensureStaffInModmailThread finds no holders to add and
        // the open proceeds straight to the header.
        get: () => ({ members: new Map() }),
      },
    },
    members: {
      cache: new Collection(),
      fetch: async (id) => {
        const user = directory.get(String(id));
        if (!user) throw new Error('Unknown Member');
        return {
          id: user.id,
          user,
          joinedTimestamp: 1700000000000,
          roles: { cache: new Map([['somerole', { id: 'somerole' }]]) },
        };
      },
    },
  };
  const client = {
    channels: {
      fetch: async (id) => {
        if (id === PARENT_ID) return parent;
        if (id === thread.id) return thread;
        throw new Error('Unknown Channel');
      },
    },
    guilds: { cache: { get: (id) => (id === GUILD_ID ? guild : undefined) } },
    users: { fetch: async (id) => directory.get(String(id)) || Promise.reject(new Error('Unknown User')) },
  };
  return { client, guild, parent, thread, directory };
}

function recorder() {
  const calls = { reply: [], deferReply: [], editReply: [], showModal: [] };
  return {
    calls,
    reply: async (payload) => { calls.reply.push(payload); },
    deferReply: async (payload) => { calls.deferReply.push(payload); },
    editReply: async (payload) => { calls.editReply.push(payload); },
    showModal: async (modal) => { calls.showModal.push(modal); },
  };
}

// ─── Pure payloads ──────────────────────────────────────────────────
async function main() {
  await check('pickerPayload is an ephemeral card with the user select attached', () => {
    const p = pickerPayload();
    assert.strictEqual(p.ephemeral, true);
    assert.strictEqual(p.embeds.length, 1);
    assert.strictEqual(p.embeds[0].data.title, TEXT.panelTitle);
    assert.strictEqual(p.embeds[0].data.color, modmail.STAFF_COLOR);
    assert.ok(p.embeds[0].data.description.includes('Pick the member'));
    assert.strictEqual(p.components.length, 1);
    const menu = p.components[0].components[0];
    assert.strictEqual(menu.data.custom_id, 'modmail:pick');
    assert.strictEqual(menu.data.type, 5); // ComponentType.UserSelect
    assert.strictEqual(menu.data.min_values, 1);
    assert.strictEqual(menu.data.max_values, 1);
    assert.deepStrictEqual(p.allowedMentions, { parse: [] });
  });

  await check('buildStartedCard: open with link, started without, failed', () => {
    const open = buildStartedCard({ username: 'someone', threadId: 'thread1' });
    assert.ok(open.data.description.includes('**someone**'));
    assert.ok(open.data.description.includes('<#thread1>'));
    const started = buildStartedCard({ username: 'someone', threadId: null });
    assert.ok(started.data.description.includes('Reply in the thread under Modmail'));
    const failed = buildStartedCard({ username: 'someone', threadId: null, failed: true });
    assert.ok(failed.data.description.includes('Could not open the modmail thread'));
  });

  await check('/modmail command takes a user option and an optional string message', () => {
    const data = commands[0].data.toJSON();
    assert.strictEqual(data.name, 'modmail');
    assert.strictEqual(data.options.length, 2);
    assert.strictEqual(data.options[0].name, 'user');
    assert.strictEqual(data.options[0].type, 6); // ApplicationCommandOptionType.User
    assert.strictEqual(data.options[0].required, true);
    assert.strictEqual(data.options[1].name, 'message');
    assert.strictEqual(data.options[1].type, 3); // String
    assert.strictEqual(data.options[1].required, false);
  });

  // ─── Start button ─────────────────────────────────────────────────
  await check('Start button (staff): ephemeral picker card, no modal, nothing public', async () => {
    const rec = recorder();
    await handleModmailButton({
      customId: 'modmail:start',
      user: STAFF_USER,
      member: staffMember(true),
      ...rec,
    });
    assert.strictEqual(rec.calls.reply.length, 1);
    assert.strictEqual(rec.calls.showModal.length, 0);
    const payload = rec.calls.reply[0];
    assert.strictEqual(payload.ephemeral, true);
    assert.strictEqual(payload.components[0].components[0].data.custom_id, 'modmail:pick');
  });

  await check('Start button (non-staff): staff-only pop-up, no picker', async () => {
    const rec = recorder();
    await handleModmailButton({
      customId: 'modmail:start',
      user: { id: '100000000000000009', username: 'regular' },
      member: staffMember(false),
      ...rec,
    });
    assert.strictEqual(rec.calls.reply.length, 1);
    assert.strictEqual(rec.calls.reply[0].content, TEXT.staffOnly);
    assert.strictEqual(rec.calls.reply[0].ephemeral, true);
    assert.strictEqual(rec.calls.reply[0].components, undefined);
  });

  // ─── Picker select ────────────────────────────────────────────────
  await check('Picker select (staff): modal for the picked member, message field only', async () => {
    const rec = recorder();
    await handleModmailSelect({
      customId: 'modmail:pick',
      values: ['200000000000000001'],
      user: STAFF_USER,
      member: staffMember(true),
      ...rec,
    });
    assert.strictEqual(rec.calls.showModal.length, 1);
    const modal = rec.calls.showModal[0];
    assert.strictEqual(modal.data.custom_id, 'modmail:start:200000000000000001');
    assert.strictEqual(modal.data.title, TEXT.modalTitle);
    const inputs = modal.components.flatMap((row) => row.components);
    assert.strictEqual(inputs.length, 1);
    assert.strictEqual(inputs[0].data.custom_id, 'message');
    assert.strictEqual(inputs[0].data.required, false);
    assert.strictEqual(rec.calls.reply.length, 0);
  });

  await check('Picker select (non-staff): staff-only pop-up, no modal', async () => {
    const rec = recorder();
    await handleModmailSelect({
      customId: 'modmail:pick',
      values: ['200000000000000001'],
      user: { id: '100000000000000009', username: 'regular' },
      member: staffMember(false),
      ...rec,
    });
    assert.strictEqual(rec.calls.showModal.length, 0);
    assert.strictEqual(rec.calls.reply[0].content, TEXT.staffOnly);
  });

  await check('Picker select with no value: silent no-op', async () => {
    const rec = recorder();
    await handleModmailSelect({
      customId: 'modmail:pick',
      values: [],
      user: STAFF_USER,
      member: staffMember(true),
      ...rec,
    });
    assert.strictEqual(rec.calls.showModal.length, 0);
    assert.strictEqual(rec.calls.reply.length, 0);
  });

  // ─── First-message modal submit ───────────────────────────────────
  await check('Modal submit with a first message: DM relayed, thread opened, card confirmation', async () => {
    const target = targetUser('200000000000000011', 'pickedperson');
    const world = makeWorld([target]);
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000011',
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: (id) => (id === 'message' ? 'Hello from staff' : '') },
      ...rec,
    });
    // The user got exactly one DM, the anonymous staff embed
    // carrying the typed words.
    assert.strictEqual(target.sent.length, 1);
    assert.strictEqual(target.sent[0].embeds[0].data.description, 'Hello from staff');
    assert.strictEqual(target.sent[0].embeds[0].data.author.name, TEXT.dmAuthor);
    // The thread opened: header first, then the staff mirror.
    assert.strictEqual(world.parent.created.length, 1);
    assert.strictEqual(world.thread.sent.length, 2);
    assert.strictEqual(world.thread.sent[1].embeds[0].data.author.name, 'staffer');
    // Confirmation is an ephemeral card naming the thread.
    assert.strictEqual(rec.calls.deferReply[0].ephemeral, true);
    assert.strictEqual(rec.calls.editReply.length, 1);
    const card = rec.calls.editReply[0].embeds[0];
    assert.ok(card.data.description.includes('**pickedperson**'));
    assert.ok(card.data.description.includes('<#thread1>'));
  });

  await check('Modal submit with no first message: thread opens, nothing sent to the user', async () => {
    const target = targetUser('200000000000000012', 'quietperson');
    const world = makeWorld([target]);
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000012',
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: () => '' },
      ...rec,
    });
    assert.strictEqual(target.sent.length, 0);
    assert.strictEqual(world.parent.created.length, 1);
    assert.strictEqual(world.thread.sent.length, 1); // header only
    assert.strictEqual(rec.calls.editReply.length, 1);
  });

  await check('Modal submit for a member who already left: bad-user pop-up, nothing opened', async () => {
    const world = makeWorld([]);
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000099',
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: () => 'hi' },
      ...rec,
    });
    assert.strictEqual(rec.calls.reply.length, 1);
    assert.strictEqual(rec.calls.reply[0].content, TEXT.badUser);
    assert.strictEqual(rec.calls.reply[0].ephemeral, true);
    assert.strictEqual(rec.calls.deferReply.length, 0);
    assert.strictEqual(world.parent.created.length, 0);
  });

  await check('Modal submit when the DM fails: failure pop-up, no thread opened', async () => {
    const target = targetUser('200000000000000013', 'closeddms');
    const world = makeWorld([target], { dmFails: true });
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000013',
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: () => 'Hello?' },
      ...rec,
    });
    assert.strictEqual(rec.calls.editReply.length, 1);
    assert.strictEqual(rec.calls.editReply[0].content, TEXT.dmFailed);
    assert.strictEqual(world.parent.created.length, 0);
  });

  await check('Modal submit (non-staff): staff-only pop-up, nothing opened', async () => {
    const target = targetUser('200000000000000014', 'someone');
    const world = makeWorld([target]);
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000014',
      user: { id: '100000000000000009', username: 'regular' },
      member: staffMember(false),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: () => 'hi' },
      ...rec,
    });
    assert.strictEqual(rec.calls.reply[0].content, TEXT.staffOnly);
    assert.strictEqual(world.parent.created.length, 0);
    assert.strictEqual(target.sent.length, 0);
  });

  // ─── /modmail command (user option door) ──────────────────────────
  await check('/modmail command: user option opens and relays, card confirmation', async () => {
    const target = targetUser('200000000000000021', 'cmdperson');
    const world = makeWorld([target]);
    const rec = recorder();
    await commands[0].run({
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      options: {
        getUser: () => target,
        getString: () => 'First words',
      },
      ...rec,
    });
    assert.strictEqual(target.sent.length, 1);
    assert.strictEqual(target.sent[0].embeds[0].data.description, 'First words');
    assert.strictEqual(world.parent.created.length, 1);
    const card = rec.calls.editReply[0].embeds[0];
    assert.ok(card.data.description.includes('**cmdperson**'));
    assert.ok(card.data.description.includes('<#thread1>'));
  });

  await check('/modmail command: picked user not in the server gets the bad-user pop-up', async () => {
    const ghost = targetUser('200000000000000022', 'ghost');
    const world = makeWorld([]);
    const rec = recorder();
    await commands[0].run({
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      options: {
        getUser: () => ghost,
        getString: () => null,
      },
      ...rec,
    });
    assert.strictEqual(rec.calls.reply.length, 1);
    assert.strictEqual(rec.calls.reply[0].content, TEXT.badUser);
    assert.strictEqual(world.parent.created.length, 0);
  });

  // ─── Internal fallback resolver ───────────────────────────────────
  const LINKS = {
    '300000000000000001': { rsns: ['Zezima'], active: 'Zezima' },
    '300000000000000002': { rsns: ['Lynx Titan'], active: 'Lynx Titan' },
  };
  const MEMBERS = {
    '300000000000000001': { username: 'zezima_fan', displayName: 'Zez' },
    '300000000000000002': { username: 'lynx', displayName: 'Lynx' },
    '300000000000000004': { username: 'sam', displayName: 'Sam' },
    '300000000000000005': { username: 'sammy', displayName: 'Sammy' },
  };
  const resolve = (q) => resolveStartTarget(null, q, { links: LINKS, membersById: MEMBERS });

  await check('fallback resolver: exact Discord display name resolves to one', () => {
    const res = resolve('Zez');
    assert.strictEqual(res.status, 'one');
    assert.strictEqual(res.userId, '300000000000000001');
  });

  await check('fallback resolver: exact RSN resolves to one', () => {
    const res = resolve('Lynx Titan');
    assert.strictEqual(res.status, 'one');
    assert.strictEqual(res.userId, '300000000000000002');
  });

  await check('fallback resolver: unlinked member found by Discord name', () => {
    const res = resolve('Sam');
    assert.strictEqual(res.status, 'one');
    assert.strictEqual(res.userId, '300000000000000004');
  });

  await check('fallback resolver: pasted Discord ID passes through as an ID', () => {
    const res = resolve('300000000000000002');
    assert.strictEqual(res.status, 'id');
    assert.strictEqual(res.userId, '300000000000000002');
  });

  await check('fallback resolver: ambiguous partial name returns candidates', () => {
    const res = resolve('sa');
    assert.strictEqual(res.status, 'many');
    assert.strictEqual(res.candidates.length, 2);
    const lines = candidateLines(res.candidates);
    assert.ok(lines.includes('Sam'));
    assert.ok(lines.includes('Sammy'));
    assert.ok(TEXT.ambiguous(lines).includes('more than one member'));
  });

  await check('fallback resolver: unknown name matches nobody', () => {
    const res = resolve('zzz nobody');
    assert.strictEqual(res.status, 'none');
    assert.ok(TEXT.noMatch('zzz nobody').includes('No member matches'));
  });

  console.log(`\n${passed} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
