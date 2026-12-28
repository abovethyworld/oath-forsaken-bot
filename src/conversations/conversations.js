// One conversation engine, two doors (merge session 2, Dec 20, 2026;
// the owner's go-ahead: "Fix it."). Replaces the separate Contact Staff
// ticket engine (src/conversations/tickets.js, retired code in
// src/tickets-archive.js) and the modmail open path (src/conversations/modmail.js)
// for every NEW conversation. Conversations already open at the
// switch finish on the system that opened them (ruling, Dec 19,
// 2026): src/conversations/modmail.js keeps relaying and closing the records in
// data/modmail.json, src/conversations/tickets.js keeps closing the records in
// data/tickets.json, and nothing here moves or rewrites them.
//
// The owner's rulings this engine is built on (Dec 19, 2026):
// - "One open conversation per person across both doors. A second
//   open attempt points the member at the conversation they already
//   have."
// - "threads live under the Contact Staff channel"
// - Dec 26, 2026: "It should all be put in mod mail at this point
//   and delete all the old threads in contact staff." Supersedes
//   the line above: conversation threads open under the Modmail
//   channel (config.modmail.parentChannelId). The router below
//   tells this engine's threads from the legacy lane's by their
//   records, not by the parent channel, and a thread opened
//   before the move under Contact Staff finishes on this engine.
// - "On open, the thread pings the member and the staff roles.
//   Doorman is NOT pinged on conversations: Doorman is for joining
//   applications only." The member half of that ping is superseded
//   by the Dec 20, 2026 ruling below.
// - Dec 26, 2026: "stop pinging staff if you don't need to" first
//   narrowed the opening ping to the owner alone; corrected the
//   same day: "I need staff pinged for legit mod mails." The
//   settled shape: a real member's open pings the staff roles, as
//   it always did. An open whose member is the test account (the
//   permission-audit canary) pings nobody: staff holders are
//   still added to its threads and see the conversation there,
//   it just makes no noise.
// - Dec 26, 2026: "Lets take ritualist off all pings but the
//   event stuff." Ritualist sits on config.roles.staffNoPing:
//   no ping names it, the event and competition announcement
//   paths keep their own pings as they are, and the role stays
//   on the staff list, so the staff check and the rank hold
//   still count it. The same day the Chaos Machinist role was
//   deleted in Discord and its ID came off the staff list.
// - Dec 20, 2026 (on session 2's Finding 1): "That's not a mod
//   mail then that's a ticket." The thread is staff only on every
//   door: the member is never added to it and never pinged in it.
//   The member's side of every conversation is their DMs with the
//   bot. Staff names and "//" lines stay thread-side only.
// - "No ping on member replies. Opening ping only."
// - Dec 26, 2026: "When we close a mod mail it doesn't tell the
//   member" and "If they reply it should open the same one." A
//   staff close now sends the member a closing notice (the words
//   approved the same night, held in SIGNED.closedDm below), and
//   the close is soft: the record stays, marked closed, and the
//   member's next message revives the same thread instead of
//   opening a new one. A closed record never counts as waiting.
// - "threads open at the switch finish on the system that opened
//   them"
// - "absorbs the Close timing fix and notes-in-the-thread into the
//   new engine"
//
// Door 1 is the Contact Staff panel (Report, Inquiry, Claim Reward:
// the kind is the starting label and opening card, nothing more).
// Door 2 is a DM to the bot (no kind; a DM starting with "!" is a
// card command, never a conversation). Staff can also start one
// (the Modmail panel's Start button and Member 360's door). Every
// door opens the same thing: one private thread under the Modmail
// channel (config.modmail.parentChannelId) with the staff added
// and the member NOT added (they talk to staff through their DMs with
// the bot, on every door), one record in data/conversations.json keyed by
// the THREAD id, one close path.
//
// A third caller rides the same machinery (Dec 26, 2026, the
// owner's "Figure it out" on the bounty-as-modmail design): the
// bounty board's Claim button opens a conversation of kind
// 'bounty' (door 'bounty') through openConversation, passing its
// own opening ping (the claim ping: the owner and the Inquisitor
// role, nobody else) as the openingPing override. The claim state
// itself stays in the bounty store; the engine only carries the
// conversation. 'bounty' is not a panel kind and has no signed
// kind card: the bounty module posts its claim card under the
// header and sends the member its own opening DM, so door
// 'bounty' sends no generic opening DM either.
//
// Relay behaviour is modmail's, unchanged: staff lines in the thread
// are deleted and re-posted as the staff embed (real name and
// avatar) and DMed to the member as "Oath Forsaken Staff"; "//"
// lines never relay; member DMs post into the thread as the gold
// member embed. The embed builders live in src/conversations/modmail.js (one copy,
// shared with the cutover path) and are read lazily here so the two
// modules never require each other at load time.
'use strict';

const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  EmbedBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { atomicWrite, loadJsonSafe, loadJsonPlain, storeExists } = require('../store');
const { alertHealth } = require('../bot-health');
const { isStaff, deleteThreadNotification, ZAMORAK_RED } = require('../utils');

const TAG = '[conversations]';
const STORE_FILE = path.join(__dirname, '..', '..', 'data', 'conversations.json');
const LOG_FILE = path.join(__dirname, '..', '..', 'data', 'conversations-log.json');
const AUTO_ARCHIVE_MINUTES = 10080; // 7 days
const UNKNOWN_CHANNEL = 10003; // the one fetch error that proves a thread is gone

// Lazy: src/conversations/modmail.js requires this module at load time (for the
// one thread-add copy and the signed texts), so this side reads it
// only at call time.
const mm = () => require('./modmail');
const layouts = require('../layouts');

// =====================================================================
// SIGNED MEMBER-FACING WORDING (Dec 19, 2026). Ships byte for
// byte from ~/work/conversations-signed-wording.md. No other
// member-facing text is added by this engine; every other line a
// member can see is an existing string reused as it stood. One
// later addition, approved on its own night: closedDm (Dec 26,
// 2026), commented where it stands.
// =====================================================================
const SIGNED = {
  openedDm: 'You are now talking to Oath Forsaken staff. Send your messages here. Staff will see them and reply here.',
  // The closing notice (owner ruling, Dec 26, 2026): the words
  // were proposed in the main chat, approved there ("Add the
  // closing notice with those words"), and the last line was then
  // set by his follow-up ruling the same night ("Use the reopen
  // line"), because a reply now reopens the same conversation.
  // The text lives in this one entry and nowhere else.
  closedDm: 'Your conversation with Oath Forsaken Staff has been closed. If you need anything else, just reply here and your conversation will reopen.',
  failureNotice: 'Your message didn\'t reach staff. Try again in a few minutes, or use the Contact Staff panel in the server.',
  panelTitle: '⛧ Contact Staff ⛧',
  buttons: { report: 'Report', inquiry: 'Inquiry', claim: 'Claim Reward', member: 'Become a Member' },
  panelBody:
    '**⚠️ Report**\n'
    + '⛧ Someone breaking the rules, or something wrong in the server? Tell staff what happened.\n\n'
    + '**💬 Inquiry**\n'
    + '⛧ Ask staff anything about the clan or the server.\n\n'
    + '**🏆 Claim Reward**\n'
    + '⛧ Won an event? Claim your prize from staff.\n\n'
    + '**⬆️ Become a Member**\n'
    + '⛧ Currently a guest? Pick your account type to become a member.\n\n'
    + 'Tap a button, then check your DMs. Staff will reply to you there.',
  cards: {
    report: {
      title: '⚠️ Report',
      description: 'Tell staff what happened. Say who was involved and when it happened. Add any proof you have.\n\nReplies you send here go to the member\'s DMs.',
    },
    inquiry: {
      title: '💬 Inquiry',
      description: 'Ask your question below.\n\nReplies you send here go to the member\'s DMs.',
    },
    claim: {
      title: '🏆 Claim Reward',
      description: 'Tell staff what you won and which event it was from.\n\nReplies you send here go to the member\'s DMs.',
    },
  },
  staffOpened: 'Staff have opened a conversation with you. Anything you send here goes to them.',
  // Dec 20, 2026 amendment (on the member-out correction: "Fix
  // these."): the member is never in the thread, so the panel replies
  // no longer link it.
  panelCreated: 'Ticket created. Staff will reply in your DMs with the bot.',
  panelAlreadyOpen: 'You already have an open ticket. Staff will reply in your DMs with the bot.',
};

// Existing member-facing strings, reused word for word from the code
// they stood in (src/conversations/tickets.js, src/staff/needs-attention.js). Not new.
// (The two panel replies that linked the thread are signed now: see
// SIGNED.panelCreated and SIGNED.panelAlreadyOpen.)
const REUSED = {
  alreadyOpening: 'Your ticket is already being opened.',
  channelMissing: 'Tickets channel not found. Tell staff.',
  createFailed: 'Could not create the ticket thread. Tell staff.',
  staffOnlyButton: 'That button is for staff only.',
};

// Staff-facing text (staff see these; members never do).
const TEXT = {
  closedNone: (name) => `There is no open conversation with ${name} to close.`,
  closeFailed: 'The thread could not be locked and archived, so the conversation is still open. Try Close again, or archive it by hand.',
  logFailed: 'The transcript could not be posted to Mod-Log.',
  startAlreadyOpen: (name, threadId) => `**${name}** already has an open conversation: <#${threadId}>`,
  notesClosed: 'This conversation is closed. Use /note or Staff Controls to see their notes.',
  closeInFlight: 'This conversation is already being closed.',
  replyAsClosed: 'This conversation is closed, so there is no reply name to switch.',
  replyAsSet: (authorName) => `Your replies in this conversation now land as ${authorName}.`,
  // The one staff-side line a reopen posts in the thread (Dec 26,
  // 2026): plain, in the thread only, no ping.
  reopenedLine: 'The member replied, so this conversation is open again.',
};

const KINDS = ['report', 'inquiry', 'claim', 'bounty'];
const KIND_LABEL = { report: 'Report', inquiry: 'Inquiry', claim: 'Claim Reward', bounty: 'Bounty Claim' };

