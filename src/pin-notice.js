// System posts the bot leaves behind (owner's rules, Dec 26, 2026):
// whenever the bot pins a message, Discord drops a system post in
// the channel — the bot "pinned a message to this channel" (message
// type 6, ChannelPinnedMessage) — and whenever the bot starts a
// thread, Discord drops another one — the bot "started a thread"
// (message type 18, ThreadCreated). The owner ruled that neither
// stands: this watcher deletes the bot's own pin notices and
// thread-start posts on sight.
//
// One door covers every pin the bot makes — the pin-door helper
// (src/pin-door.js), the panel doors that pin directly, and any
// future caller — because Discord always authors the notice as the
// account that pinned, and the bot can always see a channel it pins
// in (it posted the standing post there). The same holds for
// threads the bot starts. A member's own pin notice or thread-start
// post names the member, not the bot, and is left standing: the
// rules cover the bot's system posts, not theirs.
//
// A failed delete never throws into the event pipeline: it logs and
// raises one Bot Health entry through the health door (throttled
// per key, pings nobody), the same path a failed pin takes.
'use strict';

const { MessageType } = require('discord.js');
const config = require('./config');
const { alertHealth } = require('./bot-health');

const PIN_NOTICE_TYPE = MessageType.ChannelPinnedMessage; // 6
const THREAD_START_TYPE = MessageType.ThreadCreated; // 18

const SYSTEM_POST_KINDS = new Map([
  [PIN_NOTICE_TYPE, {
    label: 'pin notice',
    alertKey: 'pin-notice-delete-failed',
    standing: 'The notice is still standing; the pin itself landed.',
  }],
  [THREAD_START_TYPE, {
    label: 'thread-start post',
    alertKey: 'thread-start-delete-failed',
    standing: 'The post is still standing; the thread itself stands.',
  }],
]);

async function handlePinNoticeMessage(message) {
  try {
    if (!message || !message.guild) return false;
    if (config.guildId && message.guild.id !== config.guildId) return false;
    const kind = SYSTEM_POST_KINDS.get(message.type);
    if (!kind) return false;
    const botId = message.client && message.client.user && message.client.user.id;
    if (!botId || !message.author || message.author.id !== botId) return false;
    await message.delete();
    return true;
  } catch (err) {
    const kind = (message && SYSTEM_POST_KINDS.get(message.type)) || SYSTEM_POST_KINDS.get(PIN_NOTICE_TYPE);
    console.error(`[pin-notice] ${kind.label} delete failed:`, err.message);
    if (message && message.client) {
      await alertHealth(
        message.client,
        kind.alertKey,
        `A ${kind.label} could not be deleted in channel ${message.channel && message.channel.id ? message.channel.id : 'unknown'}: ${err.message}. ${kind.standing}`,
      ).catch(() => {});
    }
    return false;
  }
}

module.exports = { handlePinNoticeMessage, PIN_NOTICE_TYPE, THREAD_START_TYPE };
