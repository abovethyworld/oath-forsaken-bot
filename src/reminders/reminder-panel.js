// Reminder panel (owner ruling, Dec 10, 2026): one standing panel in
// its own "Reminders" thread under Bot-Commands-Staff
// (config.reminders.panelChannelId), modelled on the WOM Sync panel
// (src/wom-sync/wom-sync-alerts.js). It tracks two groups and pings when
// someone crosses a stage. The pings go to the clan owner alone
// (config.reminders.pingUserId). A pingRoleId repoint to Inquisitor
// ran for one day (Dec 16, 2026) and was removed at the owner's
// ruling on Dec 17, 2026 - reminders never ping a role. The repoint
// switch itself was deleted on Dec 22, 2026, so no config change
// can point these pings at a role again:
//
//  - Not applied: members holding the "Not in the Clan Yet" marker
//    role (src/reminders/not-in-clan.js) with no standing record in
//    the membership record. One stage: Day 5 after the server join
//    date (data/join-dates.json first-ever date when known, else
//    member.joinedAt) - the reach-out before the day 7 kick point
//    (Dec 30, 2026, the new clan rules). The Day 1 / 3 / 5 / 7
//    ladder the rules rebuild first shipped was cut to this one
//    stage later the same day, after the owner's screenshot showed
//    a joiner pinged at day 1: a joiner crosses no stage, and
//    stands on no card, before the day 5 reach-out.
//  - Guests: members whose recorded standing is "guest". Stages:
//    Day 14 (the one check-in) and Day 30 (the reach-out) after
//    the guest approval timestamp (the membership record's `at`).
//    The old Day 3 / 7 / 14 guest set was replaced by the single
//    Day 14 check-in on Dec 30, 2026 (the new clan rules). A guest
//    who applied stops being a guest, so the day 30 row clears on
//    its own; a guest record carrying an extension deadline
//    (`guestExtendedUntil`, ms) holds the day 30 reach-out until
//    the extended time is up, and an extension check-in stage
//    lands three days before that deadline.
//  - Member reach-out (Dec 30, 2026, the new clan rules): Members
//    and Friends of the Clan (Friends sit in the member bucket,
//    the owner's ruling the same day) who have been inactive for
//    90 days - no counted activity (the quiet roster's own last
//    active day) and no WOM gains in the trailing month window
//    the daily sync keeps warm, summed across every RSN the
//    person has linked, so an alt's gains count as the person's.
//    A person with a standing staff note recording a break is
//    excluded. One stage, at 90 days, on the Reminders card.
//
//  - Gone quiet (Dec 15, 2026, owner ruling): a third section
//    listing Members, Guests and Friends of the Clan who have gone
//    quiet — no counted activity (Discord messages, voice, clan
//    chat) for 30, 60 or 90 days. The numbers come from the SAME
//    computation as the Owner Controls quiet roster
//    (activity.rosterStats + quiet-roster's buildRoster fold); this
//    panel builds no second counter. A person who has never been
//    counted runs from their approval date (the membership
//    record's `at`; a Friend holds no record — Friend state is the
//    role — so a never-counted Friend runs from their first-ever
//    server join date instead). Crossing a mark pings the owner
//    once per quiet spell; any activity starts a new spell and the
//    marks can ping again.
//
// The bot sends NOTHING to the tracked people: no DMs, no kicks, no
// auto messages of any kind. The only ping is a short post in the
// panel thread mentioning the ping target. A row clears on its own
// once the person gains standing (not applied) or stops being a
// guest / leaves the server (guests). Sent stages live in
// data/reminder-panel.json so a restart never re-pings a stage.
//
// Panel wording is DRAFT (Dec 10, 2026), not yet ruled on by the
// owner; it is a private owner-only surface, kept plain and short.
//
// Name-first rows (Dec 14, 2026, owner order): a row renders the
// person's recorded server display name as bold plain text
// alongside the mention, exactly like the CC Rank Checklist
// (src/cc-checklist.js whoOf). A phone client that cannot resolve
// the mention shows a raw ID, but the line still names the person.
// The name and RSN are captured onto the row when it is computed
// (the member's live display name; the active RSN from the link
// store), so the panel and the stage pings read from the same
// snapshot and can never disagree about who a row is. Fallback
// chain: recorded name -> RSN as the name -> the raw ID as text.
// A bare mention with no name never renders.
//
// Mark contacted (Dec 11, 2026, owner order): every grouped ping and
// the standing panel carry a "Mark contacted" button per tracked
// person. Only the owner can tap one. A tap records { stage, at } in
// the state file under `contacted`: the stage current at tap time is
// treated as handled and never pings, and later stages still ping
// as normal. Tapping again refreshes the record to the newest stage
// and date. Since Dec 24, 2026 (owner order), a handled stage or
// mark also takes the person off the panel itself (visibleRows):
// the row renders again only at the next stage or mark, carrying
// its "Contacted <date>" note.
//
// CC-pattern rebuild (Dec 23, 2026, owner order "Make all these
// staff things work like cc updater if they require it"): the
// standing panel used to lay out one button per person until
// Discord's 25-component cap ran out, so anyone past the cap was
// listed but unreachable, and the Gone quiet section carried no
// buttons at all. The panel now works like the CC Rank Checklist
// (src/cc-checklist.js): the full list is paged five entries at a
// time, the page index persists in the state file, Prev / Next
// buttons move it, and every entry on the shown page - Gone quiet
// included - carries its own "Mark contacted" button addressed by
// kind and userId, so every listed person is reachable however long
// the list grows. A Gone quiet mark records the mark current at tap
// time plus the row's spell: marks at or below it stay silent for
// that spell, higher marks still ping, and a new spell (activity,
// then quiet again) starts clean, the same shape as the stage marks.
//
// The split (Dec 24, 2026, owner ruling "I would separate them"):
// the one combined panel is now TWO cards in the same Reminders
// thread, one per Staff Hub button. The Reminders card carries the
// stage groups (not applied, guests); the Gone Quiet card carries
// the quiet list alone. Each card is its own message with its own
// page and signature in the state file, so a tap or a page turn on
// one card never re-renders or re-pages the other. The hub's
// Reminders link lands on the Reminders card's message and its
// Gone Quiet link on the Gone Quiet card's message (the queue URLs
// in src/staff/needs-attention.js read the two message ids from
// this module's state). The sweep, the contacted store and the
// ping memory stay shared and unchanged: one loadRows, one
// visibleRows cut, then one view per card. A person in both groups
// appears once on each card.
//
// The thread move (Dec 24, 2026, owner correction "Why did gone
// quiet not get its on thread?"): separate cards meant separate
// homes. The Gone Quiet card now lives in its own "Gone Quiet"
// thread beside the Reminders thread, under the same parent, and
// the grouped gone-quiet pings post there with it; stage pings
// stay in the Reminders thread. The panel state holds the second
// thread's id as threadIdGq beside messageIdGq, and the hub's
// Gone Quiet link reads it (src/staff/needs-attention.js). The
// first sweep after the move takes the old card copy down out of
// the Reminders thread.
//
// Named buttons (Dec 24, 2026, owner order "need buttons like cc
// updater"): every person on either card carries their own button
// labelled with their NAME, in the house per-person shape (the
// person's name with a check, the CC checklist's and WOM Sync's
// done-action shape; grey since the owner's Dec 27, 2026 colour
// ruling took the green off every button), and a tap runs that
// person's Mark contacted. The old
// numbered "Mark contacted N" labels are gone from the cards and
// the grouped pings alike: one button shape for the whole module.
//
// Start Modmail buttons (Dec 27, 2026, owner order "Build the
// reminder modmail button"): under the named Mark contacted row,
// each card carries a second row of Start Modmail buttons in
// the same person order, so a row's message door stands directly
// under the person it opens for - no lookup, no picker. Each
// button carries its person's name beside the words ("Start
// Modmail — Grub"; Dec 27, 2026, the owner's ruling on his own
// screenshot: the nameless first shape was confusing, nobody
// could tell which button was whose). The tap
// runs the conversations engine's staff-start door
// (handleStartForUser) exactly as that door stands: the door's
// own staff gate answers (any staff holder, the Modmail panel
// Start door's test - NOT this panel's owner-only Mark contacted
// gate), the confirm card names the person, and the confirm
// opens or joins their one conversation under Modmail with
// nothing sent until staff write. When a NEW open lands, the
// door's post-open hook records the same contacted write a Mark
// contacted tap performs, at the stage or mark current at that
// moment, so the row clears until the next stage the same way;
// a cancelled confirm opens nothing and records nothing. A
// confirm that lands on a conversation already standing open
// records nothing either and the row stands (Dec 27, 2026, the
// owner's ruling: "It should of just said something about a mod
// mail being open" - the confirm's already-open line is the
// whole answer on that path).
//
// Extend Guest buttons (Dec 30, 2026, the owner's "fix
// everything" order, and his ruling the same morning that Gamma
// gets the extension): the new clan rules let a guest who says
// they will be busy have up to 30 more days, and the engine has
// read the deadline off the record since the rules landed - but
// no staff surface could set it. Each guest row on the Reminders
// card now carries a third per-person button under the Start
// Modmail row, "Extend Guest — <name>", grey, owner-gated like
// this panel's own Mark contacted button. One tap, no form: the
// tap sets the record's guestExtendedUntil to the guest's
// current deadline plus 30 days (the day 30 date when no
// extension runs, the standing deadline when one does, so a
// second tap stacks), written through the store's membership
// door, and a normal sweep re-renders the card. The engine does
// the rest on its own: the day 30 reach-out holds while the
// extension runs and the extension check-in stages three days
// before the new deadline.
//
// Ping post clearing (Dec 25, 2026, owner report "Does not delete
// message when I remove one off"): a grouped ping post is a
// worklist for one announcement, and it now lives only as long as
// someone on it still needs the owner. Every grouped ping the
// sweep sends is recorded in the state file (`pings`: the message
// id, its thread, and per person the kind, the stage or mark the
// post announced, the quiet spell for a gone-quiet entry, the
// exact line the post prints for them, and their button name).
// Each sweep then reconciles the recorded posts against the live
// rows and the contacted records: a person comes off a post when
// they stand handled at or past the level the post announced, or
// when they no longer stand in the group the post announced (off
// the list, or a gone-quiet spell that has moved on). A post
// whose people are all off is deleted; a post with people left
// is edited down to those people, lines and buttons alike. Posts
// sent before this record existed are adopted by the same
// reconcile: a scan of each panel thread reads any bot post in
// the grouped-ping shape that is not yet recorded and takes it
// into the record, so the clearing covers the standing posts too,
// not just future ones. A fetch that fails without proving the
// post gone keeps the record and retries next sweep; only a
// proven-gone post drops out of the record.
//
// One post per thread (Dec 27, 2026, owner order "Make the ping
// post clear itself", on his screenshot of a handled name still
// standing under the card): the per-announcement posts above
// could still stack two announcements in one thread, each living
// its own life. The reconcile now folds each thread's recorded
// posts into ONE standing post: the newest post survives, edited
// to name everyone from the thread's posts who still waits (a
// fresh announcement's own send carries the mention for its new
// names, and the fold then brings the older names onto that same
// post), the older posts are deleted once the survivor carries
// the merged lines, and when nobody the post names is still
// waiting the post deletes itself. An edit that only removes
// names never re-pings: edits do not mention, and the fold's
// edits use the same mention scope the sends do.
//
// The dedup (Dec 26, 2026, owner order "Why are thede down there
// if they are on the card" / "Make it make sense"): the grouped
// ping posts carried the same named Mark contacted buttons as the
// cards, so the same people and the same buttons stood twice in
// one thread. The cards are now the only button surface. A grouped
// ping post is BARE: the owner's ping, the new names, and nothing
// else - no buttons, no restated list. The clearing record and the
// reconcile stay (a handled person still comes off the post's
// lines, and a post left naming nobody is still deleted), but the
// reconcile's edits are content-only and strip any buttons an
// older adopted post still carries. Adoption reads both shapes:
// the pre-dedup posts by their buttons (parsePingPost), the bare
// posts by matching their printed lines back to the live rows
// (parseBarePingPost). New records no longer carry a button name.
//
// Presentation (Dec 10, 2026 spruce; Dec 11, 2026 restyle to the
// CC Updater standard; Dec 15, 2026 rebuilt to the checklist's
// exact shape, owner order "Make it like cc updater"): the panel is
// built like the CC Rank Checklist panel (src/cc-checklist.js) -
// Zamorak red, one description (no fields), section headings as
// bold lines inside the description, the empty state as one ⛧
// line, NO footer and NO timestamp. Each person is ONE numbered
// line in the checklist format - **N.** **Name** <@id> [RSN] -
// with every fact folded into that line (day count, joined / guest
// since, contacted state). Entry numbers run continuously across
// the Not applied and Guests sections, and each "Mark contacted"
// button carries the number of the entry it marks ("Mark contacted
// 1", "Mark contacted 2"), so a button can never be mistaken for
// another person's. The Gone quiet section numbers its own rows
// from 1; its buttons carry those numbers. The panel shows one
// page of entries at a time (five, the checklist's page size)
// across all three sections in panel order, with the checklist's
// Prev / Next buttons under the page's Mark contacted row when
// more than one page exists. Stage pings are grouped: one message
// per sweep mentions the owner once and lists each crossing
// compactly, instead of one full restatement per person.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const store = require('../store');
const { atomicWrite } = require('../store');
const { needChannel, deleteThreadNotification, safeFetchResult, ZAMORAK_RED, DAY_MS, fmtDayLong, displayNameOf } = require('../utils');
const { markerRoleId } = require('./not-in-clan');
const { getOriginalJoinDate } = require('../join-dates');
const staffCard = require('../staff/staff-card');
const panelHeader = require('../staff/panel-header');
const layouts = require('../layouts');

// The test-account door, read lazily the way needs-attention.js
// reads it (the conversations engine owns the one read of the
// canary ID). The test account is never a row here (Dec 26, 2026):
// a test row crossing a stage would ping the owner for a test, the
// same fault as the modmail counts carrying it. Out of the rows,
// it is out of the panel, the counts and every grouped ping.
let isTestAccountDoor = null;
function isTestAccount(userId) {
  if (!isTestAccountDoor) {
    try { isTestAccountDoor = require('../conversations/conversations').isTestAccount; } catch { isTestAccountDoor = () => false; }
  }
  return isTestAccountDoor(userId);
}