// ---- Config reads -----------------------------------------------------
function parentChannelId() {
  return (config.modmail && config.modmail.parentChannelId) || null;
}
function logChannelId() {
  return (config.modmail && config.modmail.logChannelId) || null;
}
function staffRoleIds() {
  return (config.roles && Array.isArray(config.roles.staff)) ? config.roles.staff.filter(Boolean).map(String) : [];
}
// The staff roles the opening ping may name: the staff list minus
// config.roles.staffNoPing (owner ruling, Dec 26, 2026: Ritualist
// comes off every ping but the event announcements). The no-ping
// roles stay on the staff list itself, so the staff check, the
// thread adds, and the rank hold still see them; only the ping
// list is filtered.
function openingPingRoleIds() {
  const excluded = new Set(
    (config.roles && Array.isArray(config.roles.staffNoPing)) ? config.roles.staffNoPing.filter(Boolean).map(String) : [],
  );
  return staffRoleIds().filter((r) => !excluded.has(String(r)));
}
function ownerUserId() {
  return (config.modmail && config.modmail.ownerUserId) || null;
}
// The test account: the permission-audit canary. Its user ID lives
// in the AUDIT_CANARY_USER_ID env var, never in the repo (the same
// read src/ranks/seniority.js makes). Unset means no test account
// is configured and every open counts as a real one.
function testAccountId() {
  return process.env.AUDIT_CANARY_USER_ID ? String(process.env.AUDIT_CANARY_USER_ID) : null;
}
function isTestAccount(userId) {
  const t = testAccountId();
  return Boolean(t) && userId != null && String(userId) === t;
}

function canUse(interactionOrMember) {
  try { return isStaff(interactionOrMember); } catch { return false; }
}

// =====================================================================
// THE ONE THREAD-ADD COPY. Every staff-role holder is added to a new
// conversation thread (and to a bounty claim thread, which borrows
// this through tickets.ensureStaffInTicketThread), except the user
// IDs in config.modmail.threadAddExcludedUserIds (owner ruling,
// Dec 11, 2026: "Remove nick from mod mail and tickets"). Before
// this build tickets.js and modmail.js each kept a hand-copied
// version of this function and of the exclusion list; both now call
// this one. Best-effort: a failed add is logged and never breaks the
// open. creatorId (optional) names one person the caller has already
// added itself (a thread creator); the skip holds only when that
// person holds no staff role. A staff holder named there (a staff
// member whose own conversation this is) stays in the set and is
// added like any staff (Dec 27, 2026).
// =====================================================================
const THREAD_ADD_EXCLUDED_USER_IDS = new Set(
  (config.modmail && Array.isArray(config.modmail.threadAddExcludedUserIds))
    ? config.modmail.threadAddExcludedUserIds.map(String)
    : [],
);

async function ensureStaffInThread(guild, thread, creatorId) {
  try {
    if (!guild || !thread || !thread.members
      || typeof thread.members.add !== 'function'
      || typeof thread.members.fetch !== 'function') return;
    const roles = staffRoleIds();
    if (!roles.length) return;
    const holderIds = new Set();
    let cacheComplete = true;
    for (const roleId of roles) {
      const role = guild.roles && guild.roles.cache && typeof guild.roles.cache.get === 'function'
        ? guild.roles.cache.get(roleId)
        : null;
      if (role && role.members && typeof role.members.keys === 'function') {
        for (const id of role.members.keys()) holderIds.add(String(id));
      } else {
        cacheComplete = false;
      }
    }
    if (!cacheComplete) {
      // The shared member cache, never a direct fetch-everyone: the
      // cache's door carries the rate guard Discord puts on fetching
      // every member (Dec 25, 2026).
      const all = await require('../guild-cache').getMembers(guild).catch(() => null);
      if (all && typeof all.forEach === 'function') {
        all.forEach((m, key) => {
          if (m && m.roles && m.roles.cache && typeof m.roles.cache.has === 'function'
            && roles.some((r) => m.roles.cache.has(r))) {
            holderIds.add(String(m.id || key));
          }
        });
      }
    }
    // The caller-named skip holds only for someone with no staff
    // role. A staff holder named as the skip (a staff member whose
    // own conversation this is) is added like any staff, so a
    // self-modmail includes its owner in the thread (Dec 27, 2026,
    // narrowing the Dec 20, 2026 member-never-added ruling: that
    // ruling was written for members generally, and a member with
    // no staff role is never in this set to begin with, so plain
    // members stay out exactly as before).
    if (creatorId && !holderIds.has(String(creatorId))) holderIds.delete(String(creatorId));
    for (const id of THREAD_ADD_EXCLUDED_USER_IDS) holderIds.delete(id);
    if (!holderIds.size) return;
    const fetched = await thread.members.fetch().catch((e) => {
      console.error(`${TAG} staff thread member fetch failed:`, e.message);
      return null;
    });
    if (!fetched || typeof fetched.forEach !== 'function') return;
    const inThread = new Set();
    fetched.forEach((tm, key) => { inThread.add(String((tm && tm.id) || key)); });
    for (const id of holderIds) {
      if (inThread.has(id)) continue;
      await thread.members.add(id).catch((e) => console.error(`${TAG} staff thread add failed for ${id}:`, e.message));
    }
  } catch (err) {
    console.error(`${TAG} staff thread ensure failed:`, err.message);
  }
}

// =====================================================================
// STORE: data/conversations.json = { conversations: { [threadId]:
//   { threadId, userId, door: 'panel'|'dm'|'staff', kind, openedAt,
//     openedBy, staffLinePending, replyAs?, closedAt?, closedBy? } } }
// replyAs is the show-my-name setting (Dec 26, 2026): absent or
// null is the shared staff name; { staffId, name } names that one
// staff member's replies in this conversation only.
// closedAt/closedBy are the soft close (Dec 26, 2026): a staff
// close stamps them and the record STAYS, so the member's next
// message can revive the same conversation. A record carrying
// closedAt is closed for every reader: it never counts as
// waiting, its thread doors answer as closed, and only an open
// (a member message, panel tap, or staff start finding it)
// clears the stamp. There is no expiry: a closed record stands
// until it is revived or its thread is proven gone.
// One record per conversation, keyed by thread. Loaded with the safe
// loader: a corrupt file is quarantined (moved aside, never read as
// empty and overwritten) and Bot Health is told.
// =====================================================================
let lastClient = null;
function noteClient(client) { if (client) lastClient = client; }

function validStore(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && (v.conversations === undefined || (v.conversations && typeof v.conversations === 'object' && !Array.isArray(v.conversations)));
}

function loadStore(client) {
  const existed = fs.existsSync(STORE_FILE);
  const raw = loadJsonSafe(STORE_FILE, () => null, validStore);
  if (raw) return { conversations: raw.conversations || {} };
  if (existed) {
    // loadJsonSafe has just moved the corrupt file aside.
    console.error(`${TAG} conversation store was corrupt and has been quarantined`);
    const c = client || lastClient;
    if (c) {
      alertHealth(c, 'conversations-store-quarantined', 'Conversations: data/conversations.json could not be read and was moved aside (quarantined). Open conversations are not lost: the corrupt copy sits next to it, but the bot no longer sees them until it is restored by hand.').catch(() => {});
    }
  }
  return { conversations: {} };
}

function saveStore(state) {
  fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
  atomicWrite(STORE_FILE, { conversations: state.conversations || {} });
}

// Serialises every store mutation (open, close, flag clears): one
// runs to completion before the next starts.
let storeQueue = Promise.resolve();
function mutate(fn) {
  const run = storeQueue.then(() => fn());
  storeQueue = run.catch(() => {});
  return run;
}

// Per-key serial queue: thread sends for one conversation run one at
// a time, so two quick messages cannot land out of order.
const lanes = new Map();
function serial(key, fn) {
  const prev = lanes.get(key) || Promise.resolve();
  const run = prev.then(() => fn());
  const tail = run.catch(() => {});
  lanes.set(key, tail);
  tail.then(() => { if (lanes.get(key) === tail) lanes.delete(key); });
  return run;
}

function recordForThread(state, threadId) {
  const rec = state.conversations[String(threadId)];
  return rec && typeof rec === 'object' ? rec : null;
}
// The soft-close test (Dec 26, 2026), the one copy every reader
// of the store shares (the panel stats, Needs Attention, the
// transcript finder): a record stamped closedAt is closed.
function isClosedRecord(rec) {
  return !!(rec && Number.isFinite(rec.closedAt));
}
// The record only when the conversation is open: the thread
// doors (relay, notes, reply-as, close) all read through this,
// so a closed conversation answers exactly as a missing one did
// when the close deleted the record.
function openRecordForThread(state, threadId) {
  const rec = recordForThread(state, threadId);
  return rec && !isClosedRecord(rec) ? rec : null;
}
function recordForUser(state, userId) {
  for (const rec of Object.values(state.conversations || {})) {
    if (rec && rec.userId === String(userId)) return rec;
  }
  return null;
}

// =====================================================================
// TRANSCRIPT LOG: data/conversations-log.json = { [userId]: [ { at,
// from, text, threadId } ] }, the modmail log's shape plus the
// thread id. SERIALIZATION: logLine is load -> push -> write with no
// await anywhere between, which is what keeps it safe in Node's one
// thread. Never add an await inside it; route through mutate()
// instead if it ever has to go async.
// =====================================================================
const LOG_QUARANTINED_KEY = '_quarantinedAt';

function loadLog() {
  // Stage 5: existence goes through the store, so in sqlite mode a
  // log that lives only in the database still counts as existing.
  const existed = storeExists(LOG_FILE);
  const raw = loadJsonSafe(LOG_FILE, () => null, (v) => v && typeof v === 'object' && !Array.isArray(v));
  if (raw) return raw;
  if (existed) {
    // loadJsonSafe has just moved the corrupt file aside. The marker is
    // written straight away (fix pass, Dec 20, 2026), so a reader that
    // got here first still leaves the log reading as unavailable, never
    // as an empty "no history" (session 3's latent false "None").
    const marked = { [LOG_QUARANTINED_KEY]: Date.now() };
    try { atomicWrite(LOG_FILE, marked); } catch (err) { console.error(`${TAG} quarantine marker write failed:`, err.message); }
    return marked;
  }
  return {};
}

function logAvailable() {
  // Stage 5: existence and the read go through the store, so they
  // follow STORE_BACKEND like the log itself.
  if (!storeExists(LOG_FILE)) return true;
  const raw = loadJsonPlain(LOG_FILE, () => null);
  if (!(raw && typeof raw === 'object' && !Array.isArray(raw))) return false;
  return !raw[LOG_QUARANTINED_KEY];
}

function logLine(userId, threadId, from, text) {
  try {
    const log = loadLog();
    const key = String(userId);
    if (!Array.isArray(log[key])) log[key] = [];
    log[key].push({ at: Date.now(), from, text: String(text || ''), threadId: threadId ? String(threadId) : null });
    atomicWrite(LOG_FILE, log);
    return true;
  } catch (err) {
    console.error(`${TAG} transcript write failed:`, err.message);
    return false;
  }
}

