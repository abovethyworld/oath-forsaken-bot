// Hall of champions for the website. Comps are created on Wise Old Man
// by staff; the bot archives the results. On the startup sweep and daily,
// any group competition that has ended and is not yet recorded gets its
// top 3 by gained progress written to data/champions.json, which the
// site exporter publishes as the hall of champions. The same sweep also
// writes every participant's final place to data/comp-results.json,
// which the site exporter publishes for the profile Competition history
// table. Recorded entries are never rewritten, so both archives are
// append-only and cost two WOM calls per finished comp, once.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { atomicWrite, loadJsonSafe } = require('./store');
const { getGroupCompetitions, getCompetition } = require('./wom');
const { totalGainedOf, perMetricOf } = require('./competitions');

const CHAMPIONS_FILE = path.join(__dirname, '..', 'data', 'champions.json');
const RESULTS_FILE = path.join(__dirname, '..', 'data', 'comp-results.json');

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

// Per-metric podium. the owner's comps are judged per category: a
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
  const { loadLinks, entryRsns, normName } = require('./membership');
  const owners = new Map();
  for (const [userId, entry] of Object.entries(loadLinks())) {
    for (const rsn of entryRsns(entry)) if (!owners.has(normName(rsn))) owners.set(normName(rsn), userId);
  }
  return owners;
}

function normOf(deps) {
  return deps && deps.normName ? deps.normName : require('./membership').normName;
}

function guildOf(client) {
  return client && client.guilds && client.guilds.cache ? client.guilds.cache.get(config.guildId) : null;
}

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
      : await require('./utils').needChannel(client, config.ccChecklist && config.ccChecklist.threadId, 'cc-checklist thread');
    if (!thread) { console.log(`Champions: staff notice not posted (thread unavailable): ${content}`); return false; }
    await thread.send({ content, allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    console.error('Champions: staff notice failed:', err.message);
    return false;
  }
}

// Winner roles: for each kind in config.winnerRoles the role is held by
// EXACTLY the winner set (union of per-metric podiums) of the latest
// finished comp of that kind. Grants to set members lacking it, removes
// from holders outside it, and acts only on differences, so a repeat run
// with the same data changes and posts nothing. One plain staff notice
// per kind goes to the checklist thread when roles changed or a winner
// RSN has no linked account (that last one once per RSN, remembered on
// the entry as unmatchedNotified). Needs the client; without it, or
// without config, this skips quietly. Never throws. `deps` is a test seam.
async function syncWinnerRoles(client, recorded, deps = {}) {
  try {
    if (!client || !Array.isArray(config.winnerRoles) || !config.winnerRoles.length) return;
    const guild = guildOf(client);
    if (!guild) return;
    const getMembers = deps.getMembers || require('./guild-cache').getMembers;
    const members = await getMembers(guild);
    if (!members) return;
    const owners = ownersMap(deps);
    const norm = normOf(deps);
    const save = deps.save || (() => atomicWrite(CHAMPIONS_FILE, recorded));
    for (const wk of winnerKinds()) {
      const role = wk.roleId && guild.roles.cache.get(wk.roleId);
      if (!role) continue;
      const latest = recorded
        .filter((c) => wk.re.test(c.title || '') && (c.perMetric || (c.winners && c.winners[0])))
        .sort((a, b) => new Date(b.endsAt) - new Date(a.endsAt))[0];
      if (!latest) continue;
      const { matched, unmatched: unlinked } = matchWinners(latest, owners, norm);
      const unmatched = [...unlinked];
      const given = [];
      const removed = [];
      for (const [userId, rsn] of matched) {
        if (!members.has(userId)) unmatched.push(`${rsn} (linked, not in the server)`);
      }
      for (const m of members.values()) {
        const has = m.roles.cache.has(role.id);
        const want = matched.has(m.id);
        if (has === want) continue;
        try {
          if (want) await m.roles.add(role.id, 'Competition winner');
          else await m.roles.remove(role.id, 'No longer a winner of the latest comp');
          (want ? given : removed).push(m.id);
          console.log(`Champions: ${role.name} ${want ? 'given to' : 'removed from'} ${m.id}.`);
        } catch (err) {
          console.error(`Champions: winner role change failed for ${m.id}:`, err.message);
        }
      }
      const seen = new Set(latest.unmatchedNotified || []);
      const fresh = unmatched.filter((u) => !seen.has(u));
      if (!given.length && !removed.length && !fresh.length) continue;
      const mention = (ids) => (ids.length ? ids.map((i) => `<@${i}>`).join(', ') : 'nobody');
      const lines = [`${role.name} update for "${latest.title}".`, `Given to: ${mention(given)}.`, `Removed from: ${mention(removed)}.`];
      if (fresh.length) lines.push(`No linked Discord account for: ${fresh.join(', ')}. Please chase the RSN link.`);
      if (await postStaffNotice(client, lines.join('\n'), deps) && fresh.length) {
        latest.unmatchedNotified = [...seen, ...fresh];
        try { save(); } catch (err) { console.error('Champions: could not save notice state:', err.message); }
      }
    }
  } catch (err) {
    console.error('Champions: winner roles skipped:', err.message);
  }
}

