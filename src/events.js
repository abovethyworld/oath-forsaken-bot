// Trunk event bus (Stage 6 of the professional rebuild): branches
// announce what happened instead of reaching into each other, and
// the branches that care subscribe here. Plain Node EventEmitter,
// no dependency.
//
// The rules:
// - An event is a notification, never a question. Queries stay
//   direct service calls (comp-roster asking membership for the
//   roster, member-360 aggregating reads): a question is not an
//   event, and nothing here replaces a read.
// - Subscribers are wired ONLY in this file, one named handler per
//   subscriber, so the full subscriber list for every event can be
//   read in one place (the checklist the stage plan demands). A
//   handler lazy-requires its owning module at fire time, the same
//   pattern the rest of the trunk uses to avoid require cycles.
// - emit() never throws. A failing subscriber is logged and the
//   rest still run: the thing being announced has already happened
//   by the time it is announced, so a broken listener must not
//   break the announcer. Handler results come back as a map of
//   handler name to return value for callers that fold a result
//   into their own summary (standing reconcile does).
// - Events and direct calls never coexist for the same trigger:
//   when a trigger moves here, the direct call is deleted at the
//   source in the same change (double-filing risk).
const { EventEmitter } = require('node:events');

const bus = new EventEmitter();
bus.setMaxListeners(0);

const TAG = '[events]';

// name -> [{ handler, fn }] in wiring order.
const wiring = new Map();

function on(name, handler, fn) {
  if (!wiring.has(name)) wiring.set(name, []);
  wiring.get(name).push({ handler, fn });
  bus.on(name, fn);
}

// Fire an event and wait for every subscriber, in wiring order.
// Returns { handlerName: result } for the handlers that ran.
async function emit(name, payload) {
  const results = {};
  for (const { handler, fn } of wiring.get(name) || []) {
    try {
      results[handler] = await fn(payload || {});
    } catch (e) {
      console.error(`${TAG} ${name} subscriber ${handler} failed:`, e.message);
    }
  }
  return results;
}

// The subscriber checklist, for tests and the stage report: who
// hears each event, in order.
function subscribers(name) {
  return (wiring.get(name) || []).map((w) => w.handler);
}

// ---------------------------------------------------------------------
// application.decided — Applications (src/applications/recruit.js)
// announces every recorded decision: approve, deny, the deny with a
// reason, and an approval converted to a deny because the applicant
// had already left. Payload: { client, guild, userId, type,
// decision, target } (target is the member object when they are
// still in the server, else null).
// ---------------------------------------------------------------------

// Tenure seed (Seniority): a new member starts at the bottom of
// the tenure ladder and the CC checklist gets its first-rank
// entry; every approval also clears the seniority-assigned marker
// so a re-approval starts the ladder fresh.
on('application.decided', 'seniority.seedOnApproval', async ({ guild, userId, type, decision, target }) => {
  if (decision !== 'approve' || !target) return;
  await require('./ranks/seniority').seedOnApproval(guild, target, type);
});

// Departed registry (Leavers): an approval ends any departed
// record for the person, so a re-applicant approved back in keeps
// no stale registry entry.
on('application.decided', 'leavers.clearDeparture', async ({ userId, decision }) => {
  if (decision !== 'approve') return;
  require('./leavers/departed').clearDeparture(userId);
});

// Reminders: the Not in the Clan Yet marker comes off on every
// approval, guests included.
on('application.decided', 'reminders.removeMarker', async ({ decision, target }) => {
  if (decision !== 'approve' || !target) return;
  await require('./reminders/not-in-clan').removeMarkerOnApproval(target);
});

// Competitions: the comp roster follows membership, so a new
// member's names belong on it as soon as they are approved.
on('application.decided', 'competitions.compRosterRefresh', async ({ guild, decision }) => {
  if (decision !== 'approve' || !guild) return;
  require('./competitions/comp-roster').scheduleRefresh(guild);
});

// WOM Sync: the applicant name case closes with the application
// on a denial (it exists to chase a name for a pending
// application, and a denied application is not pending).
on('application.decided', 'womSync.clearApplicantCase', async ({ client, userId, decision }) => {
  if (decision !== 'deny') return;
  await require('./wom-sync/wom-sync-alerts').clearApplicantNameCase(client, userId);
});

// ---------------------------------------------------------------------
// member.left — Leavers (src/leavers/leaver-cleanup.js) announces
// a case opened for a departure, by server leave or by the staff
// panel Remove; Applications (src/applications/recruit.js) also
// announces it when an applicant with an open application leaves.
// Payload: { client, guild, userId, via, opened, sweptEntries }
// where opened is the case snapshot (null when nothing opened)
// and sweptEntries are the checklist entries the case open swept
// (for the champions guard clear).
// member.returned — the matching announcement when a case is
// restored. Payload: { client, guild, userId }.
// ---------------------------------------------------------------------

