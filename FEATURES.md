# The Bot, Organized

The trunk is the bot itself. Every feature is a branch off the trunk:
it has its own files, its own data, and named connections to the other
branches. Nothing lives in two branches at once. When a branch dies, it
goes to the box (the `archive/scrapped-2026-12` branch) - never deleted.

Written Dec 22, 2026 in the cleanup the owner ordered. Keep this file true:
a feature that is not listed here does not exist, and a feature listed
as live must be live.

## The trunk (core - every branch hangs off these)

- **Boot and routing** - `src/index.js`: starts the bot, registers the
  14 slash commands (the `command-registration` job), routes every
  button, select, modal, and message, runs the ~35-step startup
  sweep (the `startup-sweep` job) and the two schedulers.
- **Routing tables** - `src/commands.js` (commands), `src/buttons.js`
  (buttons, selects, modals by prefix).
- **Scheduling and health** - `src/jobs.js`, `src/job-status.js`,
  `src/bot-health.js`: every automatic job records its state to
  `data/job-status.json`; a job past twice its period alerts Bot
  Health. Alerts ping nobody.
- **The test account pings nobody** - the permission-audit canary
  (`AUDIT_CANARY_USER_ID`, read only through the conversation
  engine's `isTestAccount` door) stands outside every ping path:
  a bounty claim or proof check, a conversation open on any lane
  (the engine's open door suppresses even a caller-supplied
  opening ping for it), an application and its decision, a CC
  checklist filing, a WOM Sync case, a reminder or gone-quiet row
  (it never becomes one), a welcome post, a staff-link log post
  under it notifies no one (owner ruling, Dec 26, 2026, after a
  bounty test claim pinged the owner and the Inquisitor for
  real). Real members' pings are unchanged on every path.
- **Data store** - `src/store.js`: every `data/*.json` file is loaded
  and saved through here.
- **Event bus** - `src/events.js` (Stage 6): branches announce what
  happened (`application.decided`, `member.left`, `member.returned`,
  `standing.changed`) instead of reaching into each other; every
  subscriber is wired in this one file. Queries stay direct calls.
  The comp-roster refresh, the WOM applicant-case clear, and the
  champions filed-guard clear each have exactly one path, this
  bus (Dec 23, 2026, fix-all round 2): no direct calls to
  `scheduleRefresh`, `clearApplicantNameCase`, or
  `clearFiledGuardsForRemoved` remain outside their owner modules.
- **Storage backend** - `src/db.js` (Stage 5): the SQLite copy of
  every top-level store, behind the store's own primitives.
  `STORE_BACKEND` picks the mode: `json` (default, files only),
  `verify` (files serve, database dual-written and compared, any
  divergence logged to `data/stage5-divergences.jsonl` and Bot
  Health), `sqlite` (database serves; the website contract files
  are still published as files). The one-shot import and rollback
  tools (`tools/migrate-to-sqlite.js`,
  `tools/export-from-sqlite.js`) moved to the box on Dec 24, 2026;
  see The box below.
- **Panel store** - `src/panel-store.js`: where every stored panel's
  message lives (`data/panel-messages.json`, keyed by panel name).
  A panel refresh edits its stored message in place instead of
  posting a second copy; a stored message deleted by hand falls
  back to a fresh post and the record is rewritten.
- **Pin door and pin notices** - `src/pin-door.js`: the one door for
  pinning a standing post, so a failed pin logs and raises one Bot
  Health entry instead of failing in silence. `src/pin-notice.js`
  carries the owner's Dec 26, 2026 rules: whenever the bot pins
  anything, Discord's "pinned a message to this channel" system
  post (authored by the bot, message type 6) is deleted on sight by
  a message watcher, in the same pass as the pin, so no pin notice
  ever stands; and the bot's "started a thread" system post
  (message type 18) is deleted on sight the same way. One watcher
  covers every pin door, present and future, because Discord
  authors the notice as the account that pinned. A member's own pin
  notice or thread-start post names the member and stays.
- **Shared guild cache** - `src/guild-cache.js`: one shared fetch of
  the guild's members and channels (5-minute TTL, one in-flight
  fetch shared by concurrent callers) so the startup jobs and the
  periodic syncs do not each pull the whole server again. Since
  Dec 30, 2026 the member fetch also waits out a rate-limit
  window: Discord rate-limits the gateway member list hard in
  the minutes after a restart, so a rate-limit-shaped failure
  (a 429, or an error carrying a retry-after) waits the stated
  window plus a small buffer (the whole wait capped at 60
  seconds) and retries once at this one shared door, which
  covers every caller - the reminder sweep, the hub's all-cards
  Refresh chain, the boot pass, the WOM Sync panel. The same
  one retry covers the limit's silent form - the gateway sends
  no member chunks and the fetch gives up with "Members didn't
  arrive in time" (the shape the first in-window proof run hit
  after the deploy; its own long wait was the window, so the
  retry waits the short default). A second failure reports
  failed as before; other errors never retry.
- **WOM rate limiter** - `src/wom-limiter.js`: the one door every
  live Wise Old Man API request passes through. It enforces WOM's
  Oct 25, 2026 caps (keyless 20/min, 500/hour, 3,000/day; keyed
  100/min, 20,000/day), picked by whether `WOM_API_KEY` is set;
  cached reads never touch it.
- **Shared utilities** - `src/utils.js`: the shared helpers every
  branch reads through (the house red, the permission and staff
  checks, the one home for the minute/hour/day/month length
  constants since the Dec 24, 2026 fold). A new shared helper
  belongs here, not copied into a branch.
- **Settings and wording** - `src/config.js` + `config.json`, with
  staff wording overrides in `data/panel-text.json` (Owner Controls).
  User IDs are not settings: the six member-keyed values (reminder
  and comp-reminder ping targets and exclusions, the modmail owner
  and thread-add exclusions, the DropTracker relay account) live
  in environment variables and are overlaid onto the config by
  `src/config.js` at load (Dec 23, 2026); the committed config
  carries none. The recap's drop notes live in the data store
  (`data/drop-notes.json`, read through `src/store.js`), not in
  config.

## The shared roots (what the branches interconnect through)

Four records carry almost everything. Most "mess" in this repo is a
branch quietly reading or writing one of these without saying so.

1. **The membership record** (`data/membership.json`) - who is a
   member, guest, Friend, or removed. Written by Applications,
   Set Standing, and the role watch. Read by nearly every branch.
   The door is closed (Stage 3): the file is named only by
   `src/store.js` and `src/membership.js`, plus one named exception:
   `src/commands.js` (~line 106) names it for an `fs.statSync`
   freshness check in the owner status embed (stat only, no
   contents read); every reader goes
   through `store.getMembership` (the promotion snapshot/restore
   pair lives in the store too), and the structure guard holds
   the line.
