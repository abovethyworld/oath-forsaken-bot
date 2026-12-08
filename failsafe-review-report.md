# Fail safe review: commit 726d2f4

Scope: `src/recruit.js` and `tools/smoke-cards.js` in 726d2f4, read against the surrounding code. I did not run the bot or the smoke suite. `node_modules` is not installed in this checkout, so the discord.js behaviour in finding 2 comes from my knowledge of the library, not from reading its source. No tracked file was edited.

Path note: the brief says to write to `~/work/failsafe-review-report.md`. The task message said to write it in this directory, so it is here.

## Verdict: not ship-safe as is

The core flow works. Two all-fail checks through the Fix name modal let the application through, approval handles the record without crashing, and the ping is correctly restricted. Two problems should be fixed first:

- The applicant can be told the application went to staff when it did not.
- An empty name list can pass the fail safe.

The counter also resets in places the brief asked about. That one is a design call.

## Findings, most serious first

### 1. The applicant is told it went to staff before the thread exists (`src/recruit.js:536-545`, `:648-678`)

`letThroughFailsafe` calls `editReply("...your application has gone to staff...")` and only then calls `finalizeApplication`. If `forum.threads.create` fails (permissions, rate limit, forum full), `finalize` takes its `else` branch. That branch tries `interaction.update('Could not open your application thread. Tell staff.')`.

On a deferred modal-submit interaction that `update` fails (see finding 3). The failure is swallowed by the `.catch`, so the applicant keeps the false "gone to staff" message.

What happens in that case:
- Nothing reached staff.
- `setApplicationSubmitted` is not called.
- The pending record is already deleted, and the stored answers are written but never surfaced.
- The applicant believes they are done and waits.

In the normal `handleConfirm` path the same `update` call works, so the "Could not open" message does reach them.

Fix: send the success message only after the thread exists. Or make `finalizeApplication` report success or failure and let the caller word the reply with `editReply`.

### 2. A name list that parses to nothing can trip the fail safe (`src/recruit.js:520-524`, `:62-82`)

`parseRsnList` drops empty pieces. An RSN field of `,` or `/` (or `, ,`) parses to `[]`, which counts as an all-fail check. On the second such submit, `letThroughFailsafe` builds:

- `typed = []`
- `rsn: ''`
- `prelink.names: []`

The staff card then shows an application with no name at all. The applicant message reads "as typed: ****".

Approval skips prelink (`names.length` is 0) and skips the nickname step (`appAnswers.rsn` is empty). Nothing crashes, but the fail safe was meant for a name that is not on Wise Old Man, not for no name.

Fix: do not trip the fail safe when `typed` is empty. Keep the stop screen, or reject empty input.

Related: names that fail the shape rule (`RSN_SHAPE`, for example `bad!name` or anything over 12 characters) also count as failures and ride through as typed. Approval then fails the lookup. I think that is acceptable, since staff get the owner ping. The card and the ping do not say the name was invalid rather than not found, though, and the dropped reasons are discarded (`dropped: []`).

### 3. `interaction.update` on a modal-submit interaction (`src/recruit.js:661-678`) — degrades, does not break

Both handlers call `deferReply` first. `finalizeApplication` then calls `interaction.update(...)`. On an already-deferred interaction this rejects (InteractionAlreadyReplied; I did not confirm the exact error class). Every call site has a `.catch` that logs "[recruit.js] Non-fatal error".

What the applicant sees:
- On success, the `editReply` text from `letThroughFailsafe` stays. That is a correct final message: it names the name as typed and says staff will sort it.
- The code after the failed `update` still runs, so `store.setApplicationSubmitted` is still called.
- Every fail-safe application writes one spurious error line to the console.
- On failure, the message is wrong. See finding 1.

Fix: have `finalizeApplication` use `editReply` when `interaction.deferred || interaction.replied`.

### 4. The submit lock is released before the fail safe finishes (`src/recruit.js:384-398`, `:430-441`)

Both handlers do `return letThroughFailsafe(...)` inside `try { ... } finally { submitLocks.delete }`. The promise is returned, not awaited, so `finally` runs as soon as the handler returns. `letThroughFailsafe` is still awaiting `editReply` and then thread creation.

`pendingApps.delete` runs synchronously, so a second Fix name submit finds no pending record and gets "timed out". `handleModalSubmit` has no pending requirement, though. A second form submit (a double-tap or a retry) during that window passes the lock and `isApplicationSubmitted` (not set until the end of `finalize`).

That can create two threads and two owner pings. The window is a few hundred milliseconds to seconds. The window is real but small.

Fix: use `return await letThroughFailsafe(...)` in both handlers.

