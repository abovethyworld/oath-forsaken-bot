// Permission drift detection — done correctly.
// Discord resolves View Channel through inheritance:
//   1. Channel's own @everyone overwrite (explicit allow/deny wins)
//   2. Parent category's @everyone overwrite (inherited)
//   3. Default: visible
//
// The 2026-10-15 false positive happened because the old detector checked
// guild-level role permissions instead of per-channel resolved permissions.
// This module always resolves per-channel. Never check base role perms alone.
const path = require('path');
const { PermissionFlagsBits, ChannelType } = require('discord.js');
const config = require('../config');
const { isStaff, needChannel } = require('../utils');
const { alertHealth } = require('../bot-health');

// The last drift set posted to the drift log (Dec 9, 2026 dedupe).
const DRIFT_STATE_FILE = path.join(__dirname, '..', '..', 'data', 'drift-state.json');

const VIEW = PermissionFlagsBits.ViewChannel;

// Channel types to check: text, voice, announcement, stage, forum
const CHECK_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildVoice,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildStageVoice,
  ChannelType.GuildForum,
];

/**
 * Returns true if @everyone can view the channel, resolving
 * Discord's permission inheritance correctly.
 */
function everyoneCanView(channel) {
  const guild = channel.guild;
  if (!guild) return false;
  const everyoneId = guild.id; // @everyone role ID == guild ID

  // Step 1: channel's own overwrite
  const chanOw = channel.permissionOverwrites.cache.get(everyoneId);
  if (chanOw) {
    if (chanOw.deny.has(VIEW)) return false;
    if (chanOw.allow.has(VIEW)) return true;
  }

  // Step 2: parent category inheritance
  if (channel.parent) {
    const catOw = channel.parent.permissionOverwrites.cache.get(everyoneId);
    if (catOw) {
      if (catOw.deny.has(VIEW)) return false;
      if (catOw.allow.has(VIEW)) return true;
    }
  }

  // Step 3: default visible
  return true;
}

/**
 * Returns names of channels visible to @everyone that shouldn't be.
 * expectedIds: array of channel IDs that are intentionally visible.
 */
function findDrift(guild, expectedIds) {
  const expected = new Set(expectedIds || []);
  const drifted = [];
  for (const channel of guild.channels.cache.values()) {
    if (!CHECK_TYPES.includes(channel.type)) continue;
    if (expected.has(channel.id)) continue;
    if (everyoneCanView(channel)) {
      drifted.push(channel.name);
    }
  }
  return drifted;
}

/**
 * Run the drift check. Returns array of drifted channel names (empty = all clear).
 * Logs the result; posts to the drift log channel only if drift is found.
 */
async function syncDrift(client, { silent = false } = {}) {
  try {
    const guild = client.guilds.cache.get(config.guildId);
    if (!guild) {
      console.error('Drift check: guild not found');
      await alertHealth(client, 'missing:drift guild', 'Drift check could not find the guild; the check did not run.');
      return null;
    }
    const expected = config.permissions?.newMemberVisibleChannels || [];
    const drifted = findDrift(guild, expected);

    if (drifted.length === 0) {
      console.log('Drift check: all clear.');
      // Reset the posted-set memory so a recurrence posts again.
      try { require('../store').atomicWrite(DRIFT_STATE_FILE, { sig: '', at: Date.now() }); } catch { /* best-effort */ }
      return [];
    }

    console.log(`Drift check: ${drifted.length} channel(s) exposed: ${drifted.join(', ')}`);

    if (!silent) {
      const logId = config.permissions?.driftLogChannelId;
      const logChan = logId ? await needChannel(client, logId, 'drift log channel') : null;
      if (logChan) {
        // Post only when the drifted set changes (Dec 9, 2026):
        // the same list used to re-post on every boot and every
        // daily run. The last posted set lives in
        // data/drift-state.json; a cleared drift resets it, so a
        // recurrence posts again.
        const sig = drifted.slice().sort().join('|');
        let lastSig = null;
        try {
          const st = require('../store').loadJsonSafe(DRIFT_STATE_FILE, () => ({}), (v) => v && typeof v === 'object');
          lastSig = st && typeof st.sig === 'string' ? st.sig : null;
        } catch { /* unreadable state: post, as before */ }
        if (sig !== lastSig) {
          const sent = await logChan.send(
            `**Permission drift detected.** These channels are visible to brand-new members ` +
            `(should only be ${expected.length ? 'the expected ones' : 'rules, clan-ranks, apply-here'}):\n` +
            drifted.map((n) => `• #${n}`).join('\n')
          ).then(() => true).catch((e) => { console.error('Drift log post failed:', e.message); return false; });
          if (sent) {
            try { require('../store').atomicWrite(DRIFT_STATE_FILE, { sig, at: Date.now() }); } catch { /* dedupe is best-effort */ }
          }
        }
      }
    }
    return drifted;
  } catch (err) {
    console.error('Drift check failed:', err.message);
    // Surface the failure (Dec 9, 2026): this catch used to return
    // null quietly and the job wrapper recorded the run as OK.
    try { require('../job-status').recordFail('drift', err); } catch { /* status file only */ }
    try {
      if (client && client.user) await alertHealth(client, 'job:drift', `Permission drift check failed: ${err.message}`.slice(0, 300));
    } catch { /* alerting must never reach the check */ }
    return null;
  }
}

module.exports = { everyoneCanView, findDrift, syncDrift };
