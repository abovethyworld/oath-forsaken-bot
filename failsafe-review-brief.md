# Review brief: application fail safe (bot repo)

Review only. Do not edit any file. Write your report to
`~/work/failsafe-review-report.md` and stop.

## Repo

Clone (or pull) the bot repo into `~/work/bot-review`:
`https://github.com/abovethyworld/oath-forsaken-bot.git`, branch main.
The change under review is commit `726d2f4` ("Application fail safe:
a second failed RSN check lets the application through unchecked,
flagged in the staff thread, and pings the owner with the issue").
Diff it against its parent to see exactly what changed.

## What the change is supposed to do (the agreed design)

In `src/recruit.js`, applications check every RuneScape name on Wise
Old Man before staff see the application. Before this change, if no
name checked out, the applicant was stuck on a "Fix name" screen
forever - retype, recheck, same screen - and nothing reached staff.

The fail safe: the FIRST all-fail check shows the Fix name stop as
before. The SECOND all-fail check lets the application through
anyway:

- The application finalizes to the staff forum thread with the names
  as typed, unverified, linkState `failsafe`, no badge stored.
- The staff card's Link state field flags it as a fail safe.
- The bot pings the server owner in the thread with the issue (his
  user ID comes from the `FAILSAFE_PING_USER_ID` env var).
- Approval later retries the Wise Old Man lookup per name, the same
  as the existing `unchecked` path.
- The applicant is told the application went to staff with the name
  as typed.

## Check these

1. Both entry paths count failures correctly: the first form submit
   (`handleModalSubmit`) and the Fix name modal resubmit
   (`handleFixModalSubmit`). Can an applicant still loop forever on
   any path (including starting over, the guest flow, or a bot
   restart mid-flow)? Can the counter be skipped so the fail safe
   never trips, or tripped early?
2. `letThroughFailsafe` is called from modal-submit interactions,
   which were deferred with `deferReply`. `finalizeApplication` uses
   `interaction.update(...)` for its applicant-facing messages. Does
   that fail on a modal-submit interaction, and if so does anything
   break or just degrade? Is the applicant left with a correct final
   message either way?
3. The stored record for a fail-safe application: `rsn` as typed,
   `prelink.names` with badge null, linkState `failsafe`. Trace what
   approval (`handleDecision`, `runApprovalPrelink`, the nickname
   step) does with it. Anything crash, mislink, or apply a badge it
   should not? What happens if the name is verified to another
   member by approval time?
4. Partial case: one name found, one dropped. Confirm it still goes
   to the confirm screen and the fail counter does not interfere.
5. The owner ping: does it fire exactly once, only for fail-safe
   applications, with mentions restricted to the owner? What happens
   when the env var is unset?
6. Anything else in the diff that looks wrong, racy (submit locks,
   pending record lifetime), or inconsistent with the surrounding
   code's patterns.

## Report shape

Verdict first: ship-safe or not. Then findings, most serious first,
each with the file/line and the concrete failure it causes. If a
checked item is fine, say so in one line. No code edits.