### 5. The fail counter can reset or trip early (`src/recruit.js:371-391`, `:421-437`, `:1065`) — design call

- **First submit.** `handleModalSubmit` rebuilds the pending record from scratch, so `rsnFailCount` is always undefined and becomes 1. The `>= 2` check at line 389 is dead code there. The first submit counts correctly.
- **Starting over loops forever.**
  - Iron and guest: the panel tap calls `setPending` with a new `stage: 'pick'` record, which wipes the count.
  - Main: the panel goes straight to the form, and `handleModalSubmit` rebuilds the pending record.
  - Either way an applicant who keeps starting over from the panel gets the first-fail Fix name screen every time and never trips the fail safe. That costs a full re-entry of the form each time, so it is not a tight loop. Anyone retyping through Fix name does reach the fail safe on the second all-fail check.
- **A bot restart** wipes the in-memory pending record, so the applicant has to restart. The same loop exists and the count is lost.
- **A success does not reset the count.** Sequence: all-fail (count 1) → Fix name → found, confirm screen → Fix name again → all-fail (count 2) → let through. The brief's wording is "second all-fail check", which this matches. If you wanted "two failures in a row", the count should reset when a check succeeds.
- **Skipped.** I found no path that skips the increment. Both all-fail branches increment before replying.
- **Fix name modal path.** `handleFixModalSubmit` mutates `p` and `setPending` spreads it, so the count survives the copy. The count lives on `p` and `setPending(p)` is called twice, which is redundant but harmless.

If the start-over loop matters, keep the count in a separate map keyed by user ID, outside `pendingApps`, with its own TTL.

### 6. Approval of a fail-safe record (`src/recruit.js:781-822`, `:904-935`) — mostly fine, one nit

- **Crash risk.** None found. `names` is non-empty in the normal case. The `failsafe` state goes through the same `getStats` branch as `unchecked`, and `getStats` failure is caught.
- **Badge.** `badge: null` for every name, so `setStatedBadge` is never called and `syncModeRoles` is not triggered. Correct.
- **Verified to another member.** `verifiedOwnerOf` rejects it as 'verified to another member', and the failure is reported in the thread. The name is not linked and not stolen. Correct.
- **Not found at approval.** Failure is posted to the thread, and approval still goes through.
- **Nit.** The nickname step runs before prelink and uses `appAnswers.rsn` as typed. A fail-safe approval can set a nickname like `Nick [Typo Name]` for a name that never verified and that the prelink step then rejects. The `unchecked` path has the same behaviour, so this is consistent, but fail-safe names are known to fail at least twice.

### 7. The owner ping (`src/recruit.js:660-669`) — fine, with notes

- **Exactly once.** It fires only when `p.linkState === 'failsafe'`, which only `letThroughFailsafe` sets. `finalize` runs once per call. The one exception is the double-submit race in finding 4.
- **Mentions.** `allowedMentions: { users: [failsafeUserId] }` has no `parse`, so only the owner can be pinged. A typed name containing `@everyone` or a role mention renders as text only. Markdown in the typed name (up to 100 chars, bold-wrapped) can still format the message, which is low risk.
- **Env var unset.** The ping is skipped silently, with no log. The card's Link state field still flags the fail safe. Suggest a one-time `console.warn` at startup or at first use.
- **Env var set to a non-ID.** The send fails and is caught and logged.
- **Documentation.** `FAILSAFE_PING_USER_ID` appears only in `recruit.js`. It is not in any example env file or docs in this repo. Add it wherever deploy env vars are listed.
- **Thread failure.** No thread means no ping, and no one is told (see finding 1).

## Checked and fine

- **Partial case (item 4).** One name found and one dropped means `found.length` is non-zero. Both handlers go to `confirmPayload` and skip the counter. `handleConfirm` stores `linkState: 'partial'` and the dropped names as before.
- **`recordBadgeFor`.** Returns null for `failsafe`, so a fail-safe application stores no badge. The smoke test covers it.
- **`linkStateFieldText('failsafe')`.** Returns the staff-facing flag text. The smoke test covers it.
- **Stored record shape.** `rsn` as typed, `prelink.names[].badge = null`, `linkState: 'failsafe'`. It matches the brief.
- **Pending record.** Deleted before `finalize`, so the applicant cannot confirm twice from a stale pending record.
- **Rest of the diff.** Nothing else in the diff looks wrong.

## Test coverage

`tools/smoke-cards.js` adds two assertions, both on pure helpers. Nothing exercises the counter, `letThroughFailsafe`, the empty-name case, the thread-failure branch, the ping, or the approval path for `failsafe`. Several findings above (1, 2, 4) would be caught by a stubbed-interaction test of `letThroughFailsafe`.
