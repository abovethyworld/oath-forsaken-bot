// Job scheduling helpers (audit B12, B36, B40).
//
// - isDue / staleJobs: pure functions over lastOk timestamps, so the
//   scheduler's decisions can be tested without a clock or a client.
// - createDueScheduler: runs any due-based job whose lastOk (kept in
//   data/job-status.json by job-status.js) is older than its period.
//   Called at boot and every 10 minutes, so a restart never resets a
//   daily job's clock.
// - collectConfigIds / probeConfig: boot-time check that every channel
//   and role id in config (including ids inside copy strings) resolves.
//   runConfigProbe also flags a diverged legacy guide shadow copy
//   (data/guide-content.json) in the same Bot Health post.

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DUE_CHECK_MS = 10 * 60 * 1000;

// A job is due when it has never succeeded (no usable lastOk) or its
// last success is at least one period old.
function isDue(lastOk, periodMs, now = Date.now()) {
  const t = typeof lastOk === 'number' ? lastOk : Date.parse(lastOk);
  if (!Number.isFinite(t)) return true;
  return now - t >= periodMs;
}

// Names of jobs whose lastOk is older than 2x their period. A job that
// has never recorded a success is not reported (it has had no chance
// to run yet; the due scheduler picks it up).
function staleJobs(status, periods, now = Date.now()) {
  const stale = [];
  for (const [name, periodMs] of Object.entries(periods)) {
    const rec = (status && status[name]) || {};
    const t = Date.parse(rec.lastOk);
    if (Number.isFinite(t)) {
      if (now - t > 2 * periodMs) stale.push(name);
      continue;
    }
    // Never succeeded: judge by the failure streak instead. A job
    // failing since its first deploy has no lastOk to age, and the
    // old rule skipped it forever. A job with no record at all (not
    // yet run since boot) is not stale.
    const f = Date.parse(rec.firstFail);
    if (Number.isFinite(f) && now - f > 2 * periodMs) stale.push(name);
  }
  return stale;
}

// table: [{ name, periodMs, fn, sync?, label? }]. run/runSync are the
// index.js wrappers (job-status tracking + Bot Health on failure).
function createDueScheduler({ table, run, runSync, readStatus, now = () => Date.now() }) {
  const running = new Set();
  // The running set is shareable (fix pass): the startup sweep in
  // index.js runs several of the same jobs outside the scheduler,
  // and a long sweep could otherwise overlap the scheduler's own
  // first tick of the same job. acquire/release let the sweep hold
  // a job's slot while it runs it.
  function acquire(name) {
    if (running.has(name)) return false;
    running.add(name);
    return true;
  }
  function release(name) {
    running.delete(name);
  }
  async function runJob(job) {
    if (!acquire(job.name)) return false;
    try {
      if (job.sync) runSync(job.name, job.fn, job.label);
      else await run(job.name, job.fn, job.label);
    } finally {
      release(job.name);
    }
    return true;
  }
  async function runDue() {
    const status = readStatus();
    const due = table.filter((j) => isDue(status[j.name] && status[j.name].lastOk, j.periodMs, now()));
    const ran = [];
    for (const job of due) {
      if (await runJob(job)) ran.push(job.name);
    }
    return ran;
  }
  function start() {
    const timer = setInterval(() => { runDue().catch((e) => console.error('[jobs] due check failed:', e.message)); }, DUE_CHECK_MS);
    if (typeof timer.unref === 'function') timer.unref();
    return timer;
  }
  return { runDue, runJob, start, acquire, release };
}

// ─── Config id probe (B40) ──────────────────────────────────────────
const SNOWFLAKE = /^\d{17,20}$/;

// Classify a config path ('.teams.activityRoles.toa') as role,
// channel or user by its key names. Emoji, message and guild ids are
// skipped. Order matters (B40 addendum): a *userId(s) key is a user id
// even when the key also says "thread" (.modmail.threadAddExcludedUserIds
// holds user ids, not threads); anything under `channels` is a channel, and
// a threadId / *thread* / *channel* key is a thread/channel even when an
// earlier segment says "role" (.roleSync.threadId); only then do
// role/roles/rankIds-style paths count as roles.
function classifyPath(p) {
  if (/emoji|message|msg|guildid/i.test(p)) return null;
  const last = p.replace(/\[\]$/g, '').split('.').pop().replace(/\[\]/g, '');
  if (/userid/i.test(last)) return 'user';
  if (/^\.channels(\.|$)/.test(p)) return 'channel';
  if (/thread|channel|categor/i.test(last) || /thread/i.test(p) || /newmembervisible/i.test(p)) return 'channel';
  if (/role|rankids/i.test(p)) return 'role';
  return null;
}

// An exclusion-list path (threadAddExcludedUserIds, excludeUserIds):
// the ids there are people a flow must NOT act on. An entry naming
// someone who is not currently a guild member is harmless - the
// exclusion only matters when they are present - so the probe must
// not warn about it (Dec 14, 2026: both Nick accounts left the guild
// and their exclusion entries posted a boot warning every restart).
function isExclusionPath(p) {
  return /exclud/i.test(p);
}

