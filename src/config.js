// Loads and lightly validates config.json. Fails fast with a clear message
// if something is missing, instead of crashing mid-command.
const fs = require('node:fs');
const path = require('node:path');

const configPath = path.join(__dirname, '..', 'config.json');

let config;
try {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (err) {
  console.error(`\nCould not read config.json: ${err.message}`);
  console.error('Make sure config.json exists next to package.json and is valid JSON.\n');
  process.exit(1);
}

// User IDs live in the environment, never in the committed config
// (Dec 23, 2026, fix-all round 2): config.json is public-repo
// material, so the six member-keyed values below are deleted from
// the parsed config on load and read from env instead. Code keeps
// reading the same config paths (config.reminders.pingUserId and
// friends); with the env unset the keys are simply absent and every
// reader falls back cleanly (no ping, no exclusions, no owner).
//   REMINDERS_PING_USER_ID                -> reminders.pingUserId
//   REMINDERS_EXCLUDE_USER_IDS            -> reminders.excludeUserIds (comma-separated)
//   MODMAIL_OWNER_USER_ID                 -> modmail.ownerUserId
//   MODMAIL_THREAD_ADD_EXCLUDED_USER_IDS  -> modmail.threadAddExcludedUserIds (comma-separated)
//   COMP_REMINDERS_PING_USER_ID           -> compReminders.pingUserId
//   DROPTRACKER_USER_ID                   -> droptrackerUserId
const idList = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
if (config.reminders) {
  delete config.reminders.pingUserId;
  delete config.reminders.excludeUserIds;
  if (process.env.REMINDERS_PING_USER_ID) config.reminders.pingUserId = process.env.REMINDERS_PING_USER_ID.trim();
  const ex = idList(process.env.REMINDERS_EXCLUDE_USER_IDS);
  if (ex.length) config.reminders.excludeUserIds = ex;
}
if (config.modmail) {
  delete config.modmail.ownerUserId;
  delete config.modmail.threadAddExcludedUserIds;
  if (process.env.MODMAIL_OWNER_USER_ID) config.modmail.ownerUserId = process.env.MODMAIL_OWNER_USER_ID.trim();
  const ex = idList(process.env.MODMAIL_THREAD_ADD_EXCLUDED_USER_IDS);
  if (ex.length) config.modmail.threadAddExcludedUserIds = ex;
}
if (config.compReminders) {
  delete config.compReminders.pingUserId;
  if (process.env.COMP_REMINDERS_PING_USER_ID) config.compReminders.pingUserId = process.env.COMP_REMINDERS_PING_USER_ID.trim();
}
delete config.droptrackerUserId;
if (process.env.DROPTRACKER_USER_ID) config.droptrackerUserId = process.env.DROPTRACKER_USER_ID.trim();

const looksPlaceholder = (v) => typeof v !== 'string' || v.includes('PASTE_');

const problems = [];
if (looksPlaceholder(config.guildId)) problems.push('config.guildId is not set');
for (const [name, id] of Object.entries(config.channels || {})) {
  if (looksPlaceholder(id)) problems.push(`config.channels.${name} is not set`);
}
for (const panel of config.rolePanels || []) {
  for (const btn of panel.buttons || []) {
    if (looksPlaceholder(btn.roleId)) problems.push(`role panel "${panel.title}" button "${btn.label}" has no roleId`);
  }
}
// config.tickets: panelChannelId is the Contact Staff channel (the
// panel; conversation threads lived there from merge session 2
// until Dec 26, 2026, when they moved under the Modmail channel,
// config.modmail.parentChannelId);
// logChannelId is read by the join log. categoryId was removed on
// Dec 20, 2026 (merge session 2): nothing read it but this check (the
// only other mention was the one-shot server setup writer,
// tools/one-shot/setup-structure.js). The old one-button panel keys
// (title, description, buttonLabel, introMessage, banner) went the
// same day - read by nothing. applyPingRoleId stays: recruit.js and
// the join flow read it. acceptPingRoleId was removed on Dec 28,
// 2026: the member-acceptance ping it fed was retired by owner order
// the same day, and nothing reads the key.
const t = config.tickets || {};
for (const [name, id] of Object.entries({
  panelChannelId: t.panelChannelId,
  logChannelId: t.logChannelId,
})) {
  if (looksPlaceholder(id)) problems.push(`config.tickets.${name} is not set`);
}
// B39: one roles block. Every member/staff role read comes from here.
const rl = config.roles || {};
for (const name of ['member', 'iron', 'main', 'guest', 'friend', 'owner']) {
  if (looksPlaceholder(rl[name])) problems.push(`config.roles.${name} is not set`);
}
if (!Array.isArray(rl.staff) || rl.staff.length === 0) problems.push('config.roles.staff must be a non-empty list');
for (const rid of rl.staff || []) {
  if (looksPlaceholder(rid)) problems.push('config.roles.staff has an unset role');
}
// staffNoPing (Dec 26, 2026): staff roles no ping may name. Optional;
// when present it must be a list of real role ids, each one on the
// staff list (a no-ping entry that is not staff is a config mistake).
if (rl.staffNoPing !== undefined) {
  if (!Array.isArray(rl.staffNoPing)) problems.push('config.roles.staffNoPing must be a list');
  for (const rid of rl.staffNoPing || []) {
    if (looksPlaceholder(rid)) problems.push('config.roles.staffNoPing has an unset role');
    else if (!(rl.staff || []).map(String).includes(String(rid))) problems.push('config.roles.staffNoPing names a role that is not on the staff list');
  }
}
const cal = config.calendar || {};
// The calendar's old eventsChannelId pointer was retired Jan 2,
// 2027: its channel was deleted in the Jan 1 channel pass and no
// code read the field. The timezone is the calendar's only
// required setting now.
if (!cal.timezone) problems.push('config.calendar.timezone is not set');
// Comp recap deck: the two achievement gallery channels it reads.
// Either may be null (that slide is left out); a set value must be
// a channel id, never a placeholder.
const wr = config.wrappedRecap || {};
for (const name of ['lootTrackerChannelId', 'sacrificesChannelId']) {
  const v = wr[name];
  if (v != null && !(typeof v === 'string' && /^\d{17,20}$/.test(v))) {
    problems.push(`config.wrappedRecap.${name} must be a channel id or null`);
  }
}
const sen = config.seniority || {};

// The sync assigns roles from seniorityRanks while rank-up stories mention
// roles from seniority.rankIds, so the two lists must name the same roles.
const rankIdValues = new Set(Object.values(sen.rankIds || {}));
const bracketIds = new Set((config.seniorityRanks || []).map((r) => r.roleId));
for (const id of bracketIds) {
  if (!rankIdValues.has(id)) problems.push('config.seniority.rankIds is missing a roleId from config.seniorityRanks');
}
const rankIdExtras = [...rankIdValues].filter((id) => !bracketIds.has(id));
if (rankIdExtras.length > 0) problems.push('config.seniority.rankIds has roleIds not in config.seniorityRanks');

// Validate seniority rank brackets: must be sorted, non-overlapping, no gaps at start
const ranks = [...(config.seniorityRanks || [])].sort((a, b) => a.minMonths - b.minMonths);
if (ranks.length > 0) {
  for (const r of ranks) {
    if (!Number.isFinite(r.minMonths)) {
      problems.push(`config.seniorityRanks "${r.name}" minMonths (${r.minMonths}) is not a number`);
    }
  }
  if (ranks[0].minMonths !== 0) {
    problems.push(`config.seniorityRanks: first bracket must start at minMonths 0 (got ${ranks[0].minMonths})`);
  }
  for (let i = 1; i < ranks.length; i++) {
    if (ranks[i].minMonths <= ranks[i - 1].minMonths) {
      problems.push(`config.seniorityRanks: "${ranks[i].name}" minMonths (${ranks[i].minMonths}) overlaps "${ranks[i-1].name}" (${ranks[i-1].minMonths})`);
    }
  }
  const seenIds = new Set();
  for (const r of ranks) {
    if (looksPlaceholder(r.roleId)) problems.push(`config.seniorityRanks "${r.name}" has no roleId`);
    if (seenIds.has(r.roleId)) problems.push(`config.seniorityRanks: duplicate roleId ${r.roleId}`);
    seenIds.add(r.roleId);
  }
}

// B39 aliases, derived from config.roles at load (never stored in config.json):
//  - recruit.types.{iron,main,guest}.roleId: the type objects are iterated
//    generically (t.roleId) by recruit/tickets/not-in-clan and read by suites.
//  - tickets.staffRoleIds: read by test/integration-tests.js and
//    test/refactor-tests.js, which are outside this job's touch list.
if (problems.length === 0) {
  const types = (config.recruit && config.recruit.types) || {};
  for (const k of ['iron', 'main', 'guest']) if (types[k]) types[k].roleId = rl[k];
  config.tickets = config.tickets || {};
  config.tickets.staffRoleIds = rl.staff;
}

if (problems.length > 0) {
  console.error('\nConfig problems found (edit config.json):');
  for (const p of problems) console.error(`  - ${p}`);
  console.error('');
  process.exit(1);
}

// Officer-edited panel wording (data/panel-text.json) overlays the baked
// config. Re-read when the file changes, so edits land without a restart.
try {
  const panelText = require('./guide/panel-text').createPanelText();
  panelText.refresh(config);
  setInterval(() => {
    try { panelText.refresh(config); } catch (e) { console.error('[panel-text] refresh failed:', e.message); }
  }, 10000).unref();
} catch (e) {
  console.error('[panel-text] overrides not applied:', e.message);
}

module.exports = config;