// Past conversations for one member across BOTH logs: the modmail
// log (conversations closed before the switch, and old ones closing
// on the old path) plus this engine's log. Throws when either log
// is unavailable, so a reader shows "unavailable", never a false
// "None".
function historyFor(userId) {
  const m = mm();
  if (!logAvailable()) {
    // A corrupt engine log is quarantined here too (moved aside, the
    // marker left in its place), then the reader is told it is
    // unavailable: Member 360 shows "Unavailable", never a count.
    loadLog();
    throw new Error('conversation log unavailable');
  }
  if (!m.logAvailable()) throw new Error('conversation log unavailable');
  const a = m.modmailHistoryFor(userId);
  const b = m.modmailHistory(loadLog(), String(userId));
  const times = [a.lastClosedAt, b.lastClosedAt].filter((t) => Number.isFinite(t));
  return { count: (a.count || 0) + (b.count || 0), lastClosedAt: times.length ? Math.max(...times) : null };
}

// =====================================================================
// CUTOVER: what the member already has open on the OLD systems.
// Read only - no old record is ever rewritten or removed here.
// =====================================================================
function oldModmailRecord(userId) {
  try {
    const rec = mm().openRecordFor(userId);
    return rec && rec.threadId ? rec : null;
  } catch {
    return null;
  }
}

// An old ticket counts as open on the old system's own rule, read by
// src/conversations/tickets.js (the old store's one reader; lazy for the same
// load-order reason as modmail).
async function oldTicketThreadId(guild, userId) {
  try { return await require('./tickets').openOldTicketThreadId(guild, userId); } catch { return null; }
}

// =====================================================================
// BUILDERS (pure: tests drive these)
// =====================================================================
function threadNameFor(username, userId, kind) {
  const label = KIND_LABEL[kind] || 'Modmail';
  const safe = String(username || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || 'user';
  return `${label} - ${safe}-${String(userId || '').slice(-4)}`.slice(0, 100);
}

// The panel in the new card style (Surface 12, Dec 25, 2026): the
// signed title as the heading, the signed body as text, a divider,
// then the four buttons inside the house-red frame, on the same
// ids, labels, styles, and emoji as the classic panel. The signed
// words above stay the single source.
const HOUSE_RED = 0xA31621;

function panelPayload() {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${SIGNED.panelTitle}`));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(SIGNED.panelBody));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:create:report').setLabel(SIGNED.buttons.report).setStyle(ButtonStyle.Danger).setEmoji('⚠️'),
    new ButtonBuilder().setCustomId('ticket:create:inquiry').setLabel(SIGNED.buttons.inquiry).setStyle(ButtonStyle.Danger).setEmoji('💬'),
    new ButtonBuilder().setCustomId('ticket:create:claim').setLabel(SIGNED.buttons.claim).setStyle(ButtonStyle.Danger).setEmoji('🏆'),
    new ButtonBuilder().setCustomId('ticket:create:member').setLabel(SIGNED.buttons.member).setStyle(ButtonStyle.Danger).setEmoji('⬆️'),
  ));
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

function buildKindCard(kind) {
  const card = SIGNED.cards[kind];
  if (!card) return null;
  const color = (config.tickets && Number.isFinite(config.tickets.color)) ? config.tickets.color : ZAMORAK_RED;
  return new EmbedBuilder().setTitle(card.title).setDescription(card.description).setColor(color);
}

// The opening post: every staff role the ping may name, and
// nobody else. The member is never pinged (Dec 20, 2026 ruling:
// the thread is staff only), Doorman is never pinged (ruling 3)
// and nothing from the applications flow is read. The member is
// named in the header, not mentioned here. Ritualist is not
// named: it sits on the no-ping list (Dec 26, 2026), though it
// stays on the staff list and its holders are still added to
// the thread.
// One exception (Dec 26, 2026: "I need staff pinged for legit mod
// mails"): a conversation whose member is the test account (the
// permission-audit canary) is a test pass, not a legit mod mail,
// and its opening post pings nobody, no roles and no owner. The
// kind card still posts on a panel open; it just carries no ping
// line. Staff holders are still added to the thread either way,
// so the conversation shows there; it just makes no noise.
// The kind card goes out through the layout store (src/layouts,
// "Modmail — Kind Card"): the ping line is its [Role ping] slot,
// and with no ping the slot's text block comes out. The pack
// template carries the Report card's words, so only the Report
// card takes a stored layout; Inquiry and Claim keep their own.
function kindCardLayout(kind, built, pingLine) {
  if (kind !== 'report') return built;
  return layouts.applyLayout(mm().LAYOUT.kindCard, built, { slots: { 'Role ping': pingLine || [] } });
}

function buildOpeningPing({ kind, userId } = {}) {
  const card = buildKindCard(kind);
  if (isTestAccount(userId)) {
    if (card) {
      return kindCardLayout(kind, {
        ...mm().embedToCardPayload(card, { leadText: null }),
        allowedMentions: { parse: [] },
      }, null);
    }
    return { content: '', allowedMentions: { parse: [] } };
  }
  const roles = openingPingRoleIds();
  const content = roles.map((r) => `<@&${r}>`).join(' ');
  // The kind card rides in the new style; its words still come from
  // buildKindCard through the one converter in modmail.js. The new
  // style forbids a message content field beside its flag, so when
  // a card rides, the staff-role ping line stands as the frame's
  // first text (the mentions still ping: allowedMentions names the
  // roles). With no card (a DM or staff door), the ping stays the
  // plain content post it has always been.
  if (card) {
    return kindCardLayout(kind, {
      ...mm().embedToCardPayload(card, { leadText: content || null }),
      allowedMentions: { users: [], roles },
    }, content || null);
  }
  return {
    content,
    allowedMentions: { users: [], roles },
  };
}

// =====================================================================
// REPLY-AS: the show-my-name choice (owner ruling, Dec 26, 2026).
// The setting lives on the conversation record (rec.replyAs =
// { staffId, name } or null), never on the person: a new record is
// created without it, so every conversation starts anonymous, and
// one thread's setting cannot reach another. The header button
// always shows the current setting, so the state is never a guess.
// =====================================================================
function replyAsLabel(rec) {
  const ra = rec && rec.replyAs;
  return ra && ra.name ? `Replying As: ${ra.name}` : 'Replying As: Staff';
}

// The member-side author name for one staff reply: the replier's
// own name, bare, when the conversation's setting names THIS
// replier, else null (the caller falls back to the shared staff
// name). The shared name never rides after a person's own name
// (owner ruling, Dec 26, 2026). A reply from any other staff
// member is never named by someone else's tap.
function dmAuthorFor(rec, staffId) {
  const ra = rec && rec.replyAs;
  if (ra && ra.name && staffId && String(ra.staffId) === String(staffId)) {
    return ra.name;
  }
  return null;
}

function headerRow(threadId, rec) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`conv:close:${threadId}`).setLabel('Close').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`conv:notes:${threadId}`).setLabel('Notes').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`conv:replyas:${threadId}`).setLabel(replyAsLabel(rec)).setStyle(ButtonStyle.Secondary),
  );
}

function buildOpenedDm(guild) {
  return new EmbedBuilder()
    .setColor(mm().STAFF_COLOR)
    // No author icon: on the card it stands as the corner picture,
    // and member-side cards carry no picture (owner ruling,
    // Dec 26, 2026). No footer either: the foot carries the time
    // alone, the author line already names the server (owner
    // ruling, Dec 27, 2026).
    .setAuthor({ name: (guild && guild.name) || 'Oath Forsaken' })
    .setDescription(SIGNED.openedDm)
    .setTimestamp(new Date());
}

// Stored layouts (src/layouts): [Date] is the foot's time.
function dmCardLayout(surface, embed) {
  const ms = Date.parse(embed.toJSON().timestamp);
  return layouts.applyLayout(surface, mm().embedToCardPayload(embed), {
    slots: Number.isFinite(ms) ? { Date: Math.floor(ms / 1000) } : {},
  });
}

function buildOpenedDmPayload(guild) {
  return dmCardLayout(mm().LAYOUT.openedDm, buildOpenedDm(guild));
}

// The closing notice (Dec 26, 2026): the same card family as the
// opening DM, carrying SIGNED.closedDm and nothing else. Sent at
// the end of every staff close through the same member DM door
// the staff replies use.
function buildClosedDm(guild) {
  return new EmbedBuilder()
    .setColor(mm().STAFF_COLOR)
    .setAuthor({ name: (guild && guild.name) || 'Oath Forsaken' })
    .setDescription(SIGNED.closedDm)
    .setTimestamp(new Date());
}

function buildClosedDmPayload(guild) {
  return dmCardLayout(mm().LAYOUT.closedDm, buildClosedDm(guild));
}

function guildOf(client) {
  try { return client.guilds.cache.get(config.guildId) || null; } catch { return null; }
}

function avatarOf(user) {
  try { return typeof user.displayAvatarURL === 'function' ? user.displayAvatarURL() : undefined; } catch { return undefined; }
}

// =====================================================================
// OPEN
// =====================================================================
// Make sure the recorded thread is usable. Returns { thread } or
// { cleared: true } (proven gone, record dropped) or { failed: true }
// (kept, caller must not open a second one).
async function reviveThread(client, rec, state) {
  let thread = null;
  try {
    thread = await client.channels.fetch(rec.threadId);
  } catch (err) {
    if (err && err.code === UNKNOWN_CHANNEL) {
      delete state.conversations[rec.threadId];
      saveStore(state);
      console.error(`${TAG} recorded thread ${rec.threadId} for ${rec.userId} is gone (unknown channel); record cleared`);
      await alertHealth(client, `conversations-record-cleared:${rec.userId}`, `Conversations: the thread for <@${rec.userId}> (user ${rec.userId}) no longer exists (Discord says unknown channel), so their open conversation record was cleared. Its transcript was not posted to Mod-Log.`).catch(() => {});
      return { cleared: true };
    }
    console.error(`${TAG} thread fetch failed for ${rec.userId} (kept):`, err && err.message);
    return { failed: true };
  }
  if (!thread) return { failed: true };
  if (thread.archived) {
    // Auto-archived after a quiet week is NOT stale: wake it.
    try {
      await thread.setArchived(false);
    } catch (err) {
      console.error(`${TAG} unarchive failed for ${rec.userId}:`, err.message);
      return { failed: true };
    }
  }
  return { thread };
}

// Revive a SOFT-CLOSED record (Dec 26, 2026): the member wrote
// again, so the same conversation stands back up. The thread is
// unarchived and unlocked (the close did both), the closed stamp
// comes off the record, the reopen is logged, and one plain line
// in the thread tells staff why it woke. No new thread, no
// opening ping, no opening DM: the member already holds the
// closing notice, which told them a reply would reopen it.
// Returns { thread } or { cleared: true } (the thread is proven
// gone; the record goes and the caller opens fresh - the close
// already posted this conversation's transcript, so nothing is
// lost) or { failed: true } (kept closed; the caller must not
// open a second one).
async function reviveClosedThread(client, rec, state) {
  let thread = null;
  try {
    thread = await client.channels.fetch(rec.threadId);
  } catch (err) {
    if (err && err.code === UNKNOWN_CHANNEL) {
      delete state.conversations[rec.threadId];
      saveStore(state);
      console.error(`${TAG} closed thread ${rec.threadId} for ${rec.userId} is gone (unknown channel); record cleared`);
      logLine(rec.userId, rec.threadId, 'system', 'The closed conversation\'s thread no longer exists; this message opens a new conversation.');
      await alertHealth(client, `conversations-closed-record-cleared:${rec.userId}`, `Conversations: the thread of the closed conversation with <@${rec.userId}> (user ${rec.userId}) no longer exists (Discord says unknown channel), so its record was cleared and their message opens a new conversation. The closed conversation's transcript was already posted to Mod-Log at its close.`).catch(() => {});
      return { cleared: true };
    }
    console.error(`${TAG} closed thread fetch failed for ${rec.userId} (kept closed):`, err && err.message);
    return { failed: true };
  }
  if (!thread) return { failed: true };
  try {
    if (thread.archived) await thread.setArchived(false);
    if (thread.locked) await thread.setLocked(false);
  } catch (err) {
    console.error(`${TAG} reopen failed for ${rec.userId}:`, err.message);
    return { failed: true };
  }
  delete rec.closedAt;
  delete rec.closedBy;
  saveStore(state);
  logLine(rec.userId, rec.threadId, 'system', 'Conversation reopened by the member\'s reply.');
  await thread.send({ content: TEXT.reopenedLine, allowedMentions: { parse: [] } })
    .catch((err) => console.error(`${TAG} reopen line failed for ${rec.userId}:`, err.message));
  return { thread };
}

