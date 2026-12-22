// The one open-application rule (the owner, Dec 19, 2026: an APPROVED
// application counts as closed, whatever the person ended up as).
//
// An application record is OPEN only when all of these hold:
//   - the record is submitted;
//   - the person holds no membership record (a standing record means
//     the application was decided);
//   - the record's thread carries no decided mark;
//   - no decision row in the application stats belongs to this
//     submission.
//
// Approvals keep their record (Nov 21, 2026 ruling), and Friends of
// the Clan hold no membership record by design, so neither the
// record's presence nor a missing membership record can stand in
// for "still waiting": the decision itself is what closes an
// application.
//
// A decision row belongs to this submission when its user matches
// and it was decided at or after the submission. The submission
// time is the record's submitted stamp when it carries one, else
// the creation time encoded in its forum thread id (the thread is
// created at submit). A record with neither (the launch-era shape:
// no stamp, no thread) pairs with any decision row for its user:
// that era's rows are the only ones that can belong to it, because
// every later submission carries a thread. Any decision closes:
// approve is the live case, and a deny normally removes the record
// anyway. An earlier decision never closes a later re-application:
// the new submission's thread is younger than the old row.
//
// Readers, all through this helper so they cannot drift apart:
// src/staff/needs-attention.js (the panel count), src/applications/recruit.js
// (handleApplicantLeave), src/wom-sync/wom-sync-alerts.js (applicant name
// cases).

const DISCORD_EPOCH = 1420070400000n;

// Creation time (ms) encoded in a Discord id, or null.
function idTime(id) {
  if (typeof id !== 'string' || !/^\d{15,22}$/.test(id)) return null;
  try {
    return Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
  } catch {
    return null;
  }
}

// ctx: {
//   standing: the guild's membership map ({ userId: record }),
//   decidedThreads: the applications store's decided-thread marks
//     ({ threadId: mark }),
//   decisions: the guild's application-stats rows
//     ([{ userId, decision, submittedAt, decidedAt }]),
// }
function isOpenApplication(userId, rec, ctx) {
  if (!rec || rec.submitted !== true) return false;
  const { standing, decidedThreads, decisions } = ctx || {};
  if (standing && standing[userId]) return false;
  if (rec.channelId && decidedThreads && decidedThreads[rec.channelId]) return false;
  const submittedAt = Number(rec.submittedAt) > 0 ? Number(rec.submittedAt) : idTime(rec.channelId);
  for (const row of Array.isArray(decisions) ? decisions : []) {
    if (!row || String(row.userId) !== String(userId)) continue;
    if (!submittedAt) return false; // launch-era record: any row for its user is its decision
    const decidedAt = Number(row.decidedAt);
    if (Number.isFinite(decidedAt) && decidedAt >= submittedAt) return false;
  }
  return true;
}

module.exports = { isOpenApplication, idTime };
