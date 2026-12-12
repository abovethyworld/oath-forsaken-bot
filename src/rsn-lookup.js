// RSN Lookup: a staff thread under Bot-Commands-Staff. Staff type a Discord
// name or an RSN and the bot answers whose it is. The thread is a one-message
// search box: the user's message is deleted and the answer is written into the
// one standing embed (state.messageId). Never a reply, never a member mention.
const { EmbedBuilder, ChannelType } = require('discord.js');
const path = require('node:path');
const config = require('./config');
const { ZAMORAK_RED, deleteThreadNotification, safeFetchResult } = require('./utils');
const store = require('./store');

const PARENT_ID = (config.rsnLookup || {}).parentChannelId;
const THREAD_NAME = 'RSN Lookup';
const LINKS_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');
const STATE_FILE = path.join(__dirname, '..', 'data', 'rsn-lookup.json');
const MAX_LINES = 8;

function loadState() {
  const d = store.loadJsonSafe(STATE_FILE, () => ({ threadId: null, messageId: null }), (x) => x && typeof x === 'object');
  return { threadId: d.threadId || null, messageId: d.messageId || null };
}

function saveState(state) {
  store.atomicWrite(STATE_FILE, { threadId: state.threadId || null, messageId: state.messageId || null });
}

function loadLinks() {
  const d = store.loadJsonSafe(LINKS_FILE, () => ({}));
  return d && typeof d === 'object' ? d : {};
}