const TAG = '[reminder-panel]';
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'reminder-panel.json');
const PANEL_THREAD_NAME = 'Reminders';
const GONE_QUIET_THREAD_NAME = 'Gone Quiet';
const PANEL_TITLE = '⛧ Reminders ⛧';
const GONE_QUIET_TITLE = '⛧ Gone Quiet ⛧';
// The header set (Dec 26, 2026): each card's thread carries the
// header picture above the card, kept by the shared door in
// src/staff/panel-header.js the way the settled panels (Modmail,
// Mod-And-Notes) keep theirs. The post ids ride the panel state
// (headerPostId / headerPostIdGq) beside the card post ids.
const HEADER_ART = {
  reminders: { file: path.join(__dirname, '..', '..', 'assets', 'reminders', 'Reminders-Header-v1.png'), name: 'Reminders-Header-v1.png' },
  gq: { file: path.join(__dirname, '..', '..', 'assets', 'gone-quiet', 'Gone-Quiet-Header-v1.png'), name: 'Gone-Quiet-Header-v1.png' },
};
const PANEL_COLOR = ZAMORAK_RED; // the CC Rank Checklist panel's red
const HOUSE_RED = 0xA31621; // the hub's frame red (card-style run, Surface 1)
const STYLE_VERSION = 19; // in the panel signature: a restyle re-renders once (19: the Extend Guest button row under each guest's Start Modmail button, Dec 30, 2026; 18: the new clan rules' stages - guest Day 14 / Day 30, the joiner Day 5 reach-out, the guest extension check-in and the member 90-day reach-out, Dec 30, 2026; 17: the Start Modmail buttons carry their person's name, Dec 27, 2026; 16: the Start Modmail button row under each card's named buttons, Dec 27, 2026; 15: the hub cards renderer restyle, Dec 27, 2026; 14: the new card style, Components V2; 13: no named-buttons footer on the empty Reminders card; 12: the Gone Quiet card's own thread, and no named-buttons footer on the empty quiet card; 11: the two-card split, named buttons, reason-first rows; 10: one bracket group per row; 9: the CC-pattern paging rebuild)
const MAX_CONTACT_BUTTONS = 25; // Discord's per-message component cap
const PER_PAGE = 5; // the CC Rank Checklist panel's page size
const NOT_APPLIED_STAGES = [5]; // the one joiner stage: the day 5 reach-out (Dec 30, 2026, the new clan rules; the Day 1 / 3 / 5 / 7 ladder was cut to it the same day)
const GUEST_STAGES = [14, 30];
const GONE_QUIET_MARKS = [30, 60, 90];
// The new clan rules (Dec 30, 2026): the joiner reach-out stage
// (before the day 7 kick point), the guest reach-out stage, the
// member reach-out's single stage, and how far ahead of an
// extension deadline the extension check-in lands.
const JOINER_REACH_OUT_STAGE = 5;
const GUEST_REACH_OUT_STAGE = 30;
const MEMBER_REACH_STAGES = [90];
const MEMBER_REACH_DAYS = 90;
const EXT_CHECKIN_LEAD_DAYS = 3;
// How many days one Extend Guest tap adds (Dec 30, 2026): the
// rules' "up to 30 more days", granted whole per tap.
const EXTENSION_DAYS = 30;
// The stage list per reminder kind, the one map the ping memory
// and the sweep's sent-marking read.
const STAGES_BY_KIND = {
  na: NOT_APPLIED_STAGES,
  guest: GUEST_STAGES,
  ext: [1],
  m90: MEMBER_REACH_STAGES,
};
// The stage list per kind for the standing announcements and the
// sent memory (the grouped-post clearing and prunePinged below):
// the map above, plus Gone Quiet's own marks, whose announcements
// ride the same grouped-post clearing. When a ladder is cut (Dec
// 30, 2026: the joiner ladder went from 1 / 3 / 5 / 7 to the one
// day 5 reach-out), standing lines and sent memory can name a
// stage the kind no longer holds; this is the one check both
// reconciles read. A kind with no list here reads as current, so
// a kind the map has not met is never cleared by a guess.
const CURRENT_STAGES_BY_KIND = { ...STAGES_BY_KIND, gq: GONE_QUIET_MARKS };
function stageIsCurrent(kind, stage) {
  const list = CURRENT_STAGES_BY_KIND[kind];
  return !list || list.includes(stage);
}
// Every kind a card button can carry (the stage kinds plus Gone
// quiet), the one set the button handlers validate against.
const STAGE_KINDS = ['na', 'guest', 'gq', 'ext', 'm90'];

const TEXT = {
  // DRAFT strings (Dec 10, 2026), not yet ruled on by the owner.
  notAppliedHeading: 'Not Applied Yet',
  guestsHeading: 'Guests To Check In With',
  empty: '⛧ All Caught Up. Nobody Is Waiting On A Check-In.',
  goneQuietEmpty: '⛧ All Caught Up. Nobody Is On The Quiet List.',
  // Reason first (Dec 24, 2026, the split): after the person's
  // name, the row leads with WHY they are listed, in plain words,
  // so the two cards never read as one blur.
  notAppliedRow: (n, who, stage, since) => `**${n}.** ${who} — Not Applied, Day ${stage} ${stage === JOINER_REACH_OUT_STAGE ? 'Reach-Out' : 'Check-In'}${since ? ` · Joined <t:${Math.floor(since / 1000)}:R>` : ''}`,
  guestRow: (n, who, stage, since) => `**${n}.** ${who} — Guest Day ${stage} ${stage >= GUEST_REACH_OUT_STAGE ? 'Reach-Out' : 'Check-In'}${since ? ` · Guest Since <t:${Math.floor(since / 1000)}:R>` : ''}`,
  extHeading: 'Guest Extensions',
  extRow: (n, who, row) => `**${n}.** ${who} — Guest Extension Check-In · Extended Time Ends <t:${Math.floor(row.extendedUntil / 1000)}:R>${row.since ? ` · Guest Since <t:${Math.floor(row.since / 1000)}:R>` : ''}`,
  memberReachHeading: 'Member Reach-Outs',
  memberReachRow: (n, who, row) => `**${n}.** ${who} — 90-Day Inactivity Reach-Out · Inactive ${row.days} Days (${row.lastActive ? `Last Active ${fmtDayLong(row.lastActive)}` : 'Never Active'}) · ${row.standing}`,
  pingLead: (lead) => `${lead} New reminders:`,
  pingItem: (name, kind, stage, extra) => {
    if (kind === 'na') return `${name} (${stage >= JOINER_REACH_OUT_STAGE ? 'not applied reach-out' : 'not applied'}, day ${stage})`;
    if (kind === 'guest') return `${name} (${stage >= GUEST_REACH_OUT_STAGE ? 'guest reach-out' : 'guest check-in'}, day ${stage})`;
    if (kind === 'ext') return `${name} (guest extension, ends ${Number.isFinite(extra) ? fmtDayLong(new Date(extra).toISOString().slice(0, 10)) : 'soon'})`;
    if (kind === 'm90') return `${name} (member reach-out, 90 days inactive)`;
    return `${name} (guest check-in, day ${stage})`;
  },
  goneQuietHeading: 'Gone Quiet',
  goneQuietRow: (n, who, row) => `**${n}.** ${who} — Quiet ${row.days} Days (${row.lastActive ? `Last Active ${fmtDayLong(row.lastActive)}` : 'Never Active'}) · ${row.standing}`,
  goneQuietPingLead: (lead) => `${lead} Gone quiet:`,
  goneQuietPingItem: (name, standing, mark) => `${name} (${standing}, ${mark} days quiet)`,
  contactedNote: (at) => ` · contacted <t:${Math.floor(at / 1000)}:R>`,
  contactButtonLabel: 'Mark Contacted',
  modmailButtonLabel: 'Start Modmail',
  extendButtonLabel: 'Extend Guest',
  ownerOnly: 'These reminder buttons are for the clan owner only.',
  marked: (name) => `Marked ${name} as contacted.`,
  extended: (name, until) => `Extended ${name} as a guest until ${until}.`,
  gone: 'They are not on the reminders list anymore. Nothing was recorded.',
};

function ownerId() {
  return (config.reminders && config.reminders.pingUserId) || null;
}

// Who the grouped pings mention, as { lead, allowedMentions } - or
// null when nobody is configured. The owner only, always: the old
// role-repoint switch (a reminders pingRoleId key) was removed
// Dec 22, 2026 so no config change can ever point these pings at
// a role again. Mark contacted stays owner-only too
// (canMarkContact below).
function pingTarget() {
  const owner = ownerId();
  return owner ? { lead: `<@${owner}>`, allowedMentions: { users: [owner] } } : null;
}

function excludedIds() {
  const ids = new Set((config.reminders && config.reminders.excludeUserIds) || []);
  const owner = ownerId();
  if (owner) ids.add(owner);
  return ids;
}

// ---- Row identity (name-first rendering) ----------------------------------
// The same helpers the CC Rank Checklist uses (src/cc-checklist.js):
// a display name recorded on the row at compute time, the person's
// RSNs from the link store, and a whoOf render whose fallback chain
// never leaves a bare mention standing alone.

const rsnLinks = require('../rsn-links');
function loadLinks() { return rsnLinks.loadLinksSafe(); }
function activeRsnOf(userId, links) { return rsnLinks.activeRsnOf(userId, links); }
function rsnListTextOf(userId, links) { return rsnLinks.rsnListTextOf(userId, links); }

// Who a row is about, name-first like the checklist's whoOf: the
// recorded display name in bold alongside the mention, the FULL
// linked RSN list in brackets when one is known (the shared render
// in src/rsn-links.js; a check-in or a departure acts on every
// account the person has, the same rule the checklist follows,
// Dec 23, 2026). The single active name (row.rsn) stays the
// fallback label for the ping lines and the oldest-item windows
// that name a person in one short phrase. Fallbacks: the RSN as
// the name, then the raw ID as bold text - never a bare mention.
function whoOf(row) {
  const rawName = row && typeof row.name === 'string' && row.name.trim() ? row.name.trim() : null;
  const list = row && typeof row.rsns === 'string' && row.rsns.trim() ? row.rsns.trim() : null;
  const rsn = list || (row && typeof row.rsn === 'string' && row.rsn.trim() ? row.rsn.trim() : null);
  // One bracket group per row (Dec 23, 2026): when the RSN list
  // bracket follows, the display name's own trailing brackets
  // (the approval nickname carries one) come off first, through
  // the shared rule in src/rsn-links.js.
  const name = rawName && rsn ? rsnLinks.nameForList(rawName) : rawName;
  if (name) return `**${name}** <@${row.userId}>${rsn ? ` [${rsn}]` : ''}`;
  if (rsn) return `**${rsn}** <@${row.userId}>`;
  return `**${row.userId}**`;
}

// The label on a person's own button (Dec 24, 2026): their name,
// cleaned by the same shared rule whoOf renders with (a bracket
// the RSN list would repeat comes off), then the RSN itself, then
// null - the caller falls back to the plain action label, and a
// raw ID never labels a button.
function buttonNameOf(row) {
  if (!row) return null;
  const rawName = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : null;
  const rsn = (typeof row.rsns === 'string' && row.rsns.trim())
    || (typeof row.rsn === 'string' && row.rsn.trim()) || null;
  const name = rawName && rsn ? rsnLinks.nameForList(rawName) : rawName;
  return name || rsn || null;
}

// Highest stage crossed at `now` for a start timestamp, or 0.
// Pure: tests drive this directly.
function stageFor(startMs, stages, now) {
  if (!Number.isFinite(startMs) || !Number.isFinite(now)) return 0;
  const days = Math.floor((now - startMs) / DAY_MS);
  let stage = 0;
  for (const s of stages) if (days >= s) stage = s;
  return stage;
}

// The 'YYYY-MM-DD' -> 'October 16, 2026' rendering (fmtDayLong)
// lives in utils; this panel reads it through there.

// ---- Gone quiet -----------------------------------------------------------
// Rows for the Gone quiet section, built from the quiet roster's
// own sections (src/staff/quiet-roster.js buildRoster output: entries
// carry userId, name and lastActive — the newest counted day across
// Discord messages, voice and clan chat, or null when never
// counted). Pure: the caller passes those sections, the membership
// map, a join-date lookup (userId -> ms or null) and an RSN lookup.
//
// Days quiet: from the last active day when there is one; a person
// never counted runs from their approval date (the membership
// record's `at`), and a Friend — who holds no record by design —
// from the join date the caller supplies. `spell` identifies the
// quiet spell the row belongs to (the last active day, or the
// approval/join start): any new activity changes it, which is what
// lets the ping memory below tell a fresh spell from the same one
// still running.
const GONE_QUIET_SECTIONS = [
  ['members', 'Member'],
  ['guests', 'Guest'],
  ['friends', 'Friend of the Clan'],
];

function goneQuietMark(days) {
  let mark = 0;
  for (const m of GONE_QUIET_MARKS) if (days >= m) mark = m;
  return mark;
}

function computeGoneQuiet({ sections, membership, joinMsFor, rsnFor, rsnsFor, now }) {
  const records = membership && typeof membership === 'object' ? membership : {};
  const excluded = excludedIds();
  const rows = [];
  for (const [section, standing] of GONE_QUIET_SECTIONS) {
    for (const e of (sections && sections[section]) || []) {
      if (!e || excluded.has(e.userId) || isTestAccount(e.userId)) continue;
      let days = null;
      let spell = null;
      if (e.lastActive) {
        const dayMs = Date.parse(`${e.lastActive}T00:00:00Z`);
        if (Number.isFinite(dayMs)) {
          days = Math.floor(now / DAY_MS) - Math.floor(dayMs / DAY_MS);
          spell = `l:${e.lastActive}`;
        }
      } else {
        const rec = records[e.userId];
        const start = rec && Number.isFinite(rec.at)
          ? rec.at
          : (typeof joinMsFor === 'function' ? joinMsFor(e.userId) : null);
        if (Number.isFinite(start)) {
          days = Math.floor((now - start) / DAY_MS);
          spell = `a:${start}`;
        }
      }
      if (days === null) continue;
      const mark = goneQuietMark(days);
      if (!mark) continue;
      rows.push({
        userId: e.userId,
        name: e.name || null,
        rsn: typeof rsnFor === 'function' ? rsnFor(e.userId) : null,
        rsns: typeof rsnsFor === 'function' ? rsnsFor(e.userId) : null,
        standing,
        days,
        mark,
        lastActive: e.lastActive || null,
        spell,
      });
    }
  }
  // Longest quiet first; name breaks ties so the order is stable.
  rows.sort((a, b) => (b.days - a.days)
    || String(a.name || '').toLowerCase().localeCompare(String(b.name || '').toLowerCase()));
  return rows;
}