2. **The RSN link store** (`data/rsn-links.json`) - which RuneScape
   names belong to which member. Written by approvals, staff links,
   website link requests, plugin sync, and the rename watch.
   The store's code lives in `src/rsn-links.js`: it is the one
   writer (no file outside it writes this record), and it holds the
   shared reader and entry logic. Every reader goes through this
   door (Dec 23, 2026, fix-all round 2): membership, the character
   pet sync, the comp roster, the RSN lookup panel, the profile
   warm-up sweep, the showoff leaderboards, and the role watch
   (which takes `getRsnEntry` from here, not the teams shim) all
   read through `src/rsn-links.js`. The structure guard's
   direct-reader allow-list for this file is empty, so a new
   direct reader fails the guard. The module also holds the one
   full-list render (`rsnListTextOf`): every staff surface that
   names a person for action (CC checklist, Reminders) prints
   every linked name with the active one marked, never the
   active name alone. The writer moved out of `src/teams.js`,
   but `src/teams.js` itself is still a ~3,963-line file holding the
   entire team finder (its panel, listings, and settings popup stand
   in the new card style since Surface 15). Every caller reads the
   link store through `src/rsn-links.js` directly (the Dec 25, 2026
   bridge removal: the re-export shim that stood inside
   `src/teams.js` is gone, and no file enters the store through
   `src/teams.js`). The
  `links-reconcile` job re-checks verified links and held posts
  hourly.
3. **The Wise Old Man group list** (`data/wom-group.json`) - refreshed
   daily from the WOM API by `src/website/friends.js` (`syncWomGroup`,
   ~line 129, written via `store.atomicWrite`); that file is the one
   writer. The membership test, the tenure clocks, and the drift
   cases all key off it. Every reader goes through the reader door
   `src/wom-group.js` (Dec 23, 2026, fix-all round 2): membership,
   the comp roster, and the profile warm-up sweep read through it.
   The showoff ranked names no longer read it at all: the ranked
   pool counts member claims only (Dec 27, 2026), and
   `cardTrackedNames` reads the list only as a health signal for
   its own derivation. The structure guard's
   direct-reader allow-list for this file is empty, so a new
   direct reader fails the guard.
4. **The CC checklist** (`data/cc-checklist.json`) - the one work queue
   for in-game rank changes staff do by hand. Fed by Seniority,
   Applications, Competitions, the role watch, and Leavers. Every
   filing passes the guard in `src/actionable.js`. The record's
   owner is `src/cc-checklist.js`: it is the only file that names
   `data/cc-checklist.json`, and it owns the panel and the filing
   paths the guard in `src/actionable.js` checks. Reader
   consolidation (Stage 4): this module reads RSN links only through
   `src/rsn-links.js` and leaver cases through the Leavers door
   (`loadCases`), and the Staff Hub queue counts now read every root
   through its owner's door or read-only snapshot, never the file.

## The branches

### 1. Cards and stats (member-facing)
Commands: /kc /clog /profile /skills /total /compare /dry /gains
/leaderboard /activity, plus the same by text command and boss
shortcuts. Files: `src/cards/showoff.js`, `src/cards/gains.js`, `src/cards/luck.js`, `src/cards/activity.js`,
`src/cards/wom.js`, `src/cards/runeprofile.js`, `src/cards/item-icons.js`, `src/cards/party-board.js`
(shared PNG codec, font atlases, and icon assets for the card commands). Data: WOM cache,
RuneProfile cache, gains snapshots (kept by the `gains-snapshot`
and `wom-gains` jobs), luck files (kept by the `luck-refresh`
job), per-user card defaults. Connects to: WOM API, RuneProfile API, the card service
(draws the pictures; the same words as container text in the new card style if it is down, Surface 15). Render engine:
the card service lives in this repo at
`services/card-service/card_service.py` (the source of truth),
running live as `/opt/oath-forsaken-bot/services/card-service/card_service.py`
on the bot VM (127.0.0.1:8902, `oathforsaken-cards.service`) since
the Dec 22, 2026 move out of the website's folder; the old
webroot copy is gone (only dated backup copies remain there).
Deploy
it with `services/card-service/deploy-card-service.sh`.

### 2. Character
Command: /character (card + maker). Files: `src/character/character.js`. Pet sets
sync from RuneProfile (`pet-sync` job). Connects to: the clan
website's character service, which holds the character records
(moved clan-side in the Dec 22, 2026 untwine). The card, the maker,
and the Save/Cancel answers stand in the new card style (Surface 15):
the name and stat lines as text, the portrait in the gallery, the
buttons inside the frame.

### 3. Guide
Command: /help. Files: `src/guide/guide.js`, `src/guide/panel-text.js`. Wording source is
the bundled `src/guide/guide-content.json` plus panel-text overrides. The menu answers in
the new card style (Components V2 container, house red): the banner picture in the gallery
slot when the card service answers, the clan logo as a Section thumbnail at the responsive
size (Medium Responsive) beside the title and intro, the command groups as text, and the
same buttons inside the frame. The setup card behind View Setup Guide stands in the same
new card style (Surface 15): its title as the heading, its words as text, its four buttons
inside the frame.

### 4. Applications
Panel: Join as Member / Join as Guest. Files: `src/applications/recruit.js`,
`src/applications/app-tags.js` (New / Approved / Denied tags), `src/applications/application-open.js`
(the one rule for "still waiting" - the Staff Hub, the leave handler,
and WOM Sync all read it). Writes the membership record and pre-links
RSNs on approval. Data: `applications.json`, `application-stats.json`,
`badges.json`. Card style (Surface 11): the Apply-Here panel post and
the forum review card stand as Components V2 containers in the house
red, the panel's words read back from buildPanelEmbed and the card's
from buildReviewEmbed so the forms cannot drift, and the decision
stamp lands in whichever style the starter stands in. The pick
screens keep their content-plus-buttons shape (shared with the
Become a Member door, which rewrites their button ids).

The front room: the duplicate Rules and Clan-Ranks channels in
THE GATE (config `channels.rulesCopy` / `channels.clanRanksCopy`)
carry the standing channels' posts for new members, who cannot
see the standing pair. The `front-room-sync` job and the message
events wired in `src/index.js` keep the copies one for one with
the standing channels (`src/applications/front-room-sync.js`):
a post added, edited, or deleted in a standing channel is
mirrored into its copy as it happens, and the hourly walk repairs
any drift the events missed. Sync flows standing to copy only;
the bot never writes in the standing channels. The pairing lives
in `data/front-room-sync.json`. A repair that cannot be completed
raises one Bot Health entry, no pings.

### 5. Tenure and seniority (ranks)
Files: `src/ranks/tenure.js`, `src/ranks/seniority.js`, `src/ranks/role-sync-panel.js` (its render
rides the Owner Controls Sync seniority answer in the new card style: buildEmbed's words as
container text in a house-red frame, the sync line as the frame's first text, the Fix buttons
inside the frame). The clock
(branch root: tenure.json) runs while a linked name is on the WOM
group list, seeded from the recorded membership date. The daily sync
advances Discord rank roles, publishes `seniority.json` (the site and
the title-off targets read it), posts promotion stories, and files
the CC grant - never as a ladder entry for staff, never on hold
(`seniority-holds.json`), never while a winner title is live.
A staff holder's filing is the staff rank hold instead
(`src/cc-checklist.js` reconcileStaffHolds): one standing checklist
entry at their staff rank, held until a Done tap on the entry
confirms the rank was set in game, and released when the staff
role goes. The accounts the hold covers are the person's linked
accounts that stand in the Wise Old Man group - the group's
accounts are the active staff accounts - read live at render
through the one group reader (`src/wom-group.js`), so an account
joining or leaving the group flows through on the next panel
refresh; a linked account outside the group stays off the hold,
and an unreadable group list falls back to the full linked list.
The owner's hold renders its target as the in-game key ranks
instead of the role name: the gold key (Owner) on the active
account, a silver key (Deputy Owner) on every other listed
account, because the owner can only wear the key rank. A
role-change trigger in `src/ranks/seniority.js` runs the same pass
for one person the moment a staff, Member, or Guest role lands on
or leaves them; the daily sync stays as the backstop.
The staff bundle (`src/staff/staff-bundle.js`) rides that trigger:
holding any role on the one staff list (config.roles.staff) keeps
Doorman and CC Updater on the person, granted in the same pass the
staff role lands, and both come off in the pass where the last
staff role leaves. A hand removal of either role while the person
stays staff is recorded as their choice in
`data/staff-bundle.json`, and the bundle never re-grants that role
while they stay staff; leaving staff clears the record, so a
return grants both fresh. The bundle roles stay outside the
trigger's watched set, so the bundle's own grants and removals
can never loop it, and a failed grant or removal reports to Bot
Health with no pings.
Ascendant, the top rank, is hand-picked: no bot path, on purpose.

