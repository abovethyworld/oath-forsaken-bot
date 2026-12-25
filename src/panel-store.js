// Panel message store: setup/post commands refresh their panel in
// place instead of dropping a second copy on a re-run. Records live
// in data/panel-messages.json, keyed by panel name:
//   { "<key>": { channelId, messageId } }            single message
//   { "<key>": { channelId, messageIds: [...] } }    multi message
// A stored message that no longer exists (deleted by hand) falls
// back to a fresh post, and the record is rewritten.
const path = require('path');
const store = require('./store');

const FILE = path.join(__dirname, '..', 'data', 'panel-messages.json');

function loadAll() {
  // B20: corrupt file is moved aside and reported, not read as empty.
  return store.loadJsonSafe(FILE, () => ({}), (v) => v && typeof v === 'object');
}

function saveAll(all) {
  try {
    store.atomicWrite(FILE, all); // B21
  } catch (e) {
    console.error('[panel-store] save failed:', e.message);
  }
}

// Fetch a recorded message, distinguishing "gone" from "unknown"
// (Dec 9, 2026): only a 10008 (Unknown Message) proves the message
// was deleted. Any other fetch error is transient - treating it as
// "gone" posted a duplicate panel and orphaned the original.
async function fetchRecorded(channel, messageId) {
  try {
    const msg = await channel.messages.fetch(messageId);
    return { msg, gone: false };
  } catch (err) {
    if (err && err.code === 10008) return { msg: null, gone: true };
    console.error(`[panel-store] recorded message fetch failed (${messageId}):`, err.message);
    return { msg: null, gone: false };
  }
}

// Send a single-message panel, or edit the recorded one in place.
// The record only counts when it points at this channel, so a panel
// can never be refreshed into the wrong place. A transient fetch
// failure returns null and posts nothing: the recorded panel stays
// the panel, and the next refresh edits it as usual.
async function postOrEdit(channel, key, payload) {
  const all = loadAll();
  const rec = all[key];
  if (rec && rec.channelId === channel.id && rec.messageId) {
    const { msg, gone } = await fetchRecorded(channel, rec.messageId);
    if (msg) {
      await msg.edit(payload);
      return msg;
    }
    if (!gone) return null;
  }
  const msg = await channel.send(payload);
  all[key] = { channelId: channel.id, messageId: msg.id };
  saveAll(all);
  return msg;
}

// Multi-message variant (role panels): edits each recorded message
// in order, posts any that are missing, and drops records for
// messages beyond the current payload count. A transient fetch
// failure keeps the old id in place and skips that message rather
// than duplicating it.
async function postOrEditMany(channel, key, payloads) {
  const all = loadAll();
  const rec = all[key];
  const oldIds = rec && rec.channelId === channel.id && Array.isArray(rec.messageIds) ? rec.messageIds : [];
  const ids = [];
  for (let i = 0; i < payloads.length; i++) {
    let msg = null;
    if (oldIds[i]) {
      const fetched = await fetchRecorded(channel, oldIds[i]);
      if (fetched.msg) msg = fetched.msg;
      else if (!fetched.gone) { ids.push(oldIds[i]); continue; }
    }
    if (msg) await msg.edit(payloads[i]);
    else msg = await channel.send(payloads[i]);
    ids.push(msg.id);
  }
  all[key] = { channelId: channel.id, messageIds: ids };
  saveAll(all);
  return ids.length;
}

// The stored record for one panel key, or null. The read-only
// door for modules that need to know where a panel lives without
// posting (the Staff Hub's recorded-message lookup).
function recordFor(key) {
  const rec = loadAll()[key];
  return rec && typeof rec === 'object' ? rec : null;
}

// Record a panel message that already exists (posted before the
// store held a record for it, or by a hand-run repost) so the next
// postOrEdit refreshes it in place instead of posting a duplicate.
// Only fills a gap: an existing record for the key is left alone.
function seedRecord(key, channelId, messageId) {
  if (!key || !channelId || !messageId) return false;
  const all = loadAll();
  if (all[key] && all[key].channelId === channelId && all[key].messageId) return false;
  all[key] = { channelId, messageId };
  saveAll(all);
  return true;
}

// Record a panel message by overwriting any existing record: the
// conversion door. A pre-style post is replaced once (Discord sets
// the new style at creation, never by edit), and the record must
// move to the replacement even when it already pointed at the old
// post — seedRecord above only fills a gap, so a conversion that
// relied on it would strand the record on the deleted post.
function setRecord(key, channelId, messageId) {
  if (!key || !channelId || !messageId) return false;
  const all = loadAll();
  all[key] = { channelId, messageId };
  saveAll(all);
  return true;
}

// Find a bot-posted panel message in a channel by its embed title,
// scanning the most recent messages. Returns the message or null.
async function findPanelMessage(channel, authorId, title) {
  try {
    const msgs = await channel.messages.fetch({ limit: 25 });
    for (const m of msgs.values()) {
      if (m.author && m.author.id !== authorId) continue;
      if ((m.embeds || []).some((e) => e.title === title)) return m;
    }
  } catch { /* unreadable channel: no panel found */ }
  return null;
}

module.exports = { postOrEdit, postOrEditMany, seedRecord, setRecord, findPanelMessage, recordFor };