// Marks newly crossed in the CURRENT spell, per listed person.
// `sent` is the persisted map { userId: { spell, marks: [...] } }:
// an entry from an older spell (different spell id) counts as
// nothing sent, so a fresh quiet spell pings its marks again.
// `contacted` (the same records the stage sections use) suppresses
// every mark at or below the one the owner marked handled, but only
// while the record's spell is the row's current spell - a mark from
// an older spell handles nothing in this one.
// Returns one entry per person, naming the HIGHEST newly crossed
// mark; every crossed mark is recorded as sent once the ping lands
// (see sweepReminders), so a person first seen at 65 days pings
// once, for 60, not twice.
function newGoneQuietPings(rows, sent, contacted) {
  const out = [];
  const state = sent && typeof sent === 'object' ? sent : {};
  for (const row of rows || []) {
    const rec = state[row.userId];
    const done = rec && rec.spell === row.spell && Array.isArray(rec.marks) ? rec.marks : [];
    const crec = contacted && typeof contacted === 'object' ? contacted[contactKey('gq', row.userId)] : null;
    const handled = crec && crec.spell === row.spell && Number.isFinite(crec.stage) ? crec.stage : 0;
    const crossed = GONE_QUIET_MARKS.filter((m) => row.days >= m && m > handled && !done.includes(m));
    if (crossed.length) {
      out.push({ userId: row.userId, standing: row.standing, mark: crossed[crossed.length - 1] });
    }
  }
  return out;
}

// The ping memory rebuilt from the current rows: exactly the
// people still listed, each with their current spell and every
// mark they have crossed in it. Anyone no longer listed (active
// again, left, standing changed) drops out, so a later spell
// starts clean.
function goneQuietSentFromRows(rows) {
  const out = {};
  for (const row of rows || []) {
    out[row.userId] = {
      spell: row.spell,
      marks: GONE_QUIET_MARKS.filter((m) => row.days >= m),
    };
  }
  return out;
}

// One grouped ping message for a sweep's gone-quiet crossings:
// the owner mentioned once, each crossing one compact item (the
// tracked people themselves are never mentioned). Pure.
function buildGoneQuietPingMessage(pings, lead, nameFor) {
  if (!pings || !pings.length || !lead) return null;
  const items = pings.map((p) => TEXT.goneQuietPingItem(nameFor(p.userId), p.standing, p.mark));
  return `${TEXT.goneQuietPingLead(lead)} ${items.join(' • ')}`;
}

// Build the tracked rows from plain inputs. Pure: callers pass the
// guild member list ([{ id, bot, roleIds, joinedAtMs, displayName }]),
// the recorded membership map for the guild, a join-date lookup
// (userId -> ms or null), an RSN lookup (userId -> RSN or null) and
// the full-list lookup (userId -> the shared RSN list text or
// null). Each row captures the member's display name and RSNs at
// compute time (the filing-time snapshot the panel and the pings
// both render from). Guests who left the server simply do not
// appear in `members`, so their rows clear on their own.
function computeRows({ members, membership, joinDateFor, rsnFor, rsnsFor, now }) {
  const marker = markerRoleId();
  const excluded = excludedIds();
  const records = membership && typeof membership === 'object' ? membership : {};
  const notApplied = [];
  const guests = [];
  const guestExt = [];
  for (const m of members || []) {
    if (!m || m.bot || excluded.has(m.id) || isTestAccount(m.id)) continue;
    const rec = records[m.id];
    const roleIds = m.roleIds instanceof Set ? m.roleIds : new Set(m.roleIds || []);
    const name = displayNameOf(m);
    const rsn = typeof rsnFor === 'function' ? rsnFor(m.id) : null;
    const rsns = typeof rsnsFor === 'function' ? rsnsFor(m.id) : null;
    if (rec && rec.standing === 'guest') {
      // The extension (Dec 30, 2026, the new clan rules): a guest
      // record can carry an extension deadline (guestExtendedUntil,
      // ms) - up to 30 more days when the guest told staff they
      // will be busy. While the extended time runs, the day 30
      // reach-out holds (the stage caps at the day 14 check-in);
      // once it is up, the reach-out stands. The extension
      // check-in lands EXT_CHECKIN_LEAD_DAYS before the deadline
      // as its own row (guestExt below), keyed to the deadline so
      // a changed deadline can land it again.
      const extUntil = Number.isFinite(rec.guestExtendedUntil) ? rec.guestExtendedUntil : null;
      let stage = stageFor(Number(rec.at), GUEST_STAGES, now);
      if (extUntil && now < extUntil) stage = Math.min(stage, GUEST_STAGES[0]);
      if (extUntil && now >= extUntil) stage = Math.max(stage, GUEST_REACH_OUT_STAGE);
      guests.push({ userId: m.id, name, rsn, rsns, since: Number(rec.at) || null, stage, extendedUntil: extUntil });
      if (extUntil && now >= extUntil - EXT_CHECKIN_LEAD_DAYS * DAY_MS && now < extUntil) {
        guestExt.push({
          userId: m.id, name, rsn, rsns,
          since: Number(rec.at) || null,
          stage: 1,
          extendedUntil: extUntil,
          spell: `x:${extUntil}`,
        });
      }
      continue;
    }
    if (rec) continue; // any other standing record: not waiting
    if (marker && roleIds.has(marker)) {
      const firstJoin = typeof joinDateFor === 'function' ? joinDateFor(m.id) : null;
      const since = Number.isFinite(firstJoin) ? firstJoin : (Number.isFinite(m.joinedAtMs) ? m.joinedAtMs : null);
      const stage = stageFor(since, NOT_APPLIED_STAGES, now);
      notApplied.push({ userId: m.id, name, rsn, rsns, since, stage });
    }
  }
  const byStageThenAge = (a, b) => (b.stage - a.stage) || ((a.since || 0) - (b.since || 0));
  notApplied.sort(byStageThenAge);
  guests.sort(byStageThenAge);
  guestExt.sort((a, b) => (a.extendedUntil || 0) - (b.extendedUntil || 0));
  return { notApplied, guests, guestExt };
}

// ---- Member reach-out (Dec 30, 2026, the new clan rules) -------------------
// Rows for the member 90-day inactivity reach-out, built from the
// quiet roster's own sections the way computeGoneQuiet is: the
// roster's members and friends sections only (Friends of the Clan
// sit in the member bucket, the owner's ruling of Dec 30, 2026;
// guests run on the guest stages instead). A person lands here
// when BOTH inactivity tests pass:
//  - no counted activity for MEMBER_REACH_DAYS days (the roster's
//    last active day - Discord messages, voice, clan chat; a
//    person never counted runs from their approval date, a Friend
//    from their first-ever server join date, the gone-quiet rule);
//  - no WOM gains in the trailing month window (gainsFor: the
//    person's total XP + KC gained in that window, summed across
//    every RSN they have linked, so an alt's gains count as the
//    person's own; null - no gains data for any linked RSN -
//    counts as no gains).
// A standing staff note recording a break excludes the person
// (breakFor). `spell` identifies the inactivity spell the way the
// gone-quiet rows' does (the last active day, or the approval /
// join start): any new activity changes it, so a contacted record
// or ping memory from an older spell handles nothing in this one.
// Pure: the caller passes the roster sections, the membership map,
// and the join / RSN / gains / break lookups.
const MEMBER_REACH_SECTIONS = [
  ['members', 'Member'],
  ['friends', 'Friend of the Clan'],
];

function computeMemberReachOut({ sections, membership, joinMsFor, rsnFor, rsnsFor, gainsFor, breakFor, now }) {
  const records = membership && typeof membership === 'object' ? membership : {};
  const excluded = excludedIds();
  const rows = [];
  for (const [section, standing] of MEMBER_REACH_SECTIONS) {
    for (const e of (sections && sections[section]) || []) {
      if (!e || excluded.has(e.userId) || isTestAccount(e.userId)) continue;
      let days = null;
      let spell = null;
      let since = null;
      if (e.lastActive) {
        const dayMs = Date.parse(`${e.lastActive}T00:00:00Z`);
        if (Number.isFinite(dayMs)) {
          days = Math.floor(now / DAY_MS) - Math.floor(dayMs / DAY_MS);
          spell = `l:${e.lastActive}`;
          since = dayMs;
        }
      } else {
        const rec = records[e.userId];
        const start = rec && Number.isFinite(rec.at)
          ? rec.at
          : (typeof joinMsFor === 'function' ? joinMsFor(e.userId) : null);
        if (Number.isFinite(start)) {
          days = Math.floor((now - start) / DAY_MS);
          spell = `a:${start}`;
          since = start;
        }
      }
      if (days === null || days < MEMBER_REACH_DAYS) continue;
      const gains = typeof gainsFor === 'function' ? gainsFor(e.userId) : null;
      if (Number.isFinite(gains) && gains > 0) continue;
      if (typeof breakFor === 'function' && breakFor(e.userId)) continue;
      rows.push({
        userId: e.userId,
        name: e.name || null,
        rsn: typeof rsnFor === 'function' ? rsnFor(e.userId) : null,
        rsns: typeof rsnsFor === 'function' ? rsnsFor(e.userId) : null,
        standing,
        days,
        stage: MEMBER_REACH_DAYS,
        lastActive: e.lastActive || null,
        spell,
        since,
      });
    }
  }
  // Longest inactive first; name breaks ties so the order is stable.
  rows.sort((a, b) => (b.days - a.days)
    || String(a.name || '').toLowerCase().localeCompare(String(b.name || '').toLowerCase()));
  return rows;
}

// ---- Contacted records ----------------------------------------------------
// State map { "na:<id>": { stage, at }, "guest:<id>": { stage, at },
// "gq:<id>": { stage, at, spell } }: the owner tapped "Mark
// contacted" for that person when their current stage (or, for a
// Gone quiet row, their current mark) was `stage`, at time `at`
// (ms). A Gone quiet record also carries the row's `spell`, so the
// mark it handles belongs to that quiet spell only. Pure helpers;
// the button handler and the tests drive these directly.
function contactKey(kind, userId) {
  return `${kind}:${userId}`;
}

function recordContact(contacted, kind, userId, stage, at, spell) {
  const base = contacted && typeof contacted === 'object' ? contacted : {};
  const rec = { stage: Math.max(0, stage || 0), at };
  if (spell) rec.spell = spell;
  return { ...base, [contactKey(kind, userId)]: rec };
}

// The stage the owner has handled for a key, or 0 when never marked.
function contactedStage(contacted, key) {
  const rec = contacted && typeof contacted === 'object' ? contacted[key] : null;
  return rec && Number.isFinite(rec.stage) ? rec.stage : 0;
}

// Drop contacted records for people no longer tracked, keep the rest.
// Callers pass the UNFILTERED rows from loadRows: pruning against
// the rendered view would delete the very marks that hide people
// (a hidden person's record is what keeps them hidden), so the
// sweep prunes first and only then takes the view.
function pruneContacted(rows, contacted) {
  const live = new Set();
  for (const r of rows.notApplied) live.add(`na:${r.userId}`);
  for (const r of rows.guests) live.add(`guest:${r.userId}`);
  for (const r of rows.guestExt || []) live.add(`ext:${r.userId}`);
  for (const r of rows.memberReach || []) live.add(`m90:${r.userId}`);
  for (const r of rows.goneQuiet || []) live.add(`gq:${r.userId}`);
  const out = {};
  for (const [key, rec] of Object.entries(contacted || {})) {
    if (live.has(key) && rec && Number.isFinite(rec.at)) out[key] = rec;
  }
  return out;
}

// The panel's view of the tracked rows (Dec 24, 2026, owner order):
// a person the owner has marked contacted at the stage (or Gone
// quiet mark) they are sitting on comes OFF the panel until they
// cross the next one. Before this, the contacted record only
// silenced pings - the row itself rendered at the handled stage
// forever, so a handled name never left the panel. The scope is
// the one the pings already use: for a stage row, a record at or
// above the row's current stage hides it (a record from a lower
// stage does not - the person resurfaces at the higher stage,
// note and all); for a Gone quiet row, a record for the row's
// current spell at or above its current mark hides it, the exact
// suppression rule newGoneQuietPings applies. Only the render
// (embed, card, buttons, page cut, signature) reads this view;
// pings, ping memory and pruneContacted keep the unfiltered rows.
//
// The view also holds back a stage row whose stage has not
// landed yet (Dec 30, 2026, the rules fix): computeRows tracks
// every joiner and guest from day 0 so the sweep knows them, but
// a joiner is not due until the day 5 reach-out and a guest not
// until the day 14 check-in, so a stage 0 row in the not-applied
// or guest section never renders - the card names a person when
// their stage lands, not before (a guest stood on the card
// badged "Day 1" ten days early in the owner's screenshot). The
// extension check-in and member reach-out rows exist only once
// due by construction, so they need no such cut. The unfiltered
// rows keep feeding pings, ping memory and pruneContacted
// exactly as before: only this render view drops the
// not-yet-due rows. Pure.
function visibleRows(rows, contacted) {
  const rec = (kind, userId) => (contacted && typeof contacted === 'object'
    ? contacted[contactKey(kind, userId)] : null);
  const stageHidden = (kind, row) => {
    const r = rec(kind, row.userId);
    return !!(r && Number.isFinite(r.stage) && r.stage >= row.stage);
  };
  // The spell-scoped kinds (the extension check-in, the member
  // reach-out): a record hides the row only when it belongs to
  // the row's current spell (the extension deadline, the
  // inactivity spell) at or above the row's stage - the gone
  // quiet rule below, shared.
  const spellHidden = (kind, row) => {
    const r = rec(kind, row.userId);
    return !!(r && r.spell === row.spell && Number.isFinite(r.stage) && r.stage >= row.stage);
  };
  return {
    notApplied: (rows.notApplied || []).filter((row) => row.stage > 0 && !stageHidden('na', row)),
    guests: (rows.guests || []).filter((row) => row.stage > 0 && !stageHidden('guest', row)),
    guestExt: (rows.guestExt || []).filter((row) => !spellHidden('ext', row)),
    memberReach: (rows.memberReach || []).filter((row) => !spellHidden('m90', row)),
    goneQuiet: (rows.goneQuiet || []).filter((row) => {
      const r = rec('gq', row.userId);
      const handled = r && r.spell === row.spell && Number.isFinite(r.stage) ? r.stage : 0;
      return handled < row.mark;
    }),
  };
}

// The two cards' views of the visible rows (Dec 24, 2026, the
// split): each view carries ONLY its own groups, the other
// groups' lists empty, so no row from one group can render on the
// other group's card - the separation is in the data each render
// is handed, not in a render-time filter. A person in both groups
// appears once in each view. Pure.
function remindersViewOf(view) {
  const v = view && typeof view === 'object' ? view : {};
  return {
    notApplied: v.notApplied || [],
    guests: v.guests || [],
    guestExt: v.guestExt || [],
    memberReach: v.memberReach || [],
    goneQuiet: [],
  };
}

function goneQuietViewOf(view) {
  const v = view && typeof view === 'object' ? view : {};
  return { notApplied: [], guests: [], guestExt: [], memberReach: [], goneQuiet: v.goneQuiet || [] };
}

// Only the clan owner can mark someone contacted (unchanged by the
// ping repoint: the Inquisitors get the pings, the mark stays his).
function canMarkContact(userId) {
  const owner = ownerId();
  return !!owner && userId === owner;
}

function contactButtonId(kind, userId) {
  return `remind:contact:${kind}:${userId}`;
}

function modmailButtonId(kind, userId) {
  return `remind:modmail:${kind}:${userId}`;
}

