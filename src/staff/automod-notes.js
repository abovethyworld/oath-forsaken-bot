// AutoMod → staff notes sync (Dec 26, 2026, the owner's order):
// Discord's own AutoMod posts an alert in aMod-Log
// (config.channels.automodLog) for every rule hit. This watcher
// reads those alerts and files a staff note for each BLOCK, so a
// member's record carries their blocked messages alongside the
// notes staff write by hand. Flags are not filed: a flag is a
// borderline word that may be innocent, so it stays a live alert
// in the channel for staff to judge, never a record entry.
//
// How an alert reads (Discord's own shape): a message of type
// AUTO_MODERATION_ACTION (24) in the alert channel, authored by
// the member who triggered the rule, carrying one embed of type
// auto_moderation_message whose fields are key-value pairs —
// rule_name, decision_outcome ("blocked" or "flagged"), and the
// matched content. The content is never read into the note: the
// alert post in aMod-Log holds it for staff who need it, and the
// note names only the rule and the date, so the record stays a
// clean system entry.
//
// The decision, in order: the alert's own decision_outcome when
// Discord states it; otherwise the rule's actions, read live
// from the guild (a rule carrying a block action blocks; an
// alert-only rule only flags). An unknown rule files nothing —
// the sync never guesses a block into a member's record.
//
// Filing goes through the notes module's system door
// (notes.fileSystemNote): the same store and nothing else (no
// note posts a channel copy since Dec 26, 2026), authored
// "AutoMod" so the note reads as a system record, not a staffer's
// words. Nothing pings and nothing reaches the member. Staff
// members are never noted by this door: exempt members should
// never alert at all, and one who somehow does is handled in the
// open, not filed.
//
// Once only: an alert files at most one note. The module keeps a
// small state file (data/automod-notes.json): the time the
// watcher first armed (alerts older than that are never filed,
// so the channel's standing backlog stays history) and the ids
// of the alerts already handled, capped at the newest 500.
// Message-create does not replay history, so a restart offers
// nothing old; the seen ids cover a resumed session's repeats.
const path = require('node:path');
const { MessageType, AutoModerationActionType } = require('discord.js');
const config = require('../config');
const store = require('../store');
const { isStaff } = require('../utils');
const notes = require('./notes');

const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'automod-notes.json');
const SEEN_CAP = 500;
const RULES_TTL_MS = 10 * 60 * 1000;
const ID_RE = /^\d{17,20}$/;

// ─── State ──────────────────────────────────────────────────────
function emptyState() {
  return { armedAt: 0, seen: [] };
}

function validState(d) {
  return d && typeof d === 'object' && Number.isFinite(d.armedAt)
    && Array.isArray(d.seen);
}

function loadState() {
  const d = store.loadJsonSafe(STATE_FILE, emptyState, validState);
  return validState(d) ? d : emptyState();
}

function saveState(s) {
  store.atomicWrite(STATE_FILE, s);
}

let state = null;

// Arm the watcher (called once at startup): load the standing
// state, and on the first arm ever, stamp the watermark so only
// alerts from this moment on can ever file.
function armAutomodNotes(now = Date.now()) {
  state = loadState();
  if (!state.armedAt) {
    state.armedAt = now;
    saveState(state);
  }
  return state;
}

function watcherState() {
  return state;
}

function resetAutomodNotesForTests() {
  state = null;
  rulesCache = { at: 0, byName: null };
}

function markSeen(id) {
  if (!id || !state) return;
  if (!state.seen.includes(id)) state.seen.push(id);
  if (state.seen.length > SEEN_CAP) state.seen = state.seen.slice(-SEEN_CAP);
  saveState(state);
}

// ─── Alert parsing ──────────────────────────────────────────────
function fieldMapOf(embed) {
  const map = {};
  const fields = embed && Array.isArray(embed.fields) ? embed.fields : [];
  for (const f of fields) {
    if (f && typeof f.name === 'string') map[f.name.toLowerCase()] = String(f.value ?? '');
  }
  return map;
}

// Read one message as an AutoMod alert: { userId, ruleName,
// outcome } or null when the message is not one. The member is
// the message's author (Discord authors an alert by the member
// who triggered the rule); the matched content is never touched.
function parseAutomodAlert(message) {
  if (!message || typeof message !== 'object') return null;
  const embeds = Array.isArray(message.embeds) ? message.embeds : [];
  const embed = embeds.find((e) => e && (e.type === 'auto_moderation_message'
    || (Array.isArray(e.fields) && e.fields.some((f) => f
      && (f.name === 'rule_name' || f.name === 'decision_outcome'))))) || null;
  const isAlertType = message.type === MessageType.AutoModerationAction;
  if (!isAlertType && !embed) return null;
  const e = embed || embeds[0] || null;
  const fields = fieldMapOf(e);
  let ruleName = (fields.rule_name || '').trim() || null;
  const outcome = (fields.decision_outcome || '').trim() || null;
  let userId = message.author && ID_RE.test(String(message.author.id || ''))
    ? String(message.author.id)
    : null;
  if (e && Array.isArray(e.fields)) {
    // Rendered-field fallback: some surfaces name the fields in
    // words (Rule / User) instead of the wire keys.
    for (const f of e.fields) {
      if (!f || typeof f.name !== 'string') continue;
      if (!ruleName && /^rule$/i.test(f.name)) ruleName = String(f.value || '').trim() || null;
      if (!userId && /^(user|member)$/i.test(f.name)) {
        const m = String(f.value || '').match(/(\d{17,20})/);
        if (m) userId = m[1];
      }
    }
  }
  if (!ruleName || !userId) return null;
  return { userId, ruleName, outcome };
}

