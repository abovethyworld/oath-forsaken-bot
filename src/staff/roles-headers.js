// ─── Roles panel pictures: pinned and kept ──────────────────────
// The two Roles panels (PvM and Skilling, in the Roles channel)
// have picture posts standing above them that predate the header
// set: no shipped asset exists for them, so there is nothing to
// re-post from. The owner's ruling (Dec 26, 2026, the header set's
// ship) is that the existing pictures stay exactly as they are,
// pinned, and kept the settled way the shared header door
// (src/staff/panel-header.js) keeps the shipped headers: adopt
// the standing picture untouched, re-pin it if its pin came off
// (the pin notice deleted in the same pass), and if the post
// itself is proven gone — only a 10008 proves that — raise a Bot
// Health entry and ping nobody, since no door can restore a
// picture the bot does not hold. A transient fetch error proves
// nothing and the pass skips. The picture and panel ids ride
// config.rolesHeaders; the channel is config.channels.roles.
const config = require('../config');
const panelHeader = require('./panel-header');
const { alertHealth } = require('../bot-health');

const TAG = 'roles-headers';

function rolesHeaderPairs() {
  const rh = (config && config.rolesHeaders) || {};
  const pairs = [];
  if (rh.pvmPictureMessageId) pairs.push({ name: 'PvM', pictureId: rh.pvmPictureMessageId, panelId: rh.pvmPanelMessageId || null });
  if (rh.skillingPictureMessageId) pairs.push({ name: 'Skilling', pictureId: rh.skillingPictureMessageId, panelId: rh.skillingPanelMessageId || null });
  return pairs;
}

// Keep one picture post: adopt and re-pin, or report it gone.
// Returns { standing: true } when the picture stands pinned,
// { missing: true } when a 10008 proved it gone (the alert has
// fired), and { unknown: true } when the pass proved nothing.
async function keepRolesHeader({ channel, botId, pictureId, panelId, name, alert }) {
  const fetched = await panelHeader.fetchHeaderPost(channel, { headerPostId: pictureId, panelPostId: panelId, tag: TAG });
  if (fetched.unknown) return { unknown: true };
  if (fetched.msg) {
    if (!fetched.msg.pinned) await panelHeader.pinAndCleanPinNotice(channel, fetched.msg, botId, TAG);
    return { standing: true, msg: fetched.msg };
  }
  // Proven gone, and no shipped asset exists to re-post from:
  // the one case this door cannot repair itself. Bot Health
  // hears about it (alertHealth throttles); nobody is pinged.
  if (typeof alert === 'function') {
    await alert('roles-header-gone',
      `The ${name} Roles panel picture post is gone and the bot holds no copy to re-post. It needs a person to put the picture back above the ${name} Roles panel.`);
  }
  return { missing: true };
}

// The pass: both pictures in the Roles channel. Runs at boot and
// on the hourly interval wired in src/index.js.
async function ensureRolesHeaders(client, deps = {}) {
  const alert = typeof deps.alert === 'function'
    ? deps.alert
    : (key, text) => alertHealth(client, key, text);
  const channelId = config.channels && config.channels.roles;
  if (!client || !channelId) return { skipped: true };
  let channel = deps.channel || null;
  if (!channel) {
    try {
      channel = await client.channels.fetch(channelId);
    } catch (err) {
      console.error(`[${TAG}] roles channel fetch failed:`, err && err.message);
      return { unknown: true };
    }
  }
  if (!channel || !channel.messages) return { skipped: true };
  const botId = (client.user && client.user.id) || null;
  const results = {};
  for (const pair of rolesHeaderPairs()) {
    results[pair.name] = await keepRolesHeader({
      channel, botId, pictureId: pair.pictureId, panelId: pair.panelId, name: pair.name, alert,
    });
  }
  return results;
}

module.exports = { keepRolesHeader, ensureRolesHeaders, rolesHeaderPairs };
