// Hall of champions for the website. Comps are created on Wise Old Man
// by staff; the bot archives the results. On the startup sweep and hourly,
// any group competition that has ended and is not yet recorded gets its
// top 3 by gained progress written to data/champions.json, which the
// site exporter publishes as the hall of champions. The same sweep also
// writes every participant's final place to data/comp-results.json,
// which the site exporter publishes for the profile Competition history
// table. Recorded entries are never rewritten, so both archives are
// append-only and cost two WOM calls per finished comp, once.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { atomicWrite, loadJsonSafe } = require('../store');
const { getGroupCompetitions, getCompetition } = require('../cards/wom');
const { DAY_MS } = require('../utils');
const { totalGainedOf, perMetricOf } = require('./competitions');

const CHAMPIONS_FILE = path.join(__dirname, '..', '..', 'data', 'champions.json');
const RESULTS_FILE = path.join(__dirname, '..', '..', 'data', 'comp-results.json');
const RANKS_FILE = path.join(__dirname, '..', '..', 'data', 'rank-holders.json');
const SENIORITY_FILE = path.join(__dirname, '..', '..', 'data', 'seniority.json');

// The seniority ranks the last seniority sync published, by Discord
// id. A title-off removal names the winner's current seniority rank
// as the rank to set them back to (Dec 22, 2026: "Says remove
// rank but doesn't say what to change them back to"). An unreadable
// or rank-less record falls back to the plain 'Remove' label.
function publishedRankMap() {
  // Read through the store namespace at call time, like the other
  // cross-module reads in this file's callers, so the read always
  // sees the store's current loader.
  const raw = require('../store').loadJsonSafe(SENIORITY_FILE, () => null, (v) => !!v && typeof v === 'object' && !Array.isArray(v));
  const out = new Map();
  for (const [userId, rec] of Object.entries((raw && raw.ranks) || {})) {
    if (rec && typeof rec.rank === 'string' && rec.rank && rec.rank !== 'None') out.set(userId, rec.rank);
  }
  return out;
}

// True while a title this person was filed for is still inside its
// 14 days, any kind. Seniority asks before filing a rank-up entry:
// while a winner title is live there is no separate entry and no
// ping - the title-off removal carries the new rank instead.
function hasLiveTitle(userId, rsns, now) {
  const { normName } = require('../membership');
  const rsnSet = new Set((rsns || []).map(normName).filter(Boolean));
  for (const entry of loadChampions()) {
    const end = endMs(entry);
    if (end == null || now >= end + TITLE_DAYS * DAY_MS) continue;
    if (userId && (entry.ccFiled || []).includes(userId)) return true;
    if (rsnSet.size) {
      const filed = new Set((entry.ccFiledRsns || []).map(normName));
      for (const r of rsnSet) if (filed.has(r)) return true;
    }
  }
  return false;
}

function loadChampions() {
  return loadJsonSafe(CHAMPIONS_FILE, () => [], Array.isArray); // B20
}

function loadResults() {
  return loadJsonSafe(RESULTS_FILE, () => [], Array.isArray); // B20
}

function nameOf(p) {
  const pl = (p && p.player) || {};
  return pl.displayName || pl.username || p.username || null;
}

// Top 3 finishers of a finished comp, by the same gained rule the live
// standings use: a multi-metric comp ranks on its "total" delta entry,
// a single-metric comp may only carry the progress block. A comp whose
// participations carry neither shape yields no winners here, and the
// caller leaves it unrecorded for a later sweep instead of archiving
// an empty card it can never fix.
function winnersOf(participations) {
  return (participations || [])
    .map((p) => ({ rsn: nameOf(p), gained: totalGainedOf(p) }))
    .filter((p) => p.rsn && p.gained > 0)
    .sort((a, b) => b.gained - a.gained)
    .slice(0, 3);
}

// A participation's gained is readable when it carries one of the three
// shapes totalGainedOf reads. totalGainedOf returns 0 both for a real
// zero gain and for an unreadable shape, so readability is checked here
// directly; a comp with no readable participation at all is left
// unrecorded for a later sweep, same as the winners rule above.
function hasGainedShape(p) {
  const deltas = Array.isArray(p && p.deltas) ? p.deltas : [];
  const total = deltas.find((x) => x && x.metric === 'total');
  if (total && total.values && typeof total.values.gained === 'number') return true;
  if (p && p.progress && typeof p.progress.gained === 'number') return true;
  if (deltas.length === 1 && deltas[0].values && typeof deltas[0].values.gained === 'number') return true;
  return false;
}

// Team links on a team competition, read defensively: the comp detail
// may carry a teams list and each participation a team name, a team
// object, or a team id. Anything unrecognised yields no team data and
// the row simply reads as a solo finish.
function teamNameOf(p, teamsById) {
  if (!p) return null;
  if (typeof p.teamName === 'string' && p.teamName) return p.teamName;
  if (p.team && typeof p.team.name === 'string' && p.team.name) return p.team.name;
  const id = p.teamId != null ? p.teamId : p.team && p.team.id;
  if (id != null && teamsById && teamsById.has(id)) return teamsById.get(id);
  return null;
}