function extendButtonId(userId) {
  return `remind:extend:guest:${userId}`;
}

// One button per person, in the order given ([{ kind, userId,
// name }]), packed five to a row up to Discord's cap. The button
// is NAMED: the person's name is the label (Dec 24, 2026, owner
// order "need buttons like cc updater"), in the house per-person
// shape - the name with a check, the CC checklist's and WOM
// Sync's done-action shape. The colour is grey like every other
// button since the owner's Dec 27, 2026 colour ruling (the green
// these wore before is gone; the check carries the meaning). A
// person with no name on their row falls back to the plain
// action label. Pure: callers pass the people, tests inspect the
// built rows.
function buildContactRows(people) {
  const rows = [];
  const list = (people || []).slice(0, MAX_CONTACT_BUTTONS);
  for (let i = 0; i < list.length; i += 5) {
    const row = new ActionRowBuilder();
    for (const p of list.slice(i, i + 5)) {
      row.addComponents(new ButtonBuilder()
        .setCustomId(contactButtonId(p.kind, p.userId))
        .setLabel(p.name ? String(p.name).slice(0, 80) : TEXT.contactButtonLabel)
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('✅'));
    }
    rows.push(row);
  }
  return rows;
}

// One Start Modmail button's label: the words plus the person's
// name ("Start Modmail — Grub"), inside Discord's 80-character
// label limit. A name long enough to crowd the words out leads
// instead, trimmed so both still stand ("<name> — Start
// Modmail"). A person with no name on their row falls back to
// the plain words. Pure.
function modmailButtonLabel(name) {
  if (!name) return TEXT.modmailButtonLabel;
  const n = String(name);
  const lead = `${TEXT.modmailButtonLabel} — ${n}`;
  if (lead.length <= 80) return lead;
  const suffix = ` — ${TEXT.modmailButtonLabel}`;
  return `${n.slice(0, 80 - suffix.length)}${suffix}`;
}

// The Start Modmail row (Dec 27, 2026): one button per person in
// the same order as the named Mark contacted row above it, each
// labelled with the words and its person's name (the nameless
// first shape was ruled confusing the same day), grey like every
// button since the colour ruling. Pure, the same packing as
// buildContactRows.
function buildModmailRows(people) {
  const rows = [];
  const list = (people || []).slice(0, MAX_CONTACT_BUTTONS);
  for (let i = 0; i < list.length; i += 5) {
    const row = new ActionRowBuilder();
    for (const p of list.slice(i, i + 5)) {
      row.addComponents(new ButtonBuilder()
        .setCustomId(modmailButtonId(p.kind, p.userId))
        .setLabel(modmailButtonLabel(p.name))
        .setStyle(ButtonStyle.Secondary));
    }
    rows.push(row);
  }
  return rows;
}

// One Extend Guest button's label: the words plus the person's
// name, the Start Modmail label shape ("Extend Guest — Gamma"),
// inside Discord's 80-character label limit; a long name leads,
// trimmed so both stand. A person with no name on their row
// falls back to the plain words. Pure.
function extendButtonLabel(name) {
  if (!name) return TEXT.extendButtonLabel;
  const n = String(name);
  const lead = `${TEXT.extendButtonLabel} — ${n}`;
  if (lead.length <= 80) return lead;
  const suffix = ` — ${TEXT.extendButtonLabel}`;
  return `${n.slice(0, 80 - suffix.length)}${suffix}`;
}

// The Extend Guest row (Dec 30, 2026): one button per GUEST on
// the page, in the page's person order, under the Start Modmail
// row. Only guest rows are handed in (the caller filters): the
// extension is a guest rule, and no other kind carries the
// button. Grey, the same packing as the rows above it. Pure.
function buildExtendRows(people) {
  const rows = [];
  const list = (people || []).slice(0, MAX_CONTACT_BUTTONS);
  for (let i = 0; i < list.length; i += 5) {
    const row = new ActionRowBuilder();
    for (const p of list.slice(i, i + 5)) {
      row.addComponents(new ButtonBuilder()
        .setCustomId(extendButtonId(p.userId))
        .setLabel(extendButtonLabel(p.name))
        .setStyle(ButtonStyle.Secondary));
    }
    rows.push(row);
  }
  return rows;
}

// A guest row's current deadline in the engine's own day math:
// the standing extension deadline when one runs, else the day
// 30 date (the approval timestamp plus GUEST_REACH_OUT_STAGE
// days - the same boundary stageFor crosses). Null when the row
// carries neither. Pure.
function guestDeadlineFor(row) {
  if (!row) return null;
  if (Number.isFinite(row.extendedUntil)) return row.extendedUntil;
  if (Number.isFinite(row.since)) return row.since + GUEST_REACH_OUT_STAGE * DAY_MS;
  return null;
}

// The deadline one Extend Guest tap sets: the current deadline
// plus EXTENSION_DAYS, so a tap on a guest already extended
// stacks on the standing deadline instead of restarting from
// the day 30 date. Null when the row has no deadline to extend.
// Pure.
function extendedDeadlineFor(row) {
  const base = guestDeadlineFor(row);
  return base === null ? null : base + EXTENSION_DAYS * DAY_MS;
}

// Stages newly crossed since the last sweep, per tracked person.
// `pinged` is the state map { "na:<id>": [stages], "guest:<id>": [stages] }.
// `contacted` suppresses every stage at or below the stage the owner
// marked handled for that person; later stages still ping.
// Returns ONE item per person, for the highest newly crossed stage
// (the Gone Quiet habit in this file): a person first tracked
// already at day 7 is one ping naming day 7, not three pings for
// days 1, 3 and 7. The sweep marks every stage up to the pinged one
// as sent when the message lands, so the lower stages never follow.
function newStagePings(rows, pinged, contacted) {
  const out = [];
  const sent = pinged && typeof pinged === 'object' ? pinged : {};
  const scan = (list, kind, stages) => {
    for (const row of list || []) {
      if (!row.stage) continue;
      const key = `${kind}:${row.userId}`;
      const done = new Set(Array.isArray(sent[key]) ? sent[key] : []);
      const handled = contactedStage(contacted, key);
      let top = 0;
      for (const s of stages) {
        if (row.stage >= s && s > handled && !done.has(s) && s > top) top = s;
      }
      if (top) out.push({ key, kind, userId: row.userId, stage: top });
    }
  };
  scan(rows.notApplied, 'na', NOT_APPLIED_STAGES);
  scan(rows.guests, 'guest', GUEST_STAGES);
  scan(rows.guestExt, 'ext', STAGES_BY_KIND.ext);
  scan(rows.memberReach, 'm90', MEMBER_REACH_STAGES);
  return out;
}

// Drop ping memory for people no longer tracked, keep the rest.
// The kept memory reconciles to the standing ladders as it
// passes (Dec 30, 2026, the ladder-cut follow-up, the grouped
// posts' rule in prune form): a sent stage the kind's ladder no
// longer holds comes out, so the memory never claims a stage
// that cannot land was sent under the standing rules - and a
// stage that ever returns to a ladder announces fresh when it
// lands, its old memory already gone. Stages the ladder still
// holds stand untouched, so nothing already announced re-pings.
function prunePinged(rows, pinged) {
  const live = new Set();
  for (const r of rows.notApplied || []) live.add(`na:${r.userId}`);
  for (const r of rows.guests || []) live.add(`guest:${r.userId}`);
  for (const r of rows.guestExt || []) live.add(`ext:${r.userId}`);
  for (const r of rows.memberReach || []) live.add(`m90:${r.userId}`);
  const out = {};
  for (const [key, stages] of Object.entries(pinged || {})) {
    if (!live.has(key) || !Array.isArray(stages)) continue;
    const kind = key.slice(0, key.indexOf(':'));
    const kept = stages.filter((s) => stageIsCurrent(kind, s));
    if (kept.length) out[key] = kept;
  }
  return out;
}

function contactedNoteFor(contacted, kind, userId) {
  const rec = contacted && typeof contacted === 'object' ? contacted[contactKey(kind, userId)] : null;
  return rec && Number.isFinite(rec.at) ? TEXT.contactedNote(rec.at) : '';
}

// The Reminders card's embed: the CC Rank Checklist shape - one
// description, no fields, no footer. Each section is a bold
// heading line followed by its entries, one line per person, the
// lines packed tight like the checklist's list; sections are
// separated by a blank line. Entry numbers run continuously
// across the Not applied and Guests sections so a number names
// exactly one person on the card. Only the requested page's
// entries render (panelPage's cut, the checklist's paging); a
// section heading prints when the page holds that section's rows.
// The quiet rows are NOT this card's: the caller hands it the
// reminders view (remindersViewOf), whose quiet list is empty.
// Rows arrive through the render view (visibleRows), so every
// stage printed here has landed; the stage prints as it stands,
// unmasked (the Math.max(stage, 1) floor that once disguised a
// not-yet-due stage 0 as "Day 1" came out with the Dec 30, 2026
// rules fix - the view now keeps those rows off the card).
function buildEmbed(rows, contacted, page = 0) {
  const embed = new EmbedBuilder()
    .setColor(PANEL_COLOR)
    .setTitle(PANEL_TITLE);
  if (!rows.notApplied.length && !rows.guests.length
    && !(rows.guestExt || []).length && !(rows.memberReach || []).length) {
    embed.setDescription(TEXT.empty);
    return embed;
  }
  const pg = panelPage(rows, page);
  const sections = [];
  if (pg.notApplied.length) {
    const entries = pg.notApplied.map((e) => TEXT.notAppliedRow(e.num, whoOf(e.row), e.row.stage, e.row.since) + contactedNoteFor(contacted, 'na', e.userId));
    sections.push(`**${TEXT.notAppliedHeading}**\n${entries.join('\n')}`);
  }
  if (pg.guests.length) {
    const entries = pg.guests.map((e) => TEXT.guestRow(e.num, whoOf(e.row), e.row.stage, e.row.since) + contactedNoteFor(contacted, 'guest', e.userId));
    sections.push(`**${TEXT.guestsHeading}**\n${entries.join('\n')}`);
  }
  if (pg.guestExt.length) {
    const entries = pg.guestExt.map((e) => TEXT.extRow(e.num, whoOf(e.row), e.row) + contactedNoteFor(contacted, 'ext', e.userId));
    sections.push(`**${TEXT.extHeading}**\n${entries.join('\n')}`);
  }
  if (pg.memberReach.length) {
    const entries = pg.memberReach.map((e) => TEXT.memberReachRow(e.num, whoOf(e.row), e.row) + contactedNoteFor(contacted, 'm90', e.userId));
    sections.push(`**${TEXT.memberReachHeading}**\n${entries.join('\n')}`);
  }
  embed.setDescription(sections.join('\n\n'));
  return embed;
}

// The Gone Quiet card's embed: the same checklist shape, the
// quiet list alone under its own title. Its rows number from 1
// within the card. The caller hands it the gone-quiet view
// (goneQuietViewOf), whose stage lists are empty.
function buildGoneQuietEmbed(rows, contacted, page = 0) {
  const embed = new EmbedBuilder()
    .setColor(PANEL_COLOR)
    .setTitle(GONE_QUIET_TITLE);
  const goneQuiet = Array.isArray(rows.goneQuiet) ? rows.goneQuiet : [];
  if (!goneQuiet.length) {
    embed.setDescription(TEXT.goneQuietEmpty);
    return embed;
  }
  const pg = panelPage(rows, page);
  const entries = pg.goneQuiet.map((e) => TEXT.goneQuietRow(e.num, whoOf(e.row), e.row) + contactedNoteFor(contacted, 'gq', e.userId));
  embed.setDescription(`**${TEXT.goneQuietHeading}**\n${entries.join('\n')}`);
  return embed;
}

// One grouped ping message for a whole sweep: the ping target is
// mentioned once, then each crossing is one compact item (display
// names only - tracked people are never mentioned). extraFor,
// when given, supplies a ping's extra fact (the extension
// check-in's deadline) from its row, so the printed line and the
// recorded line are built by the one TEXT.pingItem call. Pure.
function buildPingMessage(pings, lead, nameFor, extraFor) {
  if (!pings || !pings.length || !lead) return null;
  const items = pings.map((p) => TEXT.pingItem(nameFor(p.userId), p.kind, p.stage, typeof extraFor === 'function' ? extraFor(p) : undefined));
  return `${TEXT.pingLead(lead)} ${items.join(' • ')}`;
}

// ---- Grouped ping posts: the clearing record ------------------------------
// A grouped ping post (the stage ping in the Reminders thread, the
// gone-quiet ping in the Gone Quiet thread) is recorded when the
// sweep sends it: { id, thread: 'reminders' | 'gq', people:
// [{ kind, userId, stage, spell, text }] }, where `stage` is
// the stage the post announced for that person (their gone-quiet
// mark for a 'gq' entry), `spell` is a gone-quiet entry's quiet
// spell at send time (null for stage entries), and `text` is the
// exact line the post prints for them. (Records written before the
// Dec 26, 2026 dedup also carry the person's button label in
// `name`; the posts are bare now and nothing reads it.) The
// reconcile below folds each thread's records into the thread's
// one standing post, naming only the people who still need the
// owner; between the sweep's send and the same sweep's fold, a
// thread can briefly hold a second record for the announcement
// just sent.

// The most ping posts the record holds. Crossings are rare (a
// person pings once per stage or spell mark), so the cap is a
// safety valve, not a working limit; the adoption scan re-finds a
// post the record dropped while it still stands in its thread.
const MAX_TRACKED_PING_POSTS = 100;

function trackPingPost(state, record) {
  if (!record || !record.id || !Array.isArray(record.people) || !record.people.length) return;
  state.pings = [...(Array.isArray(state.pings) ? state.pings : []), record]
    .slice(-MAX_TRACKED_PING_POSTS);
}

