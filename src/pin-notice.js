// Pin notices (owner's rule, Dec 26, 2026): whenever the bot pins a
// message, Discord drops a system post in the channel — the bot
// "pinned a message to this channel" (message type 6,
// ChannelPinnedMessage). The owner ruled that no pin notice stands:
// this watcher deletes the bot's own pin notices on sight, in the
// same pass as the pin itself.
//
// One door covers every pin the bot makes — the pin-door helper
// (src/pin-door.js), the panel doors that pin directly, and any
// future caller — because Discord always authors the notice as the
// account that pinned, and the bot can always see a channel it pins
// in (it posted the standing post there). A member's own pin notice
// names the member, not the bot, and is left standing: the rule
// covers the bot's pins, not theirs.
//
// A failed delete never throws into the event pipeline: it logs and
// raises one Bot Health entry through the health door (throttled
// per key, pings nobody), the same path a failed pin takes.
'use strict';

const { MessageType } = require('discord.js');
const config = require('./config');
const { alertHealth } = require('./bot-health');

const PIN_NOTICE_TYPE = MessageType.ChannelPinnedMessage; // 6

async function handlePinNoticeMessage(message) {
  try {
    if (!message || !message.guild) return false;
    if (config.guildId && message.guild.id !== config.guildId) return false;
    if (message.type !== PIN_NOTICE_TYPE) return false;
    const botId = message.client && message.client.user && message.client.user.id;
    if (!botId || !message.author || message.author.id !== botId) return false;
    await message.delete();
    return true;
  } catch (err) {
    console.error('[pin-notice] pin notice delete failed:', err.message);
    if (message && message.client) {
      await alertHealth(
        message.client,
        'pin-notice-delete-failed',
        `A pin notice could not be deleted in channel ${message.channel && message.channel.id ? message.channel.id : 'unknown'}: ${err.message}. The notice is still standing; the pin itself landed.`,
      ).catch(() => {});
    }
    return false;
  }
}

module.exports = { handlePinNoticeMessage, PIN_NOTICE_TYPE };