// ─── The guild's rules, by name ─────────────────────────────────
// name → true when the rule carries a block action. Cached for
// ten minutes; an unknown name forces one fresh read before the
// caller gives up on it.
let rulesCache = { at: 0, byName: null };

async function blockingByName(guild, force = false) {
  const now = Date.now();
  if (!force && rulesCache.byName && now - rulesCache.at < RULES_TTL_MS) return rulesCache.byName;
  const byName = new Map();
  const manager = guild && guild.autoModerationRules;
  const rules = manager && typeof manager.fetch === 'function'
    ? await manager.fetch().catch(() => null)
    : null;
  if (rules && typeof rules.forEach === 'function') {
    rules.forEach((rule) => {
      if (!rule || typeof rule.name !== 'string') return;
      const actions = Array.isArray(rule.actions) ? rule.actions : [];
      byName.set(rule.name, actions.some((a) => a && a.type === AutoModerationActionType.BlockMessage));
    });
  }
  rulesCache = { at: now, byName };
  return byName;
}

// true / false, or null when the guild has no rule by that name.
async function ruleBlocks(guild, ruleName) {
  let byName = await blockingByName(guild);
  if (!byName.has(ruleName)) byName = await blockingByName(guild, true);
  return byName.has(ruleName) ? byName.get(ruleName) : null;
}

// ─── The note ───────────────────────────────────────────────────
function noteTextFor(ruleName, at) {
  const date = new Date(at).toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York',
  });
  const channelId = config.channels && config.channels.automodLog;
  const where = channelId ? ` The alert post stands in <#${channelId}>.` : '';
  return `AutoMod blocked a message under the rule "${ruleName}" on ${date}.${where}`;
}

async function defaultGetMember(message, userId) {
  if (message.member && message.member.id === userId) return message.member;
  const members = message.guild && message.guild.members;
  if (!members) return null;
  if (members.cache && typeof members.cache.get === 'function') {
    const cached = members.cache.get(userId);
    if (cached) return cached;
  }
  if (typeof members.fetch === 'function') return members.fetch(userId).catch(() => null);
  return null;
}

// ─── The watcher ────────────────────────────────────────────────
// Answers a short status word (used by the tests and the logs):
// filed | skipped-flag | skipped-staff | skipped-old |
// skipped-seen | unknown-rule | ignored | failed.
async function handleAutomodAlertMessage(message, deps = {}) {
  try {
    if (!message || !message.guild) return 'ignored';
    const channelId = config.channels && config.channels.automodLog;
    if (!channelId) return 'ignored';
    const here = message.channelId || (message.channel && message.channel.id);
    if (here !== channelId) return 'ignored';
    const alert = parseAutomodAlert(message);
    if (!alert) return 'ignored';
    if (!state) armAutomodNotes();
    const created = Number.isFinite(message.createdTimestamp) ? message.createdTimestamp : Date.now();
    if (created < state.armedAt) return 'skipped-old';
    if (state.seen.includes(message.id)) return 'skipped-seen';
    const selfId = message.client && message.client.user && message.client.user.id;
    if (selfId && alert.userId === selfId) {
      markSeen(message.id);
      return 'ignored';
    }
    let blocked;
    if (alert.outcome) {
      blocked = /^blocked$/i.test(alert.outcome);
    } else {
      const rb = deps.ruleBlocks || ruleBlocks;
      blocked = await rb(message.guild, alert.ruleName);
      if (blocked === null || blocked === undefined) return 'unknown-rule';
    }
    if (!blocked) {
      markSeen(message.id);
      return 'skipped-flag';
    }
    const getMember = deps.getMember || defaultGetMember;
    const member = await getMember(message, alert.userId);
    if (member && isStaff(member)) {
      markSeen(message.id);
      return 'skipped-staff';
    }
    markSeen(message.id);
    const fileNote = deps.fileNote || notes.fileSystemNote;
    const note = await fileNote({
      guild: message.guild,
      userId: alert.userId,
      authorTag: 'AutoMod',
      text: noteTextFor(alert.ruleName, created),
    });
    return note ? 'filed' : 'failed';
  } catch (e) {
    console.error('[automod-notes] alert handling failed:', e.message);
    return 'failed';
  }
}

module.exports = {
  handleAutomodAlertMessage,
  parseAutomodAlert,
  noteTextFor,
  armAutomodNotes,
  watcherState,
  blockingByName,
  ruleBlocks,
  STATE_FILE,
  resetAutomodNotesForTests,
};
