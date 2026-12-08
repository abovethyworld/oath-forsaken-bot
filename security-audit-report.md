# Security audit: Oath Forsaken bot (second pair of eyes)

- Repo: https://github.com/abovethyworld/oath-forsaken-bot, cloned at `6d30462`
- Scope: src/, deploy/, .github/workflows/, Dockerfile. Read-only. Nothing was changed or committed.
- Builds on the lead auditor's verified list. Where I challenge an item on that list, I say so.
- CONFIRMED = I traced the full path in code. SUSPECTED = plausible, needs a live test or code outside this repo (the website or plugin API).

---

## HIGH

### H1. Any member can make the bot ping @everyone (party hub text in the team "full" ping) - CONFIRMED
- **What:** `sendFillPing` puts the organizer-typed party hub straight into a plain-text message, with no `allowedMentions`:
  - `src/teams.js:3583-3585`: `` channel.send(`${mentions} Team's full. ${where}`) ``, where `where` contains `hub ${team.hub}`
  - The hub is free text with a 32-character limit and no validation. It is set at `src/teams.js:3352-3360` (Set Hub modal) and `src/teams.js:2747-2753` (the personal default, copied into every new team at `src/teams.js:1979`).
  - The client is built with no default `allowedMentions` (`src/index.js:64`). The bot holds Administrator, which includes Mention Everyone, so Discord honours the mention no matter what the channel overwrites say.
- **Attack:** A member creates a ToA team with size 2 (`sizeOptionsFor` allows 1 to 8, `src/teams.js:1266-1269`) and sets the hub to `@everyone`, `@here` or `<@&roleId>`. When an alt or any other member joins, the bot posts "… Team's full. hub @everyone" in the listings channel and pings the whole server. Team buttons skip the cooldown (`src/index.js:347`), so the alt can leave and rejoin to fire it again. Each refill deletes the old ping and sends a new one (`src/teams.js:3576-3579`). This is repeatable server-wide spam from a plain member on launch day.
- **Smallest fix:** On that send, add `allowedMentions: { users: Object.keys(team.members) }`. Better defence in depth: give the client a default, `new Client({ ..., allowedMentions: { parse: ['users'] } })` at `src/index.js:64`. The few sends that really must ping a role already pass their own `allowedMentions`, which overrides the default (for example `recruit.js` staff ping, `tickets.js`/`recruit.js` welcomes).

### H2. Auto-deploy ships images that failed the guards and smoke workflows - CONFIRMED
- **What:** `.github/workflows/docker.yml:3-6` builds and pushes `:latest` on every push to main. It has no `needs:` on, or `workflow_run` gate behind, `guards.yml` or `smoke.yml`; all three run in parallel. `deploy/bot-deploy.sh:36-81` pulls `:latest` every 15 minutes (`deploy/oath-forsaken-autodeploy.timer:6`) and restarts. So a push that trips the secret/privacy guard, or breaks the smoke suite, still goes to production.
- **Attack / impact:** On top of the lead's "push to main = production" finding: even the existing checks protect nothing. A malicious or mistaken push reaches the live bot in about 5 to 20 minutes, with the full `.env` (Discord token with Administrator, WOM, RuneProfile and Google credentials) and read-write `data/` (`deploy/oath-forsaken-run.sh:17-21`). Nobody has to look at anything first.
- **Smallest fix:** Turn docker.yml into a `workflow_run` on `smoke` with `conclusion == 'success'`, or merge the three into one workflow with `needs: [guards, smoke]`. Add branch protection on main with the guards and smoke checks required.

### H3. Rollback is undone by the autodeploy timer, and a failed deploy is retried every 15 minutes - CONFIRMED
- **What:** `deploy/bot-rollback.sh:32-45` swaps `image-pin` back to the previous digest, but `:latest` still points at the bad image. On the next timer tick, `deploy/bot-deploy.sh:41-67` sees `new_digest != current_digest` and redeploys the bad image. The same happens after an automatic rollback (`bot-deploy.sh:88-100`): every 15 minutes it pulls the same bad digest again, restarts, fails the health check and rolls back. That is a restart loop with roughly 2-minute outages.
- **Attack / impact:** During an incident (for example a bad or malicious image), the operator's rollback holds for 15 minutes at most unless they also remember to stop `oath-forsaken-autodeploy.timer`. A malicious image that passes the weak health check (M4) simply comes back.
- **Smallest fix:** In both scripts, write the rejected digest to `/opt/oath-forsaken-bot/image-blocked`. In `bot-deploy.sh`, `exit 0` when `new_digest` is in that file. Alternatively, have `bot-rollback.sh` run `systemctl stop oath-forsaken-autodeploy.timer` and print that it did.

