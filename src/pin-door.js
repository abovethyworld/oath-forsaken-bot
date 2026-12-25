// The one door for pinning a panel or standing post (Dec 25, 2026,
// fix-everything batch). Before this door, each pin site swallowed
// its own failure in silence, so a pin that stopped working (the
// Pin Messages permission split of Feb 23, 2026 is the standing
// risk) would only show as a panel quietly losing its pin. A failed
// pin now logs and lands as ONE Bot-Health entry through the
// health door, which throttles per key and never pings anyone.
//
// The pin itself rides the library's Message#pin: discord.js
// 14.28.1 still routes it through the classic pin endpoints (its
// MessageManager calls Routes.channelPins), and the installed
// library offers no newer pin route to move onto, so the door
// wraps the library call as it stands.
'use strict';

const { alertHealth } = require('./bot-health');

async function pinMessage(client, message, { key = 'panel', label = 'panel' } = {}) {
  if (!message || typeof message.pin !== 'function') return false;
  try {
    await message.pin();
    return true;
  } catch (err) {
    console.error(`[pin-door] pin failed for ${label}:`, err.message);
    if (client) {
      await alertHealth(
        client,
        `pin-failed:${key}`,
        `A pin failed for ${label}: ${err.message}. The post itself is up; only its pin is missing.`,
      ).catch(() => {});
    }
    return false;
  }
}

module.exports = { pinMessage };