// Same folding as membership.normName / cc-checklist rsnKey.
function fold(s) {
  return String(s || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

function rsnsOf(entry) {
  const out = [];
  const add = (r) => {
    if (typeof r === 'string' && r.trim() && !out.some((o) => fold(o) === fold(r))) out.push(r.trim());
  };
  if (entry && Array.isArray(entry.rsns)) entry.rsns.forEach(add);
  if (entry && typeof entry.rsn === 'string') add(entry.rsn);
  return out;
}

// Active RSN: entry.active when it is one of entry.rsns, else rsns[0], else legacy entry.rsn.
function activeRsnOf(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const rsns = Array.isArray(entry.rsns) ? entry.rsns.filter((r) => typeof r === 'string' && r.trim()) : [];
  let rsn = null;
  if (entry.active && rsns.includes(entry.active)) rsn = entry.active;
  else if (rsns.length) rsn = rsns[0];
  else if (typeof entry.rsn === 'string') rsn = entry.rsn;
  rsn = rsn ? rsn.trim() : '';
  return rsn || null;
}

// kind ranks: 0 exact name, 1 exact RSN, 2 partial name, 3 partial RSN
function findMatches(query, links, membersById) {
  const q = fold(query);
  if (!q || !links || typeof links !== 'object') return [];
  const members = membersById || {};
  const out = [];
  for (const userId of Object.keys(links)) {
    const entry = links[userId];
    if (!entry || typeof entry !== 'object') continue;
    const member = members[userId] || null;
    const rsns = rsnsOf(entry);
    let best = null;
    const consider = (rank, rsn) => { if (!best || rank < best.rank) best = { rank, rsn }; };
    if (member) {
      for (const n of [member.username, member.displayName]) {
        const f = fold(n);
        if (!f) continue;
        if (f === q) consider(0); else if (f.includes(q)) consider(2);
      }
    }
    for (const r of rsns) {
      const f = fold(r);
      if (f === q) consider(1, r); else if (f.includes(q)) consider(3, r);
    }
    if (!best) continue;
    const active = activeRsnOf(entry);
    out.push({
      userId,
      rank: best.rank,
      kind: best.rank === 0 || best.rank === 2 ? 'name' : 'rsn',
      exact: best.rank < 2,
      matchedRsn: best.rsn || null,
      member,
      displayName: member ? (member.displayName || member.username || active || '') : (active || ''),
      activeRsn: active,
      rsns,
      entry,
    });
  }
  out.sort((a, b) => (a.exact === b.exact ? 0 : a.exact ? -1 : 1)
    || String(a.displayName).toLowerCase().localeCompare(String(b.displayName).toLowerCase()));
  return out;
}

function typeOf(entry) {
  for (const k of ['type', 'accountType']) {
    if (typeof entry[k] === 'string' && entry[k].trim()) return entry[k].trim();
  }
  return null;
}

function replyFor(query, matches) {
  const typed = String(query || '').trim();
  if (!matches || !matches.length) return `No link found for '${typed}'. They may not be linked yet.`;
  if (matches.length === 1) {
    const m = matches[0];
    if (m.kind === 'rsn') {
      if (!m.member) return `**${m.matchedRsn}** is linked, but that Discord account is not in the server.`;
      return `**${m.matchedRsn}** is **${m.displayName}** on Discord`;
    }
    let text = `**${m.displayName}** — RSN **${m.activeRsn}**`;
    const type = typeOf(m.entry);
    if (type) text += ` (${type})`;
    const others = m.rsns.filter((r) => fold(r) !== fold(m.activeRsn));
    if (others.length) text += ` · also: ${others.join(', ')}`;
    return text;
  }
  const lines = matches.slice(0, MAX_LINES).map((m) => `- **${m.displayName}** — **${m.activeRsn || m.matchedRsn || '?'}**`);
  if (matches.length > MAX_LINES) lines.push(`… and ${matches.length - MAX_LINES} more`);
  return lines.join('\n');
}

function buildPanelEmbed() {
  return new EmbedBuilder()
    .setTitle('⛧ RSN Lookup ⛧')
    .setColor(ZAMORAK_RED)
    .setDescription('Type a Discord name **or** an RSN and the bot answers here.\nCovers every linked member. If someone isn\'t linked yet, the bot says so.');
}

// Result state of the standing message: same title and colour as the resting
// panel, so only the description changes. replyFor is mention-free.
function buildResultEmbed(query, matches) {
  const text = replyFor(query, matches).slice(0, 1900);
  return new EmbedBuilder()
    .setTitle('⛧ RSN Lookup ⛧')
    .setColor(ZAMORAK_RED)
    .setDescription(`${text}\n\nType another name to search again.`);
}

async function refreshPanel(thread, state) {
  const embed = buildPanelEmbed();
  let msg = null;
  if (state.messageId) {
    const res = await safeFetchResult(thread.messages.fetch(state.messageId), 'rsn-lookup panel');
    if (res.error && !res.gone) {
      // Transient fetch failure: keep the stored id and post
      // nothing - treating it as gone posted a second standing
      // message and orphaned the original (Dec 12, 2026, the
      // panel class fix).
      console.warn('[rsn-lookup] panel refresh skipped (fetch failed, not Unknown Message).');
      return;
    }
    msg = res.value;
  }
  if (msg) {
    await msg.edit({ embeds: [embed] });
    return;
  }
  const sent = await thread.send({ embeds: [embed] });
  try { await sent.pin(); } catch { /* best effort */ }
  state.messageId = sent.id;
  saveState(state);
}

async function ensureLookupThread(client) {
  try {
    const state = loadState();
    let thread = null;
    if (state.threadId) {
      let fetchErr = null;
      try { thread = await client.channels.fetch(state.threadId); } catch (err) { fetchErr = err; }
      if (!thread && fetchErr && fetchErr.code !== 10003 && fetchErr.code !== 10008) {
        // Transient error: the stored thread may still exist.
        // Searching/creating here would fork a second lookup
        // thread and overwrite the stored ids (Dec 12, 2026).
        console.error('[rsn-lookup] thread fetch failed (transient), stored ids kept:', fetchErr.message);
        return null;
      }
      if (thread && thread.archived) await thread.setArchived(false);
    }
    if (!thread) {
      const parent = PARENT_ID ? await client.channels.fetch(PARENT_ID).catch(() => null) : null;
      if (!parent || !parent.threads) {
        console.error('[rsn-lookup] parent channel not found');
        return null;
      }
      let found = null;
      try {
        const active = await parent.threads.fetchActive();
        found = [...active.threads.values()].find((t) => t.name === THREAD_NAME) || null;
      } catch { /* fall through to archived */ }
      if (!found) {
        try {
          const archived = await parent.threads.fetchArchived({ limit: 100 });
          found = [...archived.threads.values()].find((t) => t.name === THREAD_NAME) || null;
        } catch { /* fall through to create */ }
      }
      if (!found) {
        found = await parent.threads.create({
          name: THREAD_NAME,
          autoArchiveDuration: 10080,
          type: ChannelType.PublicThread,
          reason: 'RSN Lookup staff tool',
        });
        await deleteThreadNotification(parent, found);
      }
      if (found.archived) await found.setArchived(false);
      thread = found;
      state.threadId = thread.id;
      state.messageId = null;
      saveState(state);
    }
    await refreshPanel(thread, state);
    return thread;
  } catch (err) {
    console.error('[rsn-lookup] ensure failed:', err.message);
    return null;
  }
}

async function handleLookupMessage(message) {
  try {
    if (!message || !message.author || message.author.bot) return;
    if (!message.guild) return;
    const state = loadState();
    if (!state.threadId || !message.channel || message.channel.id !== state.threadId) return;
    const query = String(message.content || '').trim();
    if (query.length < 2) return;
    const links = loadLinks();
    const members = await require('./guild-cache').getMembers(message.guild);
    const byId = {};
    if (members) {
      for (const [id, m] of members.entries ? members.entries() : Object.entries(members)) {
        byId[id] = { username: m.user ? m.user.username : m.username, displayName: m.displayName };
      }
    }
    // Compute first: a failure here must not cost staff their typed message.
    const embed = buildResultEmbed(query, findMatches(query, links, byId));
    // Best effort: a missing Manage Messages permission must not stop the lookup.
    try { await message.delete(); } catch (err) { console.error('[rsn-lookup] could not delete the lookup message:', err.message); }
    // Second layer behind handleThreadUpdate: using the thread keeps it in the sidebar.
    if (message.channel.archived) {
      try { await message.channel.setArchived(false); } catch (err) { console.error('[rsn-lookup] unarchive on use failed:', err.message); }
    }
    let standing = null;
    if (state.messageId) {
      const res = await safeFetchResult(message.channel.messages.fetch(state.messageId), 'rsn-lookup standing message');
      if (res.error && !res.gone) {
        // Transient failure: the standing message may still be
        // there. Healing here would post a duplicate and orphan
        // the original; skip this lookup instead (Dec 12, 2026).
        console.warn('[rsn-lookup] standing message fetch failed (transient), lookup skipped.');
        return;
      }
      standing = res.value;
    }
    if (standing) {
      await standing.edit({ embeds: [embed] });
      return;
    }
    // Heal: the standing message is proven gone (10008). This is the only send the handler ever does.
    const sent = await message.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    try { await sent.pin(); } catch { /* best effort */ }
    // Reload before saving, same pattern as refreshPanel's state handling.
    const fresh = loadState();
    fresh.messageId = sent.id;
    saveState(fresh);
  } catch (err) {
    console.error('[rsn-lookup] handler failed:', err.message);
  }
}

// Threads cannot be set to never archive (10080 minutes is Discord's cap), so
// when the lookup thread archives itself after a quiet week, reopen it here
// instead of waiting for the next restart.
async function handleThreadUpdate(oldThread, newThread) {
  try {
    if (!newThread || !newThread.archived) return;
    const state = loadState();
    if (!state.threadId || newThread.id !== state.threadId) return;
    await newThread.setArchived(false);
  } catch (err) {
    console.error('[rsn-lookup] unarchive on threadUpdate failed:', err.message);
  }
}

module.exports = { ensureLookupThread, handleLookupMessage, handleThreadUpdate, findMatches, replyFor, buildPanelEmbed, buildResultEmbed, refreshPanel };