---

## MEDIUM

### M1. No mention filtering anywhere by default, and the bot has Administrator - CONFIRMED (pattern), plus two more instances
H1 is the worst case. The same pattern appears where text from outside the bot reaches `send()`:
- `src/recruit.js:976`: `Link failed for <@id>. Name given: ${f.rsn}`, with no `allowedMentions`. In the fail-safe path, names are only split on `,` and `/` (`parseRsnList`, `src/recruit.js:77-90`, used at `:555`). The `RSN_SHAPE` check is skipped, so an applicant can submit `@everyone` as their name twice. On approval, the Wise Old Man lookup fails and the bot posts it in the application thread, pinging everyone who can see the applications forum (staff). CONFIRMED path; needs a staff approval to fire.
- `src/plugin-connect.js:168-170`: held-sync lines from `data/plugin-sync/held.jsonl` (written by the site plugin API from plugin input) are posted with `entry.rsn` and `entry.field` interpolated and no `allowedMentions`. SUSPECTED: depends on whether the API validates `field` and `rsn`.
- **Fix:** The client-level default in H1 closes all of these at once.

### M2. Several JSON stores return an empty state on any read error, and the next write wipes the file - CONFIRMED
- `src/teams.js:303-309` (teams.json), `src/teams.js:337-343` (rsn-links.json), `src/bounty.js:62-68` (bounty state), `src/plugin-connect.js:34-40` (codes.json), `src/bump-tool.js:46-55`, `src/website-controls.js:35-41` all `catch {}` every error and return `{}`.
- The very next mutation, for example `mutateRsnLinks` (`teams.js:393-398`) or `issueCode` (`plugin-connect.js:51-60`), saves that empty object plus one new entry over the real file. That loses every RSN link, every verified claim, every live team or bounty, or every member's plugin code (issuing one code wipes everyone else's).
- `src/store.js:52-63` is safer but still too broad: any error other than ENOENT (EACCES after a bad `chown`, EMFILE under load, EISDIR) renames the file to `.corrupt-*` and starts empty. A transient error therefore becomes permanent data loss for strikes, tickets, applications, membership and seniority records.
- **Trigger:** A truncated or hand-edited file, a second writer (the website or plugin API shares `data/plugin-sync/`), or fd exhaustion.
- **Smallest fix:** Return empty only on `ENOENT`. On any other error, throw, so the mutation aborts and the file stays as it was. Alert to the health channel.

### M3. Write-capable CI uses tag-pinned third-party actions and an unpinned base image - CONFIRMED (config)
- `.github/workflows/docker.yml:23-43`: `docker/setup-buildx-action@v3`, `docker/login-action@v3`, `docker/metadata-action@v5` and `docker/build-push-action@v6` run with `packages: write` and get `GITHUB_TOKEN`. A moved or compromised tag (the tj-actions/changed-files pattern) can push its own `:latest`, which H2 then auto-deploys with the production `.env`.
- `Dockerfile:6,12` uses `node:22-alpine` with no digest, so any upstream change flows into production on the next push.
- **Fix:** Pin every action to a full commit SHA (Dependabot can bump them) and pin `node:22-alpine@sha256:…`.

### M4. Deploy health check passes builds that crash after login - CONFIRMED
- `deploy/bot-deploy.sh:23-34` passes as soon as journald shows `Logged in as` once and the container is running. `Logged in as` is printed first in `ClientReady` (`src/index.js:92`), before slash-command registration (`:131`) and the startup sweep 30 seconds later (`:163`). A build that throws in either of those passes the check. systemd then restarts it every 10 seconds (`deploy/oath-forsaken-bot.service:17-18`), and nothing rolls back.
- **Fix:** After seeing `Logged in as`, wait about 90 seconds more and also require that `systemctl show -p NRestarts oath-forsaken-bot` hasn't changed and the journal shows exactly one `Logged in as` since `$since`.