// Every participant's final place in a finished comp, ranked by the
// same gained rule as the standings. Zero-gain members still count:
// they were in the comp, so their place is part of the field. When the
// comp ran in teams and the links resolve, each row also carries the
// team's place and the team count. Returns null when nothing in the
// payload is readable.
function resultsOf(full) {
  const participations = (full && full.participations) || [];
  if (!participations.some(hasGainedShape)) return null;
  const teamsById = new Map();
  for (const t of (full && full.teams) || []) {
    if (t && t.id != null && typeof t.name === 'string') teamsById.set(t.id, t.name);
  }
  const rows = participations
    .map((p) => ({ rsn: nameOf(p), gained: totalGainedOf(p), team: teamNameOf(p, teamsById) }))
    .filter((p) => p.rsn)
    .sort((a, b) => b.gained - a.gained);
  if (!rows.length) return null;
  const teamTotals = new Map();
  for (const r of rows) {
    if (r.team) teamTotals.set(r.team, (teamTotals.get(r.team) || 0) + r.gained);
  }
  const teamRank = new Map(
    [...teamTotals.entries()].sort((a, b) => b[1] - a[1]).map(([name], i) => [name, i + 1]),
  );
  const teamSizes = new Map();
  for (const r of rows) {
    if (r.team) teamSizes.set(r.team, (teamSizes.get(r.team) || 0) + 1);
  }
  return rows.map((r, i) => ({
    rsn: r.rsn,
    place: i + 1,
    gained: r.gained,
    team: r.team || null,
    teamPlace: r.team ? teamRank.get(r.team) : null,
    teamSize: r.team ? teamSizes.get(r.team) : null,
    teams: r.team ? teamRank.size : null,
  }));
}

// Per-metric podium. The owner's comps are judged per category: a
// multi-metric comp crowns the top 3 in EACH metric, a single-metric
// comp the top 3 in its one metric. Rules: the synthetic "total" entry
// is never a metric; gained must be > 0 (a zero never wins, even with
// fewer than 3 gainers); ties at the cut all count (everyone whose
// gained equals the 3rd place gained is in; WOM list order is not a
// tiebreaker). Per-metric gained comes from perMetricOf; a comp with
// exactly ONE metric falls back to totalGainedOf for a participation
// with no delta for that metric, so old payload shapes behave as today.
function perMetricWinnersOf(participations, metricKeys) {
  const keys = [...new Set((Array.isArray(metricKeys) ? metricKeys : []).filter((k) => k && k !== 'total'))];
  const out = {};
  for (const key of keys) {
    const rows = [];
    for (const p of participations || []) {
      const rsn = nameOf(p);
      if (!rsn) continue;
      const per = perMetricOf(p);
      const gained = typeof per[key] === 'number' ? per[key] : keys.length === 1 ? totalGainedOf(p) : 0;
      if (gained > 0) rows.push({ rsn, gained });
    }
    rows.sort((a, b) => b.gained - a.gained);
    const cut = rows.length >= 3 ? rows[2].gained : 0;
    out[key] = rows.filter((r) => r.gained >= cut);
  }
  return out;
}

// Metric keys of a comp: its metrics list, else its single metric.
// WOM sends metrics as { metric: 'woodcutting', ... } objects; stored
// entries may carry plain strings. Both shapes read the same.
function metricKeysOf(...sources) {
  for (const src of sources) {
    if (src && Array.isArray(src.metrics) && src.metrics.length) {
      const keys = src.metrics
        .map((m) => (typeof m === 'string' ? m : m && m.metric))
        .filter((k) => typeof k === 'string' && k);
      if (keys.length) return keys;
    }
  }
  for (const src of sources) if (src && src.metric) return [src.metric];
  return [];
}

// The winner set of a recorded entry: the union of every per-metric
// podium, deduped by RSN. An entry with no perMetric falls back to its
// recorded winners list.
function winnerRsnsOf(entry, normalize = (n) => String(n).toLowerCase()) {
  const lists = entry && entry.perMetric && typeof entry.perMetric === 'object'
    ? Object.values(entry.perMetric)
    : [(entry && entry.winners) || []];
  const seen = new Map();
  for (const list of lists) {
    for (const w of Array.isArray(list) ? list : []) {
      if (w && w.rsn && !seen.has(normalize(w.rsn))) seen.set(normalize(w.rsn), w.rsn);
    }
  }
  return [...seen.values()];
}

const WINNER_KINDS = {
  SOTW: /sotw|skill of the week/i,
  BOTW: /botw|boss of the week/i,
  ROTW: /rotw|raid of the week/i,
};

// The configured winner roles with their kind regex, role name and id.
function winnerKinds() {
  const out = [];
  for (const wr of Array.isArray(config.winnerRoles) ? config.winnerRoles : []) {
    const kind = String(wr.name || '').split(' ')[0].toUpperCase();
    if (WINNER_KINDS[kind]) out.push({ kind, re: WINNER_KINDS[kind], name: wr.name, roleId: wr.roleId });
  }
  return out;
}

function ownersMap(deps) {
  if (deps && deps.owners) return deps.owners;
  const { loadLinks, entryRsns, normName } = require('../membership');
  const owners = new Map();
  for (const [userId, entry] of Object.entries(loadLinks())) {
    for (const rsn of entryRsns(entry)) if (!owners.has(normName(rsn))) owners.set(normName(rsn), userId);
  }
  // B-12 guard (Dec 16, 2026): an empty links read is a FAILED read,
  // never a roster of zero. The links file always holds the clan's
  // links; if it loads empty (corrupt file quarantined, read error),
  // every winner looks unlinked and the role sync would strip every
  // winner role while the title pushes file work for nobody real.
  // Return null instead: every caller skips its sweep untouched.
  return owners.size ? owners : null;
}

// Shared bail-out for the B-12 guard: log it, alert Bot-Health once
// per throttle window, and let the caller skip without acting.
async function linksGuardTrip(client, where) {
  console.error(`Champions: ${where} skipped - RSN links read came back empty (treated as a failed read, B-12 guard).`);
  try {
    await require('../bot-health').alertHealth(client, 'champions:links-guard',
      'Champions: a sweep was skipped because the RSN links read came back empty. Winner roles and title filings were left untouched; the next sweep retries.');
  } catch {}
}