// Whether one person named on a ping post is done with that post:
// handled at or past the level the post announced for them, no
// longer standing in the group the post announced, or announced
// at a level the kind's ladder no longer holds that the person
// has not reached under the standing ladder (the ladder-cut
// case, Dec 30, 2026). `rows` are the UNFILTERED rows from
// loadRows; `contacted` the contacted store.
// A gone-quiet entry is handled only by a record for the spell the
// post announced (the same scope newGoneQuietPings applies); a row
// still listed under a newer spell means the announced spell is
// over, and the new spell's crossings get their own posts. Pure.
function pingPersonResolved(person, rows, contacted) {
  if (!person || !rows) return true;
  if (person.kind === 'gq' || person.kind === 'ext' || person.kind === 'm90') {
    // The spell-scoped kinds: a record handles the announcement
    // only when it belongs to the spell the post announced (the
    // gone-quiet rule; the extension check-in's spell is its
    // deadline, the member reach-out's its inactivity spell).
    const list = person.kind === 'gq' ? rows.goneQuiet
      : person.kind === 'ext' ? rows.guestExt : rows.memberReach;
    const row = (list || []).find((r) => r.userId === person.userId);
    if (!row) return true;
    if (person.spell && row.spell !== person.spell) return true;
    // The ladder-cut case (Dec 30, 2026), shared with the stage
    // kinds below: the announced level is no longer one of the
    // kind's levels, and the person has not reached it under the
    // standing list (a gone-quiet row's level is its mark), so
    // the announcement names a level that can never land now.
    const rowLevel = person.kind === 'gq' ? row.mark : row.stage;
    if (!stageIsCurrent(person.kind, person.stage)
      && Number.isFinite(rowLevel) && rowLevel < person.stage) return true;
    const rec = contacted && typeof contacted === 'object' ? contacted[contactKey(person.kind, person.userId)] : null;
    return !!(rec && Number.isFinite(rec.stage) && rec.stage >= person.stage
      && (!person.spell || rec.spell === person.spell));
  }
  const list = person.kind === 'na' ? rows.notApplied : rows.guests;
  const row = (list || []).find((r) => r.userId === person.userId);
  if (!row) return true;
  // The ladder-cut case (Dec 30, 2026): the post announced a
  // stage the kind's ladder no longer holds - the standing post
  // from the cut 1 / 3 / 5 / 7 joiner ladder still named Apache
  // at day 1 under the one-stage ladder - and the person has not
  // reached that stage under the standing ladder, so it can
  // never land: the person is done with this post, and their
  // next real stage announces on its own rules. A person still
  // standing at or past the announced stage keeps the standing
  // handled rule below, ladder or no ladder: old announcements
  // resolve the same as new ones.
  if (!stageIsCurrent(person.kind, person.stage) && row.stage < person.stage) return true;
  return contactedStage(contacted, contactKey(person.kind, person.userId)) >= person.stage;
}

// The people a ping post still names after a reconcile: the ones
// not done with it. Pure.
function remainingPingPeople(record, rows, contacted) {
  return ((record && record.people) || []).filter((p) => !pingPersonResolved(p, rows, contacted));
}

// Fold several ping posts' people into one list (Dec 27, 2026,
// the one-post shape): one entry per person, in first-announced
// order, with a later announcement for the same person replacing
// the earlier entry in place - the standing post prints the
// newest stage or mark a person was announced at. Pure.
function mergePingPeople(lists) {
  const out = [];
  const at = new Map();
  for (const list of lists || []) {
    for (const person of list || []) {
      if (!person) continue;
      const key = `${person.kind}:${person.userId}`;
      if (at.has(key)) out[at.get(key)] = person;
      else { at.set(key, out.length); out.push(person); }
    }
  }
  return out;
}

// A ping post's content rebuilt from the people who remain on it:
// the same lead and the same per-person lines the sweep sent,
// minus the people who came off. Pure.
function buildPingPostContent(record, people, lead) {
  if (!record || !lead || !people || !people.length) return null;
  const items = people.map((p) => p.text);
  return record.thread === 'gq'
    ? `${TEXT.goneQuietPingLead(lead)} ${items.join(' • ')}`
    : `${TEXT.pingLead(lead)} ${items.join(' • ')}`;
}

// Read one standing message back into a ping record, or null when
// the message is not a grouped ping post. The caller passes plain
// data ({ id, thread, content, buttons: [{ customId, label }] })
// plus the ids the parse needs: the post must be addressed to the
// owner with the grouped lead for its thread, carry one Mark
// contacted button per person, and print exactly one line per
// button in button order, each line ending in the level it
// announced ("(not applied, day 7)", "(Member, 30 days quiet)").
// A gone-quiet entry's spell is left null here: the reconcile
// fills it from the person's current row or contacted record, the
// only places the spell still stands. Pure.
function parsePingPost(msg, { botId, owner }) {
  if (!msg || !msg.id || !owner) return null;
  const content = typeof msg.content === 'string' ? msg.content : '';
  const lead = `<@${owner}> `;
  if (!content.startsWith(lead)) return null;
  const rest = content.slice(lead.length);
  let thread = null;
  let body = null;
  if (msg.thread === 'gq' && rest.startsWith('Gone quiet: ')) {
    thread = 'gq';
    body = rest.slice('Gone quiet: '.length);
  } else if (msg.thread === 'reminders' && rest.startsWith('New reminders: ')) {
    thread = 'reminders';
    body = rest.slice('New reminders: '.length);
  } else {
    return null;
  }
  const buttons = (msg.buttons || []).filter((b) => b && typeof b.customId === 'string');
  const items = body.split(' • ');
  if (!buttons.length || items.length !== buttons.length) return null;
  const people = [];
  for (let i = 0; i < buttons.length; i += 1) {
    const m = /^remind:contact:(na|guest|gq|ext|m90):(\d+)$/.exec(buttons[i].customId);
    if (!m) return null;
    const kind = m[1];
    if (thread === 'gq' ? kind !== 'gq' : kind === 'gq') return null;
    const text = items[i];
    // The extension check-in's line ends in a date, not a stage
    // number, and no buttoned post can carry one (the kind
    // postdates the buttoned shape): refuse it here; the bare
    // parse below reads those posts by their lines instead.
    if (kind === 'ext') return null;
    const stageMatch = kind === 'gq'
      ? /, (\d+) days quiet\)$/.exec(text)
      : kind === 'm90'
        ? /, (\d+) days inactive\)$/.exec(text)
        : /, day (\d+)\)$/.exec(text);
    if (!stageMatch) return null;
    people.push({
      kind,
      userId: m[2],
      stage: Number(stageMatch[1]),
      spell: null,
      text,
      name: typeof buttons[i].label === 'string' && buttons[i].label ? buttons[i].label : null,
    });
  }
  return { id: msg.id, thread, people };
}

// Read one standing BARE ping post (the shape sent since the
// Dec 26, 2026 dedup: the owner's ping and the names, no buttons)
// back into a ping record, or null when the message is not one.
// With no buttons to read a userId from, each printed line is
// matched back to the live rows the caller passes: the name the
// line prints must belong to exactly one row of the line's group
// (matched on the row's recorded name, else its RSN - the same
// fallback chain the sweep prints from), and the line's ending
// gives the announced stage or mark. A line that matches nobody,
// or more than one row, refuses the whole post: an unadopted bare
// post stands as a plain notification, which is the shape it was
// sent in, while a wrong adoption could clear a post early. A
// gone-quiet entry's spell is left null, the same as the buttoned
// parse: the reconcile fills it from the live row or the contacted
// record. Pure.
function parseBarePingPost(msg, { owner, rows }) {
  if (!msg || !msg.id || !owner || !rows) return null;
  const content = typeof msg.content === 'string' ? msg.content : '';
  const lead = `<@${owner}> `;
  if (!content.startsWith(lead)) return null;
  const rest = content.slice(lead.length);
  let thread = null;
  let body = null;
  if (msg.thread === 'gq' && rest.startsWith('Gone quiet: ')) {
    thread = 'gq';
    body = rest.slice('Gone quiet: '.length);
  } else if (msg.thread === 'reminders' && rest.startsWith('New reminders: ')) {
    thread = 'reminders';
    body = rest.slice('New reminders: '.length);
  } else {
    return null;
  }
  const nameOf = (row) => (row && typeof row.name === 'string' && row.name ? row.name : (row ? row.rsn : null));
  const items = body.split(' • ');
  const people = [];
  const seen = new Set();
  for (const text of items) {
    let person = null;
    if (thread === 'gq') {
      const m = /^(.*) \((.+), (\d+) days quiet\)$/.exec(text);
      if (!m) return null;
      const matches = (rows.goneQuiet || []).filter((r) => nameOf(r) === m[1] && r.standing === m[2]);
      if (matches.length !== 1) return null;
      person = { kind: 'gq', userId: matches[0].userId, stage: Number(m[3]), spell: null, text };
    } else {
      const m = /^(.*) \((not applied|not applied reach-out|guest check-in|guest reach-out), day (\d+)\)$/.exec(text);
      if (m) {
        const kind = m[2].startsWith('not applied') ? 'na' : 'guest';
        const list = kind === 'na' ? rows.notApplied : rows.guests;
        const matches = (list || []).filter((r) => nameOf(r) === m[1]);
        if (matches.length !== 1) return null;
        person = { kind, userId: matches[0].userId, stage: Number(m[3]), spell: null, text };
      } else {
        const extMatch = /^(.*) \(guest extension, ends .+\)$/.exec(text);
        const m90Match = /^(.*) \(member reach-out, (\d+) days inactive\)$/.exec(text);
        if (extMatch) {
          const matches = (rows.guestExt || []).filter((r) => nameOf(r) === extMatch[1]);
          if (matches.length !== 1) return null;
          person = { kind: 'ext', userId: matches[0].userId, stage: 1, spell: matches[0].spell || null, text };
        } else if (m90Match) {
          const matches = (rows.memberReach || []).filter((r) => nameOf(r) === m90Match[1]);
          if (matches.length !== 1) return null;
          person = { kind: 'm90', userId: matches[0].userId, stage: Number(m90Match[2]), spell: matches[0].spell || null, text };
        } else {
          return null;
        }
      }
    }
    if (seen.has(person.userId)) return null;
    seen.add(person.userId);
    people.push(person);
  }
  return people.length ? { id: msg.id, thread, people } : null;
}

// Bring the recorded ping posts up to date with the live rows and
// the contacted records, and adopt any standing grouped ping the
// record does not hold yet (posts sent before the record existed,
// or lost from it). Each thread then holds ONE standing post
// (Dec 27, 2026, owner order "Make the ping post clear itself"):
// the thread's posts fold into the newest one, edited to name
// only the people who still wait, and any buttons an older post
// still carries come off in the same edit (the Dec 26, 2026
// dedup: the cards are the only button surface). A fold deletes
// the older posts only after the survivor carries the merged
// lines, so a failed edit loses nothing. A post whose people are
// all done with it is deleted; when every post in a thread is
// proven gone while people still wait on them, the announcement
// is sent fresh and tracked as the thread's one record. A fetch
// that fails without proving a post gone holds that thread's
// fold for the next sweep - the Dec 12, 2026 rule from the panel
// class fix. Runs inside the sweep, so a Mark contacted tap
// (which ends in a sweep) clears the tap's own post in the same
// pass. Mutates state.pings.
async function reconcilePingPosts({ state, rows, thread, gqThread }) {
  const owner = ownerId();
  const botId = thread && thread.client && thread.client.user ? thread.client.user.id : null;
  const threads = { reminders: thread || null, gq: gqThread || null };
  state.pings = Array.isArray(state.pings) ? state.pings : [];

  // Adoption: scan each panel thread for a grouped ping post the
  // record does not hold. The card posts never parse (their
  // content is empty), and the two card ids are excluded by id as
  // well, so only true ping posts are taken in.
  if (owner && botId) {
    const tracked = new Set(state.pings.map((r) => r.id));
    for (const [name, th] of Object.entries(threads)) {
      if (!th) continue;
      let recent = null;
      try {
        recent = await th.messages.fetch({ limit: 25 });
      } catch (err) {
        console.warn(`${TAG} ping post scan failed in the ${name} thread:`, err.message);
        continue;
      }
      for (const msg of recent.values()) {
        if (!msg || msg.author?.id !== botId) continue;
        if (tracked.has(msg.id) || msg.id === state.messageId || msg.id === state.messageIdGq) continue;
        const buttons = [];
        for (const row of msg.components || []) {
          for (const c of row.components || []) {
            if (c.customId) buttons.push({ customId: c.customId, label: c.label || null });
          }
        }
        // The buttoned parse reads the pre-dedup posts; a post with
        // no buttons is tried as a bare post and matched back to
        // the live rows instead (Dec 26, 2026).
        const record = parsePingPost(
          { id: msg.id, thread: name, content: msg.content || '', buttons },
          { botId, owner },
        ) || (buttons.length ? null : parseBarePingPost(
          { id: msg.id, thread: name, content: msg.content || '' },
          { owner, rows },
        ));
        if (!record) continue;
        // A spell-scoped entry's spell (gone quiet, the
        // extension check-in, the member reach-out): the person's
        // current row when they still stand in the spell the post
        // announced, else their contacted record's spell, else
        // null (the resolved check then leans on the record
        // alone). The bare parse already fills it from the row it
        // matched; this covers the buttoned parse.
        for (const person of record.people) {
          if (person.kind !== 'gq' && person.kind !== 'ext' && person.kind !== 'm90') continue;
          if (person.spell) continue;
          const list = person.kind === 'gq' ? rows.goneQuiet
            : person.kind === 'ext' ? rows.guestExt : rows.memberReach;
          const row = (list || []).find((r) => r.userId === person.userId);
          const rec = state.contacted && state.contacted[contactKey(person.kind, person.userId)];
          person.spell = (row && row.spell) || (rec && rec.spell) || null;
        }
        trackPingPost(state, record);
        tracked.add(record.id);
      }
    }
  }

  const target = pingTarget();
  const kept = [];
  for (const name of Object.keys(threads)) {
    const group = state.pings.filter((r) => r.thread === name);
    if (!group.length) continue;
    const th = threads[name];
    if (!th) { kept.push(...group); continue; }
    const remainings = group.map((record) => remainingPingPeople(record, rows, state.contacted));
    // One post whose people all still stand is the standing shape
    // already: no fetch, no edit, nothing to fold.
    if (group.length === 1 && remainings[0].length === group[0].people.length) {
      kept.push(group[0]);
      continue;
    }
    const merged = mergePingPeople(remainings);
    if (!merged.length) {
      // Nobody the thread's posts name still waits: every post
      // comes down. A transient fetch failure keeps its record
      // for the next sweep; a proven-gone post drops with it.
      for (const record of group) {
        const res = await safeFetchResult(th.messages.fetch(record.id), 'reminder ping post');
        if (res.error && !res.gone) { kept.push(record); continue; }
        if (!res.value) continue;
        try {
          await res.value.delete();
        } catch (err) {
          console.error(`${TAG} ping post delete failed:`, err.message);
          kept.push(record);
        }
      }
      continue;
    }
    // Fetch the group's posts before folding: a transient failure
    // on any of them holds the whole fold for the next sweep, so
    // a name is never merged onto an unverified post.
    const fetched = new Map();
    let held = false;
    for (const record of group) {
      const res = await safeFetchResult(th.messages.fetch(record.id), 'reminder ping post');
      if (res.error && !res.gone) { held = true; break; }
      if (res.value) fetched.set(record.id, res.value);
    }
    if (held) { kept.push(...group); continue; }
    const standing = group.filter((r) => fetched.has(r.id));
    if (!standing.length) {
      // Every post in the thread is proven gone while people
      // still wait on them: the announcement itself is lost, so
      // it is sent fresh (the mention fires, as a new
      // announcement) and tracked as the thread's one record.
      const content = target ? buildPingPostContent({ thread: name }, merged, target.lead) : null;
      if (!content) { kept.push(...group); continue; }
      try {
        const sent = await th.send({ content, allowedMentions: target.allowedMentions });
        kept.push({ id: sent.id, thread: name, people: merged });
      } catch (err) {
        console.error(`${TAG} ping post resend failed:`, err.message);
        kept.push(...group);
      }
      continue;
    }
    // The survivor is the newest standing post. It takes the
    // merged lines first; only then do the older posts come
    // down, so a failed edit loses nothing.
    const survivor = standing[standing.length - 1];
    const survivorMsg = fetched.get(survivor.id);
    const content = target ? buildPingPostContent(survivor, merged, target.lead) : null;
    if (!content) { kept.push(...group); continue; }
    const carriesButtons = (survivorMsg.components || []).length > 0;
    if (survivorMsg.content !== content || carriesButtons) {
      try {
        await survivorMsg.edit({
          content,
          components: [],
          allowedMentions: target.allowedMentions,
        });
      } catch (err) {
        console.error(`${TAG} ping post edit failed:`, err.message);
        kept.push(...group);
        continue;
      }
    }
    kept.push({ ...survivor, people: merged });
    for (const record of group) {
      if (record.id === survivor.id) continue;
      const msg = fetched.get(record.id);
      if (!msg) continue; // proven gone above: its record drops with it
      try {
        await msg.delete();
      } catch (err) {
        // The name stands on the survivor now and on this post
        // until the next sweep folds again; the record stays so
        // the retry can find it.
        console.error(`${TAG} ping post delete failed:`, err.message);
        kept.push({ ...record, people: remainings[group.indexOf(record)] });
      }
    }
  }
  state.pings = kept;
}

