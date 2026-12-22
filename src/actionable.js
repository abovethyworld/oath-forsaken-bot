// The shared fire-time guard (Dec 9, 2026, stale-state fix batch).
//
// Tonight's failure class: an automation decides who to act on, then
// acts later - after the person has left, been removed, or had their
// link parked - and files staff work, posts stories, or resurrects
// links for someone who is gone. Every staff-facing or public action
// that was queued or computed earlier passes through here at fire
// time and re-reads the person's CURRENT state:
//
//   - the departed index (built fresh per call from the live files:
//     membership records marked 'left', the departed registry, open
//     leaver-cleanup cases and their parked links, closed-case
//     tombstones) - the same index the champions gate shipped with
//     (f2a1e08), moved here so every caller shares one definition of
//     "gone";
//   - a fresh standing read (a 'left' record is never actionable);
//   - live presence: the guild member cache, else a single-member
//     fetch. A fetch that resolves or a cache hit proves presence; a
//     fetch that answers "unknown member" (10007) or resolves null
//     proves absence; anything else (network, no guild at hand, a
//     test fake) is unknown and the action is allowed - the guard
//     only ever blocks on positive evidence that the person is gone.
//
// isActionable(guild, { userId, rsn }, deps) -> { ok, reason }.
// An RSN with no userId is judged by its current link holder when it
// has one (a re-linked name belongs to its new holder, never to the
// departed ex-holder); an unlinked RSN is blocked only when the
// departed index holds it. deps is the test seam: { gone, normName,
// membership, owners, present }.
const config = require('./config');
const store = require('./store');
const { normName, entryRsns, loadLinks, computeOwnerMap } = require('./membership');

// ---- Departed index ------------------------------------------------------
// Gone means any of: the membership record is marked 'left', a
// leaver-cleanup case is open for them, or their departure is in the
// departed registry. A left member's RSN link is parked, so pushes
// meet them as an UNLINKED RSN, never as a userId - the RSN side of
// the index is what catches them, fed by the departed registry, the
// open cases (their rsns + the parked link's rsns) and the
// closed-case tombstones (which keep a departed player's RSNs gated
// after the live case is gone; an RSN only reaches the RSN check
// when nobody currently holds its link, so a re-linked RSN is never
// gated). Rebuilt per call from the live files and never throws;
// deps.gone is the test seam ({ userIds: Set, rsns: Set }).
function buildGoneIndex(deps) {
  if (deps && deps.gone) return deps.gone;
  const norm = (deps && deps.normName) || normName;
  const userIds = new Set();
  const rsns = new Set();
  const addRsn = (r) => { const k = norm(r); if (k) rsns.add(k); };
  try {
    const membership = (deps && deps.membership) || store.getMembership(config.guildId) || {};
    for (const [id, rec] of Object.entries(membership)) {
      if (rec && rec.standing === 'left') userIds.add(String(id));
    }
  } catch { /* unreadable record set: the departed sources below still gate */ }
  try {
    for (const [id, dep] of Object.entries(require('./leavers/departed').loadDeparted())) {
      userIds.add(String(id));
      for (const r of (dep && dep.rsns) || []) addRsn(r);
    }
  } catch { /* no registry yet */ }
  try {
    const lc = require('./leavers/leaver-cleanup');
    for (const [id, c] of Object.entries(lc.loadCases())) {
      userIds.add(String(id));
      for (const r of (c && c.rsns) || []) addRsn(r);
      for (const r of entryRsns(c && c.priorLink)) addRsn(r);
    }
    const closed = store.loadJsonSafe(lc.CLOSED_FILE, () => ({}), (v) => v && typeof v === 'object' && !Array.isArray(v));
    for (const c of Object.values(closed || {})) {
      for (const r of (c && c.rsns) || []) addRsn(r);
    }
  } catch { /* no cleanup data yet */ }
  return { userIds, rsns };
}

const goneUser = (gone, userId) => !!(userId && gone.userIds.has(String(userId)));
const goneRsn = (gone, norm, rsn) => !!(rsn && gone.rsns.has(norm(rsn)));

// ---- Sync departed checks (no guild needed) ------------------------------
// For call sites that cannot fetch (link merges, plugin reconcile):
// the record / case / registry legs only.
function isDepartedUser(userId, deps) {
  if (!userId) return false;
  return goneUser(buildGoneIndex(deps), userId);
}

function isDepartedRsn(rsn, deps) {
  if (!rsn) return false;
  const norm = (deps && deps.normName) || normName;
  const owners = (deps && deps.owners) || computeOwnerMap(loadLinks());
  const holder = owners.get(norm(rsn));
  if (holder) return isDepartedUser(holder, deps);
  return goneRsn(buildGoneIndex(deps), norm, rsn);
}

// ---- Presence --------------------------------------------------------------
// true: provably in the guild. false: provably not. null: cannot tell
// (no guild, no usable member accessor, or a transient fetch error) -
// callers treat null as "allow", so a Discord blip never suppresses
// legitimate work.
async function presenceOf(guild, userId, deps) {
  if (deps && typeof deps.present === 'function') {
    try { return await deps.present(userId); } catch { return null; }
  }
  if (!guild || !guild.members) return null;
  const cache = guild.members.cache;
  if (cache && typeof cache.has === 'function' && cache.has(userId)) return true;
  if (typeof guild.members.fetch === 'function') {
    try {
      const m = await guild.members.fetch(userId);
      return m ? true : false;
    } catch (err) {
      if (err && err.code === 10007) return false; // Unknown Member
      return null;
    }
  }
  return null;
}

// ---- The guard ---------------------------------------------------------------
async function isActionable(guild, target, deps = {}) {
  const { userId, rsn } = target || {};
  const norm = deps.normName || normName;
  const gone = buildGoneIndex(deps);
  let uid = userId ? String(userId) : null;
  if (!uid && rsn) {
    // Judge an RSN by its live holder when it has one; an unlinked
    // RSN is blocked only when the departed index holds the name.
    const owners = deps.owners || computeOwnerMap(loadLinks());
    uid = owners.get(norm(rsn)) || null;
    if (!uid) {
      return goneRsn(gone, norm, rsn)
        ? { ok: false, reason: 'rsn-departed' }
        : { ok: true };
    }
  }
  if (uid) {
    if (goneUser(gone, uid)) return { ok: false, reason: 'departed' };
    let rec = null;
    try {
      rec = ((deps.membership || store.getMembership(config.guildId)) || {})[uid];
    } catch { /* unreadable records: the index above already read them */ }
    if (rec && rec.standing === 'left') return { ok: false, reason: 'left' };
    const present = await presenceOf(guild, uid, deps);
    if (present === false) return { ok: false, reason: 'not-in-guild' };
  }
  return { ok: true };
}

module.exports = {
  buildGoneIndex,
  goneUser,
  goneRsn,
  isDepartedUser,
  isDepartedRsn,
  presenceOf,
  isActionable,
};