// WOM Sync: the panel recomputes at the end of a leave / restore,
// because its picture of who is in the clan changed with the case.
// A panel removal announces member.left twice by design (once at
// the end of the case open, once from the panel hook carrying the
// case snapshot for the handler below); the second announcement
// sets skipPanelRefresh so the panel still recomputes only once.
async function womPanelRefresh({ client, skipPanelRefresh }) {
  if (skipPanelRefresh) return;
  if (!client || !client.user) return;
  await require('./wom-sync/wom-sync-alerts').refreshPanel(client);
}
on('member.left', 'womSync.refreshPanel', womPanelRefresh);
on('member.returned', 'womSync.refreshPanel', womPanelRefresh);

// WOM Sync: a staff panel removal files its WOM removal case at
// once (the person may still be in the Discord server, so the
// daily sweep alone would never flag them). Server leaves do not
// file here; the sweep and the panel refresh cover them.
on('member.left', 'womSync.clanRemoveCase', async ({ client, userId, via, opened }) => {
  if (via !== 'panel' || !opened) return;
  await require('./wom-sync/wom-sync-alerts').onClanRemove(client, {
    userId, name: opened.name, rsns: opened.rsns,
  });
});

// Competitions: the comp roster follows membership, so a departure
// (and a restore) rebuilds it. The ONE path for this trigger since
// Dec 23, 2026 (fix-all round 2): every former direct
// scheduleRefresh call site now announces member.left /
// member.returned / standing.changed / application.decided and
// lands here. The panel snapshot announcement (skipPanelRefresh)
// is the second announcement of the same departure, so refresh
// subscribers stand down on it, exactly like the panel refresh.
async function compRosterRefresh({ guild, skipPanelRefresh }) {
  if (skipPanelRefresh || !guild) return;
  require('./competitions/comp-roster').scheduleRefresh(guild);
}
on('member.left', 'competitions.compRosterRefresh', compRosterRefresh);
on('member.returned', 'competitions.compRosterRefresh', compRosterRefresh);
on('standing.changed', 'competitions.compRosterRefresh', async ({ guild }) => {
  if (!guild) return;
  require('./competitions/comp-roster').scheduleRefresh(guild);
});

// Champions: checklist entries swept by a departure take their
// ccFiled guards with them, so a restored winner's title can be
// filed again. The swept entries ride the announcement
// (sweptEntries); announcements without them clear nothing.
on('member.left', 'champions.clearFiledGuards', async ({ sweptEntries }) => {
  if (!Array.isArray(sweptEntries) || !sweptEntries.length) return 0;
  return require('./competitions/champions').clearFiledGuardsForRemoved(sweptEntries);
});

// WOM Sync: a departure closes the application-era applicant name
// case too (the applicant-leave path in recruit announces
// member.left for exactly this). For a recorded member the case
// was already cleared at decision time, so the clear is a no-op.
on('member.left', 'womSync.clearApplicantCase', async ({ client, userId }) => {
  return !!(await require('./wom-sync/wom-sync-alerts').clearApplicantNameCase(client, userId));
});

// ---------------------------------------------------------------------
// standing.changed — a recorded standing swap (Set standing on
// the panels, the standing watch, role-watch promotions and
// demotions, the Become a Member promotion). Emitted by
// src/leavers/standing-reconcile.js after its own legs run, and
// directly by the flows that write standing without a reconcile
// (role-watch, the member promotion). Payload:
// { client, guild, userId, to, removedEntries } with to one of
// 'member' | 'guest' | 'friend'; removedEntries carries the grant
// entries the reconcile closed (away swaps only).
// ---------------------------------------------------------------------

// WOM Sync: a swap TO member clears the application-era applicant
// name case, the same clear an approval decision runs. The result
// rides back so the caller's summary can say it happened.
on('standing.changed', 'womSync.clearApplicantCase', async ({ client, userId, to }) => {
  if (to !== 'member') return false;
  return !!(await require('./wom-sync/wom-sync-alerts').clearApplicantNameCase(client, userId));
});

// WOM Sync: the panel lines up with the new standing in the same
// action, like it does for a leave / rejoin / case event.
on('standing.changed', 'womSync.refreshPanel', async ({ client }) => {
  if (!client) return;
  await require('./wom-sync/wom-sync-alerts').refreshPanel(client);
});

// Champions: grant entries the standing reconcile closed on an
// away swap take their ccFiled guards with them, the same clear
// the leaver sweep runs. The closed entries ride the announcement
// (removedEntries, passed by standing-reconcile); a swap to
// member passes none and clears nothing.
on('standing.changed', 'champions.clearFiledGuards', async ({ removedEntries }) => {
  if (!Array.isArray(removedEntries) || !removedEntries.length) return 0;
  return require('./competitions/champions').clearFiledGuardsForRemoved(removedEntries);
});

module.exports = { emit, on, subscribers, bus };
