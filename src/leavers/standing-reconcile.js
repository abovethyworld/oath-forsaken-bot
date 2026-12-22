// Standing-swap propagation (Dec 11, 2026): when the Set standing
// flow (src/staff/website-controls.js) changes a person's recorded
// standing by hand, the systems that read standing reconcile in the
// same action instead of waiting for a daily sweep to notice - or
// never noticing. the owner's order: "Update wom sync and shit like
// that for when someone swaps from member to guest/friend of the
// clan."
//
// The map (what a swap does, and why):
// - WOM Sync panel: the sweep derives its 'missing' / 'rename'
//   cases from the recorded standings, so a recompute
//   (wom-sync-alerts.refreshPanel, the same one leave / rejoin /
//   case events already call) withdraws a non-member's cases and
//   deletes their pings, and shows a new member's true state.
//   Settled names stay settled - a swap back to member resurrects
//   nothing by hand.
// - CC Rank Checklist: a guest / Friend holds no clan rank. Their
//   open grant entries (rank-ups, first ranks, title pushes) are
//   moot and close, with the champions filed-guards cleared like
//   the leaver sweep does. If they still hold a rank, the work
//   that remains is a single 'Remove CC rank' entry (the leaver
//   one-liner shape), filed when none is open. A swap back to
//   member closes a pending 'Remove' entry instead - it went stale
//   the moment their standing did - and re-files nothing.
// - Seniority: staff holds are never touched (a hold is a
//   staff-set exception that still applies if the person comes
//   back). The assigned-rank history is kept on a member-bound
//   swap, but CLEARED on a swap to guest/friend (Dec 15, 2026,
//   deep review D1): a stale mark reads to the sync as "staff
//   removed this rank by hand" and permanently blocks re-ranking
//   if the person later returns as a member - six such marks were
//   found sitting on current Friends (and one banned account).
//   Guest/friend standing carries no clan rank, so the history
//   has nothing true left to record for them.
// - Departed registry / actionable guard: a swap is not a
//   departure. Nothing is recorded or cleared here; the guard
//   reads standing live, so it follows the swap on its own.
// - Application-era WOM name case: a swap TO member clears it,
//   the same clear the approval decision runs (src/applications/recruit.js) -
//   the case exists to chase a name for a pending application,
//   and a recorded member has no pending application.
//
// The comp roster already follows the standing write itself (the
// panel schedules its refresh), and the site friends / rank files
// are published from roles on their own sweep, so neither is
// touched here.
//
// Never throws: the standing write has already landed when this
// runs, so each leg is guarded and logged, and the summary says
// what actually happened for the caller's log line.
const { safeFetch } = require('../utils');

const TAG = '[standing-reconcile]';

// to: 'member' | 'guest' | 'friend' (friend = the record was
// cleared; the Friend state is read from the role).
async function reconcileStandingSwap(client, guild, userId, to) {
  const summary = { closedGrants: 0, closedRemoves: 0, filedRemove: false, applicantCleared: false };
  if (!guild || !userId) return summary;
  const id = String(userId);

  let rsns = [];
  try {
    rsns = require('./leaver-cleanup').rsnsOf(id);
  } catch (e) {
    console.error(`${TAG} rsn read failed for ${id}:`, e.message);
  }

  const cc = require('../cc-checklist');
  if (to === 'member') {
    try {
      const removed = await cc.closeRemoveEntriesForUser(guild, id, rsns);
      summary.closedRemoves = removed.length;
    } catch (e) {
      console.error(`${TAG} remove-entry close failed for ${id}:`, e.message);
    }
    try {
      summary.applicantCleared = !!(await require('../wom-sync/wom-sync-alerts').clearApplicantNameCase(client, id));
    } catch (e) {
      console.error(`${TAG} applicant case clear failed for ${id}:`, e.message);
    }
  } else {
    // Guest/friend standing carries no clan rank: clear the
    // assigned-rank history so a stale mark cannot read as a staff
    // removal and block re-ranking on a later return (Dec 15,
    // 2026, D1). Holds are NOT touched - see the header map.
    try {
      require('../store').clearSeniorityAssigned(guild.id, id);
    } catch (e) {
      console.error(`${TAG} seniority history clear failed for ${id}:`, e.message);
    }
    let removed = [];
    try {
      removed = await cc.closeGrantEntriesForUser(guild, id, rsns);
      summary.closedGrants = removed.length;
    } catch (e) {
      console.error(`${TAG} grant-entry close failed for ${id}:`, e.message);
    }
    if (removed.length) {
      // A swept title entry takes its ccFiled guard with it, so a
      // future title for the same comp can be filed again - the
      // same clear the leaver sweep runs.
      try { require('../competitions/champions').clearFiledGuardsForRemoved(removed); } catch { /* best-effort */ }
    }
    try {
      const open = cc.load().entries || [];
      const hasRemove = open.some((e) => e && e.userId === id && e.newRank === 'Remove');
      if (!hasRemove) {
        let member = null;
        if (guild.members && typeof guild.members.fetch === 'function') {
          member = await safeFetch(guild.members.fetch(id), 'standing reconcile member fetch');
        }
        const held = require('./leaver-cleanup').heldRankName(id, member || null);
        if (held) {
          await cc.addEntry(guild, id, held, 'Remove');
          summary.filedRemove = true;
        }
      }
    } catch (e) {
      console.error(`${TAG} remove-entry filing failed for ${id}:`, e.message);
    }
  }

  // The WOM Sync panel lines up with the new standing in the same
  // action, like it does for a leave / rejoin / case event.
  try {
    if (client) await require('../wom-sync/wom-sync-alerts').refreshPanel(client);
  } catch (e) {
    console.error(`${TAG} WOM panel refresh failed for ${id}:`, e.message);
  }
  return summary;
}

// One short clause per thing that happened, for the caller's
// mod-log / journal line. Empty when the swap needed nothing.
function summaryLine(summary) {
  if (!summary) return '';
  const parts = [];
  if (summary.closedGrants) parts.push(`closed ${summary.closedGrants} checklist grant ${summary.closedGrants === 1 ? 'entry' : 'entries'}`);
  if (summary.filedRemove) parts.push('filed a Remove CC rank entry');
  if (summary.closedRemoves) parts.push(`closed ${summary.closedRemoves} stale Remove CC rank ${summary.closedRemoves === 1 ? 'entry' : 'entries'}`);
  if (summary.applicantCleared) parts.push('cleared their applicant WOM case');
  return parts.length ? `Reconciled: ${parts.join('; ')}.` : '';
}

module.exports = { reconcileStandingSwap, summaryLine };