### M5. "Verified" RSN ownership is first-come, first-served on what the plugin reports - SUSPECTED (site API not in repo)
- `src/plugin-connect.js:105-138` turns any member record stamped with a `discordId` into a verified link (`markVerified`, `src/teams.js:449-464`). That verified claim then blocks the real owner: `readRsnFromModal` refuses the link (`src/teams.js:1437-1440`), site link requests are dropped (`src/link-requests.js:63-66`), and approval pre-linking fails (`src/recruit.js:842-845`).
- The plugin is client-side. If the API only trusts the RSN in the sync payload, any member with a `/connect` code can POST a sync for a clanmate's (or staff member's) RSN, take the verified claim, and lock the real owner out until an admin runs `/force-unlink`.
- **Check / fix:** Confirm what the API checks before stamping. At minimum, don't let a plugin sync claim an RSN that is already linked (unverified) to a different Discord user without staff review. Route it to `held.jsonl` instead.

### M6. Vulnerable undici (high) and qs (moderate) in the shipped image - CONFIRMED (npm audit)
- discord.js does all REST and gateway work through undici. The advisories include memory/DoS issues and a TLS certificate-validation bypass when TLS options are dropped in `Agent`. Dependabot security updates are off, so nothing will flag the next one.
- **Fix:** Run `npm audit fix`, commit the lockfile, and turn on Dependabot security updates (it is safe to enable on a public repo).

### M7. Team buttons are exempt from the cooldown, and each tap re-renders the party board - SUSPECTED (needs a load test)
- `src/index.js:347` skips the 2-second button cooldown for every `team:` button. Each join or leave calls `refreshListing` (`src/teams.js:3532-3553`), which re-renders the party board PNG in pure JS and edits the message, plus a fill ping on fill. Nothing is debounced.
- A member and an alt hammering Join/Leave can starve the event loop (the code itself records a 3-second interaction miss from loop starvation on Nov 2, `src/index.js:282-285`) and burn through Discord's per-channel rate limits. Every other member's interactions then fail.
- **Fix:** Keep the wizard-step exemption but put join/leave back under the cooldown, and coalesce `refreshListing` per message (one render in flight, one queued).

---

## LOW

### L1. Tenure can be accrued by linking someone else's unverified RSN - CONFIRMED (slow impact)
- Any member can link any RSN that WOM knows and nobody has verified (`src/teams.js:1428-1445`). `membership.computeMemberIds` (`src/membership.js:34-42`) then counts the linker as in the clan whenever that name is in the WOM group, and `tenure.reconcileAll` (`src/tenure.js:116-125`) starts their clock. `syncSeniority` (`src/seniority.js:194-234`) hands out tenure ranks from that clock to anyone with recorded member standing.
- Recorded member standing is self-service for any approved guest via Become a Member (`src/tickets.js:330-352`, which writes `setMembershipStanding(..., 'member', 'promotion')` with no staff step).
- **Net effect:** An approved guest who never joins the clan chat climbs the tenure ladder on a clanmate's name. The clock starts at link time, not at the real member's join date, so it is slow.
- **Fix:** Only count verified RSNs (or ones staff linked) in `computeMemberIds`, or require the RSN not to be linked to someone else.

### L2. Some commands rely only on default member permissions - CONFIRMED
Server admins can override default command permissions in Server Settings > Integrations, so the handler should check too. These handlers have no check of their own:
- `/roster`: `src/roster.js:123-134`. It posts an embed with arbitrary title text into whatever channel it is run in.
- `/setup-team-panel`: `src/teams.js:3894`
- `/setup-cc-checklist`: `src/cc-checklist.js:388-392`

Every other state-changing command I checked also checks `isStaff` or permissions in the handler.

### L3. Bounty proof thread can fall back to a public thread - CONFIRMED
- `src/bounty.js:528-538`: if creating the private thread fails, it retries with no `type`, which makes a public thread in #contact-staff. The member's proof and the staff Grant/Reject buttons then sit in a thread everyone in that channel can see. The buttons are still staff-gated.
- **Fix:** Drop the fallback and tell the member to contact staff.

### L4. Discord client has no `error` listener - SUSPECTED
- `src/index.js:64` has no `client.on('error')`. If discord.js emits `error`, EventEmitter throws, which hits `uncaughtException` and `process.exit(1)` (`src/index.js:12-18`). That is a 10-second outage plus a restart.
- **Fix:** `client.on(Events.Error, (e) => console.error('[client]', e))`.

### L5. Prototype keys reach the boss shortcut - SUSPECTED
- `!constructor` / `!__proto__` match `ACTIVITIES[key]` in `kcEntry` (`src/showoff.js:218-222`) because the tables are plain objects. The result is a junk lookup or a thrown error. It is caught at `src/index.js:448`, so there is no crash, only a wasted lookup.
- **Fix:** Use `Object.hasOwn(ACTIVITIES, key)`.

