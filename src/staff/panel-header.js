// ─── Panel headers ──────────────────────────────────────────────────
// The shared header door for the staff panels (Dec 26, 2026, the
// owner's order: "Create headers for the other bot functions").
// A panel's header picture stands above the panel as its own post,
// the shape the Modmail panel and the Mod-And-Notes dashboard
// settled the same evening: the header is a kept post in its own
// right — adopted untouched when it stands, re-posted from the
// shipped repo asset when it is missing, pinned either way, and
// never deleted. Every panel with a header reads through this
// one home: the two settled panels (the Modmail panel and the
// Mod-And-Notes dashboard) folded their own copies onto it on
// Dec 27, 2026, joining the panels that gained headers after
// them — the CC Rank Checklist, Reminders, Gone Quiet and WOM
// Sync. (The settled pair's copies differed in two small ways,
// both kept in the callers: a send that throws reads as unknown
// here, where their copies let the panel pass carry on without
// a header; and their pin helper swallowed a failed pin where
// this door logs it.)
//
// The caller owns the header's tracked id (it lives in each
// panel's own state record, beside the panel's message id) and
// hands it in and records it back through recordHeaderPostId.
// Only a 10008 (Unknown Message) proves a tracked header is gone —
// a transient fetch error reads as { unknown: true } and the
// caller posts nothing that pass, so a rough pass never stacks a
// duplicate header. When the header had to be posted, it lands
// below the already-standing panel, so the result says so
// ({ posted: true }) and the caller re-posts its panel under the
// header, the settled pair's ordering rule; the same re-post is
// owed when the standing header is newer than the panel post.
const { AttachmentBuilder } = require('discord.js');

// Callers hand in their own log tag, bracketed or not; the logs
// here print it bracketed either way.
function tagOf(tag) {
  return String(tag || 'panel-header').replace(/^\[/, '').replace(/\]$/, '');
}

// The header post's payload: the shipped art and nothing else.
function headerPayload(artFile, artName) {
  return {
    files: [new AttachmentBuilder(artFile, { name: artName })],
    allowedMentions: { parse: [] },
  };
}

// ─── Pins and their notices ─────────────────────────────────────────
// Discord answers every pin with a system post in the channel
// ("pinned a message to this channel"). The owner's rule (Dec 26,
// 2026): no pin notice stands. Every pin this door makes goes
// through here — the pin lands, then the notice it just caused is
// deleted in the same pass. Best effort throughout: a notice the
// sweep cannot reach is untidy, never a reason to fail the door.
// (The bot-wide pin-notice watcher also deletes these on sight;
// this sweep is the settled panels' own in-pass habit, kept.)
async function pinAndCleanPinNotice(channel, message, botId, tag) {
  if (!message || typeof message.pin !== 'function') return;
  await message.pin().catch((err) => console.error(`[${tagOf(tag)}] header pin failed:`, err && err.message));
  try {
    const recent = await channel.messages.fetch({ limit: 5 });
    const list = recent && typeof recent.values === 'function' ? [...recent.values()] : [];
    for (const m of list) {
      if (!m || m.type !== 6) continue; // 6: the pin system post
      if (botId && (!m.author || m.author.id !== botId)) continue;
      await m.delete().catch(() => {});
    }
  } catch { /* the notice sweep is best effort */ }
}

// Resolve the standing header post. Returns { msg } when it
// stands, { missing: true } when it is proven gone (no tracked id,
// the tracked id is the panel's own post, or a 10008), and
// { unknown: true } on a transient fetch error.
async function fetchHeaderPost(channel, { headerPostId, panelPostId, tag }) {
  const id = headerPostId || null;
  if (!id || (panelPostId && id === panelPostId)) return { missing: true };
  try {
    const msg = await channel.messages.fetch(id);
    return msg ? { msg } : { missing: true };
  } catch (err) {
    if (err && err.code === 10008) return { missing: true };
    console.error(`[${tagOf(tag)}] header fetch failed (transient), stored id kept:`, err && err.message);
    return { unknown: true };
  }
}

// The ensure: stand the header pinned above the panel. Returns
// { standing: true, msg } when the tracked header already stood
// (adopted untouched, re-pinned if its pin had come off),
// { posted: true, msg } when this pass posted it from the shipped
// art, and { unknown: true } when a transient fetch error proved
// nothing — the caller then leaves its panel alone this pass.
// recordHeaderPostId(id) is the caller's own state write, called
// the moment a fresh header lands so the id is never lost.
async function ensurePanelHeader({ channel, botId, tag, artFile, artName, headerPostId, panelPostId, recordHeaderPostId }) {
  const fetched = await fetchHeaderPost(channel, { headerPostId, panelPostId, tag });
  if (fetched.unknown) return { unknown: true };
  if (fetched.msg) {
    if (!fetched.msg.pinned) await pinAndCleanPinNotice(channel, fetched.msg, botId, tag);
    return { standing: true, msg: fetched.msg };
  }
  let sent = null;
  try {
    sent = await channel.send(headerPayload(artFile, artName));
  } catch (err) {
    // A failed post proves nothing about the header's standing:
    // read as unknown, so the caller leaves its panel alone and
    // the next pass retries, instead of the throw landing in a
    // filing or sweep path that never expected it.
    console.error(`[${tagOf(tag)}] header post failed:`, err && err.message);
    return { unknown: true };
  }
  if (typeof recordHeaderPostId === 'function') await recordHeaderPostId(sent.id);
  await pinAndCleanPinNotice(channel, sent, botId, tag);
  return { posted: true, msg: sent };
}

// Whether the header stands below the panel (the panel post is
// the older of the two): the panel is owed a re-post under the
// header. Timestamps only — a message whose creation time cannot
// be read never forces a re-post on a guess.
function headerBelowPanel(headerMsg, panelMsg) {
  return !!headerMsg && !!panelMsg
    && typeof headerMsg.createdTimestamp === 'number'
    && typeof panelMsg.createdTimestamp === 'number'
    && headerMsg.createdTimestamp > panelMsg.createdTimestamp;
}

module.exports = {
  headerPayload,
  pinAndCleanPinNotice,
  fetchHeaderPost,
  ensurePanelHeader,
  headerBelowPanel,
};