// File one CC Rank Checklist entry per matched winner of an entry that
// has no ccFiled record for them yet. ccFiled is written only for
// filings that really happened, so a run without a client or guild
// leaves the entry open for a later sweep. Returns true when the
// entry gained ccFiled ids. Never throws.
async function fileWinnerChecklist(client, entry, deps = {}) {
  try {
    const guild = guildOf(client);
    if (!guild || !entry || !entry.perMetric) return false;
    const wk = winnerKinds().find((k) => k.re.test(entry.title || ''));
    if (!wk) return false;
    const { matched } = matchWinners(entry, ownersMap(deps), normOf(deps));
    const done = new Set(entry.ccFiled || []);
    const todo = [...matched.keys()].filter((id) => !done.has(id));
    if (!todo.length) return false;
    const addEntry = deps.addEntry || require('./cc-checklist').addEntry;
    const filed = [];
    for (const userId of todo) {
      try {
        await addEntry(guild, userId, 'None', wk.name);
        filed.push(userId);
      } catch (err) {
        console.error(`Champions: checklist filing failed for ${userId}:`, err.message);
      }
    }
    if (!filed.length) return false;
    entry.ccFiled = [...done, ...filed];
    return true;
  } catch (err) {
    console.error('Champions: checklist filing skipped:', err.message);
    return false;
  }
}

async function syncChampions(client) {
  require('./store').setHealthClient(client); // B20: flush queued corrupt-file alerts
  try {
    const recorded = loadChampions();
    const results = loadResults();
    // Create both stores before the first fetch so the archives are
    // real files the site exporter (and a human checking) can find,
    // even when this sweep's WOM calls fail; they only ever gain
    // entries after a successful fetch below.
    if (!fs.existsSync(CHAMPIONS_FILE)) atomicWrite(CHAMPIONS_FILE, recorded);
    if (!fs.existsSync(RESULTS_FILE)) atomicWrite(RESULTS_FILE, results);
    const comps = await getGroupCompetitions(config.womGroupId);
    if (!comps) return 0;
    const known = new Set(recorded.map((c) => c.id));
    const knownResults = new Set(results.map((c) => c.id));
    const now = Date.now();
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
    for (const entry of recorded) {
      if (await fileWinnerChecklist(client, entry)) filed++;
    }
    if (added || repaired || filed) {
      recorded.sort((a, b) => new Date(b.endsAt) - new Date(a.endsAt));
      atomicWrite(CHAMPIONS_FILE, recorded);
    }
    if (resultsAdded) {
      results.sort((a, b) => new Date(b.endsAt) - new Date(a.endsAt));
      atomicWrite(RESULTS_FILE, results);
    }
    await syncWinnerRoles(client, recorded);
    return added;
  } catch (err) {
    console.error('Champions sync failed:', err.message);
    return 0;
  }
}

module.exports = {
  loadChampions, loadResults, syncChampions, winnersOf, resultsOf,
  perMetricWinnersOf, metricKeysOf, winnerRsnsOf, syncWinnerRoles, fileWinnerChecklist,
};