// ---- State --------------------------------------------------------------
function loadState() {
  // B20 policy (Dec 16, 2026, security hunt B-6): a corrupt state
  // file is quarantined and Bot Health told, never read as empty -
  // the next saveState would have wiped the ping memory and the
  // sweep would re-ping the owner for every stage.
  const raw = store.loadJsonSafe(STATE_FILE, () => null, (v) => v && typeof v === 'object');
  if (raw) {
    return {
      threadId: raw.threadId || null,
      // The Gone Quiet card's own thread (Dec 24, 2026, the
      // thread move): recorded beside its message id below.
      threadIdGq: raw.threadIdGq || null,
      messageId: raw.messageId || null,
      sig: raw.sig || null,
      page: Number.isFinite(raw.page) ? raw.page : 0,
      // The Gone Quiet card's own message, signature and page
      // (Dec 24, 2026, the split): the two cards never share a
      // page or a signature, so one card's turn never re-renders
      // or re-pages the other.
      messageIdGq: raw.messageIdGq || null,
      sigGq: raw.sigGq || null,
      pageGq: Number.isFinite(raw.pageGq) ? raw.pageGq : 0,
      // The two header posts' ids (the header set, Dec 26, 2026),
      // one per card's thread, kept by the shared header door.
      headerPostId: raw.headerPostId || null,
      headerPostIdGq: raw.headerPostIdGq || null,
      pinged: raw.pinged && typeof raw.pinged === 'object' ? raw.pinged : {},
      contacted: raw.contacted && typeof raw.contacted === 'object' ? raw.contacted : {},
      goneQuiet: raw.goneQuiet && typeof raw.goneQuiet === 'object' ? raw.goneQuiet : {},
      // The grouped ping posts the sweep has sent and not yet
      // cleared (Dec 25, 2026, the ping post clearing): one record
      // per post, { id, thread, people } - see the header note.
      pings: Array.isArray(raw.pings) ? raw.pings : [],
    };
  }
  return {
    threadId: null, threadIdGq: null, messageId: null, sig: null, page: 0,
    messageIdGq: null, sigGq: null, pageGq: 0,
    headerPostId: null, headerPostIdGq: null,
    pinged: {}, contacted: {}, goneQuiet: {}, pings: [],
  };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    threadId: state.threadId || null,
    threadIdGq: state.threadIdGq || null,
    messageId: state.messageId || null,
    sig: state.sig || null,
    page: Number.isFinite(state.page) ? state.page : 0,
    messageIdGq: state.messageIdGq || null,
    sigGq: state.sigGq || null,
    pageGq: Number.isFinite(state.pageGq) ? state.pageGq : 0,
    headerPostId: state.headerPostId || null,
    headerPostIdGq: state.headerPostIdGq || null,
    pinged: state.pinged || {},
    contacted: state.contacted || {},
    goneQuiet: state.goneQuiet || {},
    pings: Array.isArray(state.pings) ? state.pings : [],
  });
}

// Everyone currently tracked, in panel order (not applied, then
// guests, then gone quiet): every person the panel lists, each of
// whom their card shows a named button for on their page. Each
// carries `num`, the entry number the card prints on their line -
// the same running count buildEmbed uses (the Gone quiet section
// numbers its own rows from 1) - so the embed, the card picture
// and the page cut can never disagree about who sits where.
function trackedPeople(rows) {
  let n = 0;
  return [
    ...rows.notApplied.map((r) => ({ kind: 'na', userId: r.userId, num: ++n })),
    ...rows.guests.map((r) => ({ kind: 'guest', userId: r.userId, num: ++n })),
    ...(rows.guestExt || []).map((r) => ({ kind: 'ext', userId: r.userId, num: ++n })),
    ...(rows.memberReach || []).map((r) => ({ kind: 'm90', userId: r.userId, num: ++n })),
    ...(rows.goneQuiet || []).map((r, i) => ({ kind: 'gq', userId: r.userId, num: i + 1 })),
  ];
}

// One page of the panel, the CC Rank Checklist's shape: the flat
// tracked list (trackedPeople order) cut into pages of PER_PAGE,
// the requested page clamped into range, and the page's entries
// handed back grouped by section with their panel numbers and row
// objects attached. Pure: the embed, the card and the button rows
// all render from this one cut, so the three can never disagree
// about who is on a page.
function panelPage(rows, page) {
  const byKey = new Map();
  for (const r of rows.notApplied || []) byKey.set(`na:${r.userId}`, r);
  for (const r of rows.guests || []) byKey.set(`guest:${r.userId}`, r);
  for (const r of rows.guestExt || []) byKey.set(`ext:${r.userId}`, r);
  for (const r of rows.memberReach || []) byKey.set(`m90:${r.userId}`, r);
  for (const r of rows.goneQuiet || []) byKey.set(`gq:${r.userId}`, r);
  const all = trackedPeople(rows);
  const totalPages = Math.max(1, Math.ceil(all.length / PER_PAGE));
  const p = Math.min(Math.max(0, Number.isFinite(page) ? page : 0), totalPages - 1);
  const out = { notApplied: [], guests: [], guestExt: [], memberReach: [], goneQuiet: [], page: p, totalPages, total: all.length };
  for (const e of all.slice(p * PER_PAGE, p * PER_PAGE + PER_PAGE)) {
    const row = byKey.get(`${e.kind}:${e.userId}`);
    if (!row) continue;
    const entry = { kind: e.kind, userId: e.userId, num: e.num, row };
    if (e.kind === 'na') out.notApplied.push(entry);
    else if (e.kind === 'guest') out.guests.push(entry);
    else if (e.kind === 'ext') out.guestExt.push(entry);
    else if (e.kind === 'm90') out.memberReach.push(entry);
    else out.goneQuiet.push(entry);
  }
  return out;
}

// One card's component rows for one page (Dec 24, 2026, the
// split): a NAMED button per entry on the page (the person's name
// is the label; the tap runs their Mark contacted), the Start
// Modmail row under it in the same person order (Dec 27, 2026),
// the Extend Guest row under that for the page's guests (Dec 30,
// 2026), plus - when the card's list runs past one page - the
// checklist's Prev / Next row, each end disabled on its own page.
// The page buttons carry the card's view name ('reminders' or
// 'gq'), so a turn moves only that card's stored page. Pure:
// callers pass the card's view rows and its stored page.
function buildPanelRows(rows, page, view = 'reminders') {
  const pg = panelPage(rows, page);
  const entries = [...pg.notApplied, ...pg.guests, ...pg.guestExt, ...pg.memberReach, ...pg.goneQuiet]
    .map((e) => ({ kind: e.kind, userId: e.userId, name: buttonNameOf(e.row) }));
  // The Extend Guest row (Dec 30, 2026): the page's guests only,
  // in the page's person order, under the Start Modmail row.
  const guestEntries = pg.guests.map((e) => ({ userId: e.userId, name: buttonNameOf(e.row) }));
  const out = [...buildContactRows(entries), ...buildModmailRows(entries), ...buildExtendRows(guestEntries)];
  if (pg.totalPages > 1) {
    const nav = new ActionRowBuilder();
    nav.addComponents(
      new ButtonBuilder()
        .setCustomId(`remind:page:${view}:prev`)
        .setLabel('Prev')
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('◀️')
        .setDisabled(pg.page === 0),
      new ButtonBuilder()
        .setCustomId(`remind:page:${view}:next`)
        .setLabel('Next')
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('▶️')
        .setDisabled(pg.page >= pg.totalPages - 1),
    );
    out.push(nav);
  }
  return out;
}

// One of this panel's threads under Bot-Commands-Staff, found the
// same way the WOM Sync panel finds its home: stored id first, then
// a search of active and archived threads by name in that parent
// only, else a new thread. Never Staff-Chat. A transient Discord
// error on the stored id comes back as { transient: true } so the
// caller keeps every stored id and skips the pass - wiping them
// here posted a duplicate panel (Dec 12, 2026, the panel class fix).
async function findThreadByName(client, name, storedId, reason) {
  const parentId = (config.reminders && config.reminders.panelChannelId)
    || (config.womSync && config.womSync.panelChannelId);
  if (storedId) {
    let existing = null;
    let fetchErr = null;
    try { existing = await client.channels.fetch(storedId); } catch (err) { fetchErr = err; }
    if (!existing && fetchErr && fetchErr.code !== 10003 && fetchErr.code !== 10008) {
      return { transient: true, error: fetchErr };
    }
    if (existing && parentId && existing.parentId !== parentId) existing = null;
    if (existing) return { thread: existing };
  }
  const parent = parentId ? await needChannel(client, parentId, 'reminder panel parent') : null;
  if (!parent || !parent.threads) return { thread: null };
  let found = null;
  try {
    const active = await parent.threads.fetchActive();
    found = [...active.threads.values()].find((t) => t.name === name) || null;
  } catch { /* fall through to archived */ }
  if (!found) {
    try {
      const archived = await parent.threads.fetchArchived({ limit: 100 });
      found = [...archived.threads.values()].find((t) => t.name === name) || null;
    } catch { /* fall through to create */ }
  }
  if (!found) {
    try {
      found = await parent.threads.create({
        name,
        autoArchiveDuration: 10080,
        type: ChannelType.PublicThread,
        reason,
      });
      await deleteThreadNotification(parent, found);
    } catch (err) {
      console.error(`${TAG} could not create the ${name} thread:`, err.message);
      return { thread: null };
    }
  }
  if (found.archived) { try { await found.setArchived(false); } catch { /* keepawake will retry */ } }
  return { thread: found };
}

// The "Reminders" thread. When the stored thread is gone and a
// fresh one stands in its place, the card messages that lived in
// the old thread are gone with it: the Reminders card's ids clear,
// and the Gone Quiet card's ids clear only while that card still
// lives in this thread - once it holds its own thread
// (state.threadIdGq), its ids are its own.
async function findPanelThread(client, state) {
  const res = await findThreadByName(client, PANEL_THREAD_NAME, state.threadId, 'Reminder panel');
  if (res.transient) {
    console.error(`${TAG} panel thread fetch failed (transient), stored ids kept:`, res.error.message);
    return null;
  }
  if (!res.thread) return null;
  if (state.threadId && res.thread.id !== state.threadId) {
    state.messageId = null;
    state.sig = null;
    if (!state.threadIdGq) {
      state.messageIdGq = null;
      state.sigGq = null;
    }
  }
  state.threadId = res.thread.id;
  return res.thread;
}

// The "Gone Quiet" thread (Dec 24, 2026, the thread move): the
// Gone Quiet card's own home beside the Reminders thread, found
// and held the same way, under its own stored id.
async function findGoneQuietThread(client, state) {
  const res = await findThreadByName(client, GONE_QUIET_THREAD_NAME, state.threadIdGq, 'Gone Quiet panel');
  if (res.transient) {
    console.error(`${TAG} gone quiet thread fetch failed (transient), stored ids kept:`, res.error.message);
    return null;
  }
  if (!res.thread) return null;
  if (state.threadIdGq && res.thread.id !== state.threadIdGq) {
    state.messageIdGq = null;
    state.sigGq = null;
  }
  state.threadIdGq = res.thread.id;
  return res.thread;
}

// Per-card state keys (Dec 24, 2026, the split): each card reads
// and writes only its own message id, signature and page.
const VIEW_STATE = {
  reminders: { messageId: 'messageId', sig: 'sig', page: 'page', headerPostId: 'headerPostId' },
  gq: { messageId: 'messageIdGq', sig: 'sigGq', page: 'pageGq', headerPostId: 'headerPostIdGq' },
};

// The new card style (Dec 24, 2026, Surface 4 of the card-style
// run): each card post stands as a Components V2 message. The same
// card picture sits in a red container; under a divider, the same
// buttons. When the card service is down, the fallback is the same
// words as container text, never an old-style embed. A pre-style
// post cannot take the new style by edit (Discord sets the style
// at creation), so the first refresh after the conversion deletes
// the old post and the new post takes its place and its pin. The
// payload is built here, not in the shared staff-card helper:
// panelMessage also serves the WOM Sync panel, a later surface.
function buildPayload(view, files, components, embed) {
  const fileName = view === 'gq' ? 'gone-quiet.png' : 'reminders.png';
  const label = view === 'gq' ? 'Gone Quiet' : 'Reminders';
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (files) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`).setDescription(label),
    ));
  } else {
    const e = embed.toJSON();
    container.addTextDisplayComponents(new TextDisplayBuilder()
      .setContent([`## ${e.title}`, e.description].join('\n\n')));
  }
  if (components && components.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...components);
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    files: files || [],
    components: [container],
    allowedMentions: { parse: [] },
  };
}

