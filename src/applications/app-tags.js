// Application auto-marking (the owner, Dec 22, 2026: "It should auto
// mark"). Staff never tag application posts by hand; the bot applies
// the Applications forum's tags itself:
//
//   - a thread the flow opens gets the New tag;
//   - when a decision completes (recruit's markThreadDecisionDone,
//     the one point every decision path passes through: panel
//     approve / deny, deny-with-reason, an approval re-marked as a
//     denial because the applicant left, and the departed-applicant
//     close), the tag swaps to Approved or Denied to match;
//   - a one-time backfill at startup marks the threads already in
//     the forum from the applications store, then stamps the store
//     so it never runs again.
//
// Tag ids are always resolved from the forum channel's own tag list
// at runtime, never hardcoded. A missing forum, a missing tag, or a
// failed tag call is logged and skipped: tagging must never break an
// application or a decision.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const APPS_DATA_FILE = path.join(__dirname, '..', '..', 'data', 'applications.json');
const STAMP_KEY = '__automarkBackfillAt';

// The forum tag each flow state carries. Anything else (superseded,
// a stale duplicate closed without a verdict) has no tag: the forum
// carries only New / Approved / Denied.
function tagNameFor(state) {
  if (state === 'new') return 'New';
  if (state === 'approve') return 'Approved';
  if (state === 'deny') return 'Denied';
  return null;
}

// The id of a named tag on the forum, or null. availableTags is a
// plain array on a fetched channel; tolerate a Collection too.
function resolveTagId(forum, name) {
  if (!forum || !name) return null;
  const tags = Array.isArray(forum.availableTags)
    ? forum.availableTags
    : (forum.availableTags && typeof forum.availableTags.values === 'function' ? [...forum.availableTags.values()] : []);
  const hit = tags.find((t) => t && t.name === name);
  return hit ? hit.id : null;
}

// The forum a thread belongs to: the cached parent when Discord
// provides it, else a fetch by parent id. Null when unreachable.
async function forumOf(thread) {
  if (!thread) return null;
  if (thread.parent && thread.parent.availableTags) return thread.parent;
  if (thread.parentId && thread.guild && thread.guild.channels && typeof thread.guild.channels.fetch === 'function') {
    return await thread.guild.channels.fetch(thread.parentId).catch(() => null);
  }
  return null;
}

// Set the thread's one tag for the given flow state ('new',
// 'approve', 'deny'). Returns true when the tag was applied,
// 'already' when the thread already carries exactly it, and false
// when the state has no tag or anything along the way was missing
// or failed. Never throws.
//
// Discord refuses tag edits on an archived thread, and decided
// application threads are archived (by the decision itself, before
// the completion mark lands), so an archived thread is unarchived
// for the tag call and put back exactly as it was found.
async function applyApplicationTag(thread, state) {
  try {
    const name = tagNameFor(state);
    if (!name || !thread) return false;
    const forum = await forumOf(thread);
    const tagId = resolveTagId(forum, name);
    if (!tagId) {
      console.log(`[app-tags] no "${name}" tag on the applications forum; skipping the tag for thread ${thread.id}`);
      return false;
    }
    const current = Array.isArray(thread.appliedTags) ? thread.appliedTags : [];
    if (current.length === 1 && String(current[0]) === String(tagId)) return 'already';
    const wasArchived = thread.archived === true && typeof thread.setArchived === 'function';
    if (wasArchived) await thread.setArchived(false);
    await thread.setAppliedTags([tagId]);
    if (wasArchived) {
      await thread.setArchived(true).catch((e) => console.error(`[app-tags] tag landed on thread ${thread.id} but re-archiving failed:`, e.message));
    }
    return true;
  } catch (err) {
    console.error(`[app-tags] could not tag thread ${thread && thread.id}:`, err.message);
    return false;
  }
}

// The thread -> state map the backfill works from: every submitted
// record's thread starts as New; a decided mark on top of it wins
// (approve / deny); a superseded mark takes the thread OUT (a stale
// duplicate is left exactly as it is). A decided thread whose
// application record is already gone still counts: the mark is the
// record of its decision.
function buildBackfillStates(data, guildId) {
  const states = new Map();
  const guild = (data && data[guildId]) || {};
  for (const [userId, rec] of Object.entries(guild)) {
    if (userId.startsWith('__')) continue;
    if (rec && rec.channelId && rec.submitted === true) states.set(String(rec.channelId), 'new');
  }
  const decided = guild.__decided || {};
  for (const [threadId, mark] of Object.entries(decided)) {
    if (!mark) continue;
    if (mark.decision === 'approve' || mark.decision === 'deny') states.set(String(threadId), mark.decision);
    else if (mark.decision === 'superseded') states.delete(String(threadId));
  }
  return states;
}

function readAppsDataFile() {
  try {
    return JSON.parse(fs.readFileSync(APPS_DATA_FILE, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

// One-time backfill, run as a startup step. deps are the test seams;
// production passes only the client. Returns the counts either way.
async function reconcileApplicationTags(client, deps = {}) {
  const counts = { new: 0, approved: 0, denied: 0, already: 0, missed: 0, skipped: null };
  try {
    const guildId = deps.guildId || config.guildId;
    const readAppsData = deps.readAppsData || readAppsDataFile;
    const data = readAppsData() || {};
    const guild = data[guildId] || {};
    if (guild[STAMP_KEY]) { counts.skipped = 'already done'; return counts; }

    const forum = deps.fetchForum
      ? await deps.fetchForum()
      : (client && client.channels ? await client.channels.fetch(config.recruit.applicationsChannelId).catch(() => null) : null);
    if (!forum) { counts.skipped = 'no forum'; console.log('[app-tags] backfill skipped: the applications forum could not be read'); return counts; }
    for (const state of ['new', 'approve', 'deny']) {
      if (!resolveTagId(forum, tagNameFor(state))) {
        counts.skipped = 'tags missing';
        console.log(`[app-tags] backfill skipped: the applications forum is missing the "${tagNameFor(state)}" tag`);
        return counts;
      }
    }

    const fetchThread = deps.fetchThread || (async (id) => (client && client.channels ? await client.channels.fetch(id).catch(() => null) : null));
    const states = buildBackfillStates(data, guildId);
    for (const [threadId, state] of states) {
      const thread = await fetchThread(threadId);
      if (!thread || typeof thread.isThread !== 'function' || !thread.isThread()) { counts.missed++; continue; }
      // A fetched thread's parent is the channel it was fetched
      // under only when the cache cooperates; pin the forum the
      // backfill already resolved so tag ids always come from it.
      if (!thread.parent) thread.parent = forum;
      const r = await applyApplicationTag(thread, state);
      if (r === 'already') counts.already++;
      else if (r === true) counts[state === 'new' ? 'new' : state === 'approve' ? 'approved' : 'denied']++;
      else counts.missed++;
    }

    guild[STAMP_KEY] = Date.now();
    data[guildId] = guild;
    if (deps.writeStamp) deps.writeStamp(data);
    else store.atomicWrite(APPS_DATA_FILE, data);
    console.log(`[app-tags] backfill done: ${counts.new} New, ${counts.approved} Approved, ${counts.denied} Denied, ${counts.already} already right, ${counts.missed} missed`);
    return counts;
  } catch (err) {
    console.error('[app-tags] backfill failed:', err.message);
    counts.skipped = 'failed';
    return counts;
  }
}

module.exports = { tagNameFor, resolveTagId, applyApplicationTag, buildBackfillStates, reconcileApplicationTags, STAMP_KEY };