// Opens a conversation, or finds the one the member already has.
// Returns { thread, rec, fresh } on success; { existing: { threadId,
// system } } when the member already has one open on an OLD system;
// { openFailed: true } otherwise.
async function openConversation(client, user, { door, kind = null, openedBy, guild = null, skipRevive = false, openingPing = undefined } = {}) {
  noteClient(client);
  const g = guild || guildOf(client);
  // Cutover: an old modmail or old ticket conversation is the one
  // they already have.
  const oldMm = oldModmailRecord(user.id);
  if (oldMm) return { existing: { threadId: oldMm.threadId, system: 'modmail' } };
  const oldTicket = await oldTicketThreadId(g, user.id);
  if (oldTicket) return { existing: { threadId: oldTicket, system: 'ticket' } };
  try {
    return await mutate(() => openInner(client, user, { door, kind, openedBy, guild: g, skipRevive, openingPing }));
  } catch (err) {
    // An unexpected throw (a store write that failed) is a failed open:
    // every door already tells the person about one of those. It used
    // to escape, and the member's DM vanished (Dec 21, 2026).
    console.error(`${TAG} open failed for ${user.id}:`, err.message);
    return { openFailed: true };
  }
}

// One lane per member. DMs, panel taps, staff starts and closes for the
// same person run one after another, so a message can never wake a
// thread that is halfway through closing (Dec 21, 2026).
const memberLane = (userId, fn) => serial(`u:${userId}`, fn);