// Refresh ONE card (the Reminders card or the Gone Quiet card)
// from its view rows. The clamped page (panelPage) drives all
// three renders - embed, card and buttons - and rides the
// signature, so a page turn re-renders that card once and an
// unchanged card never re-renders; the other card is not touched.
async function updateViewPanel(thread, state, view, rows, contacted) {
  const keys = VIEW_STATE[view];
  const pg = panelPage(rows, state[keys.page] || 0);
  const embed = view === 'gq'
    ? buildGoneQuietEmbed(rows, contacted, pg.page)
    : buildEmbed(rows, contacted, pg.page);
  const components = buildPanelRows(rows, pg.page, view);
  // The card form (Dec 19, 2026): the same rows as a picture, the
  // contact buttons under it unchanged. The card flag rides the
  // signature so a card-service outage and recovery each re-render
  // the card once instead of leaving it in the other form.
  const files = view === 'gq'
    ? await staffCard.cardFiles('gone-quiet.png', staffCard.goneQuietCard(rows, contacted, Date.now(), pg.page))
    : await staffCard.cardFiles('reminders.png', staffCard.reminderCard(rows, contacted, Date.now(), pg.page));
  // The stored layout's version rides the signature too, so an
  // owner's edit (or its removal) re-renders the card once.
  const surface = view === 'gq' ? 'Gone Quiet' : 'Reminders';
  const sig = JSON.stringify({ v: STYLE_VERSION, view, page: pg.page, rows, contacted: contacted || {}, card: !!files, ...layouts.sigField(surface) });
  // The owner's stored layout (src/layouts) posts in place of the
  // built-in frame when one stands and passes the payload check.
  // The per-person and paging rows stay live: whatever rows the
  // layout froze are swapped for this pass's rows.
  const payload = layouts.applyPanelLayout(surface, buildPayload(view, files, components, embed), { liveRows: ['remind:'] });
  // The header (the header set, Dec 26, 2026): the shared door
  // keeps this view's header post standing pinned above the card
  // before the card is touched. A transient header read skips the
  // whole pass, the same shape as a transient card fetch below:
  // nothing posts on a guess. A header that (re)posted in this
  // pass, or a card found standing above its header, re-posts
  // the card under the header through the conversion branch; the
  // card keeps its own pin state either way (these cards stand
  // unpinned; only the header is pinned).
  const art = HEADER_ART[view];
  const header = await panelHeader.ensurePanelHeader({
    channel: thread,
    botId: thread.client && thread.client.user ? thread.client.user.id : null,
    tag: TAG,
    artFile: art.file,
    artName: art.name,
    headerPostId: state[keys.headerPostId] || null,
    panelPostId: state[keys.messageId] || null,
    recordHeaderPostId: (id) => { state[keys.headerPostId] = id; },
  });
  if (header.unknown) return sig;
  if (state[keys.messageId]) {
    const res = await safeFetchResult(thread.messages.fetch(state[keys.messageId]), 'reminder panel');
    if (res.error && !res.gone) {
      // Transient fetch failure: keep the stored id and skip the
      // update - treating it as deleted posted a fresh panel and
      // orphaned the original (Dec 12, 2026).
      console.warn(`${TAG} panel update skipped (fetch failed, not Unknown Message).`);
      return sig;
    }
    if (res.value) {
      // Conversion (Dec 24, 2026): a pre-style post cannot take the
      // new card style by edit, so the first refresh that finds one
      // deletes it and the fresh post below takes its place and its
      // pin. A message whose flags cannot be read is left to the
      // plain edit path. A failed delete posts nothing: the next
      // refresh retries rather than duplicating the card. The
      // conversion check runs before the signature check, so a
      // failed conversion retries even when the sig already moved.
      // The header set (Dec 26, 2026) folds its own re-post into
      // the same branch: a header that posted in this pass, or a
      // card standing above its header, takes the delete-and-
      // repost path so the card lands under the header.
      if ((res.value.flags && typeof res.value.flags.has === 'function'
        && !res.value.flags.has(MessageFlags.IsComponentsV2))
        || header.posted || panelHeader.headerBelowPanel(header.msg, res.value)) {
        const pinNew = !!res.value.pinned;
        try {
          await res.value.delete();
        } catch (err) {
          console.error(`${TAG} old post delete failed:`, err.message);
          return sig;
        }
        const msg = await thread.send(payload);
        state[keys.messageId] = msg.id;
        if (pinNew && typeof msg.pin === 'function') {
          await msg.pin().catch((err) => console.error(`${TAG} pin failed:`, err.message));
        }
        return sig;
      }
      if (state[keys.sig] !== sig) await res.value.edit(payload);
      return sig;
    }
    state[keys.messageId] = null; /* proven gone (10008): post a fresh one */
  }
  const msg = await thread.send(payload);
  state[keys.messageId] = msg.id;
  return sig;
}

// The Reminders card's updater (the stage view). Kept under its
// long-standing name; the Gone Quiet card's is updateGoneQuietPanel.
async function updatePanel(thread, state, rows, contacted) {
  return updateViewPanel(thread, state, 'reminders', rows, contacted);
}

async function updateGoneQuietPanel(thread, state, rows, contacted) {
  return updateViewPanel(thread, state, 'gq', rows, contacted);
}

// Recompute the tracked rows from live guild state. Returns
// { guild, members, rows }, or null when the guild or its member
// list is unavailable this pass (getMembers' caller-skip contract:
// a failed fetch with no fresh cache means skip, the next sweep
// retries). Shared by the sweep and the Mark contacted handler, so
// both read a person's current stage the same way.
async function loadRows(client) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) return null;
  const { getMembers } = require('../guild-cache');
  const members = await getMembers(guild);
  if (!members) return null;
  const membership = store.getMembership(guild.id);
  const links = loadLinks();
  const rows = computeRows({
    members: [...members.values()].map((m) => ({
      id: m.id,
      bot: !!m.user?.bot,
      roleIds: new Set(m.roles.cache.keys()),
      joinedAtMs: m.joinedAt ? m.joinedAt.getTime() : null,
      displayName: displayNameOf(m),
    })),
    membership,
    joinDateFor: (id) => {
      const d = getOriginalJoinDate(id);
      return d ? d.getTime() : null;
    },
    rsnFor: (id) => activeRsnOf(id, links),
    rsnsFor: (id) => rsnListTextOf(id, links),
    now: Date.now(),
  });
  // Gone quiet: the quiet roster's own fold (activity.rosterStats +
  // buildRoster's CC fold and standing resolution), reused as-is —
  // no second counter lives here. Lazily required like guild-cache
  // above: the roster modules sit across the tree from this panel.
  const { buildRoster, ccByUserFromStats } = require('../staff/quiet-roster');
  const activity = require('../cards/activity');
  const { loadLinks: loadMembershipLinks } = require('../membership');
  const stats = activity.rosterStats();
  const roster = buildRoster({
    people: [...members.values()].map((m) => ({
      id: m.id,
      name: displayNameOf(m),
      bot: !!m.user?.bot,
      roles: [...m.roles.cache.keys()],
    })),
    membership,
    friendRoleId: config.roles.friend,
    stats,
    ccByUser: ccByUserFromStats(stats, loadMembershipLinks()),
  });
  const goneQuiet = computeGoneQuiet({
    sections: roster,
    membership,
    joinMsFor: (id) => {
      const d = getOriginalJoinDate(id);
      if (d) return d.getTime();
      const m = members.get(id);
      return m && m.joinedAt ? m.joinedAt.getTime() : null;
    },
    rsnFor: (id) => activeRsnOf(id, links),
    rsnsFor: (id) => rsnListTextOf(id, links),
    now: Date.now(),
  });
  // Member reach-out (Dec 30, 2026, the new clan rules): the same
  // roster fold, plus the two tests the quiet list does not run.
  // Gains: the WOM gains cache's trailing month window (the daily
  // sync keeps it warm for group members), read through the wom
  // card module's totals door, summed across every RSN the person
  // has linked - an alt's gains are the person's gains. Breaks:
  // the staff notes store, read through the notes module's own
  // doors; a note whose text records a break excludes the person.
  // Both lazily required, like the roster modules above.
  const { getGainsTotals } = require('../cards/wom');
  const gainsFor = (userId) => {
    const entry = links && typeof links === 'object' ? links[userId] : null;
    let total = null;
    for (const rsn of rsnLinks.entryRsns(entry)) {
      const t = getGainsTotals(rsn, 'month');
      if (t) total = (total || 0) + (t.xp || 0) + (t.kc || 0);
    }
    return total;
  };
  const notes = require('../staff/notes');
  const notesData = notes.loadNotes();
  const breakFor = (userId) => notes.getNotes(notesData, userId)
    .some((n) => n && typeof n.text === 'string' && /\bbreak\b/i.test(n.text));
  const memberReach = computeMemberReachOut({
    sections: roster,
    membership,
    joinMsFor: (id) => {
      const d = getOriginalJoinDate(id);
      if (d) return d.getTime();
      const m = members.get(id);
      return m && m.joinedAt ? m.joinedAt.getTime() : null;
    },
    rsnFor: (id) => activeRsnOf(id, links),
    rsnsFor: (id) => rsnListTextOf(id, links),
    gainsFor,
    breakFor,
    now: Date.now(),
  });
  return { guild, members, rows: { ...rows, goneQuiet, memberReach } };
}

// The thread move's take-down (Dec 24, 2026): a Gone Quiet card
// message recorded before the move still sits in the Reminders
// thread. Delete that copy and clear its recorded id, so the
// update in the card's own thread posts it fresh there. Only a
// copy actually found in the Reminders thread clears the id: a
// live card in its own thread reads as gone (10008) from the
// Reminders thread, and clearing on that reading wiped the live
// card's id on every sweep and reposted the card each time (the
// duplicates the Surface 4 live check found in the Gone Quiet
// thread). A proven-gone or transient fetch keeps the id; the
// update in the card's own thread reads the same id there and
// posts fresh only when the card is truly gone from its own home.
async function takeDownMovedGoneQuietCard(remindersThread, state) {
  if (!state.messageIdGq) return;
  const res = await safeFetchResult(remindersThread.messages.fetch(state.messageIdGq), 'gone quiet card (thread move)');
  if (!res.value) return;
  try {
    await res.value.delete();
    state.messageIdGq = null;
    state.sigGq = null;
  } catch (err) {
    console.warn(`${TAG} old gone quiet card delete failed:`, err.message);
  }
}

// One sweep: recompute the rows, post any stage pings owed (owner
// only), refresh the panel, and persist the ping memory. Safe to run
// on a timer and at boot.
async function sweepReminders(client) {
  const state = loadState();
  const thread = await findPanelThread(client, state);
  if (!thread) { saveState(state); return false; }
  // The Gone Quiet card's own thread (Dec 24, 2026, the thread
  // move). A pass that cannot reach it still refreshes the
  // Reminders card and the stage pings; the quiet card, its
  // pings and the move's take-down wait for a later pass.
  const gqThread = await findGoneQuietThread(client, state);

  const loaded = await loadRows(client);
  if (!loaded) { saveState(state); return false; }
  const { members, rows } = loaded;
  // The render view: people handled at the stage or mark they are
  // sitting on are off the cards (visibleRows). Pings, ping memory
  // and pruning below keep the unfiltered rows; only the two
  // cards' renders read the view, split per card below.
  const view = visibleRows(rows, state.contacted);

  const target = pingTarget(members);
  const pings = target ? newStagePings(rows, state.pinged, state.contacted) : [];
  if (pings.length) {
    // One grouped message per sweep, owner mentioned once. Stages
    // are only marked sent when the message actually lands, so a
    // failed send retries on the next sweep. The post is BARE -
    // the ping and the names, no buttons and no restated list -
    // because the card above it carries the buttons (Dec 26, 2026,
    // the dedup). Names come from the same row snapshot the panel
    // renders, so a ping and the panel can never disagree about
    // who a row is; the live member is only the fallback for a row
    // without one.
    const rowById = new Map();
    for (const r of [...rows.notApplied, ...rows.guests, ...(rows.guestExt || []), ...(rows.memberReach || [])]) rowById.set(r.userId, r);
    const pingNameFor = (id) => {
      const row = rowById.get(id);
      if (row && row.name) return row.name;
      if (row && row.rsn) return row.rsn;
      const member = members.get(id);
      return member ? (member.displayName || member.user.username) : id;
    };
    const content = buildPingMessage(pings, target.lead, pingNameFor, (p) => (rowById.get(p.userId) || {}).extendedUntil);
    try {
      const sent = await thread.send({ content, allowedMentions: target.allowedMentions });
      // Record the post so the reconcile can clear each person
      // from it as they are handled (Dec 25, 2026): the exact line
      // the post prints for each person, rebuilt from the same
      // name source the post itself was built with.
      trackPingPost(state, {
        id: sent.id,
        thread: 'reminders',
        people: pings.map((ping) => {
          const row = rowById.get(ping.userId) || {};
          return {
            kind: ping.kind,
            userId: ping.userId,
            stage: ping.stage,
            // The spell-scoped kinds carry their row's spell (the
            // extension deadline, the inactivity spell) so the
            // reconcile can tell this announcement's spell from a
            // later one; stage kinds carry none.
            spell: (ping.kind === 'ext' || ping.kind === 'm90') ? (row.spell || null) : null,
            text: TEXT.pingItem(pingNameFor(ping.userId), ping.kind, ping.stage, row.extendedUntil),
          };
        }),
      });
      for (const ping of pings) {
        const done = new Set(Array.isArray(state.pinged[ping.key]) ? state.pinged[ping.key] : []);
        // The ping names only the highest stage crossed, but it
        // covers every stage up to it: mark them all sent, or the
        // lower stages would each ping on a later sweep.
        const stages = STAGES_BY_KIND[ping.kind] || [];
        for (const s of stages) if (s <= ping.stage) done.add(s);
        state.pinged[ping.key] = [...done].sort((a, b) => a - b);
      }
    } catch (err) {
      console.error(`${TAG} grouped stage ping failed:`, err.message);
    }
  }
  // Gone quiet crossings: one grouped message per sweep, owner
  // mentioned once, same habit as the stage pings. The ping memory
  // is rebuilt from the current rows only when the message lands
  // (or none was owed), so a failed send retries next sweep and a
  // landed one never repeats for the same spell.
  const gqPings = target ? newGoneQuietPings(rows.goneQuiet, state.goneQuiet, state.contacted) : [];
  let gqSettled = !gqPings.length;
  if (gqPings.length && gqThread) {
    const gqRowById = new Map(rows.goneQuiet.map((r) => [r.userId, r]));
    const gqNameFor = (id) => {
      const row = gqRowById.get(id);
      if (row && row.name) return row.name;
      if (row && row.rsn) return row.rsn;
      const member = members.get(id);
      return member ? (member.displayName || member.user.username) : id;
    };
    const content = buildGoneQuietPingMessage(gqPings, target.lead, gqNameFor);
    try {
      // The gone-quiet ping posts in the Gone Quiet thread, with
      // the card it belongs to (Dec 24, 2026, the thread move).
      // Bare like the stage ping: the ping and the names only, the
      // Gone Quiet card carries the buttons (Dec 26, 2026).
      const sent = await gqThread.send({ content, allowedMentions: target.allowedMentions });
      // Record the post for the reconcile, same as the stage ping:
      // the mark and spell it announced per person, and the exact
      // line it prints for them.
      trackPingPost(state, {
        id: sent.id,
        thread: 'gq',
        people: gqPings.map((p) => ({
          kind: 'gq',
          userId: p.userId,
          stage: p.mark,
          spell: (gqRowById.get(p.userId) || {}).spell || null,
          text: TEXT.goneQuietPingItem(gqNameFor(p.userId), p.standing, p.mark),
        })),
      });
      gqSettled = true;
    } catch (err) {
      console.error(`${TAG} gone-quiet ping failed:`, err.message);
    }
  }
  if (gqSettled) state.goneQuiet = goneQuietSentFromRows(rows.goneQuiet);

  state.pinged = prunePinged(rows, state.pinged);
  state.contacted = pruneContacted(rows, state.contacted);

  // Ping post clearing (Dec 25, 2026): bring the recorded grouped
  // ping posts up to date with the rows and contacted records just
  // settled - a person handled at the level a post announced comes
  // off it, and a post left naming nobody is deleted. A reconcile
  // failure never breaks the sweep; the next sweep retries.
  try {
    await reconcilePingPosts({ state, rows, thread, gqThread });
  } catch (err) {
    console.error(`${TAG} ping post reconcile failed:`, err.message);
  }

  // The split (Dec 24, 2026): each card refreshes from its own
  // view, under its own message id, signature and page.
  const stageView = remindersViewOf(view);
  const usedSig = await updatePanel(thread, state, stageView, state.contacted);
  state.sig = usedSig || JSON.stringify({ v: STYLE_VERSION, view: 'reminders', page: panelPage(stageView, state.page || 0).page, rows: stageView, contacted: state.contacted });
  const gqView = goneQuietViewOf(view);
  if (gqThread) {
    if (gqThread.id !== thread.id) await takeDownMovedGoneQuietCard(thread, state);
    const usedSigGq = await updateGoneQuietPanel(gqThread, state, gqView, state.contacted);
    state.sigGq = usedSigGq || JSON.stringify({ v: STYLE_VERSION, view: 'gq', page: panelPage(gqView, state.pageGq || 0).page, rows: gqView, contacted: state.contacted });
  }
  saveState(state);
  return true;
}