function normOf(deps) {
  return deps && deps.normName ? deps.normName : require('../membership').normName;
}

function guildOf(client) {
  return client && client.guilds && client.guilds.cache ? client.guilds.cache.get(config.guildId) : null;
}

// ---- Departed gate ------------------------------------------------------
// A comp push must never queue CC work for someone who has left
// (owner ruling, Dec 9, 2026, after the ROTW Winner title push filed
// a checklist entry + "chase the RSN link" notice for WeareODST
// half an hour after he left the server). The index itself now
// lives in src/actionable.js - the shared fire-time guard every
// automation uses - and is re-exported here under its old name so
// existing callers and tests keep working. See actionable.js for
// the definition of "gone" and the RSN-side rules.
const { buildGoneIndex: goneIndex, goneUser, goneRsn } = require('../actionable');

// Winners of an entry split into matched Discord ids and RSNs with no
// linked account.
function matchWinners(entry, owners, norm) {
  const matched = new Map(); // userId -> rsn
  const unmatched = [];
  for (const rsn of winnerRsnsOf(entry, norm)) {
    const id = owners.get(norm(rsn));
    if (id) { if (!matched.has(id)) matched.set(id, rsn); } else unmatched.push(rsn);
  }
  return { matched, unmatched };
}

// Staff notice in the CC Rank Checklist thread (never Staff-Chat, never a
// public announcement). Failure to reach the thread logs and carries on.
async function postStaffNotice(client, content, deps) {
  try {
    const thread = deps && deps.getThread
      ? await deps.getThread()
      : await require('../utils').needChannel(client, config.ccChecklist && config.ccChecklist.threadId, 'cc-checklist thread');
    if (!thread) { console.log(`Champions: staff notice not posted (thread unavailable): ${content}`); return false; }
    await thread.send({ content, allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    console.error('Champions: staff notice failed:', err.message);
    return false;
  }
}

const ROLE_DAYS = 42; // winner role window, from the comp's end
const TITLE_DAYS = 14; // clan chat title window, from the comp's end

function nowOf(deps) {
  const n = deps && deps.now;
  const v = typeof n === 'function' ? n() : n;
  return typeof v === 'number' && Number.isFinite(v) ? v : Date.now();
}

function endMs(entry) {
  const t = new Date(entry && entry.endsAt).getTime();
  return Number.isFinite(t) ? t : null;
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// Recorded entries of one kind that carry winners and a readable end.
function entriesOfKind(recorded, wk) {
  return recorded.filter((c) => c && wk.re.test(c.title || '') && (c.perMetric || (c.winners && c.winners[0])) && endMs(c) != null);
}

// Winner roles: a win holds the role for 6 weeks, the window
// [comp.endsAt, comp.endsAt + 42 days). For each kind in config.winnerRoles
// the desired holders are the matched winners (union of per-metric
// podiums) of EVERY recorded comp of that kind whose window is open, so a
// newer comp never strips an earlier winner still inside their 6 weeks, and
// someone with several wins stays in until their LATEST win lapses. Grants
// to desired holders lacking the role, removes from holders not desired
// (window lapsed, or never a recorded winner), and acts only on
// differences, so a repeat run with the same data changes and posts
// nothing. One plain staff notice per kind goes to the checklist thread
// when roles were granted or removed (lapse removals included) or a winner
// RSN has no linked account (that last one once per RSN per comp, kept on
// the entry as unmatchedNotified). A winner with no link simply waits: the
// holders are derived fresh each sweep, so the grant happens once the link
// exists and the window is still open. Time comes from deps.now (default
// Date.now()). Needs the client; without it, or without config, this skips
// quietly. Never throws. `deps` is a test seam.
async function syncWinnerRoles(client, recorded, deps = {}) {
  try {
    if (!client || !Array.isArray(config.winnerRoles) || !config.winnerRoles.length) return;
    const guild = guildOf(client);
    if (!guild) return;
    const getMembers = deps.getMembers || require('../guild-cache').getMembers;
    const members = await getMembers(guild);
    if (!members) return;
    const owners = ownersMap(deps);
    if (!owners) { await linksGuardTrip(client, 'winner role sync'); return; }
    const norm = normOf(deps);
    const now = nowOf(deps);
    const gone = goneIndex(deps);
    const save = deps.save || (() => atomicWrite(CHAMPIONS_FILE, recorded));
    for (const wk of winnerKinds()) {
      const role = wk.roleId && guild.roles.cache.get(wk.roleId);
      if (!role) continue;
      const entries = entriesOfKind(recorded, wk);
      if (!entries.length) continue;
      const wins = new Map(); // userId -> [{ entry, end }] over every recorded win
      const open = new Map(); // userId -> latest open-window win
      const unmatchedByEntry = new Map(); // entry -> RSNs to report
      for (const entry of entries) {
        const end = endMs(entry);
        const isOpen = now >= end && now < end + ROLE_DAYS * DAY_MS;
        const { matched, unmatched } = matchWinners(entry, owners, norm);
        for (const userId of matched.keys()) {
          if (!wins.has(userId)) wins.set(userId, []);
          wins.get(userId).push({ entry, end });
          if (isOpen && (!open.has(userId) || end > open.get(userId).end)) open.set(userId, { entry, end });
        }
        if (!isOpen) continue;
        // Departed gate: a winner who has left is never chased for
        // their RSN link - there is nobody to link (Dec 9, 2026).
        const list = [...unmatched].filter((r) => !goneRsn(gone, norm, r));
        for (const [userId, rsn] of matched) {
          if (!members.has(userId) && !goneUser(gone, userId)) list.push(`${rsn} (linked, not in the server)`);
        }
        if (list.length) unmatchedByEntry.set(entry, list);
      }
      const given = [];
      const removed = [];
      for (const m of members.values()) {
        const has = m.roles.cache.has(role.id);
        const want = open.has(m.id);
        if (has === want) continue;
        try {
          if (want) await m.roles.add(role.id, 'Competition winner (6 week window)');
          else await m.roles.remove(role.id, 'Winner window (6 weeks) ended');
          (want ? given : removed).push(m.id);
          console.log(`Champions: ${role.name} ${want ? 'given to' : 'removed from'} ${m.id}.`);
        } catch (err) {
          console.error(`Champions: winner role change failed for ${m.id}:`, err.message);
        }
      }
      const fresh = []; // [entry, [rsns]]
      for (const [entry, list] of unmatchedByEntry) {
        const seen = new Set(entry.unmatchedNotified || []);
        const add = list.filter((u) => !seen.has(u));
        if (add.length) fresh.push([entry, add]);
      }
      if (!given.length && !removed.length && !fresh.length) continue;
      const lines = [`${role.name} update.`];
      for (const id of given) {
        const w = open.get(id);
        lines.push(`Given to <@${id}> for "${w.entry.title}". Held for 6 weeks, until ${isoDay(w.end + ROLE_DAYS * DAY_MS)}.`);
      }
      for (const id of removed) {
        const last = (wins.get(id) || []).sort((a, b) => b.end - a.end)[0];
        lines.push(last
          ? `Removed from <@${id}>: the 6 weeks ended (last win: "${last.entry.title}", ${isoDay(last.end + ROLE_DAYS * DAY_MS)}).`
          : `Removed from <@${id}>: not a recorded winner.`);
      }
      for (const [entry, add] of fresh) {
        lines.push(`No linked Discord account for: ${add.join(', ')} ("${entry.title}"). Please chase the RSN link.`);
      }
      if (await postStaffNotice(client, lines.join('\n'), deps) && fresh.length) {
        for (const [entry, add] of fresh) entry.unmatchedNotified = [...(entry.unmatchedNotified || []), ...add];
        try { save(); } catch (err) { console.error('Champions: could not save notice state:', err.message); }
      }
    }
  } catch (err) {
    console.error('Champions: winner roles skipped:', err.message);
  }
}

// Current in-game ranks, as the friends sweep publishes them
// (src/website/friends.js writes data/rank-holders.json daily:
// [{ discordId, rank, rsn, rsns }]). A title-set entry carries the
// winner's real current rank as its old rank; only a winner who
// holds no rank files as 'None' (which the checklist renders as
// "New"). The snapshot is the FALLBACK, not the source: a winner in
// hand resolves live from their roles first (liveRankOf), and when
// neither source can speak and the snapshot itself failed to load
// (ok: false), the filing is held for a later sweep and staff get a
// notice, instead of every winner silently filing as 'None'.
// deps.rankIndex ({ byUser, byRsn, ok }) overrides the file for tests.
function loadRankIndex(deps, norm) {
  if (deps.rankIndex) {
    const r = deps.rankIndex;
    return { byUser: r.byUser || new Map(), byRsn: r.byRsn || new Map(), ok: r.ok !== false };
  }
  // The snapshot is trusted only when the file on disk really is
  // the published array: a missing file, or one that does not parse
  // as an array, means the publish never landed or was damaged, and
  // filings depending on it are held (see fileTitleSets). Checked
  // with a direct read because the store loader deliberately
  // returns an empty array for a corrupt file, which is exactly
  // the case that must not look like "nobody holds a rank".
  let ok = false;
  try {
    ok = Array.isArray(JSON.parse(fs.readFileSync(RANKS_FILE, 'utf8')));
  } catch {
    ok = false;
  }
  const empty = { byUser: new Map(), byRsn: new Map(), ok };
  let rows;
  try {
    rows = loadJsonSafe(RANKS_FILE, () => [], Array.isArray);
  } catch {
    return empty;
  }
  if (!Array.isArray(rows)) return empty;
  const byUser = new Map();
  const byRsn = new Map();
  for (const r of rows) {
    if (!r || !r.rank) continue;
    if (r.discordId) byUser.set(String(r.discordId), r.rank);
    const names = Array.isArray(r.rsns) ? r.rsns : (r.rsn ? [r.rsn] : []);
    for (const n of names) byRsn.set(norm(n), r.rank);
  }
  return { byUser, byRsn, ok };
}

// The rank a guild member holds right now, from their roles on the
// seniority ladder. The shared helper lives in utils
// (heldRankShortOf); this name stays for champions' callers/tests.
function liveRankOf(member) {
  return require('../utils').heldRankShortOf(member);
}

// Winners of an entry the title push covers: matched ones as userId
// targets, unlinked ones as RSN targets. A winner counts as title-filed
// when they are in EITHER guard (ccFiled by userId, ccFiledRsns by
// normalised RSN), so an RSN that got linked after its RSN entry never
// gets a second title entry.
function titleTargets(entry, owners, norm) {
  const { matched, unmatched } = matchWinners(entry, owners, norm);
  const filedIds = new Set(entry.ccFiled || []);
  const filedRsns = new Set((entry.ccFiledRsns || []).map(norm));
  const out = [];
  for (const [userId, rsn] of matched) {
    out.push({ userId, rsn, filed: filedIds.has(userId) || filedRsns.has(norm(rsn)) });
  }
  for (const rsn of unmatched) out.push({ userId: null, rsn, filed: filedRsns.has(norm(rsn)) });
  return out;
}

// Owner and staff never get a CC Rank Checklist entry for a comp win (they
// hold their staff/owner rank in game); they still get the Discord winner
// roles. Staff = the repo's isStaff (a config.roles.staff role, or
// Administrator), decided at filing time and never recorded as guard state.
// Resolves the guild members like role sync does. A userId with no guild
// member is not staff. Returns the Set of staff userIds, or null when the
// members cannot be read (the caller then files no userId entries this
// sweep; nothing is guarded, so a later sweep retries).
async function staffUserIds(guild, deps) {
  try {
    const getMembers = deps.getMembers || require('../guild-cache').getMembers;
    const members = await getMembers(guild);
    if (!members) return null;
    const isStaff = deps.isStaff || require('../utils').isStaff;
    const out = new Set();
    for (const m of members.values()) if (isStaff(m)) out.add(m.id);
    return out;
  } catch (err) {
    console.error('Champions: staff check failed:', err.message);
    return null;
  }
}

function pushBatch(guild, items, deps) {
  const fn = deps.addBatch || require('../cc-checklist').addEntriesBatch;
  return fn(guild, items);
}

// Note (Dec 9, 2026; corrected in the fix pass): the title pushes
// do not gate on the guild member LIST - a winner missing from a
// cached list is not proof of a departure. What actually gates a
// filing, per entry, is the cc-checklist fire-time guard: a linked
// winner who is provably out of the server (their per-entry fetch
// answers Unknown Member) is blocked there, an unlinked RSN winner
// is judged by the departed index, and recorded departures are
// gated by the departed index above plus the missed-event
// reconcile in leaver-cleanup. (An earlier wording of this note
// claimed not-in-server winners "are filed as today by design";
// for linked winners that is no longer true - the guard blocks
// them, and the pinned champions test only covers the batch-stub
// path that bypasses the guard.)

// Title-set push: one CC Rank Checklist entry per winner (matched: by
// userId; unlinked: by RSN, "no Discord account linked") of every entry
// that has no filing guard for them yet. Winners who have left are
// skipped by the departed gate (no entry, no guard - the skip is
// re-evaluated each sweep, so a restored member files normally).
// All entries of the push go to the
// checklist in ONE batch: individual panel entries, one panel refresh and
// ONE thread message with the single CC Updater ping. The guards
// (ccFiled / ccFiledRsns) are written only for filings that really
// happened, so a run without a client or guild leaves the entries open
// for a later sweep. Returns true when any entry gained guard ids.
// Never throws.
async function fileTitleSets(client, entries, deps = {}) {
  try {
    const guild = guildOf(client);
    if (!guild) return false;
    const owners = ownersMap(deps);
    if (!owners) { await linksGuardTrip(client, 'title set filing'); return false; }
    const norm = normOf(deps);
    const rankIndex = loadRankIndex(deps, norm);
    // Live members for live rank resolution; a failed fetch leaves
    // the snapshot as the only source, which its ok flag judges.
    let members = null;
    try {
      const getMembers = deps.getMembers || require('../guild-cache').getMembers;
      members = await getMembers(guild);
    } catch {
      members = null;
    }
    const liveRank = (userId) => {
      const m = members && typeof members.get === 'function' ? members.get(String(userId)) : null;
      return liveRankOf(m);
    };
    const staff = await staffUserIds(guild, deps);
    const gone = goneIndex(deps);
    const now = nowOf(deps);
    const items = [];
    const held = [];
    for (const entry of entries) {
      if (!entry || !entry.perMetric) continue;
      const wk = winnerKinds().find((k) => k.re.test(entry.title || ''));
      if (!wk) continue;
      // The title window is 14 days from the comp's end (fix pass,
      // N3): past it, a title-set is dead work - and filing one lets
      // the title-off file its removal in the same sweep, the set /
      // remove pair staff should never see together. No guard is
      // written, so nothing about the skip is permanent state. An
      // unreadable end date files as before.
      const end = endMs(entry);
      if (end != null && now >= end + TITLE_DAYS * DAY_MS) continue;
      for (const t of titleTargets(entry, owners, norm)) {
        if (t.filed) continue;
        if (t.userId && (!staff || staff.has(t.userId))) continue; // staff/owner: no entry, no guard
        if (goneUser(gone, t.userId) || (!t.userId && goneRsn(gone, norm, t.rsn))) continue; // left the clan: no entry, no guard
        const snapRank = (t.userId && rankIndex.byUser.get(String(t.userId))) || rankIndex.byRsn.get(norm(t.rsn)) || null;
        const currentRank = (t.userId ? liveRank(t.userId) : null) || snapRank;
        // No rank from either source while the snapshot itself is
        // untrusted: hold the filing (no item, no guard) so a later
        // sweep retries, rather than filing a placeholder 'None'.
        if (!currentRank && !rankIndex.ok) { held.push(t.rsn); continue; }
        items.push({ entry, userId: t.userId, rsn: t.rsn, oldRank: currentRank || 'None', newRank: wk.name, what: `title set (${wk.name})` });
      }
    }
    if (held.length) {
      console.error(`Champions: held ${held.length} title filing(s), rank snapshot untrusted: ${held.join(', ')}`);
// Bot Health, not the CC Rank Checklist thread (Dec 21, 2026): there
      // is nothing in it for a CC Updater to do.
      await require('../bot-health').alertHealth(client, 'champions:rank-snapshot', `Champions: the rank snapshot (data/rank-holders.json) is missing or unreadable, so title entries for ${held.join(', ')} were held this sweep instead of being filed as "New". They will file on a later sweep once the snapshot is back.`).catch(() => {});
    }
    if (!items.length) return false;
    let handled;
    try {
      handled = await pushBatch(guild, items, deps);
    } catch (err) {
      console.error('Champions: checklist filing failed:', err.message);
      return false;
    }
    const okSet = new Set(handled || []); // the batch returns the item objects it put on the panel
    let wrote = false;
    for (const it of items) {
      if (!okSet.has(it)) continue;
      if (it.userId) it.entry.ccFiled = [...new Set([...(it.entry.ccFiled || []), it.userId])];
      else it.entry.ccFiledRsns = [...new Set([...(it.entry.ccFiledRsns || []), norm(it.rsn)])];
      wrote = true;
    }
    return wrote;
  } catch (err) {
    console.error('Champions: checklist filing skipped:', err.message);
    return false;
  }
}

// Single-entry form of the title-set push (kept for callers and tests).
async function fileWinnerChecklist(client, entry, deps = {}) {
  return fileTitleSets(client, [entry], deps);
}

// Title-off push: a winner's clan chat title lasts 2 weeks from their
// comp's end. At now >= endsAt + 14d each winner who was title-filed (in
// ccFiled or ccFiledRsns) and has no removal yet gets ONE removal entry
// ("<KIND> Winner" -> Remove, rendered "Remove CC rank"), by userId when
// linked (now or then) else by RSN. One batch, one message, one ping.
// Guards ccTitleOff (userIds) / ccTitleOffRsns (normalised RSNs) are
// written only for removals that really happened. A winner whose title
// was renewed by a newer win (that comp's 14 days still open) is
// deferred, and one removal covers all of that person's lapsed wins.
// The renewal check is cross-kind (Dec 22, 2026): the in-game title is
// ONE slot, so a newer win of any kind is the title the person is
// actually wearing. The old same-kind-only check filed an SOTW removal
// against a live BOTW title (Bax Da Boy / Ben Lad Iron). Returns true
// when any entry gained guard ids.
async function fileTitleOffs(client, recorded, deps = {}) {
  try {
    const guild = guildOf(client);
    if (!guild) return false;
    const owners = ownersMap(deps);
    if (!owners) { await linksGuardTrip(client, 'title off filing'); return false; }
    const norm = normOf(deps);
    const now = nowOf(deps);
    const staff = await staffUserIds(guild, deps);
    const gone = goneIndex(deps);
    const keyOf = (userId, rsn) => (userId ? `u:${userId}` : owners.get(norm(rsn)) ? `u:${owners.get(norm(rsn))}` : `r:${norm(rsn)}`);
    // Cross-kind title state, collected once over every kind: who holds
    // any title still inside its 14 days, every title-filed win each
    // person holds (the one removal guards them all), and the kind of
    // each person's newest win (the title they are actually wearing,
    // which the removal entry names).
    const liveKeys = new Set();
    const winsByKey = new Map();
    const latestKindByKey = new Map();
    for (const wkAny of winnerKinds()) {
      for (const entry of entriesOfKind(recorded, wkAny)) {
        const end = endMs(entry);
        const ids = new Set(entry.ccFiled || []);
        const rsns = new Set((entry.ccFiledRsns || []).map(norm));
        const seen = new Set();
        const collect = (userId, rsn) => {
          const k = keyOf(userId, rsn);
          seen.add(k);
          if (!winsByKey.has(k)) winsByKey.set(k, []);
          winsByKey.get(k).push({ entry, end, userId, rsn });
          const cur = latestKindByKey.get(k);
          if (!cur || end >= cur.end) latestKindByKey.set(k, { end, name: wkAny.name });
          if (now < end + TITLE_DAYS * DAY_MS) liveKeys.add(k);
        };
        for (const t of titleTargets(entry, owners, norm)) {
          if (!(ids.has(t.userId) || rsns.has(norm(t.rsn)))) continue;
          collect(t.userId, t.rsn);
        }
        for (const id of ids) if (!seen.has(`u:${id}`)) collect(id, null);
      }
    }
    const filedPersons = new Set(); // one removal per person per sweep
    const rankByUser = publishedRankMap(); // removal target ranks (Dec 22, 2026)
    const items = [];
    for (const wk of winnerKinds()) {
      // person key -> title-filed wins of this kind
      const filedWins = new Map();
      const addWin = (k, w) => { if (!filedWins.has(k)) filedWins.set(k, []); filedWins.get(k).push(w); };
      for (const entry of entriesOfKind(recorded, wk)) {
        const ids = new Set(entry.ccFiled || []);
        const rsns = new Set((entry.ccFiledRsns || []).map(norm));
        const seen = new Set();
        for (const t of titleTargets(entry, owners, norm)) {
          if (!(ids.has(t.userId) || rsns.has(norm(t.rsn)))) continue;
          const k = keyOf(t.userId, t.rsn);
          seen.add(k);
          addWin(k, { entry, end: endMs(entry), userId: t.userId, rsn: t.rsn });
        }
        // userIds in ccFiled that no longer resolve as winners still count
        for (const id of ids) if (!seen.has(`u:${id}`)) addWin(`u:${id}`, { entry, end: endMs(entry), userId: id, rsn: null });
      }
      for (const [k, wins] of filedWins) {
        if (wins.some((w) => now < w.end + TITLE_DAYS * DAY_MS)) continue; // renewed by a newer win, or not lapsed yet
        if (liveKeys.has(k)) continue; // a newer title of ANY kind is still live (Dec 22, 2026)
        if (filedPersons.has(k)) continue; // one removal per person per sweep
        const userId = k.startsWith('u:') ? k.slice(2) : null;
        const pending = wins.filter((w) => {
          const e = w.entry;
          const offIds = new Set(e.ccTitleOff || []);
          const offRsns = new Set((e.ccTitleOffRsns || []).map(norm));
          return !((userId && offIds.has(userId)) || (w.rsn && offRsns.has(norm(w.rsn))));
        });
        if (!pending.length) continue;
        const rsn = (wins.find((w) => w.rsn) || {}).rsn;
        if (!userId && !rsn) continue;
        if (userId && (!staff || staff.has(userId))) continue; // staff/owner: checked now, guard or not
        // Departed gate: the leaver cleanup's own Remove CC rank
        // entry already covers a departed winner - a second removal
        // entry is dead work (Dec 9, 2026). No guard is written, so
        // a restored winner's title-off still files later.
        if (goneUser(gone, userId) || (!userId && goneRsn(gone, norm, rsn))) continue;
        filedPersons.add(k);
        // The removal names the person's newest win (the title they are
        // actually wearing) and guards every lapsed win they hold, of
        // every kind, so no second removal files for the covered wins.
        // Its target is the person's current seniority rank - what to
        // change them back to - when the seniority record has one;
        // 'Remove' only when it does not (Dec 22, 2026).
        const allWins = winsByKey.get(k) || wins;
        const latest = latestKindByKey.get(k);
        const itemRsn = (allWins.find((w) => w.rsn) || {}).rsn || rsn;
        const targetRank = (userId && rankByUser.get(userId))
          || (itemRsn && rankByUser.get(owners.get(norm(itemRsn))))
          || null;
        items.push({ wins: allWins, userId, rsn: itemRsn, oldRank: latest ? latest.name : wk.name, newRank: targetRank || 'Remove', what: `title off (${latest ? latest.name : wk.name}: remove CC rank)` });
      }
    }
    if (!items.length) return false;
    let handled;
    try {
      handled = await pushBatch(guild, items, deps);
    } catch (err) {
      console.error('Champions: title-off filing failed:', err.message);
      return false;
    }
    const okSet = new Set(handled || []);
    let wrote = false;
    for (const it of items) {
      if (!okSet.has(it)) continue;
      for (const w of it.wins) {
        const e = w.entry;
        if (it.userId) e.ccTitleOff = [...new Set([...(e.ccTitleOff || []), it.userId])];
        const r = w.rsn || it.rsn;
        if (r) e.ccTitleOffRsns = [...new Set([...(e.ccTitleOffRsns || []), norm(r)])];
      }
      wrote = true;
    }
    return wrote;
  } catch (err) {
    console.error('Champions: title-off filing skipped:', err.message);
    return false;
  }
}

async function syncChampions(client, deps = {}) {
  require('../store').setHealthClient(client); // B20: flush queued corrupt-file alerts
  try {
    const recorded = loadChampions();
    const results = loadResults();
    // Create both stores before the first fetch so the archives are
    // real files the site exporter (and a human checking) can find,
    // even when this sweep's WOM calls fail; they only ever gain
    // entries after a successful fetch below.
    if (!fs.existsSync(CHAMPIONS_FILE)) atomicWrite(CHAMPIONS_FILE, recorded);
    if (!fs.existsSync(RESULTS_FILE)) atomicWrite(RESULTS_FILE, results);
    // Checklist roster sweep (Dec 22, 2026): entries for anyone off
    // the Wise Old Man group list close - left WOM means not in the
    // CC, and their rank work is moot. Runs on the last good group
    // list, so it holds even when this sweep's WOM fetch fails; a
    // failed links read judges nobody.
    try {
      const guild = guildOf(client);
      if (guild) {
        const groupNames = require('../membership').loadGroupNames();
        if (Array.isArray(groupNames) && groupNames.length) {
          const closed = await require('../cc-checklist').closeEntriesForOffGroup(guild, groupNames);
          if (closed) console.log(`Champions: closed ${closed} CC checklist entr${closed === 1 ? 'y' : 'ies'} for members off the WOM group list.`);
        }
      }
    } catch (err) {
      console.error('Champions: off-group checklist sweep failed:', err.message);
    }
    const comps = await getGroupCompetitions(config.womGroupId);
    if (!comps) return 0;
    const known = new Set(recorded.map((c) => c.id));
    const knownResults = new Set(results.map((c) => c.id));
    const now = nowOf(deps);
    let added = 0;
    let resultsAdded = 0;
    for (const comp of comps) {
      if (!comp || comp.id == null) continue;
      const needsChampions = !known.has(comp.id);
      const needsResults = !knownResults.has(comp.id);
      if (!needsChampions && !needsResults) continue;
      if (!comp.endsAt || new Date(comp.endsAt).getTime() > now) continue;
      const full = await getCompetition(comp.id);
      if (!full) continue;
      const base = {
        id: comp.id,
        title: comp.title || full.title || 'Competition',
        metric: comp.metric || full.metric || null,
        metrics: Array.isArray(full.metrics) && full.metrics.length
          ? full.metrics
          : Array.isArray(comp.metrics) && comp.metrics.length
            ? comp.metrics
            : null,
        type: comp.type || full.type || null,
        startsAt: comp.startsAt || full.startsAt || null,
        endsAt: comp.endsAt || full.endsAt || null,
      };
      if (needsChampions) {
        const winners = winnersOf(full.participations);
        if (winners.length) {
          recorded.push({
            id: base.id,
            title: base.title,
            metric: base.metric,
            type: base.type,
            startsAt: base.startsAt,
            endsAt: base.endsAt,
            winners,
            perMetric: perMetricWinnersOf(full.participations, metricKeysOf(base, comp, full)),
          });
          known.add(comp.id);
          added++;
        }
      }
      if (needsResults) {
        const rows = resultsOf(full);
        if (rows) {
          results.push({ ...base, players: rows.length, results: rows });
          knownResults.add(comp.id);
          resultsAdded++;
        }
      }
    }
    // Repair: entries recorded before per-metric winners existed get
    // perMetric (and metrics if absent) ADDED in place; no existing field
    // changes. Once perMetric is present the comp is never refetched. A
    // failed fetch leaves it for the next sweep.
    let repaired = 0;
    for (const entry of recorded) {
      if (!entry || entry.perMetric) continue;
      const full = await getCompetition(entry.id);
      if (!full) continue;
      if (!entry.metrics && Array.isArray(full.metrics) && full.metrics.length) entry.metrics = full.metrics;
      entry.perMetric = perMetricWinnersOf(full.participations, metricKeysOf(entry, full));
      repaired++;
    }
    // Checklist filing: every entry with perMetric not yet filed for its
    // matched winners (new, repaired, or one a client-less sweep missed).
    // Only the ccFiled guard decides, and it is written only after a real filing.
    let filed = 0;
    if (await fileTitleSets(client, recorded, deps)) filed++;
    if (await fileTitleOffs(client, recorded, deps)) filed++;
    if (added || repaired || filed) {
      recorded.sort((a, b) => new Date(b.endsAt) - new Date(a.endsAt));
      atomicWrite(CHAMPIONS_FILE, recorded);
    }
    if (resultsAdded) {
      results.sort((a, b) => new Date(b.endsAt) - new Date(a.endsAt));
      atomicWrite(RESULTS_FILE, results);
    }
    await syncWinnerRoles(client, recorded, deps);
    return added;
  } catch (err) {
    console.error('Champions sync failed:', err.message);
    // Surface the failure (Dec 9, 2026): this catch used to swallow
    // the error and return 0, so the job wrapper recorded OK and
    // Bot Health never heard about a broken champions sweep.
    try { require('../job-status').recordFail('champions', err); } catch { /* status file only */ }
    try {
      if (client && client.user) {
        await require('../bot-health').alertHealth(client, 'job:champions', `Champions sync failed: ${err.message}`.slice(0, 300));
      }
    } catch { /* alerting must never reach the sweep */ }
    return 0;
  }
}

// Item H companion (Dec 9, 2026): when leaver cleanup sweeps a
// winner's open title-set entry off the checklist (the entry is
// dead work once they have left), the ccFiled guard on the recorded
// comp entry must go with it - otherwise a restored winner's title
// is never re-filed, and the 14-day title-off would later file a
// removal for a title that was never set. `removed` are checklist
// entries taken off the panel (from cc-checklist's sweep); only
// title-kind entries (newRank = a winner role name, not 'Remove')
// matter. Returns how many guard marks were cleared. Never throws.
function clearFiledGuardsForRemoved(removed, deps = {}) {
  try {
    const kinds = new Set(winnerKinds().map((k) => k.name));
    const norm = normOf(deps);
    const targets = (Array.isArray(removed) ? removed : []).filter((e) => e && kinds.has(e.newRank));
    if (!targets.length) return 0;
    const recorded = deps.recorded || loadChampions();
    let cleared = 0;
    // Narrowed (fix pass, N3): a swept title entry belongs to ONE
    // comp - the newest of its kind whose guard holds this winner
    // and whose title-off has not already filed. The first version
    // cleared the guard on every recorded comp of the kind, which
    // let older wins re-file (and, paired with a lapsed window,
    // re-file a set and its removal in the same sweep).
    for (const t of targets) {
      let best = null;
      for (const entry of recorded) {
        if (!entry || !entry.perMetric) continue;
        const wk = winnerKinds().find((k) => k.re.test(entry.title || ''));
        if (!wk || t.newRank !== wk.name) continue;
        const byId = t.userId && Array.isArray(entry.ccFiled) && entry.ccFiled.includes(t.userId)
          && !(entry.ccTitleOff || []).includes(t.userId);
        const byRsn = t.rsn && Array.isArray(entry.ccFiledRsns) && entry.ccFiledRsns.map(norm).includes(norm(t.rsn))
          && !(entry.ccTitleOffRsns || []).map(norm).includes(norm(t.rsn));
        if (!byId && !byRsn) continue;
        if (!best || endMs(entry) > endMs(best.entry)) best = { entry, byId, byRsn };
      }
      if (!best) continue;
      const { entry } = best;
      if (best.byId) {
        entry.ccFiled = entry.ccFiled.filter((id) => id !== t.userId);
        cleared++;
      }
      if (best.byRsn) {
        entry.ccFiledRsns = entry.ccFiledRsns.filter((r) => norm(r) !== norm(t.rsn));
        cleared++;
      }
    }
    if (cleared && !deps.recorded) {
      try { atomicWrite(CHAMPIONS_FILE, recorded); } catch (err) { console.error('Champions: guard clear save failed:', err.message); }
    }
    return cleared;
  } catch (err) {
    console.error('Champions: guard clear failed:', err.message);
    return 0;
  }
}

module.exports = {
  loadChampions, loadResults, syncChampions, winnersOf, resultsOf,
  perMetricWinnersOf, metricKeysOf, winnerRsnsOf, syncWinnerRoles, fileWinnerChecklist, fileTitleSets, fileTitleOffs, hasLiveTitle, goneIndex, loadRankIndex, liveRankOf,
  clearFiledGuardsForRemoved,
};