### 6. Competitions
Files: `src/competitions/competitions.js` (standings every 3h to the site and /comp),
`src/competitions/champions.js` (hourly: ended comps archived to `champions.json` and
`comp-results.json`, winner roles, title entries, the title-off pass,
the off-group checklist sweep), `src/competitions/comp-hub.js` (/comp: the reply stands in the new card style, the drawn card in the frame's gallery or the exact words as container text when the card service is down), `src/competitions/comp-roster.js`
(the name list staff build comps from), `src/competitions/comp-reminders.js` (the
calendar home for comp weeks; its Tuesday and Friday posts are retired),
`src/competitions/comp-card.js` (one live card per comp in the staff hub:
steps tick from live proof, the week's owner is pinged only about missing
steps, a staff Claim tap moves the ping, Friday verifies the comp went
live, and the card flips to a winners stage at week's end), `src/competitions/wrapped-recap.js` (the recap deck),
`src/competitions/comp-reader.js` (the comp-history reader and comp model both
wrapped modules share), `src/competitions/sotw-wrapped-demo.js` (the SOTW
Wrapped demo deck: the Slayer Skill of the Week, WOM competition 170822, in
the wrapped slide shape through the same renderer).
Comps are created by hand on Wise Old Man; the bot has no WOM write
access. *Note on `src/competitions/wrapped-demo.js`: it started as a one-week
demo, but it is LIVE, not dormant. The live recap
(`src/competitions/wrapped-recap.js`) requires it and uses its
`placeWord`, `mentionMap`, and `announcementText`, and its buttons
are routed live in `src/buttons.js`. The comp reader was extracted
from it into `comp-reader.js`, which the recap and the demo both
read through, but the demo file itself stays live while the recap
depends on it.*

### 7. Conversations (Contact Staff + modmail, one engine)
Files: `src/conversations/conversations.js` (the engine), `src/conversations/tickets.js` (the Contact
Staff panel door), `src/conversations/modmail.js` (panel door + the legacy lane),
`src/conversations/transcript-finder.js` (searches both transcript logs). One open
conversation per person; the member talks in DMs, staff in a private
thread. Conversations opened before the Dec 20, 2026 merge finish on
the old modules - a draining lane, not a second system. Every new
conversation thread, from every door, opens under the Modmail
channel (config.modmail.parentChannelId; owner ruling, Dec 26,
2026: "It should all be put in mod mail at this point"); the
engine's router tells its threads from the legacy lane's by the
engine record, not the parent channel, so a thread opened before
the move under Contact Staff finishes on the engine. Every post in
the lane stands in Discord's new card style (Components V2, Dec 25,
2026): the Contact Staff and Modmail panels, the mirrors in both
directions, the thread header, the kind card, the opening DMs, the
close and Mod-Log posts, and the start flow's picker and started
cards are house-red containers carrying their words as text, each
embed builder staying the single source of its words through the one
converter in modmail.js; a picture beside a mirror's words (the
member's avatar, the staff member's avatar, the server icon) stands
as the Section thumbnail at Medium Responsive (size 2), and the two
standing panels convert a pre-style post once (replaced, record
repointed, pin carried) and edit in place after. The thread header
also carries the Replying as button (Dec 26, 2026): the setting
lives on the conversation record (`replyAs`), starts on Staff for
every new conversation, and names one staff member's replies to the
member with that member's own name, bare, and their own profile
picture in the card's corner slot, only in that conversation and
only for that member of staff; anonymous replies keep the shared
staff name and no picture. The header label always shows the
current setting, and the thread mirror and the transcript keep the
true author either way. The Modmail panel is the inbox,
count-led (the panel split, Dec 26, 2026: it stopped sharing
the Mod-And-Notes dashboard's body): the waiting count leads as
the picture's big number (waiting now, from the open records
across both conversation stores — the same set Needs Attention
counts), the waiting list under it (name first, the lane the
record carries, longest waiting first, capped at five with a
"+N more waiting" row; a row's wait runs from the member's last
logged message when the log proves one, else from the open),
the standing How-it-works words small under the list, the
week's opened and closed counts (from the "Conversation
opened" / "Conversation closed" system lines in both transcript
logs) as one small line in the picture's foot, and Start
modmail beside Open modmails. The test account (the
permission-audit canary) stands outside every one of these
counts and the waiting list itself (owner ruling, Dec 26,
2026: "Leave the test account out of the counts"), through
conversations' own `isTestAccount` door; Needs Attention's
modmail count reads the same stores and leaves it out the
same way, so the hub's Modmail row agrees. Since the panel-look build
(Dec 26, 2026) the panel's words are drawn into a picture by
the card service in the CC Rank Checklist's shape
(`panelCardData` / `panelCardPayload`, the big number through
the renderer's hero), the picture at the top of the card and
the two buttons live under it; the text render stays as the
card-service-down fallback, and a standing text-shape post is
replaced by a fresh picture post (the shape recorded in
`data/modmail-panel.json`).
(the link lands on the longest-waiting conversation's
thread, the Modmail channel when none are waiting). A
store-change refresh off the same door the hub uses — either
conversation store or either transcript log — keeps it current,
debounced and signature-guarded. The Start modmail flow lost its
first-message form at the owner's word (Dec 26, 2026): the pick
now answers with a confirm card naming the member ("Are you sure
you want to message this person?"), the confirm opens the thread
with nothing sent, and staff type in the thread. The form's submit
handler stays in the engine dormant; nothing shows the form.
Above the panel stands a header post of its own (Dec 26, 2026,
the owner's ruling "You removed my headers": a panel's header
card stands above the panel as its own post). The art ships in
the repo (`assets/modmail/Modmail-Header-v7.png`, 1200x360, the
house frame) and `ensureModmailPanel` keeps the pair: the header
is posted from the asset when missing, pinned, and never
deleted, and the panel re-posts fresh under it whenever the
header had to be (re)posted or stands below the panel. The
tracked header id lives in `data/modmail-panel.json`
(`headerPostId`), seeded from config's `modmail.headerMessageId`.
Every pin in the pass deletes its pin notice in the same pass,
so no "pinned a message" system post stands in the channel.
A staff close is soft (Dec 26, 2026): the thread locks and
archives as before and the transcript posts to Mod-Log, the
record stays in the store stamped `closedAt`/`closedBy`, and
the close's last step sends the member the closing notice (the
owner's approved words, held in `SIGNED.closedDm`) through the
same member DM door the staff replies use; an undelivered
notice is written into the transcript log and the close stands
either way. A closed record counts as waiting nowhere (the
panel stats and Needs Attention both read through the engine's
`isClosedRecord`), and the thread doors answer for it exactly
as for a missing record. The member's next message revives the
same conversation: the same thread unarchived and unlocked,
the stamp cleared, one plain line in the thread, and a reopen
line in the log - no new thread and no new opening notice. A
message that arrives while that conversation's close is still
running is the one exception (the Dec 21, 2026 race, kept): it
opens a new conversation instead of waking the closing thread.
There is no expiry: a closed record stands until it is revived
or its thread is proven gone, when the record clears (Bot
Health told) and the next message opens fresh. The Replying as
setting stands across a reopen, because the reopened
conversation is the same conversation; a brand-new record
still starts on Staff.

### 8. Leavers and restores
Files: `src/leavers/leaver-cleanup.js`, `src/leavers/departed.js`, `src/leavers/standing-reconcile.js`,
`src/leavers/standing-watch.js`, `src/leavers/case-card.js` (one case card per
leaving: the record holds every leg Proven with its proof, Waiting with its
owner, or Stuck past its age limit; the leaver thread shows a short form -
the name first, only the legs still open with their owners, and one closing
line when every leg is proven; the day-7 close reads the card, and the
tombstone is written from it), `src/leavers/departure-log.js` (one line
per departure the bot sees, with the outcome and the gate's reason). A leave
or a removal opens a case with a full snapshot; the link parks inside the
case; rejoining restores standing, link, roles, and rank eligibility, and
the return lands on the same case card as a Returned section. Jobs:
leaver-close (6h), leaver-reconcile (daily), case-cards (12h). Standing
Watch entries post in Discord's new card style (Components V2,
Dec 24, 2026): each post is a house-red container carrying its
words as text (the Standing Watch title as the heading), the
Standing Watch Record and Dismiss buttons inside the frame; a
pre-style post is replaced once at its next refresh. Case cards
post nowhere (Dec 25, 2026 ruling): the record in the card store
is the surface - the legs are the bot's own bookkeeping, and no
staff thread carries the card. A card post left standing from
before the ruling comes down at the next card pass, wherever it
stands, and no path posts one again; the case still closes on
the record and archives to its tombstone on the day-7 sweep. A
leg that goes Stuck posts its one no-ping Bot Health entry per
spell, naming the leg and its owner. The restore offers post in
the Leaver cases thread under the staff hub (config `leavers`:
found by name or created once) - an offer stands in a staff
thread because a person takes its Restore tap - never the CC
Rank Checklist thread, which holds only the checklist panel and
its alert posts (Dec 25, 2026 thread fix).

### 9. WOM Sync (drift watch)
Files: `src/wom-sync/wom-sync-alerts.js`, `src/wom-sync/rename-watch.js`
(the daily rename watcher: a verified RSN follows its Wise Old Man
player id across renames), and `src/wom-sync/sync-settled.js` (the
settled-cases record staff rulings live in, read by the alerts and
the role watch). Daily sweep (the `wom-sync-sweep` job, with the
`role-watch-sweep` running alongside it) plus join/leave triggers.
Four case kinds: missing, rename, removal, applicant. Staff settle
cases on the panel; settled names live in `sync-settled.json`. The
bot never edits the WOM group. The panel's thread carries a header
post of its own (the header set, Dec 26, 2026): the art ships as
`assets/wom-sync/Wom-Sync-Header-v1.png` (1200x360, the house
frame), the shared door in `src/staff/panel-header.js` keeps it
pinned above the panel, and the tracked id rides the panel state
as `headerPostId`. The shared door's entry stands in section 11.

### 10. Reminders
Files: `src/reminders/reminder-panel.js`, `src/reminders/not-in-clan.js`. Three tracked groups
(not applied, guests, gone quiet), staged pings to the owner alone from
the panel thread. Nothing is ever sent to the tracked people. The
gone-quiet math is shared with the Quiet Roster (Owner Controls).
Since Dec 24, 2026 the panel is two cards, each in its own thread
beside the other under the panel parent: the Reminders card
(not applied, guests) in the Reminders thread and the Gone Quiet
card (the quiet list alone) in the Gone Quiet thread, each its own
message with its own page and signature, and the Staff Hub's
Reminders and Gone Quiet buttons jump to their own card. Every person on either card carries a
named button (their name is the label) that runs their Mark
contacted; a name handled at its current stage or quiet mark
leaves its card until the next stage or mark. Under the named
row, each card carries a Start Modmail row in the same person
order (Dec 27, 2026), each button labelled with the words and
its person's name ("Start Modmail — Grub"; a long name leads,
trimmed so both stand, 80 characters at most): the tap runs the conversations engine's
staff-start door for that person (its own staff gate, its
confirm card, the thread under Modmail, nothing sent at open),
and a landed open records the same contacted write through the
door's post-open hook, so messaging a person from their row
clears the row the way a Mark contacted tap does. Under that
row, each guest on the Reminders card carries an Extend Guest
button of their own (Dec 30, 2026, "Extend Guest — <name>",
grey, owner-gated like Mark contacted): the new clan rules let
a guest who says they will be busy have up to 30 more days,
and one tap sets the record's `guestExtendedUntil` to the
guest's current deadline plus 30 days (the day 30 date when no
extension runs, the standing deadline when one does, so taps
stack), written through the store's membership door
(`setMembershipGuestExtension`, which merges the one field and
never restamps the record). The engine does the rest: the
day 30 reach-out holds while the extension runs and the
extension check-in stages three days before the deadline. Both card posts stand
in Discord's new card style (Components V2): the card picture in a
red container, the same words as container text when the card
service is down, and the same named buttons under a divider; a
pre-style post is replaced once at the first refresh, and the
thread-move take-down clears the Gone Quiet card's recorded id
only when it deletes the old copy in the Reminders thread.
The panel re-renders when membership changes: the store fires its
membership-change listener on every membership write, the panel
answers with a debounced refresh sweep, and a server departure
pokes the same refresh, so a removal leaves the panel at once
instead of on the next cycle. Grouped ping posts clear as their
people are handled (Dec 25, 2026): each post the sweep sends is
recorded in the panel state, and every sweep reconciles the
recorded posts against the live rows and contacted records - a
person handled at or past the stage or mark a post announced (or
no longer standing in the group it announced) comes off the post,
a post left naming nobody is deleted, and standing posts sent
before the record existed are adopted by the same reconcile.
The reconcile also reads the standing ladders (Dec 30, 2026,
the ladder-cut follow-up): a line announcing a stage the
kind's ladder no longer holds, for a person who has not
reached that stage under the standing ladder, comes off the
post the same way, and the sweep's sent-stage memory is
reconciled to the same lists as it prunes, so a cut stage is
never re-posted and a stage that returns to a ladder announces
fresh when it lands.
Since Dec 26, 2026 (the dedup) the grouped ping posts are bare:
the owner's ping and the new names only, no buttons and no
restated list, because the cards are the only button surface;
the reconcile's edits are content-only and strip any buttons an
older adopted post still carries, and bare posts adopt by
matching their printed lines back to the live rows.
Each card's thread carries a header post of its own (the header
set, Dec 26, 2026): the art ships as
`assets/reminders/Reminders-Header-v1.png` and
`assets/gone-quiet/Gone-Quiet-Header-v1.png` (1200x360, the house
frame), the shared door in `src/staff/panel-header.js` keeps each
pinned above its card, and the tracked ids ride the panel state
as `headerPostId` and `headerPostIdGq`. The cards keep their own
pin state (they stand unpinned; only the headers pin). The
shared door's entry stands in section 11.