// Panel page turn (customId remind:page:<view>:prev /
// remind:page:<view>:next; the pre-split remind:page:prev / next
// ids read as the Reminders card), the checklist's Prev / Next.
// Owner only, like every button on these cards. The card's own
// stored page moves one step from its clamped current value,
// then a normal sweep re-renders both cards (the other card's
// signature is unchanged, so it does not re-render). Nothing is
// sent to anyone.
async function handlePageButton(interaction, view, dir) {
  if (!canMarkContact(interaction.user.id)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true }).catch(() => {});
    return;
  }
  await interaction.deferUpdate().catch(() => {});
  const loaded = await loadRows(interaction.client);
  if (loaded) {
    const state = loadState();
    const keys = VIEW_STATE[view] || VIEW_STATE.reminders;
    const visible = visibleRows(loaded.rows, state.contacted);
    const viewRows = view === 'gq' ? goneQuietViewOf(visible) : remindersViewOf(visible);
    const pg = panelPage(viewRows, state[keys.page] || 0);
    state[keys.page] = dir === 'prev'
      ? Math.max(0, pg.page - 1)
      : Math.min(pg.totalPages - 1, pg.page + 1);
    saveState(state);
  }
  try {
    await sweepReminders(interaction.client);
  } catch (err) {
    console.error(`${TAG} page-turn sweep failed:`, err.message);
  }
}

// The row list a kind reads from, the one lookup the button
// handlers share (the spell-scoped kinds added Dec 30, 2026 -
// the extension check-in and the member reach-out - read their
// own lists the same way).
function rowListFor(rows, kind) {
  if (kind === 'na') return rows.notApplied || [];
  if (kind === 'guest') return rows.guests || [];
  if (kind === 'ext') return rows.guestExt || [];
  if (kind === 'm90') return rows.memberReach || [];
  return rows.goneQuiet || [];
}

// The contacted record for a row, kind by kind: a stage kind
// records the stage; the spell-scoped kinds (Gone quiet, the
// extension check-in, the member reach-out) record the level
// AND the row's spell, so the record handles this spell only.
function contactForRow(contacted, kind, userId, row, at) {
  if (kind === 'gq') return recordContact(contacted, kind, userId, row.mark, at, row.spell);
  if (kind === 'ext' || kind === 'm90') return recordContact(contacted, kind, userId, row.stage, at, row.spell);
  return recordContact(contacted, kind, userId, row.stage, at);
}

// The contacted write a landed Start Modmail open performs
// (Dec 27, 2026): the same record a Mark contacted tap writes,
// taken from the rows as they stand when the open lands - the
// person's current stage, or for a Gone quiet row the current
// mark and the row's spell - then a normal sweep so the handled
// row comes off its card. A person no longer on the list when
// the open lands records nothing: there is no row to clear, and
// the conversation stands either way.
async function recordModmailContact(client, kind, userId) {
  const loaded = await loadRows(client);
  if (!loaded) return;
  const row = rowListFor(loaded.rows, kind).find((r) => r.userId === userId);
  if (!row) return;
  const state = loadState();
  state.contacted = contactForRow(state.contacted, kind, userId, row, Date.now());
  saveState(state);
  try {
    await sweepReminders(client);
  } catch (err) {
    console.error(`${TAG} post-modmail sweep failed:`, err.message);
  }
}

// "Start modmail" tap (customId remind:modmail:<kind>:<userId>),
// from either card. The conversations engine's staff-start door
// does the whole open from here: its own staff gate answers
// (handleStartForUser's canUse - any staff holder, the test the
// Modmail panel's Start door uses; this panel's owner-only Mark
// contacted gate does NOT apply to this button), its confirm
// card names the person, and its confirm opens or joins the
// member's one conversation under Modmail with nothing sent
// until staff write. The only part this module adds is the
// post-open hook: the contacted write above, registered with
// the door for exactly this person. The write rides the OPENED
// outcome only (Dec 27, 2026, the owner's ruling on Grub's
// tap): a confirm that lands on a conversation already standing
// open writes no contacted record and the row stands - the
// confirm's already-open answer, naming the open conversation
// and linking its thread, is the whole result of that tap.
async function handleModmailButton(interaction, kind, userId) {
  const { handleStartForUser } = require('../conversations/conversations');
  await handleStartForUser(interaction, userId, {
    onOpen: (outcome) => (outcome === 'opened'
      ? recordModmailContact(interaction.client, kind, userId)
      : undefined),
  });
}

// The Extend Guest write itself (Dec 30, 2026): find the person's
// guest row in the live rows, take the deadline one tap sets
// (extendedDeadlineFor: the standing deadline + 30 days, or the
// day 30 date + 30 days), and write it onto the membership
// record through the store's door. Nothing else on the record
// moves: the standing, the approval timestamp and the contacted
// state all stand as they stood. Returns { name, until } for the
// answer line, or null when the person is not a standing guest
// (no row, or no record to write). The loadRows seam exists for
// the tests, the same bargain the hub's refresh doors strike.
async function extendGuest(client, userId, { loadRowsFn = null } = {}) {
  const loaded = loadRowsFn ? await loadRowsFn(client) : await loadRows(client);
  if (!loaded) return null;
  const row = (loaded.rows.guests || []).find((r) => r.userId === userId);
  if (!row) return null;
  const until = extendedDeadlineFor(row);
  if (!Number.isFinite(until)) return null;
  const guildId = (loaded.guild && loaded.guild.id) || config.guildId;
  if (!store.setMembershipGuestExtension(guildId, userId, until)) return null;
  const member = loaded.members && typeof loaded.members.get === 'function' ? loaded.members.get(userId) : null;
  const name = row.name || row.rsn || (member ? (member.displayName || member.user.username) : userId);
  return { name, until };
}

// "Extend Guest" tap (customId remind:extend:guest:<userId>),
// from the Reminders card. Owner only, like this panel's own
// Mark contacted button (the Start Modmail button's wider staff
// gate belongs to the conversations door it delegates to; this
// write is the panel's own). One tap, no form: the write lands,
// the answer names the new deadline, and a normal sweep
// re-renders the card (the membership write also pokes the
// armed refresh on its own). Nothing is sent to the guest.
async function handleExtendButton(interaction, userId) {
  if (!canMarkContact(interaction.user.id)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true }).catch(() => {});
    return;
  }
  const res = await extendGuest(interaction.client, userId);
  if (!res) {
    await interaction.reply({ content: TEXT.gone, ephemeral: true }).catch(() => {});
    return;
  }
  const untilText = fmtDayLong(new Date(res.until).toISOString().slice(0, 10));
  await interaction.reply({ content: TEXT.extended(res.name, untilText), ephemeral: true }).catch(() => {});
  try {
    await sweepReminders(interaction.client);
  } catch (err) {
    console.error(`${TAG} post-extend sweep failed:`, err.message);
  }
}

// "Mark contacted" tap (customId remind:contact:<kind>:<userId>),
// from a grouped ping or the standing panel. Owner only. Records
// the person's current stage as handled - for a Gone quiet row
// (kind 'gq'), the current mark and the row's spell - answers
// ephemerally, then refreshes the panel through a normal sweep so
// the handled row comes off the panel (visibleRows). Nothing is
// ever sent to the tracked person.
async function handleReminderButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  if (parts[1] === 'page') {
    // remind:page:<view>:<dir> since the split; the pre-split
    // remind:page:<dir> shape reads as the Reminders card.
    if (parts[2] === 'prev' || parts[2] === 'next') await handlePageButton(interaction, 'reminders', parts[2]);
    else if ((parts[2] === 'reminders' || parts[2] === 'gq') && (parts[3] === 'prev' || parts[3] === 'next')) {
      await handlePageButton(interaction, parts[2], parts[3]);
    }
    return;
  }
  if (parts[1] === 'modmail') {
    const kind = parts[2];
    const userId = parts[3];
    if (!STAGE_KINDS.includes(kind) || !/^\d+$/.test(userId || '')) return;
    await handleModmailButton(interaction, kind, userId);
    return;
  }
  if (parts[1] === 'extend') {
    // remind:extend:guest:<userId> - guests only; the kind slot
    // is validated, never trusted.
    const kind = parts[2];
    const userId = parts[3];
    if (kind !== 'guest' || !/^\d+$/.test(userId || '')) return;
    await handleExtendButton(interaction, userId);
    return;
  }
  if (parts[1] !== 'contact') return;
  const kind = parts[2];
  const userId = parts[3];
  if (!STAGE_KINDS.includes(kind) || !/^\d+$/.test(userId || '')) return;
  if (!canMarkContact(interaction.user.id)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true }).catch(() => {});
    return;
  }
  const loaded = await loadRows(interaction.client);
  const list = loaded ? rowListFor(loaded.rows, kind) : [];
  const row = list.find((r) => r.userId === userId);
  if (!row) {
    await interaction.reply({ content: TEXT.gone, ephemeral: true }).catch(() => {});
    return;
  }
  const state = loadState();
  state.contacted = contactForRow(state.contacted, kind, userId, row, Date.now());
  saveState(state);
  const member = loaded.members.get(userId);
  const name = row.name || row.rsn || (member ? (member.displayName || member.user.username) : userId);
  await interaction.reply({ content: TEXT.marked(name), ephemeral: true }).catch(() => {});
  try {
    await sweepReminders(interaction.client);
  } catch (err) {
    console.error(`${TAG} post-mark sweep failed:`, err.message);
  }
}

// Boot entry: post/refresh the panel once. The hourly timer in
// index.js keeps it and the stage pings moving from there.
async function ensureReminderPanel(client) {
  return sweepReminders(client);
}

// Change-driven refresh (Dec 23, 2026 fix): the panel renders
// from the live record on every sweep, but nothing told it to
// re-render when a removal landed - a standing change or a
// departure only reached the panel at the next hourly sweep, so
// a person staff had already removed sat on the panel for up to
// an hour. Now every membership write pokes this module through
// the store's change listener (armed once at startup), and the
// GuildMemberRemove handler pokes it directly for the departure
// that writes no record (a not-applied holder of the marker role
// has no record to mark 'left'). Pokes coalesce: a burst of
// writes (a reconcile, a backfill) lands as one sweep a moment
// after the last write, and the sweep's own signature check
// keeps an unchanged panel from re-posting.
let armedClient = null;
let refreshTimer = null;
const REFRESH_DEBOUNCE_MS = 1500;

function pokePanelRefresh() {
  if (!armedClient) return;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    sweepReminders(armedClient).catch((err) => console.error(`${TAG} change refresh failed:`, err.message));
  }, REFRESH_DEBOUNCE_MS);
  if (refreshTimer.unref) refreshTimer.unref();
}

function armPanelRefresh(client) {
  if (!client || armedClient) return;
  armedClient = client;
  store.setMembershipChangeListener(() => pokePanelRefresh());
}

module.exports = {
  TEXT,
  PANEL_THREAD_NAME,
  GONE_QUIET_THREAD_NAME,
  PANEL_COLOR,
  NOT_APPLIED_STAGES,
  GUEST_STAGES,
  GONE_QUIET_MARKS,
  JOINER_REACH_OUT_STAGE,
  GUEST_REACH_OUT_STAGE,
  MEMBER_REACH_STAGES,
  MEMBER_REACH_DAYS,
  EXT_CHECKIN_LEAD_DAYS,
  EXTENSION_DAYS,
  STAGES_BY_KIND,
  stageIsCurrent,
  computeMemberReachOut,
  stageFor,
  fmtDayLong,
  goneQuietMark,
  computeGoneQuiet,
  newGoneQuietPings,
  goneQuietSentFromRows,
  buildGoneQuietPingMessage,
  displayNameOf,
  activeRsnOf,
  rsnListTextOf,
  whoOf,
  computeRows,
  newStagePings,
  prunePinged,
  contactKey,
  recordContact,
  contactedStage,
  pruneContacted,
  visibleRows,
  remindersViewOf,
  goneQuietViewOf,
  buttonNameOf,
  GONE_QUIET_TITLE,
  HEADER_ART,
  buildGoneQuietEmbed,
  buildPayload,
  takeDownMovedGoneQuietCard,
  updateGoneQuietPanel,
  canMarkContact,
  pingTarget,
  contactButtonId,
  modmailButtonId,
  modmailButtonLabel,
  buildContactRows,
  buildModmailRows,
  extendButtonId,
  extendButtonLabel,
  buildExtendRows,
  guestDeadlineFor,
  extendedDeadlineFor,
  extendGuest,
  handleExtendButton,
  recordModmailContact,
  handleModmailButton,
  pingPersonResolved,
  remainingPingPeople,
  mergePingPeople,
  buildPingPostContent,
  parsePingPost,
  parseBarePingPost,
  reconcilePingPosts,
  trackedPeople,
  PER_PAGE,
  panelPage,
  buildPanelRows,
  buildEmbed,
  buildPingMessage,
  sweepReminders,
  ensureReminderPanel,
  armPanelRefresh,
  pokePanelRefresh,
  handleReminderButton,
  findPanelThread,
  findGoneQuietThread,
  updatePanel,
  loadRows,
};
