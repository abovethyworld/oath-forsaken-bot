// RSN Lookup: a staff thread under Bot-Commands-Staff. Staff type a Discord
// name or an RSN and the bot answers whose it is. The thread is a one-message
// search box: the user's message is deleted and the answer is written into the
// one standing embed (state.messageId). Never a reply, never a member mention.
const { ContainerBuilder, EmbedBuilder, ChannelType, MessageFlags, TextDisplayBuilder } = require('discord.js');
const path = require('node:path');
const config = require('../config');
const { ZAMORAK_RED, deleteThreadNotification, safeFetchResult } = require('../utils');
const store = require('../store');
const { pinMessage } = require('../pin-door');
const panelHeader = require('./panel-header');

const PARENT_ID = (config.rsnLookup || {}).parentChannelId;
const THREAD_NAME = 'RSN Lookup';
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'rsn-lookup.json');
const MAX_LINES = 8;

// The header picture that stands pinned above the panel (Dec 26,
// 2026, the owner's header set): shipped as a repo asset and kept
// standing by refreshPanel through the shared header door
// (src/staff/panel-header.js). Its post id rides this module's own
// state as headerPostId, beside messageId. No post stands yet, so
// there is no config seed: the door posts from the art on its
// first pass.
const HEADER_ART_FILE = path.join(__dirname, '..', '..', 'assets', 'rsn-lookup', 'Rsn-Lookup-Header-v1.png');
const HEADER_ART_NAME = 'Rsn-Lookup-Header-v1.png';

function loadState() {
  const d = store.loadJsonSafe(STATE_FILE, () => ({ threadId: null, messageId: null, headerPostId: null }), (x) => x && typeof x === 'object');
  return { threadId: d.threadId || null, messageId: d.messageId || null, headerPostId: d.headerPostId || null };
}

function saveState(state) {
  store.atomicWrite(STATE_FILE, { threadId: state.threadId || null, messageId: state.messageId || null, headerPostId: state.headerPostId || null });
}

// The Staff Hub's RSN Lookup jump reads its destination through
// this door (the Mod and Notes dashboardPostUrl shape): the panel
// post itself once its ids are stored, the thread until then,
// the parent channel as the last fallback.
function lookupPostUrl(guildId) {
  const state = loadState();
  if (state.threadId) {
    return state.messageId
      ? `https://discord.com/channels/${guildId}/${state.threadId}/${state.messageId}`
      : `https://discord.com/channels/${guildId}/${state.threadId}`;
  }
  return PARENT_ID
    ? `https://discord.com/channels/${guildId}/${PARENT_ID}`
    : `https://discord.com/channels/${guildId}`;
}

// The link store is read through its door (src/rsn-links.js): the
// B20 policy (quarantine + Bot Health alert on a corrupt file)
// lives there, not in a local copy.
function loadLinks() {
  return rsnLinks.loadLinksSafe();
}

// The shared name fold (src/rsn-links.js).
const rsnLinks = require('../rsn-links');
const layouts = require('../layouts');
function fold(s) { return rsnLinks.normRsnName(s); }

function rsnsOf(entry) {
  const out = [];
  const add = (r) => {
    if (typeof r === 'string' && r.trim() && !out.some((o) => fold(o) === fold(r))) out.push(r.trim());
  };
  if (entry && Array.isArray(entry.rsns)) entry.rsns.forEach(add);
  if (entry && typeof entry.rsn === 'string') add(entry.rsn);
  return out;
}

// Active RSN of one entry: the shared rule (src/rsn-links.js).
function activeRsnOf(entry) { return rsnLinks.activeRsnOfEntry(entry); }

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
  const lines = matches.slice(0, MAX_LINES).map((m) => {
    const head = m.activeRsn || m.matchedRsn || null;
    let line = `- **${m.displayName}** — **${head || '?'}**`;
    // The same also-list the single-match reply carries: a match
    // row names the person's accounts, not just the active one
    // (Dec 23, 2026, the full-list rule).
    const others = m.rsns.filter((r) => fold(r) !== fold(head || ''));
    if (head && others.length) line += ` · also: ${others.join(', ')}`;
    return line;
  });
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

// The standing post in the new card style (Dec 25, 2026, Surface
// 8 of the card-style run): one red container holding the panel's
// words as text, the title as the heading. The words come from
// buildPanelEmbed / buildResultEmbed, the single sources, read
// back as JSON so the two forms can never drift. This surface IS
// a standing post (one recorded, pinned message), so it converts
// the standing-post way: a pre-style post is deleted once and the
// new post takes its place and its pin; a converted post edits in
// place.
const HOUSE_RED = 0xA31621;