### 11. Staff surfaces
Panels: Staff Controls (`src/staff/staff-controls.js`, panel record
`staff-controls-panel`: bounty reload, RSN link,
RSN lookup jump (a Link button to the lookup thread, restored
Dec 27, 2026), calendar sync, notes, comp roster, force unlink,
Member 360, transcript finder; drawn and buttoned in three groups
since the hub cards pass, Dec 27, 2026: Members, RSNs, Syncs),
Bounty Controls (`src/staff/bounty-controls.js`, panel record
`bounty-controls-panel`: post a contract, repost a contract,
close or expire one, reload the pool, what's live; every step a
picker or a button tap, Dec 28, 2026 - the one typed field in
the whole surface is the add-a-target step's target name, and a
target added there is written into the pool itself through
`bounty-sync`'s pool door, so it posts with the contract and
stays pickable),
Owner Controls (`src/staff/owner-controls.js`, panel
record `owner-controls-panel`, +
`src/staff/website-controls.js`: seniority sync, bot status, permission check,
apply stats, set standing, bounty (a link button to the Bounty
Controls panel since Dec 28, 2026; the typed bounty modal it
opened before is boxed), quiet roster, seniority hold,
panel text, repost panels; three groups: Members and ranks,
Checks, Panels and posts), Staff Hub (`src/staff/staff-hub.js`: one dashboard
card reading every queue, including the Needs Attention math in
`src/staff/needs-attention.js`, which is also the wiring home:
the name lookup, the refresh chain, the Refresh button handler,
and the refreshed stamp live there once, and the hub and the
retired panel each build their own from those doors (the hub
wiring fold, Dec 27, 2026)). Since Dec 30, 2026 the hub's
Refresh button refreshes every staff card: one tap runs each
panel's own refresh door one at a time in the settled order
through the all-cards chain (`runRefreshChain` in
needs-attention; Reminders and Gone Quiet ride the one reminder
sweep), and the answer line counts the cards and names any that
failed (a failure also lands in Bot-Health, no ping); the
30-minute job still refreshes the hub alone. The hub post stands in
Discord's new card style (Components V2): the card picture in a
red container, the nine queue surfaces' links out front, three
to a row and each labelled as its card row (Applications, CC Rank
Checklist, Reminders; Gone Quiet, WOM Sync, Modmail; Mod and
Notes, Staff Controls and Bounty Controls on the doors row
beside Refresh; the hub
cards pass, Dec 27, 2026, Bounty Controls added Dec 28, 2026). The row holding the longest wait
carries the START HERE mark on the card itself; no separate box
repeats it. The doors row also carries a Bot Commands link
button, last before Refresh, pointing at the Staff Bot
Commands thread under the hub channel where staff run bot
commands, its target read from the stored record
(`data/staff-bot-commands.json`) each render with the hub
channel as the fallback, and an ensure door in the hub's
refresh path keeps that thread standing (Dec 27, 2026). The
Modmail link lands
on the Modmail channel itself (Dec 26, 2026); the queue jump
lives on the Modmail panel's Open modmails button instead, and
the hub's Modmail count beside the link is unchanged. Above the
hub post stands a header post of its own (the header set's
second wave, Dec 26, 2026): the art ships as
`assets/staff-hub/Staff-Hub-Header-v1.png` (1200x360, the house
frame), the shared door in `src/staff/panel-header.js` keeps it
pinned above the hub post, and the tracked id rides the panel
record as `headerPostId`. The Staff Controls and
Owner Controls panel posts stand in the new card style too: the
same card picture in a red container, the same words as container
text when the card service is down, and the same buttons under a
divider; a pre-style post is replaced once at the first refresh.
Above the Staff Controls panel stands a header post of its own
(the header set, Dec 26, 2026): the art ships as
`assets/staff-controls/Staff-Controls-Header-v1.png` (1200x360, the
house frame, the leaping minotaur from the owner's sheet), the
shared door in `src/staff/panel-header.js` keeps it standing
pinned above the panel post, and the panel record carries its id
as `headerPostId`. The shared door's entry stands in this section
with the other panels' headers.
The CC Rank Checklist panel post (`src/cc-checklist.js`) stands in
the new card style the same way: the checklist card picture in a
red container, the checklist words as container text when the card
service is down, and the same named Done/Hold, paging, and Clear
All buttons under a divider; a pre-style post is replaced once at
the first refresh. The checklist post stands alone: the "How to
Use the CC Checklist" post that landed under it as a pair from
Dec 24, 2026 was retired the next night (standing information
with no staff action on it does not stand in a working thread),
and every refresh takes a standing how-to down - the tracked id
or any copy recognised by its frozen words - and clears the
record's howToMessageId; no pass posts one again.
Above the checklist stands a header post of its own (the header
set, Dec 26, 2026), the same shape the Modmail panel and the
Mod-And-Notes dashboard settled: the art ships in the repo
(`assets/cc-checklist/CC-Checklist-Header-v1.png`, 1200x360, the
house frame) and the tracked id rides the checklist record as
`headerPostId` beside `messageId`. The four panels that gained
headers in the set (the checklist, Reminders, Gone Quiet, WOM
Sync) keep them through one shared door,
`src/staff/panel-header.js`: a standing header is adopted
untouched (re-pinned if its pin came off), a missing one is
posted from the shipped art and pinned, only a 10008 proves a
tracked header gone (a transient read error skips the pass, so
nothing posts on a guess), and a header that had to be posted —
or a panel found standing above its header — re-posts the panel
under the header. The two settled panels (the Modmail panel and
the Mod-And-Notes dashboard) kept their own copies of the door
until Dec 27, 2026, when they folded onto the shared door too:
every panel with a header now reads through the one home, each
caller keeping its own tracked id in its own record. The fold
kept the settled pair's two small differences, both named in
the code: the Modmail panel's pass still carries on without a
header when the header read proves nothing (the shared door's
other callers leave their panel alone that pass instead), and
a failed pin is logged where the copies swallowed it. Every
pin the door makes deletes its pin notice in the same pass. The two Roles panel pictures (PvM and Skilling,
ids in `config.rolesHeaders`) are kept by
`src/staff/roles-headers.js` in the same shape — adopted
untouched, re-pinned if a pin drops — with one difference: no
shipped asset exists for them, so a picture proven gone raises a
Bot Health entry instead of a re-post. The winner
role sync in `src/competitions/champions.js` posts nothing
either: its grants and removals are the bot's own record-keeping
and live in the comp records, not in the checklist thread.
The Quiet Roster post (`src/staff/quiet-roster.js`) stands in the
new card style the same way: the roster card picture in a red
container, the roster words as container text when the card
service is down, and the same section tabs, window flip, paging,
and Refresh buttons under a divider. The roster is not a standing
post: the Owner Controls door posts it fresh, a tap on a converted
post re-renders it in place, and the first tap on a pre-style post
deletes it and posts the converted roster fresh in its place.
The WOM Sync panel post (`src/wom-sync/wom-sync-alerts.js`) stands
in the new card style the same way: the WOM Sync card picture in a
red container, the panel words (title, section headings, case
rows, footer) as container text when the card service is down,
and the same named Done buttons, paging, and Clear All under a
divider; a pre-style post is replaced once at the first refresh.
The per-case pings in the WOM Sync thread are plain text posts and
keep their shape.
The hub re-renders on any
write to a store it displays, through the store's change door
(`src/store.js` addStoreChangeListener, armed by `armHubRefresh`),
with the 30-minute job as the backstop for counts that move with
time alone; a change-driven refresh whose counts match the last
render makes no edit. Its Reminders and Gone Quiet counts read the
two cards' visible view (handled names are out of both). Also: /note and `src/staff/notes.js`,
`src/staff/member-360.js`, `src/staff/rsn-lookup.js`, `src/staff/wipe.js`, `src/staff/permissions.js` (drift),
`src/staff/quiet-roster.js` (the Owner Controls quiet roster, shared with
Reminders), `src/staff/role-watch.js` (watches hand role moves and lines
the membership record up behind them), `src/staff/staff-card.js` (shared
card shaping for the staff thread panels), and `src/staff/staff-link.js`
(the staff RSN link flow on the Staff Controls panel). The staff reply
surfaces stand in the new card style (Dec 25, 2026, Surface 8 of the
card-style run): the RSN Lookup
standing post (resting and result forms, converted once from the old
style), the notes list on every door that answers with it, the note
recall card, and the notes flow's step replies (pickers, action
step, remove picker and outcome) all carry Components V2 containers in
the house red frame with their words, buttons, and gates unchanged.
The Member 360 card and its picker stand apart from that set since
Dec 27, 2026: the card is a drawn picture (the card service's
render_member_360, route /api/cards/member-360) carrying the seven
fields in the house style, standing in the same red container with
its two buttons under it, and the same words as container text only
when the card service does not answer; the card prints no raw
Discord ID in either form.
The RSN Lookup thread carries a header post of its own (the header
set, Dec 26, 2026): the art ships as
`assets/rsn-lookup/Rsn-Lookup-Header-v1.png` (1200x360, the house
frame), the shared door in `src/staff/panel-header.js` keeps it
pinned above the panel through the panel's own ensure door
(`refreshPanel` in `src/staff/rsn-lookup.js`), and the tracked id
rides the lookup state as `headerPostId`, beside `messageId`. The
shared door's entry stands in this section, with the other headers.
Note recall (Dec 26, 2026, `src/staff/notes.js`): a note stands in
the store only — filing (any door, the AutoMod sync included) posts
no copy to Mod-And-Notes, and a note's photo is kept on disk beside
the store (`data/note-photos/`, named by note id) instead of riding
a channel post. Every view door answers with the notes list plus an
open-a-note picker; picking a note (or any door that recalls one)
answers ephemerally with the recall card: a picture drawn by the
card service carrying the note's full words, who it is about (name
and linked RSN), who filed it and when, the photo riding in the same
post, and five buttons wired to the standing doors — Notes for
<name> (the full history), Add a note (the shared modal, person
picked), Message <name> (the modmail start, landed on its confirm
step), Remove note (one press: record, photo file and any old copy
post out, nothing posted), and Close (the card clears in place).
Removal is the whole cleanup: the dashboard's counts move on their
own through the store's change door, and Mod-And-Notes holds only
its header and the dashboard.
AutoMod notes sync (`src/staff/automod-notes.js`): the watcher reads
Discord AutoMod's own alerts in aMod-Log (`config.channels.automodLog`)
and files a staff note for every blocked message through the notes
module's system door (`fileSystemNote` in `src/staff/notes.js`), authored
"AutoMod", naming the rule and the date — never the matched words, which
stay on the alert post for staff who need them. Flags file nothing (a
flag is a borderline word that may be innocent; it stays a live alert),
staff members are never noted by this door, and each alert files at
most once: the module's state file (`data/automod-notes.json`) holds
the first-arm watermark and the handled alert ids, so the channel's
standing backlog and gateway redeliveries never re-file.
Mod-And-Notes dashboard (`src/staff/modnotes-dashboard.js`): one
standing card pinned in Mod-And-Notes (it replaced the
what-lands-here guide card). The panel split (Dec 26, 2026)
made it the record, list-led where the Modmail panel is
count-led: the five newest notes lead as rows (the person, the
note's first words, who filed it, the date), the total note
count and the week's note and AutoMod block counts ride as one
small line in the picture's foot, the most-notes-standing
section gave way (the per-person counts live in View notes),
and View notes stands first in the button row, Leave a note
beside it. Both buttons run the notes module's own flows (the native person picker,
the shared `note:add` modal, the `/note view` payload) — text only
on this door, photos stay on the doors that carry them — and the
card reads the one notes store through the notes module's doors,
so it can never disagree with `/note view`. A boot step ensures
the post stands pinned; the store's change door re-renders it on
every `staff-notes` write (staffer adds, removals, AutoMod
filings), debounced and signature-guarded the Modmail panel's way.
Since the panel-look build (Dec 26, 2026) the dashboard's words
are drawn into a picture by the card service in the CC Rank
Checklist's shape (`dashboardCardData`), the two buttons live
under the picture, and the text render stays as the fallback.
Above the dashboard stands a header photo post of its own (the
owner's accepted art, shipped as `assets/modnotes/
Mod-And-Notes-Card-v13.png`): the panel-look build took it down
once, the owner corrected that the same evening ("You removed
my headers" — a panel's header card stands above the panel as
its own post), and the ensure door now keeps it the way it
keeps the dashboard: posted from the asset when missing,
pinned, never deleted, with the dashboard re-posted fresh
under it whenever the header had to be (re)posted or stands
below it. The tracked header id lives in the dashboard state
(`headerPostId` in `data/modnotes-dashboard.json`), seeded from
config's `modnotes.headerMessageId`. Every pin in the pass
deletes its pin notice in the same pass.
The Staff Hub's last row carries a Mod and Notes link button to
the dashboard post (its stored id read at render time, the
channel as the fallback), sequenced after the dashboard's boot
step; the hub's rows and counts are untouched by it. The last
row also carries a Staff Controls link, last before Refresh,
read through its own module's door (`panelPostUrl` on the
controls module: the panel post once its ids are stored, the
thread until then, the parent channel as the fallback); the
card's Staff Controls row carries no count, only its plain line
(the controls panel's lead, "the jobs staff run most, one tap
each"), and never feeds the verdict. An RSN Lookup link stood
on the hub for one evening before the owner's correction took
it back off; the lookup panel still stands in its own thread.
The Mod and Notes row stands plain the same way
("read or file a staff note"): it carried the notes-on-file
total for one evening before the owner ruled the number off the
hub; the dashboard keeps its own figures, and the hub no longer
reads the notes store at all. The last row also carries a
Bounty Controls link (Dec 28, 2026), read through its own
module's door the same way; its card row stands plain with the
owner's line ("Post And Run Bounties") and no count. Rows and buttons both build from the one ordered
surface list in `staff-hub.js` (QUEUE_ORDER). Nine surfaces plus
the Bot Commands link and Refresh make eleven buttons: three
rows of three, then a doors row of five.

### 12. Community extras
Bounties (`src/community/bounty.js`, `src/community/bounty-sync.js` - the sheet-fed pool;
contracts are posted and run from the Bounty Controls panel in branch 11 since
Dec 28, 2026, through the engine's own `postBountyContract`, and an early close
stamps the record's expiry and runs the standing sweep through the engine's
`expireBountyNow` trigger. The pool door in `bounty-sync` also carries the
staff-added proof targets: `addedTargets` on a contract's pool entry, written
through the pool's own store and carried over a sheet sync by contract id. The
same door carries contract sets: a set contract pays on any one of a named set
(`CONTRACT_SETS` in `bounty-sync`, attached by `buildContracts` so a sync cannot
wipe it), its member names join the entry's proof targets, its board post
carries the set line under the closes line, and its poster shows the whole set
side by side; the card service fits every poster picture to its frame, and
`services/card-service/test_poster.py` guards both the fit and the set count on
every card-service deploy,
`src/community/bounty-verify.js` - proof checks; expired ones are
swept by the `bounties-sweep` job; the board post stands in
the new card style: a Components V2 container in house red, the notify ping line as the
frame's first text, the post's words as text, the drawn poster in the gallery or the words
as text when the card service is down, and the buttons inside the frame. Claims ride the
conversations engine since Dec 26, 2026: the board's Claim button opens (or joins) the
member's one conversation under the Modmail channel with kind 'bounty', the claim ping
(owner plus Inquisitor) as its opening ping, the member's side in their DMs (an opening DM
names the contract and its proof, proof pictures land through the relay and run the proof
check on their own, staff words and the grant or reject land as DM messages), and the claim
card in the thread listing each open claim with its own Check Proof, Grant Winnings and
Reject buttons; claim state stays in the bounty store, one record per claim, engine claims
keyed apart from their thread and carrying via/threadId. No grant step fails in silence
(Dec 27, 2026): a step that does not land (the board stamp, the win line, the winners log
entry, the title strip, the grant word, the old road's thread note or close) writes a log
line and a Bot Health entry that pings nobody, and the grant's closing word to staff names
the step instead of reading as a clean grant. Claims opened before the switch
are keyed by their proof thread's id and finish on the old road: the proof thread's first
post (the same card style, the four review buttons inside the frame) and its buttons stay
live for them), suggestions
(`src/community/suggestions.js`: the panels and each suggestion post stand in the new card
style the same way, the title as the heading, the words as container text, the submit
buttons inside the frame, the ✅/❌ reaction votes unchanged),
bump tool (`src/community/bump-tool.js`: the pinned panel and the reminder stand in the new
card style, the panel's words as container text, the I bumped button inside the frame),
event rosters (`src/community/roster.js`: the roster post stands in the new card style, the
role lines as container text, the Join, role, and Leave buttons inside the frame), self-serve
role panels (config-driven), boost thanks (`src/community/boost-thanks.js`), the
event calendar (`src/community/event-calendar.js`, Google Calendar; the standing post stands in
the new card style: a Components V2 container in house red carrying buildEmbed's words as
text, the banner picture in a gallery at the foot, the View Calendar button inside the
frame, and, when a thumbnail URL is configured, the calendar art as a Section thumbnail at
the responsive size, Medium Responsive). Google Calendar descriptions arrive as HTML and
pass through the one plainDescription door, which turns paragraph and break tags into
line breaks, strips every other tag, and decodes entities, so the post always reads as
plain text (guard: test/event-calendar-description-tests.js), polls (`src/community/polls.js`, rebuilt
Dec 30, 2026 at the owner's order after the first /poll's Dec 10, 2026 removal: /poll
creates a draft that waits on a staff Post or Deny tap on its review post in
Bot-Commands-Staff, one pending draft per member, a denial DMs the author; a live poll's
face is one house embed whose text is the poll: the question at the top, one live-text row
per option (its name, a block bar filled to its share of the votes, its percent and its
count), the voter total and the poll's state in the footer, rebuilt from the record on
every vote, suggestion and close (the drawn card-service picture shipped first and was
replaced the same day at the owner's ruling; the /api/cards/poll route was removed with
no caller left), with one vote button per option under it, labeled with the option name
- a tap toggles that option
for the tapper, so a member can back several options and change or remove a vote at any
tap, and the tapper's own picks come back to them alone; the Suggest button opens the
surface's one typed field, a new option that joins the poll at once with no staff
approval, duplicates folded case-insensitively with whitespace collapsed and refused to
the tapper only; options cap at 20, so a full poll is four vote rows plus the Suggest and
Close Poll row, inside Discord's five-row, 25-component limit; Close Poll belongs to the
creator or staff and turns the post into the final results, buttons off, a gold sidebar
and a trophy on the winning row, a tie stated plainly; state lives in the polls store, one vote
record per member per option, and pre-removal records carry no version mark and read as
expired at every door).

### 13. Website outputs
The website reads a published contract, not the bot's data folder
(Stage 7): `src/website/site-export.js` republishes the contract
set (roster, ranks, champions, comp history, live comps,
roles snapshot - published by the `roles-snapshot` job) as
a versioned snapshot in
`data/site-export/` - every file atomic, a `manifest.json` with
the version, publish time, and a sha256 per file, written last.
Any write to a contract source schedules a republish (debounced);
a full snapshot is also published at startup. Files:
`src/website/friends.js` publishes `friends.json`
and `rank-holders.json`, and its `syncWomGroup` also refreshes
`data/wom-group.json` from the WOM API (via `store.atomicWrite`);
`src/website/plugin-connect.js` keeps the connect-code
store. **Plugin connect is OFF** (`pluginLive`
flag, default false) and no plugin is released: since the
Dec 26, 2026 website untangle the site API no longer reads
the store, so it stands as a bot-side record only; the
member feature is not live. Website RSN-link requests
land in `data/plugin-sync/link-requests/` and are applied every
minute (the `site-link-merge` job) by `src/website/link-requests.js`,
which re-validates each request and applies it through the shared
link store. The card population guard
(`src/website/card-population.js`, `card-population` job, every
3 hours) compares the bot's tracked names against the cards the
site has actually built and raises a no-ping Bot Health entry
when they diverge. Tracked follows one rule wherever it is
derived: a name counts only while a live claim holds it, an RSN
linked to a member-standing record or a friends-file entry. The
WOM group list alone is never a claim, and a departed name drops
out of the tracked set unless a live claim still holds it.

### 14. Look-portrait renderer (standalone service)
Files: `renderer/poll.mjs` (the poller), `renderer/files.json` (the
wardrobe file list: all 11,152 GLB paths it mirrors), and
`renderer/README.md` (layout and deploy notes). Service file:
`renderer/oath-forsaken-renderer.service`, running on the bot VM host
at `/opt/oath-forsaken-renderer/` (it needs the host's Chromium; the
bot's Docker image has none), not managed by the bot's autodeploy.
What it does: renders saved character looks (outfit + design + pet)
into the portraits the website, the Discord card, and the public
routes serve. The website, the bot, and this renderer all work
through the clan API at oathforsaken.cc: a save (or an editor
preview) records the look through that API, this service polls the
API for pending looks, renders each one with the render bundle
beside it, and returns the PNG through the same API. The fitness
Worker is out of this path: its bot and public routes answer 404.
Until a look is rendered its portrait route 404s.

### 15. Standalone live features (loose in `src/`, named here)

- **Total-level bracket roles** - `src/total-roles.js`: the Under
  1250 / 1250-1850 / 1850+ roles, assigned from the active linked
  RSN's total level.
- **Card Refresh** - `src/refresh.js`: the member-funded forced
  update of one player's Wise Old Man snapshot, with the daily
  count, name lock, and one-pull-at-a-time rules in one home.
- **RuneProfile warm-up** - `src/profile-warm.js`: the daily sweep
  (the `profiles` job) that warms the website's tracked names in
  the RuneProfile cache.
- **WOM warm-up** - `src/wom-warm.js`: the daily sweep that warms
  Wise Old Man stats for linked members outside the group.
- **Thread keep-awake** - `src/thread-keepawake.js`: the daily
  un-archive that keeps the About the Forsaken thread listed.
- **Auto-delete** - `src/auto-delete.js`: ephemeral info replies
  clear themselves after 10 minutes.
- **Join dates** - `src/join-dates.js`: the first-ever join date
  store the seniority clocks seed from, so ranks survive
  leave/rejoin cycles.
- **Command usage** - `src/command-usage.js`: a counter per slash
  command in `data/command-usage.json` (count, since, last used),
  recorded on every invocation. The counts surface on the Bot
  status embed (Owner Controls) so dead commands are visible
  before a cleanup round instead of guessed at.
- **Find-A-Team** - `src/teams.js`: the team finder. Stood back
  down on Dec 25, 2026 by the owner's word, hours after a one-day
  revival: the panel post is removed and the boot ensure is not
  wired, so the module sits dormant (see the dormant list below).
  The listings machinery and the link store in the same file stay
  in place, and the `teams-sweep` job still clears expired
  listings hourly.

### 16. Layout store (the owner's menus)
Files: `src/layouts/index.js` (the one door: `getLayout(surfaceName)` returns
the stored layout or null; `applyLayout` / `applyPanelLayout` decide what
posts), `src/layouts/validate.js` (Discord's limits plus the routing check:
a stored layout must answer to exactly the custom ids the built-in version
does), `src/layouts/slots.js` (the `[Slot]` fill for template surfaces),
`src/layouts/cli.js` (owner tooling: `list`, `set`, `remove`). The owner's
Menu Forge layouts live one file per surface in `data/layouts/` (never
committed; the store ships empty, so every surface runs on its built-in
version until a layout is stored). A stored layout posts in place of the
built-in frame; the parts a surface computes stay live (the drawn picture,
per-person and paging rows, menu options, `[Event list]` on the Event
Calendar, `[Bump status]` on the Bump panel). A layout that fails the check
is refused, the built-in version posts, and Bot-Health gets one line with
no ping; a slot the builder does not fill is left as written and logged
once. A replaced or removed layout moves to `data/layouts/archive/`. The
standing panels register their own refresh with the store (`src/index.js`),
so a stored, replaced or removed layout re-posts the panel in place within
the watch interval. The surface names and doors are in the menu map.

### 17. Forms steps (the sweep's shared steps, dormant)
Files: `src/forms/name-picker.js` (Improvement 1: linked and clan names as
taps, plus an Add a Name step whose one short field files the name into the
link store through `src/rsn-links.js` after the link paths' own checks),
`src/forms/number-stepper.js` (Improvement 2: tap-to-step by 1 and 10 inside
a per-surface lowest/highest, with a Clear tap where a blank is allowed),
`src/forms/saved-names.js` (Improvement 3: per-member Party Hub and Friends
Chat name lists in `data/saved-names.json`, one home, with their pick step,
Add step, and Clear tap), `src/forms/router.js` (the one door every step
component routes through). Built Dec 28, 2026 from the forms sweep board.
DORMANT: no live form, button, or command wires into the steps; the router
refuses everyone but the test account, and each handler checks the same
door again. The 14 forms the board marked Improve Then Convert convert
onto these steps only at the owner's word, one surface at a time.

## The box (inactive, detached, kept)

On the `archive/scrapped-2026-12` branch:
- `src/tickets-archive.js` - old ticket engine, retired Dec 20, 2026.
- `src/modmail-archive.js` - old /modmail handler, retired Dec 19, 2026.
- The Dec 24, 2026 inventory leftovers (55 files, boxed by the
  owner's ruling the same day): the launch countdown banners
  (`assets/countdown/`), the one-time setup and upload jobs
  (`tools/one-shot/`), the boss-icon set only those jobs read
  (`assets/boss-icons/`), the Stage 5 migration and rollback
  tools (`tools/migrate-to-sqlite.js`,
  `tools/export-from-sqlite.js`), the tenure simulator
  (`tools/sim-tenure.js`), and three standalone tools nothing ran
  (`tools/warm-item-icons.js`, `tools/vm-emoji-upload.py`,
  `tools/vm-update-embeds.py`) plus the offline bounty check
  (`tools/test-bounty-verify.js`). The full list sits in the
  branch's `ARCHIVE.md`.
- The legacy modmail lane's dormant start copies
  (`handleModmailSelect` / `handleModmailModal` out of
  `src/conversations/modmail.js`), boxed Dec 27, 2026 as a new
  section of `src/modmail-archive.js`, with the test cases that
  exercised them boxed alongside in
  `test/modmail-dormant-archive-tests.js`. No live route had
  reached them since the pick moved to the conversation engine's
  confirm door (Dec 26, 2026).

On the `box/bounty-modal-20261228` branch (off
`box/modmail-dormant-20261227`):
- The Owner Controls bounty modal (`buildBountyModal` /
  `handleOwnerControlsModal` out of `src/staff/owner-controls.js`,
  the `octl:bounty` typed form), boxed Dec 28, 2026 in
  `src/owner-controls-archive.js`, with the test cases that
  exercised it boxed alongside in
  `test/bounty-modal-archive-tests.js`. The owner ruled the
  typed form out ("I hate forms"); posting contracts moved to
  the Bounty Controls panel's pickers the same day, and the
  Owner Controls Bounty button became a link to that panel.

Removed from the trunk Dec 22, 2026:
- The Needs Attention job slot (30-min no-op reporting green). The
  module stays on main: the Staff Hub reads its queue math.

Dormant on main, named so nobody mistakes them for live doors:
- Find-A-Team's panel (`teams.postTeamPanel` and
  `teams.ensureTeamPanel`, panel-store key `team-panel`) - the
  panel post was removed and the boot ensure unwired on
  Dec 25, 2026, by the owner's word. Two known defects stand in
  the dormant code, found by a live press pass that day and proven
  before the stand-down: (1) the category step times out
  unanswered - pressing a category (Raids) on the Post a Team
  picker gets no response, because 15 of the 18 activity emoji
  IDs in `config.teams.activityEmojis` point at emojis the guild
  deleted (the same-name replacements stand live under new IDs),
  Discord rejects the activity-picker payload over the dead IDs,
  and the category handler swallows the rejection; (2) the
  open-teams listings channel is not visible to Member holders -
  its overwrites carry no Member, Guest, or Friend of the Clan
  entry, unlike the find-a-team channel's. Fix both before any
  revival.
- `src/competitions/wrapped-demo.js` is NOT in the box and is not
  dormant: it is live code the recap depends on; see branch 6.
- Comp Week in a Box - not in this repo's main at all; it lives on
  the `draft/comp-week-box` branch, draft only by the owner's ruling.

## Keeping it clean (Dec 22, 2026)

- A new feature gets its branch entry here and its folder before it ships.
- Every file has one home. Something shared on purpose lives in the
  trunk or the roots and is named as shared.
- Dead code goes to the box (the archive branch). Never deleted,
  never left sitting in the live tree.
- `test/structure-guard-tests.js` enforces this shape in the suite:
  a loose file with no decided home fails the build.