### L6. Smaller races and spam
- **Ticket duplicates:** `src/tickets.js:79-129` checks for an existing ticket, then awaits thread creation, then records it. Two ticket buttons more than 2 seconds apart while thread creation is slow give two tickets. Fix: claim with an in-memory set like `submitLocks`.
- **/poll spam:** `/poll` has no default permission (`src/polls.js:236-245`). Every use posts a review card in staff chat, so the only throttle is the 3-second per-user command cooldown. Fix: add a per-user pending-draft limit.
- **Suggestion cooldown:** `src/suggestions.js:71` doesn't recheck the cooldown on modal submit, and anonymous suggestions keep no record of the author for staff.

### Challenges to the "already verified" list
- **Bump button:** Confirmed it has no clicker check (`src/bump-tool.js:243-263`). Impact stays low because the panel and reminder live in a staff thread.
- **No secrets in the image:** Holds. `.dockerignore` excludes `.env`, `data` and `.git`. `config.json` (IDs only) is copied in.
- **Runtime data and the Google token:** Secrets do exist at runtime in `data/`: the Google OAuth refresh token (`src/gcal.js` `saveTokens`) and the plugin code hashes. If the website container mounts the whole `data/` directory rather than only `data/plugin-sync/`, the site also holds the Google refresh token. Worth checking the site's mount.
- **Outbound calls:** Every member-supplied name in a WOM or RuneProfile URL goes through `encodeURIComponent` (`src/wom.js`, `src/runeprofile.js`) after an `^[A-Za-z0-9 ]{1,12}$` check (`src/showoff.js:88-97`, `teams.js:1436`). Hosts are fixed constants, so I found no SSRF or header injection. Member-facing error replies are generic. `err.message` only reaches staff (health channel, /bot-status, `tickets.js:178`).
- **Mutation queues:** The `mutateTeams` and `mutateBounty` queues are sound for in-process lost updates. The risk is a second process writing the same files (M2). Note that `atomicWrite` uses a temp name of `${file}.${pid}.tmp`, and the PID is low and identical across containers, so two containers writing the same file on the shared volume would share a temp path.

---

## Improvement ideas (reliability / operability)
1. **Single-instance guard:** `bot-deploy.sh` has no lock. A manual run that overlaps a timer run can interleave pin writes. Use `flock /run/bot-deploy.lock`.
2. **Health-channel alert on deploy and rollback:** Have the deploy and rollback scripts post the digest and outcome there, so a 3 a.m. deploy is visible.
3. **Image provenance:** Add `provenance: true`/`sbom: true` to build-push and, if feasible, cosign-sign the image and verify the signature in `bot-deploy.sh` before pinning.
4. **Backups:** `data/` is the only state, on one VPS volume. A nightly tarball with a few days kept would turn M2-style losses into a 5-minute restore.
5. **Pass-through crash handling:** `unhandledRejection` only logs `reason.message`. Logging `reason.stack` would make field crashes debuggable.

---

## npm audit (verbatim, `npm audit` in the clone)

```
# npm audit report

qs  6.7.0 - 6.16.0
Severity: moderate
qs : qs.stringify with arrayFormat 'comma' throws an uncaught TypeError on array elements carrying a non-callable own toString (DoS) - https://github.com/advisories/GHSA-6pq8-jhm2-2vcw
fix available via `npm audit fix`
node_modules/qs

undici  4.0.0 - 6.29.0
Severity: high
undici vulnerable to Denial of Service via unbounded memory in the EventSource parser - https://github.com/advisories/GHSA-4qv8-2p9j-2685
undici vulnerable to Denial of Service via unhandled error on excessive content-encodings - https://github.com/advisories/GHSA-xjj6-f33q-929c
undici vulnerable to TLS certificate validation bypass via dropped tls options in Agent - https://github.com/advisories/GHSA-2m5v-pch6-74hx
undici vulnerable to Denial of Service via TLS 1.2 certificate-changing renegotiation - https://github.com/advisories/GHSA-qrxm-fqhp-jwvm
undici WebSocket client vulnerable to Denial of Service via unbounded automatic PONG buffering - https://github.com/advisories/GHSA-9fm3-97px-rjf6
fix available via `npm audit fix`
node_modules/undici

2 vulnerabilities (1 moderate, 1 high)

To address all issues, run:
  npm audit fix
```
(Full output saved in `npm-audit-full.txt` alongside this report.)