async function openInner(client, user, { door, kind, openedBy, guild, skipRevive = false, openingPing = undefined }) {
  const state = loadStore(client);
  const current = recordForUser(state, user.id);
  if (current && isClosedRecord(current) && skipRevive) {
    // The one exception to the revive: the member's message
    // arrived while this conversation's close was already running
    // (the Dec 21, 2026 race, kept): the close wins, the closed
    // record goes, and the message opens a new conversation below
    // instead of waking the thread staff are closing. Its
    // transcript already stands in Mod-Log from the close.
    delete state.conversations[current.threadId];
    saveStore(state);
  } else if (current && isClosedRecord(current)) {
    // A soft-closed conversation revives as itself (Dec 26,
    // 2026), on every door: the member's reply is the ruled case,
    // and a panel tap or a staff start finds the same one rather
    // than opening a second thread beside it.
    const r = await reviveClosedThread(client, current, state);
    if (r.thread) return { thread: r.thread, rec: current, fresh: false };
    if (r.failed) return { openFailed: true };
    // cleared: fall through to a fresh open
  } else if (current) {
    const r = await reviveThread(client, current, state);
    if (r.thread) return { thread: r.thread, rec: current, fresh: false };
    if (r.failed) return { openFailed: true };
    // cleared: fall through to a fresh open
  }
  const parentId = parentChannelId();
  let parent = null;
  if (parentId) {
    try { parent = await client.channels.fetch(parentId); } catch { parent = null; }
  }
  if (!parent || !parent.threads) {
    console.error(`${TAG} Modmail channel unavailable (config.modmail.parentChannelId=${parentId})`);
    return { openFailed: true, noParent: true };
  }
  let thread;
  try {
    thread = await parent.threads.create({
      name: threadNameFor(user.username, user.id, kind),
      type: ChannelType.PrivateThread,
      invitable: false,
      autoArchiveDuration: AUTO_ARCHIVE_MINUTES,
      reason: `Conversation opened (${door})`,
    });
  } catch (err) {
    console.error(`${TAG} thread create failed for ${user.id}:`, err.message);
    return { openFailed: true };
  }
  await deleteThreadNotification(parent, thread).catch(() => {});
  // Staff only. The member is never added (Dec 20, 2026 ruling), and
  // is skipped even if they hold a staff role themselves.
  await ensureStaffInThread(guild, thread, user.id);
  const rec = {
    threadId: String(thread.id),
    userId: String(user.id),
    door,
    kind: KINDS.includes(kind) ? kind : null,
    openedAt: Date.now(),
    openedBy: openedBy || door,
    staffLinePending: door === 'staff',
  };
  state.conversations[rec.threadId] = rec;
  try {
    saveStore(state);
  } catch (err) {
    console.error(`${TAG} store save failed after thread create for ${user.id}:`, err.message);
    try { await thread.setArchived(true, 'Conversation open failed'); } catch { /* best-effort */ }
    return { openFailed: true };
  }

  // 1) The opening ping (the thread's first post). No staff-role
  // check around it: a missing staff-role config still opens, and
  // says so. A test-account open names nobody by design (Dec 26,
  // 2026), so it never raises this alert. A caller that brings its
  // own opening ping (the bounty claim door, whose ping names the
  // owner and the Inquisitor role only) replaces the ping whole:
  // the config check is about the engine's own ping list, so it
  // does not run for an override, and an empty override posts no
  // first post at all.
  const hasPingOverride = openingPing !== undefined;
  if (!hasPingOverride && !isTestAccount(user.id) && !openingPingRoleIds().length) {
    await alertHealth(client, 'conversations-ping-config-missing', `Conversations: no staff role is available for the opening ping for <@${user.id}> (user ${user.id}), so it named no staff role. The conversation is open.`).catch(() => {});
  }
  // An override never outruns the test-account exclusion (Dec 26,
  // 2026, the class ruling after a bounty test claim's override
  // pinged the owner and the Inquisitor for real): a test-account
  // open posts no ping, whichever door brought the conversation in
  // and whatever ping the caller supplied. The caller's own payload
  // builders carry the same check; this is the door enforcing it
  // for every caller, present and future.
  const ping = hasPingOverride
    ? (isTestAccount(user.id) ? { content: '', allowedMentions: { parse: [] } } : openingPing)
    : buildOpeningPing({ kind: rec.kind, userId: user.id });
  // Nothing to post (a test-account open, or no staff roles, and
  // no card, a DM or staff door): the design or the config-missing
  // alert above already covers it.
  if (ping && (ping.content || ping.components)) {
    await thread.send(ping).catch(async (err) => {
      console.error(`${TAG} opening ping failed for ${user.id}:`, err.message);
      await alertHealth(client, `conversations-ping-failed:${user.id}`, `Conversations: the opening ping for <@${user.id}> (user ${user.id}) failed to post (${err.message}). The thread is open but staff may not have been notified.`).catch(() => {});
    });
  }

  // 2) The header: standing, past count + most recent close, Close
  // and Notes buttons.
  let standing = null;
  let standingFailed = false;
  if (guild) {
    try {
      standing = (require('../store').getMembership(guild.id) || {})[user.id] || null;
    } catch (err) {
      standingFailed = true;
      console.error(`${TAG} standing lookup failed for ${user.id}:`, err.message);
      await alertHealth(client, `conversations-standing-failed:${user.id}`, `Conversations: the standing lookup failed for <@${user.id}> (user ${user.id}) (${err.message}). The thread header says "Lookup failed" instead of a standing.`).catch(() => {});
    }
  }
  let history = null;
  try { history = historyFor(user.id); } catch { history = null; }
  const header = mm().buildHeaderPayload({
    user: { id: user.id, username: user.username, avatarUrl: avatarOf(user) },
    standing,
    standingFailed,
    history,
    showLastClose: true,
  }, [headerRow(rec.threadId, rec)]);
  try {
    await thread.send({ ...header, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`${TAG} header post failed for ${user.id}:`, err.message);
    await alertHealth(client, `conversations-header-failed:${user.id}`, `Conversations: the header did not post in the thread for <@${user.id}> (user ${user.id}) (${err.message}). The header carries the only Close button, so this conversation CANNOT be closed from the thread until a header is posted or the thread is archived by hand.`).catch(() => {});
  }

  // 3) Panel and DM doors: the one signed opening DM. The member's
  // side of the conversation is their DMs with the bot. Staff-opened
  // conversations send the member nothing until the first staff
  // message (which carries the staff-opened line). If the DM cannot
  // be delivered, staff are told in the thread with the existing
  // not-delivered notice.
  if (door === 'dm' || door === 'panel') {
    try {
      await user.send({ ...buildOpenedDmPayload(guild), allowedMentions: { parse: [] } });
    } catch (err) {
      console.error(`${TAG} opening DM failed for ${user.id}:`, err.message);
      logLine(user.id, rec.threadId, 'system', 'The opening DM was not delivered to the member (the DM send failed).');
      await thread.send({ content: mm().TEXT.dmNotDelivered, allowedMentions: { parse: [] } })
        .catch((e) => console.error(`${TAG} not-delivered notice failed:`, e.message));
    }
  }
  logLine(user.id, rec.threadId, 'system', `Conversation opened (by ${rec.openedBy}${rec.kind ? `, ${rec.kind}` : ''}).`);
  return { thread, rec, fresh: true };
}

// =====================================================================
// DOOR 1: the Contact Staff panel (ticket:create:<kind>)
// =====================================================================
const panelClaims = new Set();

async function openFromPanel(interaction, kindIn) {
  const kind = KINDS.includes(kindIn) ? kindIn : 'inquiry';
  const claimKey = `${interaction.guildId}:${interaction.user.id}`;
  if (panelClaims.has(claimKey)) {
    await interaction.reply({ content: REUSED.alreadyOpening, ephemeral: true }).catch(() => {});
    return;
  }
  panelClaims.add(claimKey);
  try {
    await interaction.deferReply({ ephemeral: true });
    if (!parentChannelId() || !(interaction.guild.channels.cache.get(parentChannelId()))) {
      await interaction.editReply(REUSED.channelMissing);
      return;
    }
    const res = await memberLane(interaction.user.id, () => openConversation(interaction.client, interaction.user, {
      door: 'panel', kind, openedBy: 'user', guild: interaction.guild,
    }));
    if (res.existing) {
      await interaction.editReply(SIGNED.panelAlreadyOpen);
      return;
    }
    if (!res.thread) {
      await alertHealth(interaction.client, `conversations-open-failed:${interaction.user.id}`, `Conversations: a Contact Staff ${kind} conversation could not be opened for <@${interaction.user.id}> (user ${interaction.user.id}). They were told it could not be created.`).catch(() => {});
      await interaction.editReply(REUSED.createFailed);
      return;
    }
    if (!res.fresh) {
      await interaction.editReply(SIGNED.panelAlreadyOpen);
      return;
    }
    await interaction.editReply(SIGNED.panelCreated);
  } catch (err) {
    console.error(`${TAG} panel open failed:`, err.message);
    await interaction.editReply(REUSED.createFailed).catch(() => {});
  } finally {
    panelClaims.delete(claimKey);
  }
}

// =====================================================================
// DOOR 2: a DM to the bot
// =====================================================================
async function notDelivered(message, threadId, { logText, alertKey, alertText }) {
  await message.author.send({ content: SIGNED.failureNotice }).catch(() => {});
  logLine(message.author.id, threadId, 'system', logText);
  await alertHealth(message.client, alertKey, alertText).catch(() => {});
}

async function handleDm(message, opts = {}) {
  const m = mm();
  const owner = ownerUserId();
  if (owner && message.author.id === owner) return; // the owner DMs people directly
  const raw = String(message.content || '').trimStart();
  if (!opts.viaRouter && (raw.startsWith('!') || raw.startsWith('/!'))) return; // a card command, never a conversation
  const uid = message.author.id;
  const attachments = [...(message.attachments ? message.attachments.values() : [])];
  let text = m.relayText(message.content, attachments);
  let embedText = message.content;
  let embedAttachments = attachments;
  if (!text) {
    const fallback = m.relayFallbackText(message);
    if (fallback) {
      text = fallback;
      embedText = fallback;
      const snaps = message.messageSnapshots;
      const firstSnap = snaps && typeof snaps.first === 'function' ? snaps.first() : null;
      if (firstSnap && firstSnap.attachments) {
        embedAttachments = [...(typeof firstSnap.attachments.values === 'function' ? firstSnap.attachments.values() : firstSnap.attachments)];
      }
    }
  }
  // A forwarded message with no words of its own (an embed-only
  // original) still carries: the native forward inside the lane
  // moves it, and the log line marks it. embedText stays empty, so
  // a refused forward has nothing to flatten into.
  const fwdSource = m.forwardSourceOf(message);
  if (!text && fwdSource) {
    text = '(forwarded message)';
    embedText = '';
    embedAttachments = [];
  }
  if (!text) {
    if (m.messageHasContent(message)) {
      await notDelivered(message, null, {
        logText: 'A message with no relayable text (sticker, forward, or poll) was not delivered and the member was sent the failure notice.',
        alertKey: `conversations-relay-failed:${uid}`,
        alertText: `Conversations: a DM from <@${uid}> (user ${uid}) had no relayable text and was not delivered. The member was sent the failure notice.`,
      });
    }
    return;
  }
  // Was a close already running for this member's conversation
  // when the message ARRIVED? The lane below may not run until the
  // close has finished, so the answer is read now, at arrival:
  // a message sent while staff were closing belongs to the close's
  // side of the line (Dec 21, 2026) and opens a new conversation;
  // a reply sent after the close finished revives the closed one
  // (Dec 26, 2026). The closing set lives in the CLOSE section
  // below; it is read here at call time, never at load time.
  const arrivalRec = recordForUser(loadStore(message.client), uid);
  const closeInFlightAtArrival = !!(arrivalRec && !isClosedRecord(arrivalRec)
    && closing.has(String(arrivalRec.threadId)));
  // One lane per member: the open and the post into the thread run in
  // order, so two quick DMs land in the order they were sent.
  await memberLane(uid, async () => {
    let res = await openConversation(message.client, message.author, { door: 'dm', openedBy: 'user', skipRevive: closeInFlightAtArrival });
    if (res.existing && res.existing.system === 'modmail') {
      // Cutover: an old modmail conversation is handled by the old
      // path (the router normally sends it there first). If the old
      // thread turned out to be gone, the old path hands back and
      // the engine opens the new conversation.
      const r = await m.handleModmailMessage(message, { ...opts, cutover: true });
      if (r !== 'handback') return;
      await alertOldRecordDropped(message.client, uid, res.existing.threadId);
      res = await openConversation(message.client, message.author, { door: 'dm', openedBy: 'user' });
      if (res.existing && res.existing.system === 'modmail') return;
    }
    // An old ticket has no DM relay: the member's message relays into
    // that ticket thread so it is not lost.
    const thread = res.thread || (res.existing ? await message.client.channels.fetch(res.existing.threadId).catch(() => null) : null);
    if (!thread) {
      await notDelivered(message, null, {
        logText: 'The conversation thread could not be opened; this message was not delivered and the member was sent the failure notice.',
        alertKey: `conversations-open-failed:${uid}`,
        alertText: `Conversations: a DM from <@${uid}> (user ${uid}) could not be opened into a conversation thread. The message was not delivered; the member was sent the failure notice.`,
      });
      return;
    }
    if (fwdSource) {
      // The forwarded original lands in the thread as a true
      // forward. Only a refused forward falls back to the
      // flattened card relay below.
      const carried = await m.relayForwardToThread(message, thread).catch(() => false);
      if (carried) {
        logLine(uid, thread.id, 'user', text);
        return;
      }
      if (!embedText) {
        await notDelivered(message, thread.id, {
          logText: 'A forwarded message could not be carried into the thread and was not delivered; the member was sent the failure notice.',
          alertKey: `conversations-relay-failed:${uid}`,
          alertText: `Conversations: a forwarded DM from <@${uid}> (user ${uid}) could not be carried into their open thread. The message was not delivered; the member was sent the failure notice.`,
        });
        return;
      }
    }
    const payload = m.buildUserRelayPayload({
      user: { id: uid, username: message.author.username, avatarUrl: avatarOf(message.author) },
      text: embedText,
      attachments: embedAttachments,
    });
    const files = embedAttachments.map((a) => a && a.url).filter(Boolean);
    try {
      await thread.send({ ...payload, files, allowedMentions: { parse: [] } });
    } catch (err) {
      console.error(`${TAG} thread relay post failed for ${uid}:`, err.message);
      await notDelivered(message, thread.id, {
        logText: 'The thread was open but this message could not be posted into it; it was not delivered and the member was sent the failure notice.',
        alertKey: `conversations-relay-failed:${uid}`,
        alertText: `Conversations: a DM from <@${uid}> (user ${uid}) could not be posted into their open thread (${err.message}). The message was not delivered; the member was sent the failure notice.`,
      });
      return;
    }
    logLine(uid, thread.id, 'user', text);
    // A picture landing in a conversation is the bounty claim
    // check's trigger (Dec 26, 2026, the bounty-on-engine build):
    // a member with an open claim on this conversation gets the
    // proof check run on its own, no staff press. The bounty
    // module reads its own store and stands down when no claim
    // rides here. The require is lazy (the bounty family reads
    // this module's family at load time) and the call is
    // best-effort, so a claim-side failure never costs the
    // member their relayed message.
    if (embedAttachments.length) {
      require('../community/bounty').onConversationPicture(message.client, { threadId: String(thread.id), userId: uid })
        .catch((e) => console.error(`${TAG} bounty picture check failed:`, e.message));
    }
  });
}

// =====================================================================
// "//" LINES STAY STAFF-ONLY, PER LINE (fix pass, Dec 20, 2026,
// session 3 ruling 9). Any line whose first non-space characters are
// "//" is held back; every other line of the message relays. A message
// left with nothing after its held lines relays nothing (its
// attachments included: a // message is a staff note). The rule runs
// on every engine door that carries a staff message to the member:
// thread messages and (dormant since Dec 26, 2026) the staff Start
// form's first message.
// =====================================================================
const NOTE_PREFIX = '//';
function isHeldLine(line) {
  return String(line).trimStart().startsWith(NOTE_PREFIX);
}
// { visible, held }: visible is the text that may reach the member
// ('' when nothing may), held is whether any line was held back.
function splitStaffOnlyLines(content) {
  const lines = (typeof content === 'string' ? content : '').split('\n');
  const kept = lines.filter((l) => !isHeldLine(l));
  const held = kept.length !== lines.length;
  while (kept.length && !kept[0].trim()) kept.shift();
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  return { visible: kept.join('\n'), held };
}

// =====================================================================
// THREAD SIDE: staff lines relay out; the member's own lines in the
// thread are kept in the transcript; nothing else.
// =====================================================================
async function relayToMember(client, rec, text, { attachments, authorId, authorAvatar } = {}) {
  const m = mm();
  const user = await client.users.fetch(rec.userId);
  // Staff shortcodes (:name:) become the guild's real emoji
  // markup in what the member receives; the transcript keeps the
  // typed words (Dec 27, 2026, the emoji relay fix).
  text = m.resolveGuildEmojis(text, guildOf(client));
  // A staff-opened conversation's first staff message carries the
  // signed staff-opened line as the frame's first text (the new
  // style forbids a content field beside its flag).
  // The author name: the shared staff name, unless the
  // conversation's reply-as setting names this replier. A named
  // reply also carries the replier's own profile picture (owner
  // ruling, Dec 26, 2026): the avatar the caller read off the
  // message, or the author's own display avatar fetched here;
  // a missing picture never costs the reply, the name still
  // lands bare.
  const authorName = dmAuthorFor(rec, authorId);
  let authorIcon;
  if (authorName) {
    authorIcon = authorAvatar || undefined;
    if (!authorIcon && authorId) {
      const author = await client.users.fetch(authorId).catch(() => null);
      if (author && typeof author.displayAvatarURL === 'function') {
        authorIcon = author.displayAvatarURL() || undefined;
      }
    }
  }
  const card = m.buildStaffDmPayload({
    text,
    attachments,
    ...(authorName ? { authorName, ...(authorIcon ? { authorIcon } : {}) } : {}),
  }, rec.staffLinePending ? { leadText: SIGNED.staffOpened } : {});
  const files = (attachments || []).map((a) => a && a.url).filter(Boolean);
  const payload = { ...card, files, allowedMentions: { parse: [] } };
  await user.send(payload);
  if (rec.staffLinePending) {
    await mutate(() => {
      const st = loadStore(client);
      const live = recordForThread(st, rec.threadId);
      if (live && live.staffLinePending) {
        live.staffLinePending = false;
        saveStore(st);
      }
    }).catch((e) => console.error(`${TAG} staff-line flag clear failed:`, e.message));
    rec.staffLinePending = false;
  }
}

async function handleThreadMessage(message) {
  const m = mm();
  const state = loadStore(message.client);
  const rec = openRecordForThread(state, message.channel.id);
  if (!rec) return; // not an engine conversation (an old ticket, or closed)
  const attachments = [...(message.attachments ? message.attachments.values() : [])];
  const staff = canUse(message.member);
  // The member is never added to the thread (Dec 20, 2026 ruling). If
  // they somehow post in it anyway, nothing relays; it is kept in the
  // transcript only. The split is by role, not by person (Dec 27,
  // 2026): a post by someone holding a staff role is a staff reply,
  // even when the conversation is their own, so a staff member's
  // self-modmail works from the thread side. Where a person posts
  // decides the side: their DM messages still arrive as the member's
  // words (the DM door never reads this split).
  if (message.author.id === rec.userId && !staff) {
    const words = m.relayText(message.content, attachments) || m.relayFallbackText(message);
    if (words) logLine(rec.userId, rec.threadId, 'user', words);
    return;
  }
  if (!staff) return;
  // Discord adds a person to a private thread when someone who can
  // manage threads mentions them in it. The thread is staff only (Dec
  // 20, 2026 ruling), so a staff line naming the member would let them
  // read all of it: take them straight back out (Dec 21, 2026). The
  // same role split as the add applies (Dec 27, 2026): a member who
  // holds a staff role belongs in the thread, so a mention does not
  // take them out. In a self-conversation the poster and the member
  // are the same person and the author's own staff test settles it;
  // for anyone else the named member object rides on the mention.
  // When neither proves staff, the removal stands.
  const named = message.mentions && message.mentions.users;
  if (named && named.has(rec.userId)) {
    const namedMember = (message.mentions.members && typeof message.mentions.members.get === 'function')
      ? message.mentions.members.get(rec.userId)
      : null;
    const memberIsStaff = canUse(namedMember) || (message.author.id === rec.userId && staff);
    if (!memberIsStaff) {
      await message.channel.members.remove(rec.userId)
        .catch((e) => console.error(`${TAG} could not take the mentioned member out of thread ${rec.threadId}:`, e.message));
    }
  }
  // A staff forward in the thread carries to the member's DMs as
  // a true forward (Dec 25, 2026), the same door the member side
  // uses. A refused forward falls through to the not-relayable
  // notice below, so it never looks sent when it was not.
  const fwdSource = m.forwardSourceOf(message);
  if (fwdSource) {
    await serial(`t:${rec.threadId}`, async () => {
      const live = openRecordForThread(loadStore(message.client), rec.threadId);
      if (!live) {
        await message.channel.send({ content: m.TEXT.dmNotDelivered, allowedMentions: { parse: [] } })
          .catch((e) => console.error(`${TAG} not-delivered notice failed:`, e.message));
        await message.channel.setArchived(true, 'Conversation closed').catch(() => {});
        return;
      }
      try {
        const user = await message.client.users.fetch(rec.userId);
        const dmChannel = await user.createDM();
        await fwdSource.forward(dmChannel);
      } catch (err) {
        console.error(`${TAG} staff forward relay failed for ${rec.userId}:`, err.message);
        logLine(rec.userId, rec.threadId, 'system', 'A staff forwarded message was not delivered to the member (the forward failed).');
        await message.channel.send({ content: m.TEXT.dmNotDelivered, allowedMentions: { parse: [] } })
          .catch((e) => console.error(`${TAG} not-delivered notice failed:`, e.message));
        return;
      }
      logLine(rec.userId, rec.threadId, 'staff', m.relayFallbackText(message) || '(forwarded message)');
    });
    return;
  }
  // Per line: every "//" line is held back; a message of nothing but
  // "//" lines is a staff note and relays nothing at all.
  const { visible, held } = splitStaffOnlyLines(message.content);
  if (held && !visible) return; // a // note
  const text = m.relayText(visible, attachments);
  if (!text) {
    if (m.messageHasContent(message)) {
      await message.channel.send({ content: m.TEXT.notRelayable, allowedMentions: { parse: [] } })
        .catch((e) => console.error(`${TAG} not-relayable notice failed:`, e.message));
    }
    return;
  }
  await serial(`t:${rec.threadId}`, async () => {
    // Read again now it is this line's turn: a close may have finished
    // while it waited (then nothing is sent, and the thread says so),
    // and an earlier line may already have carried the staff-opened
    // words (Dec 21, 2026).
    const live = openRecordForThread(loadStore(message.client), rec.threadId);
    if (!live) {
      await message.channel.send({ content: m.TEXT.dmNotDelivered, allowedMentions: { parse: [] } })
        .catch((e) => console.error(`${TAG} not-delivered notice failed:`, e.message));
      await message.channel.setArchived(true, 'Conversation closed').catch(() => {});
      return;
    }
    try {
      await relayToMember(message.client, live, visible, {
        attachments,
        authorId: message.author.id,
        authorAvatar: typeof message.author.displayAvatarURL === 'function'
          ? message.author.displayAvatarURL() : undefined,
      });
    } catch (err) {
      // Closed DMs, a blocked bot, or a member who has left and
      // shares no server with the bot: say so IN the thread.
      console.error(`${TAG} DM relay failed for ${rec.userId}:`, err.message);
      logLine(rec.userId, rec.threadId, 'system', 'A staff message was not delivered to the member (the DM send failed).');
      await message.channel.send({ content: m.TEXT.dmNotDelivered, allowedMentions: { parse: [] } })
        .catch((e) => console.error(`${TAG} not-delivered notice failed:`, e.message));
      return;
    }
    logLine(rec.userId, rec.threadId, 'staff', text);
    await m.replaceWithStaffEmbed(message).catch((err) => console.error(`${TAG} staff mirror failed:`, err.message));
  });
}

// The old path dropped a dead modmail record at handback (its thread
// is proven gone or unreadable: 10003, 50001 or 50013). Bot Health is told, as the engine tells it when it
// clears a dead record of its own (reviveThread). Fix pass, Dec 20,
// 2026 (session 3, ruling 6 minor).
async function alertOldRecordDropped(client, userId, threadId) {
  if (oldModmailRecord(userId)) return; // not dropped after all
  console.error(`${TAG} old modmail record for ${userId} (thread ${threadId}) was dropped at handback; the engine opens`);
  await alertHealth(client, `conversations-old-record-cleared:${userId}`, `Conversations: the old modmail thread for <@${userId}> (user ${userId}) could not be reached any more (it is gone, or the bot lost access to it), so the old path cleared their open record and their message opens a new conversation. The old conversation's transcript was not posted to Mod-Log.`).catch(() => {});
}

// =====================================================================
// ROUTER: every MessageCreate the old modmail handler used to get.
// Old-store conversations go to the old path; everything else to the
// engine. Only NEW opens ever reach openConversation.
// =====================================================================
async function handleMessage(message, opts = {}) {
  try {
    if (!message || !message.author || message.author.bot) return;
    // Discord's own notices (a thread rename, a pin) arrive as messages
    // from the staff member who did it. A rename carries the new thread
    // name as its text, which was relayed to the member (Dec 21, 2026).
    if (message.system) return;
    noteClient(message.client);
    const m = mm();
    if (message.channel && message.channel.type === ChannelType.DM) {
      const old = oldModmailRecord(message.author.id);
      if (old) {
        // Cutover: the old record finishes on the old path. A
        // handback means its thread is proven gone: the engine opens.
        const r = await m.handleModmailMessage(message, { ...opts, cutover: true });
        if (r !== 'handback') return;
        await alertOldRecordDropped(message.client, message.author.id, old.threadId);
      }
      return await handleDm(message, opts); // awaited, so a throw lands in the catch below
    }
    if (!message.channel || typeof message.channel.isThread !== 'function' || !message.channel.isThread()) return;
    // Both lanes' threads stand under the Modmail channel since the
    // Dec 26, 2026 move, so the parent channel no longer tells them
    // apart: this engine's record does. A thread with an engine
    // record routes here wherever it stands (one opened before the
    // move still stands under Contact Staff and finishes here); a
    // thread under the Modmail channel with no engine record is the
    // legacy lane's; a record-less thread under Contact Staff keeps
    // the engine's door, which reads its record and stands down.
    if (recordForThread(loadStore(message.client), message.channel.id)) return await handleThreadMessage(message);
    const modmailParent = config.modmail && config.modmail.parentChannelId;
    if (modmailParent && message.channel.parentId === modmailParent) return await m.handleModmailMessage(message, opts);
    if (message.channel.parentId === (config.tickets && config.tickets.panelChannelId)) return await handleThreadMessage(message);
  } catch (err) {
    console.error(`${TAG} message handling failed:`, err.message);
  }
}

// =====================================================================
// CLOSE: one path, keyed to the THREAD (conv:close:<threadId>).
// deferUpdate, then the closing embed goes out as the public
// followUp in the thread; the thread is locked and archived; ONLY
// THEN is the record stamped closed. The close is SOFT (Dec 26,
// 2026): the record stays with closedAt/closedBy on it, so the
// member's next message revives this same conversation (see
// reviveClosedThread). A failed lock/archive keeps the record
// OPEN, takes the closing marker back down, tells the closer, and
// alerts. Every close posts the transcript to Mod-Log, every
// door, and sends the member the closing notice (SIGNED.closedDm)
// as its last step.
// =====================================================================
function buildTranscriptFile(rec, username, closedAt, closedBy) {
  const m = mm();
  const entries = (loadLog()[rec.userId] || []).filter((e) => e
    && (e.threadId ? e.threadId === rec.threadId : (!rec.openedAt || !Number.isFinite(e.at) || e.at >= rec.openedAt - 5000)));
  const transcript = m.buildTranscript({ username, userId: rec.userId, entries, openedAt: rec.openedAt, closedAt, closedBy });
  const safeName = String(username || rec.userId).replace(/[^\w-]+/g, '_');
  return new AttachmentBuilder(Buffer.from(transcript, 'utf8'), {
    name: `conversation-${safeName}-${new Date(closedAt).toISOString().slice(0, 10)}.md`,
  });
}

async function postTranscript(client, rec, { username, closedAt, closedBy }) {
  const id = logChannelId();
  if (!id) return false;
  try {
    const channel = await client.channels.fetch(id);
    if (!channel) return false;
    await mm().sendTranscript(channel, {
      username,
      userId: rec.userId,
      closedAt,
      closedBy,
      buildPayload: () => mm().buildClosingLogPayload({ username, userId: rec.userId, openedAt: rec.openedAt, closedAt, closedBy }),
      buildFile: () => buildTranscriptFile(rec, username, closedAt, closedBy),
    });
    return true;
  } catch (err) {
    console.error(`${TAG} Mod-Log transcript post failed for ${rec.userId}:`, err.message);
    return false;
  }
}

// Threads with a close already in flight (fix pass, Dec 20, 2026,
// session 3 ruling 7): a second Close press on the same thread while
// the first is still running answers plainly and does nothing, so one
// close posts one closing embed and one Mod-Log transcript. The check
// and the claim run with no await between them.
const closing = new Set();

async function closeFromButton(interaction, threadId) {
  const client = interaction.client;
  noteClient(client);
  await interaction.deferUpdate().catch(() => {});
  const key = String(threadId);
  if (closing.has(key)) {
    await interaction.followUp({ content: TEXT.closeInFlight, ephemeral: true }).catch(() => {});
    return;
  }
  closing.add(key);
  try {
    // The close takes the member's lane and the thread's lane (always in
    // that order): messages already on their way land first and are in
    // the transcript, later ones see a closed conversation.
    const rec = recordForThread(loadStore(client), key);
    const run = () => closeInner(interaction, client, key);
    await (rec ? memberLane(rec.userId, () => serial(`t:${key}`, run)) : run());
  } finally {
    closing.delete(key);
  }
}

async function closeInner(interaction, client, threadId) {
  // Only an OPEN conversation can close: an already-closed record
  // answers exactly as a missing one did (Dec 26, 2026), so a
  // second press on a standing Close button changes nothing.
  const anyRec = recordForThread(loadStore(client), threadId);
  const rec = anyRec && !isClosedRecord(anyRec) ? anyRec : null;
  let name = rec ? rec.userId : 'that member';
  if (rec) {
    try { name = (await client.users.fetch(rec.userId)).username; } catch { /* keep the id */ }
  }
  if (!rec) {
    await interaction.followUp({ content: TEXT.closedNone(name), ephemeral: true }).catch(() => {});
    return;
  }
  const thread = interaction.channel && interaction.channel.id === rec.threadId
    ? interaction.channel
    : await client.channels.fetch(rec.threadId).catch(() => null);
  const closedBy = interaction.user ? interaction.user.username : 'Staff';
  // Public: the closing embed in the thread, as the followUp.
  let marker = null;
  try {
    marker = await interaction.followUp({ ...mm().buildClosePayload(name), allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`${TAG} closing embed failed for ${rec.userId}:`, err.message);
  }
  const closedAt = Date.now();
  let lockedErr = null;
  try {
    if (!thread) throw new Error('thread could not be fetched');
    await thread.setLocked(true, 'Conversation closed');
    await thread.setArchived(true, 'Conversation closed');
    // Locked and archived: now, and only now, the record is
    // stamped closed. It is NOT deleted (the soft close, Dec 26,
    // 2026): the member's next message revives this conversation.
    // A record that cannot be saved is a failed close too: it used
    // to throw past everything below and skip the transcript
    // (Dec 21, 2026).
    await mutate(() => {
      const st = loadStore(client);
      const live = recordForThread(st, rec.threadId);
      if (live && !isClosedRecord(live)) {
        live.closedAt = closedAt;
        live.closedBy = closedBy;
        saveStore(st);
      }
    });
  } catch (err) {
    lockedErr = err;
  }
  if (lockedErr) {
    console.error(`${TAG} close lock/archive failed for ${rec.userId}:`, lockedErr.message);
    if (thread && thread.archived) await thread.setArchived(false).catch(() => {});
    if (marker && typeof marker.delete === 'function') await marker.delete().catch(() => {});
    if (thread && thread.locked) await thread.setLocked(false).catch(() => {});
    await alertHealth(client, `conversations-close-failed:${rec.userId}`, `Conversations: closing the conversation with <@${rec.userId}> (user ${rec.userId}) failed: the thread could not be locked and archived (${lockedErr.message}). The conversation is still open and recorded.`).catch(() => {});
    await interaction.followUp({ content: TEXT.closeFailed, ephemeral: true }).catch(() => {});
    return;
  }
  logLine(rec.userId, rec.threadId, 'system', 'Conversation closed by staff.');
  const posted = await postTranscript(client, rec, { username: name, closedAt, closedBy });
  if (!posted) {
    await alertHealth(client, `conversations-log-failed:${rec.userId}`, `Conversations: the conversation with <@${rec.userId}> (user ${rec.userId}) closed, but its transcript could not be posted to Mod-Log. The words are still in the bot's own transcript log.`).catch(() => {});
    await interaction.followUp({ content: TEXT.logFailed, ephemeral: true }).catch(() => {});
  }
  // The closing notice (owner ruling, Dec 26, 2026: "When we
  // close a mod mail it doesn't tell the member"), the close's
  // last step, through the same member DM door the staff replies
  // use. The close stands either way: an undelivered notice is
  // recorded the way the open path records an undelivered opening
  // DM, in the transcript log - the thread-side half of that
  // record cannot stand here, because the thread is locked and
  // archived by now and waking it would undo the close.
  try {
    const user = await client.users.fetch(rec.userId);
    await user.send({ ...buildClosedDmPayload(guildOf(client)), allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`${TAG} closing DM failed for ${rec.userId}:`, err.message);
    logLine(rec.userId, rec.threadId, 'system', 'The closing DM was not delivered to the member (the DM send failed).');
  }
}

// =====================================================================
// NOTES in the thread (staff only, read-only, ephemeral). Reads the
// one notes store (src/staff/notes.js) through its own loader shape.
// =====================================================================
async function showNotes(interaction, threadId) {
  const rec = openRecordForThread(loadStore(interaction.client), threadId);
  if (!rec) {
    await interaction.reply({ content: TEXT.notesClosed, ephemeral: true }).catch(() => {});
    return;
  }
  const notes = require('../staff/notes');
  const store = require('../store');
  const data = store.loadJsonSafe(notes.NOTES_FILE, notes.emptyNotes, notes.validNotes);
  const list = notes.getNotes(notes.validNotes(data) ? data : notes.emptyNotes(), rec.userId);
  let tag = rec.userId;
  try { tag = (await interaction.client.users.fetch(rec.userId)).username; } catch { /* keep the id */ }
  await interaction.reply({ ...notes.notesViewPayload(tag, rec.userId, list), ephemeral: true, allowedMentions: { parse: [] } });
}

// =====================================================================
// REPLY-AS TAP (staff only, on the thread header). One tap switches
// the conversation's setting: off becomes on for the tapper, on for
// the tapper becomes off, on for someone else becomes on for the
// tapper. The header is rebuilt through its own builder with the
// new row, so the button label shows the new setting at once; the
// tapper also gets a short ephemeral note naming the state they
// just set. The setting is saved before the header moves: a failed
// header update never loses the switch, and the note still lands.
// =====================================================================
async function toggleReplyAs(interaction, threadId) {
  const client = interaction.client;
  noteClient(client);
  if (!openRecordForThread(loadStore(client), threadId)) {
    await interaction.reply({ content: TEXT.replyAsClosed, ephemeral: true }).catch(() => {});
    return;
  }
  const staffId = String(interaction.user.id);
  const name = (interaction.member && interaction.member.displayName) || interaction.user.username;
  let saved = null;
  await mutate(() => {
    const st = loadStore(client);
    const live = recordForThread(st, threadId);
    if (!live) return;
    if (live.replyAs && String(live.replyAs.staffId) === staffId) live.replyAs = null;
    else live.replyAs = { staffId, name };
    saveStore(st);
    saved = live;
  });
  if (!saved) {
    await interaction.reply({ content: TEXT.replyAsClosed, ephemeral: true }).catch(() => {});
    return;
  }
  try {
    const user = await client.users.fetch(saved.userId).catch(() => null);
    let standing = null;
    let standingFailed = false;
    const guild = guildOf(client);
    if (guild) {
      try {
        standing = (require('../store').getMembership(guild.id) || {})[saved.userId] || null;
      } catch (err) {
        standingFailed = true;
        console.error(`${TAG} reply-as standing lookup failed for ${saved.userId}:`, err.message);
      }
    }
    let history = null;
    try { history = historyFor(saved.userId); } catch { history = null; }
    const header = mm().buildHeaderPayload({
      user: {
        id: saved.userId,
        username: user ? user.username : saved.userId,
        avatarUrl: user ? avatarOf(user) : undefined,
      },
      standing,
      standingFailed,
      history,
      showLastClose: true,
    }, [headerRow(threadId, saved)]);
    await interaction.update({ ...header, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`${TAG} reply-as header update failed for ${threadId}:`, err.message);
    await interaction.deferUpdate().catch(() => {});
  }
  const author = dmAuthorFor(saved, staffId) || mm().TEXT.dmAuthor;
  await interaction.followUp({ content: TEXT.replyAsSet(author), ephemeral: true }).catch(() => {});
}

async function handleConversationButton(interaction) {
  const [, action, threadId] = String(interaction.customId || '').split(':');
  if (!canUse(interaction)) {
    await interaction.reply({ content: REUSED.staffOnlyButton, ephemeral: true }).catch(() => {});
    return;
  }
  if (!threadId) return;
  if (action === 'close') return closeFromButton(interaction, threadId);
  if (action === 'notes') return showNotes(interaction, threadId);
  if (action === 'replyas') return toggleReplyAs(interaction, threadId);
}

// =====================================================================
// STAFF START DOOR (Modmail panel's Start button -> modmail:pick ->
// a confirm card naming the pick -> modmail:confirm:<id> opens the
// thread; Member 360's m360:mm:<id> lands here too). Same custom ids
// as before so live panels keep working.
//
// The first-message form that used to follow the pick is gone at
// the owner's word (Dec 26, 2026): an optional form should not stand
// between staff and the thread, so the pick now ends in one confirm
// step and staff type in the thread. handleStartModal below stays
// in place dormant (nothing shows its modal any more); the open
// half both doors share lives in openForStaffStart.
// =====================================================================

// One line standing in the card style, for answers that replace a
// card-style message (a V2 message can only be edited into another
// V2 payload).
function startLinePayload(text) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

// The confirm card: the picked person named, the owner's question,
// and the two buttons. Built in the picker pop-up's own shape so
// the flow reads as one surface.
function startConfirmPayload(member) {
  const m = mm();
  const name = member.displayName || member.user.username;
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${m.TEXT.panelTitle}`));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(m.TEXT.startConfirm(name)));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`modmail:confirm:${member.id}`).setLabel(m.TEXT.startConfirmYes).setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('modmail:cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  ));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${m.TEXT.panelFooter}`));
  // Stored layout (src/layouts); the card is later edited into the
  // started card, so the message style is pinned.
  return layouts.applyLayout(m.LAYOUT.startConfirm,
    { flags: MessageFlags.IsComponentsV2, components: [container], ephemeral: true, allowedMentions: { parse: [] } },
    { editsInPlace: true, slots: { 'Member name': name, 'User ID': String(member.id) } });
}

async function handleStartSelect(interaction) {
  const m = mm();
  if (!canUse(interaction)) {
    await interaction.reply({ content: m.TEXT.staffOnly, ephemeral: true });
    return;
  }
  const targetId = interaction.values && interaction.values[0];
  if (!targetId) return;
  return handleStartForUser(interaction, targetId);
}

// One-shot post-open hooks (Dec 27, 2026): a door that starts a
// conversation on behalf of another surface may register what
// runs when the open lands — the Reminders panel's Start Modmail
// button records its contacted write that way, so the record
// waits for a real open instead of landing on a tap that staff
// might cancel. A hook is keyed by the staff member and the
// person they picked, registered only after this door's own
// staff gate and member fetch pass, and consumed by the confirm
// step below on an opened or already-open outcome — never on a
// failed open. The hook is told which outcome landed ('opened'
// or 'existing'): a door whose write belongs to a real open
// alone stands down on the join (Dec 27, 2026, the owner's
// ruling — a tap that lands on a conversation already standing
// open changes nothing but the answer staff read). A hook
// nobody confirms inside the TTL is pruned
// on the next registration; the confirm card's Cancel carries no
// target id, so a cancelled hook simply ages out, and if the
// same staff member later confirms a start for the same person
// through any door, the registered write runs then — which is
// the outcome the hook exists to record.
const pendingStartHooks = new Map();
const START_HOOK_TTL_MS = 10 * 60 * 1000;

function registerStartHook(staffId, targetId, fn) {
  const now = Date.now();
  for (const [key, hook] of pendingStartHooks) {
    if (now - hook.at > START_HOOK_TTL_MS) pendingStartHooks.delete(key);
  }
  pendingStartHooks.set(`${staffId}:${targetId}`, { fn, at: now });
}

function takeStartHook(staffId, targetId) {
  const key = `${staffId}:${targetId}`;
  const hook = pendingStartHooks.get(key);
  if (!hook) return null;
  pendingStartHooks.delete(key);
  return Date.now() - hook.at <= START_HOOK_TTL_MS ? hook.fn : null;
}

// Run a registered hook after the confirm's own answer has
// landed, telling it the outcome ('opened' or 'existing'): a
// hook's failure is logged, never allowed to break the answer
// staff are reading.
async function runStartHook(interaction, targetId, outcome) {
  const fn = takeStartHook(interaction.user.id, targetId);
  if (!fn) return;
  try {
    await fn(outcome);
  } catch (err) {
    console.error(`${TAG} start hook failed for ${targetId}:`, err.message);
  }
}

// The same landing for a caller that already holds the person:
// the note recall card's Message button (Dec 26, 2026) names its
// member directly instead of picking from a menu. The answer is
// the confirm card either way — never a thread from one press.
// `opts.onOpen` registers a post-open hook (above) for this
// start, called with the outcome ('opened' or 'existing');
// callers that pass none get the door exactly as it stood.
async function handleStartForUser(interaction, targetId, opts = {}) {
  const m = mm();
  if (!canUse(interaction)) {
    await interaction.reply({ content: m.TEXT.staffOnly, ephemeral: true });
    return;
  }
  let member = null;
  try { member = await interaction.guild.members.fetch(targetId); } catch { member = null; }
  if (!member) {
    await interaction.reply({ content: m.TEXT.badUser, ephemeral: true });
    return;
  }
  if (opts && typeof opts.onOpen === 'function' && interaction.user) {
    registerStartHook(interaction.user.id, targetId, opts.onOpen);
  }
  await interaction.reply(startConfirmPayload(member));
}

// The open half of a staff start, shared by the confirm button and
// the dormant form below: one lane, one open, and the outcome named
// as a kind so each door renders its own answer. A failed open
// alerts Bot Health here, as it did on the form's path.
async function openForStaffStart(interaction, member) {
  const userId = member.id;
  const res = await memberLane(userId, () => openConversation(interaction.client, member.user, {
    door: 'staff', openedBy: 'staff', guild: interaction.guild,
  }));
  if (res.existing) return { kind: 'existing', threadId: res.existing.threadId };
  if (!res.thread) {
    await alertHealth(interaction.client, `conversations-open-failed:${userId}`, `Conversations: a staff-started conversation could not be opened for <@${userId}> (user ${userId}). Nothing was sent to the member.`).catch(() => {});
    return { kind: 'failed' };
  }
  if (!res.fresh) return { kind: 'existing', threadId: res.thread.id };
  return { kind: 'opened', thread: res.thread, rec: res.rec };
}

// The confirm button (modmail:confirm:<id>, routed here through the
// modmail button door): open the conversation with nothing typed
// and nothing relayed. Staff type in the thread, as they do today.
async function handleStartConfirm(interaction) {
  const m = mm();
  if (!canUse(interaction)) {
    await interaction.reply({ content: m.TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.customId.split(':')[2];
  if (!userId) {
    await interaction.reply({ content: 'Something went wrong. Try again.', ephemeral: true });
    return;
  }
  let member = null;
  try { member = await interaction.guild.members.fetch(userId); } catch { member = null; }
  if (!member) {
    await interaction.reply({ content: m.TEXT.badUser, ephemeral: true });
    return;
  }
  await interaction.deferUpdate();
  const out = await openForStaffStart(interaction, member);
  if (out.kind === 'existing') {
    await interaction.editReply(startLinePayload(TEXT.startAlreadyOpen(member.user.username, out.threadId)));
    await runStartHook(interaction, userId, 'existing');
    return;
  }
  if (out.kind === 'failed') {
    takeStartHook(interaction.user.id, userId);
    await interaction.editReply({ ...m.buildStartedCardPayload({ username: member.user.username, failed: true, sentFirst: false }) });
    return;
  }
  await interaction.editReply({
    ...m.buildStartedCardPayload({ username: member.user.username, threadId: out.thread.id, sentFirst: false, mirror: null }),
  });
  await runStartHook(interaction, userId, 'opened');
}

// The confirm card's Cancel: the card closes on a plain line and
// nothing opens.
async function handleStartCancel(interaction) {
  const m = mm();
  if (!canUse(interaction)) {
    await interaction.reply({ content: m.TEXT.staffOnly, ephemeral: true });
    return;
  }
  await interaction.update(startLinePayload(m.TEXT.startCancelled));
}

// DORMANT (Dec 26, 2026): the first-message form's submit handler.
// Nothing shows the form any more (the pick answers with the
// confirm card above), so no live route can reach this. It stays in
// place, unedited in behaviour, under the house rule: archive,
// never delete.
async function handleStartModal(interaction) {
  const m = mm();
  if (!canUse(interaction)) {
    await interaction.reply({ content: m.TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.customId.split(':')[2];
  const firstMessage = interaction.fields.getTextInputValue('message');
  if (!userId) {
    await interaction.reply({ content: 'Something went wrong. Try again.', ephemeral: true });
    return;
  }
  let member = null;
  try { member = await interaction.guild.members.fetch(userId); } catch { member = null; }
  if (!member) {
    await interaction.reply({ content: m.TEXT.badUser, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const out = await openForStaffStart(interaction, member);
  if (out.kind === 'existing') {
    await interaction.editReply({ content: TEXT.startAlreadyOpen(member.user.username, out.threadId) });
    return;
  }
  if (out.kind === 'failed') {
    await interaction.editReply({ ...m.buildStartedCardPayload({ username: member.user.username, failed: true, sentFirst: false }) });
    return;
  }
  const res = { thread: out.thread, rec: out.rec };
  // The "//" rule applies here too (fix pass, Dec 20, 2026): only the
  // first message's visible lines reach the member; the whole message,
  // held lines included, is mirrored into the staff-only thread.
  const typed = !!(firstMessage && firstMessage.trim());
  const { visible: firstVisible } = splitStaffOnlyLines(firstMessage);
  const hasFirst = !!firstVisible;
  let mirror = null;
  if (typed && !hasFirst) {
    await res.thread.send({
      ...m.buildStaffThreadPayload({ staffName: interaction.user.username, staffAvatar: avatarOf(interaction.user), text: firstMessage }),
      allowedMentions: { parse: [] },
    }).catch(async () => {
      mirror = 'fallback';
      await res.thread.send({ content: `**${interaction.user.username}:** ${firstMessage}`, allowedMentions: { parse: [] } })
        .catch(() => { mirror = 'missing'; });
    });
  }
  if (hasFirst) {
    try {
      await serial(`t:${res.rec.threadId}`, () => relayToMember(interaction.client, res.rec, firstVisible, {}));
    } catch {
      logLine(userId, res.rec.threadId, 'system', 'A staff message was not delivered to the member (the DM send failed).');
      await res.thread.send({ content: m.TEXT.dmNotDelivered, allowedMentions: { parse: [] } }).catch(() => {});
      await interaction.editReply({ ...m.buildStartedCardPayload({ username: member.user.username, threadId: res.thread.id }, { leadText: m.TEXT.dmFailed }) });
      return;
    }
    logLine(userId, res.rec.threadId, 'staff', firstVisible);
    await res.thread.send({
      ...m.buildStaffThreadPayload({ staffName: interaction.user.username, staffAvatar: avatarOf(interaction.user), text: firstMessage }),
      allowedMentions: { parse: [] },
    }).catch(async () => {
      mirror = 'fallback';
      await res.thread.send({ content: `**${interaction.user.username}:** ${firstMessage}`, allowedMentions: { parse: [] } })
        .catch(() => { mirror = 'missing'; });
    });
  }
  await interaction.editReply({
    ...m.buildStartedCardPayload({ username: member.user.username, threadId: res.thread.id, sentFirst: hasFirst, mirror }),
  });
}

module.exports = {
  SIGNED,
  REUSED,
  TEXT,
  KIND_LABEL,
  STORE_FILE,
  LOG_FILE,
  AUTO_ARCHIVE_MINUTES,
  THREAD_ADD_EXCLUDED_USER_IDS,
  ensureStaffInThread,
  isTestAccount,
  testAccountId,
  loadStore,
  logLine,
  loadLog,
  logAvailable,
  historyFor,
  threadNameFor,
  panelPayload,
  buildKindCard,
  buildOpeningPing,
  buildOpenedDm,
  buildOpenedDmPayload,
  buildClosedDm,
  buildClosedDmPayload,
  isClosedRecord,
  openConversation,
  openFromPanel,
  handleMessage,
  handleDm,
  handleThreadMessage,
  handleConversationButton,
  replyAsLabel,
  dmAuthorFor,
  headerRow,
  handleStartSelect,
  handleStartForUser,
  handleStartConfirm,
  handleStartCancel,
  startConfirmPayload,
  handleStartModal,
  closeFromButton,
  showNotes,
  serial,
};