// Returns { channels, roles, users: Map(id -> [where]),
// excludedOnlyUsers: Set(id) } - the set holds user ids whose every
// appearance is under an exclusion-list path.
function collectConfigIds(cfg) {
  const channels = new Map();
  const roles = new Map();
  const users = new Map();
  const excludedOnlyUsers = new Set();
  const add = (map, id, where) => {
    if (!map.has(id)) map.set(id, []);
    const list = map.get(id);
    if (list.length < 3 && !list.includes(where)) list.push(where);
  };
  const addUser = (id, where) => {
    const first = !users.has(id);
    add(users, id, where);
    if (isExclusionPath(where)) {
      if (first) excludedOnlyUsers.add(id);
    } else {
      excludedOnlyUsers.delete(id);
    }
  };
  (function walk(o, p) {
    if (Array.isArray(o)) { o.forEach((x) => walk(x, `${p}[]`)); return; }
    if (o && typeof o === 'object') { for (const [k, v] of Object.entries(o)) walk(v, `${p}.${k}`); return; }
    if (typeof o !== 'string') return;
    if (SNOWFLAKE.test(o)) {
      const kind = classifyPath(p);
      if (kind === 'role') add(roles, o, p);
      else if (kind === 'channel') add(channels, o, p);
      else if (kind === 'user') addUser(o, p);
      return;
    }
    // Ids embedded in copy: <#channel> and <@&role> mentions.
    for (const m of o.matchAll(/<#(\d{17,20})>/g)) add(channels, m[1], `${p} (copy)`);
    for (const m of o.matchAll(/<@&(\d{17,20})>/g)) add(roles, m[1], `${p} (copy)`);
  })(cfg, '');
  return { channels, roles, users, excludedOnlyUsers };
}

// Resolves every id against the live guild. Returns the missing ones.
// Exclusion-only users who do not resolve are reported separately
// (excludedUsers): harmless, never part of the boot warning.
async function probeConfig(client, guild, cfg) {
  const { channels, roles, users, excludedOnlyUsers } = collectConfigIds(cfg);
  const missingRoles = [];
  const missingChannels = [];
  const missingUsers = [];
  const excludedUsers = [];
  await guild.roles.fetch().catch(() => null);
  for (const [id, where] of roles) {
    if (!guild.roles.cache.has(id)) missingRoles.push({ id, where });
  }
  for (const [id, where] of channels) {
    if (guild.channels.cache.has(id)) continue;
    const ch = await client.channels.fetch(id).catch(() => null);
    if (!ch) missingChannels.push({ id, where });
  }
  for (const [id, where] of users) {
    if (guild.members.cache.has(id)) continue;
    const member = await guild.members.fetch(id).catch(() => null);
    if (!member) {
      if (excludedOnlyUsers.has(id)) excludedUsers.push({ id, where });
      else missingUsers.push({ id, where });
    }
  }
  return { missingRoles, missingChannels, missingUsers, excludedUsers, checked: channels.size + roles.size + users.size };
}

function formatProbe(result) {
  const lines = [];
  const fmt = (m) => `• ${m.id} (${m.where.join(', ')})`;
  if (result.missingChannels.length) lines.push('Channels / threads that do not resolve:', ...result.missingChannels.map(fmt));
  if (result.missingRoles.length) lines.push('Roles that do not resolve:', ...result.missingRoles.map(fmt));
  if (result.missingUsers.length) lines.push('Users that do not resolve:', ...result.missingUsers.map(fmt));
  const missing = result.missingChannels.length + result.missingRoles.length + result.missingUsers.length;
  return `Config check at boot: ${missing} of ${result.checked} configured ids are missing from the server.\n${lines.join('\n')}`;
}

// The legacy guide shadow: a data/guide-content.json left over from the
// old whole-copy /panel-text writer. Nothing reads it (guide.js serves
// the bundled guide + sparse overrides), but a stale copy sitting in the
// data folder invites exactly the silent drift found on Dec 11, 2026,
// so the boot check reports it whenever its wording no longer matches
// the effective guide. A shadow that still matches is harmless and
// stays quiet; deleting the file is the fix either way.
function guideShadowReport() {
  try {
    return require('./guide/panel-text').createPanelText().shadowReport();
  } catch (e) {
    console.error('[config-probe] guide shadow check failed:', e.message);
    return null;
  }
}

function formatGuideShadow(shadow) {
  return `Guide check at boot: a leftover guide-content.json copy in the data folder differs from the bundled guide on: ${shadow.divergentPages.join(', ')}. /help does not read that copy. Fold any wording worth keeping into the bundled guide (or set it from Owner Controls -> Panel text), then delete the copy.`;
}

// One Bot Health message, only when something is missing or the guide
// shadow has diverged.
async function runConfigProbe(client, guild, cfg, alertHealth) {
  const result = await probeConfig(client, guild, cfg);
  const parts = [];
  if (result.missingChannels.length || result.missingRoles.length || result.missingUsers.length) {
    parts.push(formatProbe(result));
  }
  const shadow = guideShadowReport();
  if (shadow && shadow.exists && shadow.divergentPages.length) {
    result.guideShadow = shadow;
    parts.push(formatGuideShadow(shadow));
  }
  if (parts.length) {
    await alertHealth(client, 'config-probe', parts.join('\n'));
  }
  return result;
}

module.exports = {
  HOUR_MS,
  DAY_MS,
  DUE_CHECK_MS,
  isDue,
  staleJobs,
  createDueScheduler,
  classifyPath,
  isExclusionPath,
  collectConfigIds,
  probeConfig,
  formatProbe,
  guideShadowReport,
  formatGuideShadow,
  runConfigProbe,
};
