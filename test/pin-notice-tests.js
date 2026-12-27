// Pin-notice and thread-start tests: stub messages, no Discord
// connection. Run: node test/pin-notice-tests.js
const assert = require('node:assert');
const { MessageType } = require('discord.js');
const config = require('../src/config');
const { handlePinNoticeMessage, PIN_NOTICE_TYPE, THREAD_START_TYPE } = require('../src/pin-notice');

const BOT_ID = '1558391167413129216';
const MEMBER_ID = '424242';
let passed = 0;
const ok = (name) => { passed += 1; console.log(`ok - ${name}`); };

function stubMessage({ type, authorId = BOT_ID, guildId = config.guildId, inGuild = true, deleteError = null } = {}) {
  const state = { deleted: 0 };
  const message = {
    type,
    guild: inGuild ? { id: guildId } : null,
    channel: { id: '777' },
    author: { id: authorId, bot: authorId === BOT_ID },
    client: {
      user: { id: BOT_ID },
      // alertHealth resolves its channel through the client; every
      // lookup here misses fast so a delete failure stays hermetic.
      guilds: { cache: { get: () => undefined } },
      channels: { fetch: async () => null },
    },
    delete: async () => {
      if (deleteError) throw deleteError;
      state.deleted += 1;
    },
  };
  return { message, state };
}

(async () => {
  // The watcher keys on Discord's pin system type.
  assert.strictEqual(PIN_NOTICE_TYPE, MessageType.ChannelPinnedMessage);
  assert.strictEqual(PIN_NOTICE_TYPE, 6);
  ok('pin notice type is ChannelPinnedMessage (6)');

  // The bot's own pin notice is deleted on sight.
  {
    const { message, state } = stubMessage({ type: MessageType.ChannelPinnedMessage });
    assert.strictEqual(await handlePinNoticeMessage(message), true);
    assert.strictEqual(state.deleted, 1);
    ok("the bot's own pin notice is deleted");
  }

  // A member's pin notice names the member and stands.
  {
    const { message, state } = stubMessage({ type: MessageType.ChannelPinnedMessage, authorId: MEMBER_ID });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    assert.strictEqual(state.deleted, 0);
    ok("a member's pin notice is left standing");
  }

  // Another bot's pin notice is not ours to delete.
  {
    const { message, state } = stubMessage({ type: MessageType.ChannelPinnedMessage, authorId: '999999' });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    assert.strictEqual(state.deleted, 0);
    ok("another bot's pin notice is left standing");
  }

  // Every other message type is left alone, bot-authored or not —
  // including type 1 (a member added to a thread/DM).
  for (const type of [MessageType.Default, MessageType.RecipientAdd, MessageType.GuildBoost, MessageType.Reply]) {
    const { message, state } = stubMessage({ type });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    assert.strictEqual(state.deleted, 0);
  }
  ok('all other message types are left alone, type 1 included');

  // DMs carry no guild: nothing is deleted there.
  {
    const { message, state } = stubMessage({ type: MessageType.ChannelPinnedMessage, inGuild: false });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    assert.strictEqual(state.deleted, 0);
    ok('pin notices in DMs are left alone');
  }

  // Another guild's pin notice is outside the rule.
  {
    const { message, state } = stubMessage({ type: MessageType.ChannelPinnedMessage, guildId: '123456789' });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    assert.strictEqual(state.deleted, 0);
    ok("another guild's pin notice is left alone");
  }

  // A failed delete is swallowed: false back, no throw, and the
  // Bot Health alert path runs without surfacing its own error.
  {
    const { message } = stubMessage({ type: MessageType.ChannelPinnedMessage, deleteError: new Error('Missing Permissions') });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    ok('a failed delete logs and returns false without throwing');
  }

  // A missing message or missing client user never throws.
  assert.strictEqual(await handlePinNoticeMessage(null), false);
  {
    const { message } = stubMessage({ type: MessageType.ChannelPinnedMessage });
    message.client = {};
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    ok('malformed messages are ignored without throwing');
  }

  // The watcher also keys on Discord's thread-start system type.
  assert.strictEqual(THREAD_START_TYPE, MessageType.ThreadCreated);
  assert.strictEqual(THREAD_START_TYPE, 18);
  ok('thread-start type is ThreadCreated (18)');

  // The bot's own thread-start post is deleted on sight.
  {
    const { message, state } = stubMessage({ type: MessageType.ThreadCreated });
    assert.strictEqual(await handlePinNoticeMessage(message), true);
    assert.strictEqual(state.deleted, 1);
    ok("the bot's own thread-start post is deleted");
  }

  // A member's thread-start post names the member and stands.
  {
    const { message, state } = stubMessage({ type: MessageType.ThreadCreated, authorId: MEMBER_ID });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    assert.strictEqual(state.deleted, 0);
    ok("a member's thread-start post is left standing");
  }

  // Another bot's thread-start post is not ours to delete.
  {
    const { message, state } = stubMessage({ type: MessageType.ThreadCreated, authorId: '999999' });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    assert.strictEqual(state.deleted, 0);
    ok("another bot's thread-start post is left standing");
  }

  // DMs carry no guild: nothing is deleted there.
  {
    const { message, state } = stubMessage({ type: MessageType.ThreadCreated, inGuild: false });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    assert.strictEqual(state.deleted, 0);
    ok('thread-start posts in DMs are left alone');
  }

  // Another guild's thread-start post is outside the rule.
  {
    const { message, state } = stubMessage({ type: MessageType.ThreadCreated, guildId: '123456789' });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    assert.strictEqual(state.deleted, 0);
    ok("another guild's thread-start post is left alone");
  }

  // A failed thread-start delete is swallowed the same way: false
  // back, no throw, and the Bot Health alert path runs.
  {
    const { message } = stubMessage({ type: MessageType.ThreadCreated, deleteError: new Error('Missing Permissions') });
    assert.strictEqual(await handlePinNoticeMessage(message), false);
    ok('a failed thread-start delete logs and returns false without throwing');
  }

  console.log(`\n${passed} pin-notice checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