function payloadFromEmbed(embed) {
  const j = embed.toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`## ${j.title}\n\n${j.description}`),
  );
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

function buildPanelPayload() { return payloadFromEmbed(buildPanelEmbed()); }
function buildResultPayload(query, matches) { return payloadFromEmbed(buildResultEmbed(query, matches)); }

function isV2Message(msg) {
  return !!(msg && msg.flags && typeof msg.flags.has === 'function'
    && msg.flags.has(MessageFlags.IsComponentsV2));
}

// Send the new-style post, pin it, and point the record at it.
// Used for a fresh post, a proven-gone heal, and the one-time
// conversion of a pre-style post (whose pin carries by re-pinning
// the replacement when the old post was pinned).
async function sendStanding(thread, state, payload, wasPinned) {
  const sent = await thread.send(payload);
  if (wasPinned) await pinMessage(thread.client, sent, { key: 'rsn-lookup', label: 'the RSN Lookup post' });
  state.messageId = sent.id;
  saveState(state);
  return sent;
}

async function refreshPanel(thread, state) {
  // The header post is ensured before the panel pass (the settled
  // panels' order): adopted untouched when it stands, posted from
  // the shipped art when it is missing, pinned either way. A
  // transient header fetch ends the pass with nothing posted, so a
  // rough pass never stacks a duplicate of either post. When the
  // header had to be posted it lands below the standing panel, so
  // the panel re-posts under it below; the same re-post is owed
  // when the standing header is newer than the panel post.
  const header = await panelHeader.ensurePanelHeader({
    channel: thread,
    botId: thread.client && thread.client.user && thread.client.user.id,
    tag: 'rsn-lookup',
    artFile: HEADER_ART_FILE,
    artName: HEADER_ART_NAME,
    headerPostId: state.headerPostId || null,
    panelPostId: state.messageId || null,
    recordHeaderPostId: (id) => { const f = loadState(); f.headerPostId = id; saveState(f); state.headerPostId = id; },
  });
  if (header.unknown) {
    console.warn('[rsn-lookup] panel refresh skipped (header fetch failed, not Unknown Message).');
    return;
  }
  // The owner's stored layout (src/layouts) posts in place of the
  // built-in resting post when one stands and passes the payload
  // check. A search result still edits the post in its built-in form.
  const payload = layouts.applyPanelLayout('RSN Lookup', buildPanelPayload());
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
  if (msg && isV2Message(msg)) {
    // The header ordering rule rides the same re-post as the
    // one-time conversion below: a header posted this pass, or
    // standing below the panel, puts the fresh panel under the
    // header (and pins it, so the pair stands pinned in order).
    if (!header.posted && !panelHeader.headerBelowPanel(header.msg, msg)) {
      await msg.edit(payload);
      return;
    }
    await msg.delete().catch(() => {});
    await sendStanding(thread, state, payload, true);
    return;
  }
  if (msg) {
    // One-time conversion: a pre-style post cannot take the new
    // style by edit, so it is deleted once and replaced.
    await msg.delete().catch(() => {});
    await sendStanding(thread, state, payload, true);
    return;
  }
  await sendStanding(thread, state, payload, true);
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
      state.headerPostId = null;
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
    const members = await require('../guild-cache').getMembers(message.guild);
    const byId = {};
    if (members) {
      for (const [id, m] of members.entries ? members.entries() : Object.entries(members)) {
        byId[id] = { username: m.user ? m.user.username : m.username, displayName: m.displayName };
      }
    }
    // Compute first: a failure here must not cost staff their typed message.
    const payload = buildResultPayload(query, findMatches(query, links, byId));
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
    if (standing && isV2Message(standing)) {
      await standing.edit(payload);
      return;
    }
    if (standing) {
      // One-time conversion, the same branch refreshPanel takes:
      // delete the pre-style post once and the new post takes its
      // place and its pin.
      await standing.delete().catch(() => {});
      const sent = await message.channel.send(payload);
      await pinMessage(message.client, sent, { key: 'rsn-lookup', label: 'the RSN Lookup post' });
      const fresh = loadState();
      fresh.messageId = sent.id;
      saveState(fresh);
      return;
    }
    // Heal: the standing message is proven gone (10008). This is the only send the handler ever does.
    const sent = await message.channel.send(payload);
    await pinMessage(message.client, sent, { key: 'rsn-lookup', label: 'the RSN Lookup post' });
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

module.exports = { ensureLookupThread, handleLookupMessage, handleThreadUpdate, findMatches, replyFor, buildPanelEmbed, buildResultEmbed, buildPanelPayload, buildResultPayload, refreshPanel, lookupPostUrl };
