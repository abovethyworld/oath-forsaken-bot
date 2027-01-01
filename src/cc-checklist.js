// CC rank-up checklist: persistent embed in #staff-chat tracking in-game
// clan chat rank updates. When the bot promotes a Discord seniority role,
// it adds an entry here. Staff updates the in-game CC manually (no API),
// then hits Done to clear. Hold button for exceptions.
// Built 2026-10-13 (bot idea #12).
//
// WOM entries retired (Dec 3, 2026): the WOM sync cases live on their
// own panel (src/wom-sync/wom-sync-alerts.js). This checklist keeps rank
// entries only; dropWomEntries below clears any leftover WOM-kind
// entries once, from the sync module's first run.
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SeparatorBuilder,
  SlashCommandBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { safeFetch, safeFetchResult, ZAMORAK_RED, isStaff, staffRankOf, isOwner, needChannel, displayNameOf } = require('./utils');
const { atomicWrite } = require('./store');
const { isActionable, buildGoneIndex } = require('./actionable');
const staffCard = require('./staff/staff-card');
const panelHeader = require('./staff/panel-header');
const womGroup = require('./wom-group');

// ---- Fire-time guard (Dec 9, 2026, stale-state batch) ----------------
// Every entry filed here is staff work ordered against a person.
// Before one is filed, the shared guard (src/actionable.js) re-reads
// that person's current state - record, leaver case, live presence -
// so an automation acting on a stale snapshot cannot queue work for
// someone who has since left. This is the choke point: seniority,
// recruit, tickets, role-watch and champions all file through here.
// Removal entries (newRank 'Remove') are exempt by design: their
// whole purpose is a departure. A guard failure allows the entry -
// the guard blocks only on positive evidence of a departure.
async function guardAllows(guild, target, newRank, gone) {
  if (newRank === 'Remove') return true;
  try {
    const r = await isActionable(guild, target, gone ? { gone } : {});
    if (!r.ok) {
      console.log(`[cc-checklist] entry skipped (${r.reason}): ${target.userId || target.rsn || '?'} -> ${newRank}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[cc-checklist] guard failed, entry allowed:', err.message);
    return true;
  }
}

// The new card style (Dec 24, 2026, Surface 3 of the card-style
// run): the panel post stands as a Components V2 message. The same
// checklist card picture sits in a red container; under a divider,
// the same buttons. When the card service is down, the fallback is
// the same words as container text, never an old-style embed. A
// pre-style post cannot take the new style by edit (Discord sets
// the style at creation), so the first refresh after the conversion
// deletes the old post and the new post takes its place and its pin.
const HOUSE_RED = 0xA31621; // the hub's frame red (Surface 1)

// The header picture that stands pinned above the panel (Dec 26,
// 2026, the owner's header set): shipped as a repo asset and kept
// standing by refreshChecklist through the shared header door
// (src/staff/panel-header.js). Its post id rides this module's own
// store as headerPostId, beside messageId. No post stands yet, so
// there is no config seed: the door posts from the art on its
// first pass.
const HEADER_ART_FILE = path.join(__dirname, '..', 'assets', 'cc-checklist', 'CC-Checklist-Header-v1.png');
const HEADER_ART_NAME = 'CC-Checklist-Header-v1.png';

// All IDs from config.json — no hardcoded IDs in this file.
const CC = config.ccChecklist || {};
const STAFF_CHAT_ID = CC.staffChatId;
const CC_THREAD_ID = CC.threadId;
const CC_UPDATER_ROLE_ID = CC.ccUpdaterRoleId;

const RANK_ROLE_IDS = CC.rankRoleIds || {};
const RANK_EMOJIS = CC.rankEmojis || {};

function rankEmoji(rankName) {
  return RANK_EMOJIS[rankName] || '';
}

function rankDisplay(rankName) {
  return `${rankEmoji(rankName)} ${rankName}`;
}

function oldRankDisplay(rankName) {
  // Brand-new members have no old rank; the stored marker is 'None'.
  // Show 'New' instead (ruling 2026-11-21).
  if (!rankName || rankName === 'None') return 'New';
  return rankDisplay(rankName);
}

// A removal entry (the leaver cleanup's "take their CC rank away"
// job) stores the marker 'Remove' as its new rank. It renders as
// the words staff act on, not as a rank name.
function newRankDisplay(newRank) {
  if (newRank === 'Remove') return 'Remove CC rank';
  return rankDisplay(newRank || '');
}

// The target an entry renders. A plain entry names its new rank,
// and so does a staff hold - except the owner's hold (Dec 26,
// 2026): the owner can only wear the key rank in game, so the
// hold names the keys per account instead of the role name. The
// gold key (Owner) goes on the active account, a silver key
// (Deputy Owner) on every other listed account. The stored
// newRank keeps the role name either way - it is the hold's
// identity for the record and the retarget checks - and only
// this wording changes.
function targetDisplayOf(e, links) {
  if (!e || !e.staffHold || !e.ownerHold) return newRankDisplay(e ? e.newRank : '');
  let list = groupAccountListOf(e.userId, links);
  if (!list) list = rsnLinks.rsnListOf(e.userId, links || loadLinks());
  if (!list.length) return 'Gold key (Owner)';
  const main = list.find((x) => x.active) || list[0];
  const alts = list.filter((x) => x !== main);
  let text = `Gold key (Owner) on ${main.rsn}`;
  if (alts.length) text += `, silver key (Deputy Owner) on ${alts.map((x) => x.rsn).join(', ')}`;
  return text;
}

// The RSN recorded on the entry itself at filing time (Dec 14,
// 2026). A leaver's entry is filed AFTER their link is parked in
// the cleanup case, so the live link lookup in whoOf finds nothing
// for exactly the entries that most need naming; the filing flow
// stamps the RSN it snapshot into the case onto the entry, and the
// render falls back to it whenever the live link has none.
function filedRsnOf(e) {
  const rsn = e && typeof e.filedRsn === 'string' ? e.filedRsn.trim() : '';
  return rsn || null;
}

// The accounts a staff hold covers (Dec 26, 2026): the person's
// linked accounts that stand in the Wise Old Man group. The
// group's accounts are the active staff accounts; a linked
// account outside the group is not the clan chat's rank work
// and stays off the hold. Matching is the shared RSN fold, the
// same way the rest of the bot matches names. Returns the
// filtered [{ rsn, active }] list - empty when no linked account
// stands in the group - or null when the group list cannot be
// read: an unreadable list judges nobody (the B-12 rule), and
// the caller falls back to the full linked list.
function groupAccountListOf(userId, links) {
  const names = womGroup.loadGroupNames();
  if (!names) return null;
  const group = new Set(names.map((n) => rsnLinks.normRsnName(n)).filter(Boolean));
  return rsnLinks.rsnListOf(userId, links || loadLinks())
    .filter((x) => group.has(rsnLinks.normRsnName(x.rsn)));
}

// The RSN text an entry renders: the person's FULL linked list
// (the shared render in src/rsn-links.js - every linked name,
// active first and marked), because the rank work on an entry
// covers every in-game account the person has (Dec 23, 2026: an
// active-only bracket hid Marc's Hoadraeus and imHCIMmortal and
// Kenna's Laviella from the staff doing the rank change). The live
// link is the first source; a departed person's list comes from
// their open leaver case, where the link is parked; the RSN
// recorded at filing time is the last fallback, for entries that
// hold nothing else.
// A staff hold is the one exception (Dec 26, 2026): its list is
// the group accounts only (groupAccountListOf above), read live
// at render, so an account joining or leaving the group flows
// through on the next panel refresh. No in-group accounts render
// as no list at all; the hold itself still stands.
function listTextOf(e, links) {
  if (!e || !e.userId) return filedRsnOf(e);
  if (e.staffHold) {
    const inGroup = groupAccountListOf(e.userId, links);
    if (inGroup) return rsnLinks.formatRsnList(inGroup);
  }
  const live = rsnLinks.rsnListTextOf(e.userId, links || loadLinks());
  if (live) return live;
  const fromCase = rsnLinks.formatRsnList(caseIdentityOf(e.userId).list);
  if (fromCase) return fromCase;
  return filedRsnOf(e);
}

// Who an entry is about. A userId entry renders the member's server
// display name as plain text alongside the mention (Dec 12, 2026,
// the owner's ruling): a phone client that cannot resolve the mention
// shows @unknown-user, but the line still names the person. The name
// is recorded on the entry at filing time and refreshed by the
// resolution reconcile in refreshChecklist. A userId entry with an
// RSN link prints the full linked list in brackets after the
// mention; with no live link it prints the parked case list, then
// the RSN recorded at filing time.
// `links` is the loaded link map; whoOf loads it when not given.
// An entry whose member no longer resolves (flagged `unresolvable`
// by the reconcile) falls back to a recorded name - the stored
// display name, else the RSN as the name, else the raw ID as text -
// so it never renders as a bare mention with no name.
// An RSN entry (a winner with no linked Discord account) renders
// the RSN text and says so.
function whoOf(e, links) {
  if (e.userId) {
    const rsn = listTextOf(e, links);
    const rawName = typeof e.name === 'string' && e.name.trim() ? e.name.trim() : null;
    // One bracket group per row (Dec 23, 2026), the shared rule
    // in src/rsn-links.js: when the list bracket follows, the
    // recorded name's own trailing brackets come off first.
    const name = rawName && rsn ? rsnLinks.nameForList(rawName) : rawName;
    if (name) return `**${name}** <@${e.userId}>${rsn ? ` [${rsn}]` : ''}`;
    if (e.unresolvable) {
      if (rsn) return `**${rsn}** <@${e.userId}>`;
      return `**${e.userId}**`;
    }
    return rsn ? `<@${e.userId}> [${rsn}]` : `<@${e.userId}>`;
  }
  return `**${e.rsn}** (no Discord account linked)`;
}

// Resolve a member for the name / resolution bookkeeping, the same
// three-state shape as actionable.presenceOf: 'ok' with the member,
// 'gone' only on positive evidence (an Unknown Member answer), and
// 'unknown' when nothing can be told (no accessor, transient error) -
// callers leave recorded state untouched on 'unknown', so a Discord
// blip never flags a healthy entry or drops a recorded name.
async function resolveMember(guild, userId) {
  if (!guild || !guild.members) return { state: 'unknown', member: null };
  const cache = guild.members.cache;
  if (cache && typeof cache.get === 'function') {
    const m = cache.get(userId);
    if (m) return { state: 'ok', member: m };
  }
  if (typeof guild.members.fetch !== 'function') return { state: 'unknown', member: null };
  try {
    const m = await guild.members.fetch(userId);
    return m ? { state: 'ok', member: m } : { state: 'gone', member: null };
  } catch (err) {
    if (err && err.code === 10007) return { state: 'gone', member: null };
    return { state: 'unknown', member: null };
  }
}

// The links reader, the active-RSN rule and the name fold are
// shared now (src/rsn-links.js); these names stay for this module's
// callers. A corrupt links file quarantines and alerts there
// instead of reading as "nobody is linked".
const rsnLinks = require('./rsn-links');
const layouts = require('./layouts');

// The test-account door, read lazily the way needs-attention.js
// reads it (the conversations engine owns the one read of the
// canary ID). A test account's entry still files and stands on
// the panel; its filing just never pings the CC Updaters
// (Dec 26, 2026: test runs ping nobody, on any path).
let isTestAccountDoor = null;
function isTestAccount(userId) {
  if (!isTestAccountDoor) {
    try { isTestAccountDoor = require('./conversations/conversations').isTestAccount; } catch { isTestAccountDoor = () => false; }
  }
  return isTestAccountDoor(userId);
}

// The Discord user a filed RSN belongs to, through the link
// store, or null when the name is unlinked. The fold is the
// store's own (rsnKey), so the lookup can never disagree with
// the links themselves.
function userIdForRsn(rsn) {
  const key = rsnKey(rsn);
  if (!key) return null;
  const links = loadLinks();
  for (const [userId, rec] of Object.entries(links || {})) {
    const names = rec && Array.isArray(rec.rsns) ? rec.rsns : (rec && rec.rsn ? [rec.rsn] : []);
    if (names.some((n) => rsnKey(n) === key)) return userId;
  }
  return null;
}
function loadLinks() { return rsnLinks.loadLinksSafe(); }
function activeRsnOf(userId, links) { return rsnLinks.activeRsnOf(userId, links); }
// RSN key for RSN-entry dedupe; the shared name fold.
function rsnKey(rsn) { return rsnLinks.normRsnName(rsn); }

// The open leaver cases, read through the Leavers service:
// leaver-cleanup owns the case store and exports loadCases().
// The require is lazy, at call time: leaver-cleanup files its
// entries through this module at load time, so a top-level
// require from here would close a cycle and hand it a
// half-built module. Read-only: this module never writes the
// case store.
function loadCasesSnapshot() {
  try {
    const d = require('./leavers/leaver-cleanup').loadCases();
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  } catch { return {}; }
}

// The identity an open leaver case recorded for one person: the
// display name and RSN list from the snapshot taken when the case
// opened (Dec 14, 2026). This is the fallback for entries about
// people who have left: their live link is parked inside the case,
// so the case is the only place their name and RSNs still live.
// The case's `user <id>` placeholder (recorded when no member
// object was at hand) is NOT a name and reads as none. The list is
// the FULL parked list (the shared rsn-links shape, active first
// and flagged), never just the active name: a removal entry's work
// covers every account the person had. `rsn` stays the single
// preferred name (the parked link's active, else the first) for
// the callers that stamp one name onto a record.
function caseIdentityOf(userId) {
  const c = loadCasesSnapshot()[String(userId)];
  if (!c || typeof c !== 'object') return { name: null, rsn: null, list: [] };
  let name = typeof c.name === 'string' ? c.name.replace(/[*`]/g, '').trim() : '';
  if (!name || name === `user ${userId}`) name = null;
  const link = c.priorLink && typeof c.priorLink === 'object' ? c.priorLink : null;
  const linkRsns = link && Array.isArray(link.rsns)
    ? link.rsns.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim())
    : [];
  let rsn = null;
  if (link && typeof link.active === 'string' && linkRsns.includes(link.active)) rsn = link.active;
  else if (linkRsns.length) rsn = linkRsns[0];
  const caseRsns = (Array.isArray(c.rsns) ? c.rsns : [])
    .filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim());
  if (!rsn && caseRsns.length) rsn = caseRsns[0];
  let list = link ? rsnLinks.rsnListOfEntry(link) : [];
  if (!list.length && caseRsns.length) {
    list = caseRsns.map((r) => ({ rsn: r, active: r === rsn }));
  }
  return { name, rsn, list };
}
const DATA_FILE = path.join(__dirname, '..', 'data', 'cc-checklist.json');

// Last cleared entries, kept in memory for the Undo button on the
// "Cleared" reply (ruling 2026-11-21). Keyed by entry id; gone on a
// bot restart, which is fine - the reply carrying the button is gone
// from view by then in practice.
const lastCleared = new Map();

function entryId(e) {
  return `${e.userId}:${e.newRank}:${e.at}`;
}

function load() {
  // B20: a corrupt file is moved aside and Bot Health told, never read as empty and saved over.
  const data = require('./store').loadJsonSafe(DATA_FILE, () => ({ entries: [], messageId: null, howToMessageId: null, page: 0 }), (d) => d && typeof d === 'object');
  for (const e of data.entries || []) {
    if (!e.id) e.id = entryId(e);
  }
  return data;
}

// The staff rank hold records (Dec 26, 2026): { userId: { rank,
// confirmedAt } }, riding in this store because the checklist
// module is their only writer. load() returns the stored shape
// untouched (the sqlite contract tests deep-compare it), so the
// hold writers ensure the field exists on their own copy.
function ensureStaffHolds(data) {
  if (!data.staffHolds || typeof data.staffHolds !== 'object' || Array.isArray(data.staffHolds)) data.staffHolds = {};
  return data.staffHolds;
}

// Read-only snapshot of the checklist store for queue consumers
// (the Staff Hub counts): a plain read that never quarantines or
// rewrites the file, unlike load(). Null when the file is missing
// or unreadable, so the consumer shows the queue unavailable.
function loadSnapshot() {
  // Stage 5: the read goes through the store's plain snapshot read
  // so it follows STORE_BACKEND like every other door; in json mode
  // it is the same plain file read as before.
  const raw = require('./store').loadJsonPlain(DATA_FILE, () => null);
  return raw && typeof raw === 'object' ? raw : null;
}

function save(data) {
  atomicWrite(DATA_FILE, data);
}

const PER_PAGE = 5;

function buildEmbed(entries, page) {
  const embed = new EmbedBuilder()
    .setTitle('\u26e7 CC Rank Checklist \u26e7')
    .setColor(ZAMORAK_RED);

  if (entries.length === 0) {
    embed.setDescription('\u26e7 All Caught Up. No Pending In-Game Rank Updates.');
    return embed;
  }

  const totalPages = Math.ceil(entries.length / PER_PAGE);
  const start = page * PER_PAGE;
  const pageEntries = entries.slice(start, start + PER_PAGE);

  const links = loadLinks();
  const lines = pageEntries.map((e, i) => {
    const num = start + i + 1;
    const holdTag = e.held ? ' \u23f8\ufe0f **HELD**' : '';
    return `**${num}.** ${whoOf(e, links)} - ${oldRankDisplay(e.oldRank)} \u2192 **${targetDisplayOf(e, links)}**${holdTag}\n\u26e7 <t:${e.at}:R>`;
  });

  let desc = lines.join('\n\n');
  embed.setDescription(desc);

  let footer = 'Update their in-game clan chat rank, then hit \u2705. \u23f8\ufe0f holds an entry. Clear All clears the list.';
  if (totalPages > 1) {
    footer += ` Page ${page + 1} of ${totalPages} (${entries.length} total).`;
  }
  embed.setFooter({ text: footer });
  return embed;
}

// The card form of the checklist (Dec 19, 2026): the same
// page of entries as a picture. Rank names ride plain (the card
// font carries no rank emojis), entries carry the numbers the
// check and hold buttons use, and a held entry says so.
function plainRank(display) {
  return String(display || '').replace(/<:[^>]+>\s*/g, '').trim();
}

function buildCard(entries, page, now) {
  const totalPages = Math.ceil(entries.length / PER_PAGE);
  const start = page * PER_PAGE;
  const pageEntries = entries.slice(start, start + PER_PAGE);
  const links = loadLinks();
  const items = pageEntries.map((e, i) => {
    const rsn = e.userId ? listTextOf(e, links) : filedRsnOf(e);
    const name = staffCard.cleanWho(e.name, rsn);
    const date = staffCard.longDay((e.at || 0) * 1000);
    const facts = `${plainRank(oldRankDisplay(e.oldRank))} to ${plainRank(targetDisplayOf(e, links))}`
      + `${date ? `, ${date}` : ''}${e.held ? ' · HELD' : ''}`;
    const waited = staffCard.fmtWaited(now - (e.at || 0) * 1000);
    // The card draws the real rank icons beside the rank names
    // (Dec 20, 2026): the renderer pastes assets/rank-icons
    // slugs from this line; facts keep the plain text for the embed
    // fallback and the card-down path.
    const slug = (rank) => (rank ? String(rank).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') : null);
    const rankLine = {
      old: e.oldRank && e.oldRank !== 'None' ? slug(e.oldRank) : null,
      oldName: plainRank(oldRankDisplay(e.oldRank)),
      // The owner's hold targets the key ranks, not a rank icon:
      // no slug, the wording in newName carries it.
      new: e.staffHold && e.ownerHold ? null : (e.newRank && e.newRank !== 'Remove' ? slug(e.newRank) : null),
      newName: plainRank(targetDisplayOf(e, links)),
      tail: `${date ? `, ${date}` : ''}${e.held ? ' \u00b7 HELD' : ''}`,
    };
    return {
      name: `${start + i + 1}. ${name}`,
      facts,
      rankLine,
      chip: waited ? { text: `Waiting ${waited}`, tone: staffCard.toneForAge(now - (e.at || 0) * 1000) } : null,
    };
  });
  const verdict = entries.length
    ? `${entries.length} Rank Change${entries.length === 1 ? '' : 's'} Waiting.${totalPages > 1 ? ` Page ${page + 1} of ${totalPages}.` : ''}`
    : 'All Caught Up. No Pending In-Game Rank Updates.';
  return {
    title: 'CC Rank Checklist',
    verdict,
    // The rank sheet stacks on top of this card inside the one
    // picture (Dec 20, 2026: "Put one card on top of each
    // other"); the renderer pastes assets/cc-rank-sheet.png above
    // the checklist when this names it.
    topSheet: 'cc-rank-sheet',
    sections: [items.length
      ? { title: 'Waiting', groups: [{ entries: items }] }
      : { title: 'Waiting', calm: 'All Caught Up. No Pending In-Game Rank Updates.' }],
    refreshedText: 'CC Rank Checklist panel',
    footer: 'Update their in-game rank, then tap the check button.',
  };
}

function buildButtons(entries, page) {
  if (entries.length === 0) return [];
  const totalPages = Math.ceil(entries.length / PER_PAGE);
  const start = page * PER_PAGE;
  const pageEntries = entries.slice(start, start + PER_PAGE);
  const links = loadLinks();

  // Named per-person buttons (Dec 24, 2026, the house style):
  // the person's name on the button itself, the same name the
  // card row prints, on both the Done and the Hold button. The
  // emoji carries which action the button is; both buttons wear
  // grey since the owner's Dec 27, 2026 colour ruling (the Done
  // button's green is gone).
  const doneRow = new ActionRowBuilder();
  const holdRow = new ActionRowBuilder();
  for (let i = 0; i < pageEntries.length; i++) {
    const e = pageEntries[i];
    const rsn = e.userId ? listTextOf(e, links) : filedRsnOf(e);
    const name = String(staffCard.cleanWho(e.name, rsn) || '').slice(0, 80) || `${start + i + 1}`;
    doneRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`cc:done:${e.id}`)
        .setLabel(name)
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('\u2705')
    );
    holdRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`cc:hold:${e.id}`)
        .setLabel(name)
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('\u23f8\ufe0f')
    );
  }

  const rows = [doneRow, holdRow];

  // Navigation + clear row
  const navRow = new ActionRowBuilder();
  if (totalPages > 1) {
    navRow.addComponents(
      new ButtonBuilder()
        .setCustomId('cc:prev')
        .setLabel('Prev')
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('\u25c0\ufe0f')
        .setDisabled(page === 0),
      new ButtonBuilder()
        .setCustomId('cc:next')
        .setLabel('Next')
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('\u25b6\ufe0f')
        .setDisabled(page >= totalPages - 1)
    );
  }
  navRow.addComponents(
    new ButtonBuilder()
      .setCustomId('cc:clearall')
      .setLabel('Clear All')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('🗑️')
  );
  rows.push(navRow);

  return rows;
}

// The panel post in the new card style: one red container holding
// the card picture (or, when the card service is down, the panel's
// words as text), a divider, then the button rows. buildEmbed stays
// the words' single source; the fallback text is its title,
// description and footer, word for word.
function buildPayload(entries, page, files) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (files) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL('attachment://cc-checklist.png').setDescription('CC Rank Checklist'),
    ));
  } else {
    const embed = buildEmbed(entries, page).toJSON();
    const parts = [`## ${embed.title}`, embed.description];
    if (embed.footer && embed.footer.text) parts.push(embed.footer.text);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.join('\n\n')));
  }
  const rows = buildButtons(entries, page);
  if (rows.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...rows);
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    files: files || [],
    components: [container],
    allowedMentions: { parse: [] },
  };
}

// B13: the checklist thread is fetched (archived threads are not in the
// cache after a restart), unarchived, and reported to Bot Health if gone.
function getChecklistThread(guild) {
  return needChannel(guild.client, CC_THREAD_ID, 'cc-checklist thread');
}

// ---- CC Updater thread membership: the bot adds NOBODY (Dec 26, 2026) --
// The Dec 11, 2026 step that added every CC Updater role holder to
// the checklist thread before a filing ping is REMOVED, by the
// owner's ruling: adding a person to a thread they have not joined
// makes Discord write a member-add system post in the thread, and
// nobody can delete those posts. (The old note here claimed an add
// "posts nothing and pings no one"; that was wrong for anyone who
// had never opened the thread.) The filing ping still goes out by
// CC Updater role mention, the shape it always carried. Discord
// only delivers a thread role mention to people who have joined
// the thread, so an updater joins by opening the thread, which
// writes nothing. The bot never adds anyone to this thread.

// ---- Entry resolution check (Dec 12, 2026, the owner's ask) ------------
// Rides refreshChecklist - the pass that already runs at boot, on
// every filing / clear / hold, and inside the daily seniority and
// leaver flows - so no new timer exists for it. For every OPEN entry
// with a userId it asks the guild whether the member still resolves:
// - resolves: the recorded display name refreshes, and a stale
//   unresolvable flag (a rejoin) clears.
// - provably gone (Unknown Member): the entry is flagged
//   `unresolvable` - whoOf then renders the recorded name fallback -
//   and ONE line posts to Bot Health naming the entry, so staff see
//   it instead of discovering an @unknown-user on the panel. The
//   flag is stored on the entry, so the post fires once per
//   unresolvable spell, never once per pass; a rejoin clears it and
//   a later departure flags (and posts) again.
// - cannot tell (transient error): the entry is left exactly as it
//   was.
// The check never clears or edits an entry's work state - flagging
// only; clearing stays a staff action. Never throws.
// The mutations follow the file's lost-update rule (N4): resolutions
// are gathered with awaits first, then applied in a fresh
// load -> mutate -> save stretch with no await inside it.
async function reconcileEntryResolution(guild) {
  try {
    if (!guild || !guild.members) return;
    const snapshot = load();
    const targets = (snapshot.entries || []).filter((e) => e.userId);
    if (!targets.length) return;
    const links = loadLinks();
    const results = new Map();
    for (const e of targets) {
      results.set(e.id, await resolveMember(guild, e.userId));
    }
    const fresh = load();
    let changed = false;
    const toAlert = [];
    for (const e of fresh.entries || []) {
      if (!e.userId) continue;
      const res = results.get(e.id);
      if (!res) continue;
      if (res.state === 'ok') {
        const dn = displayNameOf(res.member);
        if (dn && e.name !== dn) { e.name = dn; changed = true; }
        if (e.unresolvable) { delete e.unresolvable; changed = true; }
        if (e.resolveAlerted) { delete e.resolveAlerted; changed = true; }
      } else if (res.state === 'gone') {
        // Heal the recorded identity from the open leaver case
        // (Dec 14, 2026): a leaver's entry is filed after their
        // link is parked, so an entry filed before the filing flow
        // carried the snapshot - or one whose snapshot was missed -
        // can hold no name and no RSN, and the panel line falls
        // back to the raw user ID, which tells a CC Updater
        // nothing. The case snapshot is the record of who they
        // were; fill only what the entry lacks, never overwrite a
        // name recorded while the member was here.
        const ident = caseIdentityOf(e.userId);
        if (!e.name && ident.name) { e.name = ident.name; changed = true; }
        if (!filedRsnOf(e) && ident.rsn) { e.filedRsn = ident.rsn; changed = true; }
        if (!e.unresolvable) { e.unresolvable = true; changed = true; }
        if (!e.resolveAlerted) toAlert.push(e);
      }
    }
    if (changed) save(fresh);
    // Bot Health posts land after the save, one per newly flagged
    // entry; the entry is stamped resolveAlerted only when a post
    // actually went out, so a failed post retries on the next pass
    // instead of being swallowed.
    for (const e of toAlert) {
      const rsn = listTextOf(e, links);
      const alertName = e.name && rsn ? rsnLinks.nameForList(e.name) : e.name;
      const who = alertName
        ? `**${alertName}**${rsn ? ` [${rsn}]` : ''}`
        : (rsn ? `**${rsn}**` : `**${e.userId}**`);
      const sent = await require('./bot-health').alertHealth(
        guild.client,
        `cc-unresolvable:${e.id}`,
        `CC checklist entry no longer resolves: ${who} - ${oldRankDisplay(e.oldRank)} → **${targetDisplayOf(e, links)}**. The member has left the server; the entry is still open and the panel shows the recorded name.`
      ).catch(() => false);
      if (sent) {
        const d2 = load();
        const cur = (d2.entries || []).find((x) => x.id === e.id);
        if (cur && !cur.resolveAlerted) { cur.resolveAlerted = true; save(d2); }
      }
    }
  } catch (err) {
    console.error('[cc-checklist] resolution reconcile failed:', err.message);
  }
}

// ---- The how-to (Dec 24, 2026 pair; removed Dec 25, 2026) --------------
// The checklist post and the "How to Use the CC Checklist" post
// landed as a pair from Dec 24, 2026 (the two sent at the same
// time, the how-to immediately after the checklist, the panel
// record tracking both ids). The owner reversed that the next
// night: the how-to is standing information with no staff action
// on it, the CC Updaters who run the flow know it, and a working
// thread holds work - so the how-to comes out and the checklist
// post stands alone. Every refresh now takes a standing how-to
// down (the tracked id, and any copy the thread scan recognises
// by its words) and clears the record's howToMessageId; no pass
// posts one again.
//
// THE HOW-TO'S WORDS ARE FROZEN: the title, body, and colour
// below are the standing card's, read from the live post
// (1585850275405758588, the plain embed copy that stood under the
// converted checklist post 1585838724632154323 in the checklist
// thread). They stay as the recognition shape the take-down scan
// matches on. Do not rewrite a word.
const HOWTO_TITLE = '⛧ How to Use the CC Checklist ⛧';
const HOWTO_COLOR = 0x6B080E;
// The ping line names the CC Updater role through the config
// constant (the id-lint rule: no raw IDs in this file); the rendered
// words are the frozen words, byte for byte.
const HOWTO_DESCRIPTION = `When someone ranks up in Discord, they get added here automatically.\n\n**What to do:**\n⛧ Update their rank in the in-game clan chat\n⛧ Press the ✅ button with their number\n\n**Buttons:**\n✅ - Done, you updated them in-game\n⏸️ - Hold, skip this one for now\n◀️ ▶️ - Flip through pages\n🗑️ Clear All - Wipe the whole list (asks first)\n\n**Pings:**\n<@&${CC_UPDATER_ROLE_ID}> gets pinged when someone is added. The ping deletes itself when you press ✅.`;

// The payload builder stays as the record of the frozen words
// (the take-down scan recognises a standing copy by them);
// nothing posts it any more (Dec 25, 2026 ruling).
function buildHowToPayload() {
  const embed = new EmbedBuilder()
    .setTitle(HOWTO_TITLE)
    .setDescription(HOWTO_DESCRIPTION)
    .setColor(HOWTO_COLOR);
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

// A message is the how-to post when its one embed carries the frozen
// title, body, and colour. This is how a standing how-to is told from
// any other post in the thread (the adoption scan below, and the
// replace pass's take-down of untracked copies).
function isHowToMessage(msg) {
  if (!msg || !Array.isArray(msg.embeds) || msg.embeds.length !== 1) return false;
  const e = msg.embeds[0];
  const j = e && typeof e.toJSON === 'function' ? e.toJSON() : e;
  return !!j && j.title === HOWTO_TITLE && j.description === HOWTO_DESCRIPTION && j.color === HOWTO_COLOR;
}

// The messages in a fetch result, whatever shape the caller got: a
// discord.js Collection, a Map, an array, or (in test fakes) a single
// message or nothing usable, which reads as no messages.
function fetchedMessages(coll) {
  if (!coll) return [];
  if (Array.isArray(coll)) return coll;
  if (typeof coll.values === 'function') return [...coll.values()];
  return [];
}

// Best-effort scan of the thread's recent posts for how-to copies.
// A failed scan reads as no copies found: the tracked id is still
// taken down, and a scan failure never blocks the refresh.
async function findHowToMessages(channel) {
  try {
    const coll = await channel.messages.fetch({ limit: 50 });
    return fetchedMessages(coll).filter(isHowToMessage);
  } catch {
    return [];
  }
}

// Take every standing how-to out of the thread (Dec 25, 2026
// ruling): the tracked id from the panel record and any copy the
// content scan recognises, tracked or not. The record's
// howToMessageId clears, so the field reads null from here on.
// Best-effort by design: a failed delete is logged and the next
// refresh retries; the take-down never blocks the panel pass.
async function removeHowToPosts(channel) {
  try {
    const data = load();
    const ids = new Set();
    if (data.howToMessageId) ids.add(String(data.howToMessageId));
    for (const m of await findHowToMessages(channel)) ids.add(String(m.id));
    for (const id of ids) {
      if (data.messageId && id === String(data.messageId)) continue;
      const old = await safeFetch(channel.messages.fetch(id), 'cc-checklist how-to take-down');
      if (old) await old.delete().catch((e) => console.error('[cc-checklist] how-to delete failed:', e.message));
    }
    if (data.howToMessageId) {
      const fresh = load();
      if (fresh.howToMessageId) { fresh.howToMessageId = null; save(fresh); }
    }
  } catch (err) {
    console.error('[cc-checklist] how-to take-down failed:', err.message);
  }
}

// Returns true when the panel was actually refreshed (edited or
// posted), false when it was skipped - the Owner Controls Repost
// panels summary reads the result, and an undefined return made
// every skipped refresh report as OK (Dec 15, 2026, review B17).
async function refreshChecklist(guild) {
  await reconcileEntryResolution(guild);
  const channel = await getChecklistThread(guild);
  if (!channel) return false;
  // The how-to comes out of the working thread (Dec 25, 2026
  // ruling): every refresh takes any standing copy down first,
  // so the panel pass below always works in a thread that holds
  // only checklist work.
  await removeHowToPosts(channel);
  const data = load();

  // The header post is ensured before the panel pass (the settled
  // panels' order): adopted untouched when it stands, posted from
  // the shipped art when it is missing, pinned either way. A
  // transient header fetch ends the pass with nothing posted, the
  // modmail panel's rule, so a rough pass never stacks a duplicate
  // of either post. When the header had to be posted it lands
  // below the standing panel, so the panel re-posts under it
  // below; the same re-post is owed when the standing header is
  // newer than the panel post.
  const header = await panelHeader.ensurePanelHeader({
    channel,
    botId: guild && guild.client && guild.client.user && guild.client.user.id,
    tag: 'cc-checklist',
    artFile: HEADER_ART_FILE,
    artName: HEADER_ART_NAME,
    headerPostId: data.headerPostId || null,
    panelPostId: data.messageId || null,
    recordHeaderPostId: (id) => { const f = load(); f.headerPostId = id; save(f); },
  });
  if (header.unknown) return false;

  // Clamp the saved page into range so a stale page value cannot render a blank panel
  const totalPages = Math.ceil(data.entries.length / PER_PAGE);
  const page = Math.min(Math.max(0, data.page || 0), Math.max(0, totalPages - 1));
  const files = await staffCard.cardFiles('cc-checklist.png', buildCard(data.entries, page, Date.now()));
  // The owner's stored layout (src/layouts) posts in place of the
  // built-in frame when one stands and passes the payload check;
  // the per-entry and paging rows stay live.
  const payload = layouts.applyPanelLayout('CC Rank Checklist', buildPayload(data.entries, page, files), { liveRows: ['cc:'] });

  try {
    let pinNew = false;
    if (data.messageId) {
      const res = await safeFetchResult(channel.messages.fetch(data.messageId), 'cc-checklist refresh');
      if (res.error && !res.gone) {
        // Temporary Discord error (not 10008): skip this refresh rather than post a duplicate panel.
        console.warn('[cc-checklist] refresh skipped (fetch failed, not Unknown Message).');
        return false;
      }
      if (res.value) {
        // Conversion (Dec 24, 2026): a pre-style post cannot take
        // the new card style by edit, so the first refresh that
        // finds one deletes it and the fresh post below takes its
        // place and its pin. A message whose flags cannot be read
        // is left to the plain edit path. A failed delete posts
        // nothing: the next refresh retries rather than duplicating
        // the panel. The header ordering rule rides the same
        // re-post: a header posted this pass, or standing below
        // the panel, puts the fresh panel under the header (and
        // pins it, so the pair stands pinned in order).
        const preStyle = res.value.flags && typeof res.value.flags.has === 'function'
          && !res.value.flags.has(MessageFlags.IsComponentsV2);
        const outOfOrder = panelHeader.headerBelowPanel(header.msg, res.value);
        if (!preStyle && !header.posted && !outOfOrder) {
          await res.value.edit(payload).catch((e) => console.error("[cc-checklist.js] Non-fatal error:", e.message));
          return true;
        }
        pinNew = (header.posted || outOfOrder) ? true : !!res.value.pinned;
        try {
          await res.value.delete();
        } catch (err) {
          console.error('[cc-checklist] old post delete failed:', err.message);
          return false;
        }
      }
    }
    // No existing message (or the pre-style post was just
    // deleted): the checklist post lands alone (Dec 25, 2026 -
    // the how-to pair is retired; removeHowToPosts above already
    // took any standing how-to down, and no new one posts).
    const msg = await channel.send(payload);
    // Reload before saving so entry changes made during the send are not clobbered
    const fresh = load();
    fresh.messageId = msg.id;
    fresh.howToMessageId = null;
    save(fresh);
    if (pinNew) {
      // The pin goes through the shared header door's pin, so the
      // pin notice it causes is deleted in the same pass (the
      // settled panels' habit; the bot-wide pin watcher is the
      // backstop, not the plan).
      await panelHeader.pinAndCleanPinNotice(channel, msg,
        guild && guild.client && guild.client.user && guild.client.user.id, 'cc-checklist');
    }
    return true;
  } catch (err) {
    console.error('CC checklist refresh failed:', err.message);
    return false;
  }
}

async function addEntry(guild, userId, oldRank, newRank, filed, opts = {}) {
  const normalizedOld = oldRank || 'None';
  // The guard runs BEFORE load() (fix pass, N4): no await may sit
  // between load() and save() below, or a Done tap / leaver sweep
  // landing during the guard's presence fetch is overwritten by
  // this older snapshot and the cleared entry reappears.
  if (!(await guardAllows(guild, { userId }, newRank))) return;
  // Record the member's display name on the entry (Dec 12, 2026), so
  // the line names them even when a client cannot resolve the
  // mention. Resolved here, before load(), per the same N4 rule.
  const res = await resolveMember(guild, userId);
  const entryName = res.state === 'ok' ? displayNameOf(res.member) : null;
  // Filing snapshot (Dec 14, 2026): a caller filing for someone who
  // has already left (the leaver cleanup's Remove entry) passes the
  // identity it snapshot into the case - { name, rsn } - because
  // the member no longer resolves and the live link is parked, so
  // neither source above can name them. A live-resolved name always
  // wins over the snapshot; the snapshot RSN is recorded either
  // way, as the render's fallback once the link is gone.
  const filedName = !entryName && filed && typeof filed.name === 'string'
    ? filed.name.replace(/[*`]/g, '').trim()
    : '';
  const filedRsn = filed && typeof filed.rsn === 'string' ? filed.rsn.trim() : '';
  // Staff rank hold (Dec 26, 2026): a ladder filing for someone
  // holding a staff role never lands as a ladder entry - their
  // clan chat rank is their staff rank, so the filing becomes
  // the hold instead. This is the choke point: seniority,
  // recruit, tickets, role-watch and the leaver restore all file
  // through here. Title work is not a ladder filing and passes
  // through untouched (a title grant's newRank is the title; a
  // title removal carries a winner-kind oldRank).
  if (res.state === 'ok' && res.member && LADDER_RANK_NAMES.has(newRank)
    && !WINNER_KIND_RANKS.includes(normalizedOld)) {
    const staffRank = staffRankOf(res.member);
    if (staffRank) {
      await reconcileStaffHolds(guild, [{ userId, staffRank, oldRank: normalizedOld, ownerHold: isOwner(res.member) }]);
      return;
    }
  }
  const data = load();
  // Don't add duplicates
  if (data.entries.some(e => e.userId === userId && e.newRank === newRank)) return;
  const at = Math.floor(Date.now() / 1000);
  const entry = {
    id: `${userId}:${newRank}:${at}`,
    userId,
    oldRank: normalizedOld,
    newRank,
    at,
    held: false,
  };
  if (entryName) entry.name = entryName;
  else if (filedName) entry.name = filedName;
  if (filedRsn) entry.filedRsn = filedRsn;
  data.entries.push(entry);
  save(data);
  await refreshChecklist(guild);
  // Ping CC Updaters about the new entry. Seniority rank filings pass
  // { ping: false } (Dec 22, 2026): a rank-up entry waits on the
  // panel like any other, it just does not ping for attention.
  if (opts && opts.ping === false) return;
  // A test account's entry files the same way and pings nobody
  // (Dec 26, 2026).
  if (isTestAccount(userId)) return;
  try {
    const channel = await getChecklistThread(guild);
    if (channel) {
      const pingMsg = await channel.send({
        content: `<@&${CC_UPDATER_ROLE_ID}> New CC update needed: ${whoOf(entry)} - ${oldRankDisplay(normalizedOld)} → **${newRankDisplay(newRank)}**`,
        allowedMentions: { roles: [CC_UPDATER_ROLE_ID] },
      }).catch((e) => { console.error('[cc-checklist] Ping send failed:', e.message); return null; });
      if (pingMsg) {
        // Store ping message ID on the entry for cleanup
        const d2 = load();
        const entry = d2.entries.find(e => e.userId === userId && e.oldRank === normalizedOld && e.newRank === newRank && !e.pingMsgId);
        if (entry) {
          entry.pingMsgId = pingMsg.id;
          save(d2);
        }
      }
    }
  } catch (e) { console.error('[cc-checklist] Ping flow failed (entry saved, CC Updaters may not be pinged):', e.message); }
}

// RSN entry: the same job for a winner with no linked Discord account
// (the in-game title is set by RSN). Stores the RSN instead of a userId;
// buttons, done and hold work off the entry id like any other entry.
// Dedupe is on RSN + newRank. Sibling of addEntry; addEntry is unchanged.
async function addRsEntry(guild, rsn, oldRank, newRank) {
  const normalizedOld = oldRank || 'None';
  const key = rsnKey(rsn);
  if (!key) return;
  // Guard before load(), same lost-update reason as addEntry (N4).
  if (!(await guardAllows(guild, { rsn }, newRank))) return;
  const data = load();
  if (data.entries.some((e) => !e.userId && e.rsnKey === key && e.newRank === newRank)) return;
  const at = Math.floor(Date.now() / 1000);
  const entry = { id: `rsn:${key}:${newRank}:${at}`, rsn: String(rsn), rsnKey: key, oldRank: normalizedOld, newRank, at, held: false };
  data.entries.push(entry);
  save(data);
  await refreshChecklist(guild);
  // An RSN entry for the test account's own name files without a
  // ping (Dec 26, 2026), resolved through the link store.
  const rsnOwnerId = userIdForRsn(rsn);
  if (rsnOwnerId && isTestAccount(rsnOwnerId)) return;
  try {
    const channel = await getChecklistThread(guild);
    if (channel) {
      const pingMsg = await channel.send({
        content: `<@&${CC_UPDATER_ROLE_ID}> New CC update needed: ${whoOf(entry)} - ${oldRankDisplay(normalizedOld)} → **${newRankDisplay(newRank)}**`,
        allowedMentions: { roles: [CC_UPDATER_ROLE_ID] },
      }).catch((e) => { console.error('[cc-checklist] Ping send failed:', e.message); return null; });
      if (pingMsg) {
        const d2 = load();
        const e2 = d2.entries.find((e) => e.id === entry.id);
        if (e2) { e2.pingMsgId = pingMsg.id; save(d2); }
      }
    }
  } catch (e) { console.error('[cc-checklist] RSN ping flow failed (entry saved, CC Updaters may not be pinged):', e.message); }
}

// The batch ping row (Jan 1, 2027): one name per person, in the
// panel card's own form - staffCard.cleanWho over the recorded
// name and the full linked list, the same inputs buildCard uses -
// with NO user mention in the row. The old row printed whoOf's
// name, the mention (which Discord renders as the member's
// display name a second time), and the RSN list after it, so the
// live title-off post read "Odin @Odin [Bax da boy (active), Bax
// Da Boy]" and named Ben Lad Iron three times. The role mention
// in the head is the only ping the post makes (allowedMentions
// already restricts it to the role). A person with neither a
// recorded name nor a linked RSN keeps the bare mention: there
// is no printed name for it to duplicate. cleanWho also carries
// the name==RSN collapse (Dec 26, 2026 nickname rule): a recorded
// "Ben Lad Iron [Ben Lad Iron]" renders as the one name.
function batchRowOf(it, names, links) {
  let label;
  if (it.userId) {
    const nm = names.get(String(it.userId)) || it.name || null;
    const rsn = listTextOf({ ...it, name: nm || undefined }, links);
    const who = staffCard.cleanWho(nm, rsn);
    label = who && who !== 'Someone' ? `**${who}**` : `<@${it.userId}>`;
  } else {
    label = `**${staffCard.cleanWho(it.rsn, it.rsn)}**`;
  }
  return `- ${label} - ${batchWordingOf(it)}`;
}

// The batch row's wording, built from the item's ranks - the
// same words the panel prints for the entry. A title-off names
// the rank the winner goes back to ("BOTW Winner \u2192 Acolyte
// (title off)"); a title-off with no rank to go back to says so
// ("BOTW Winner title off: remove CC rank"); anything else reads
// "old \u2192 new". The caller's old free-text `what` no longer
// feeds the row: champions' title-off string ("title off (BOTW
// Winner: remove CC rank)") contradicted the panel for every
// winner who had a rank to go back to, and its only reader was
// this row.
function batchWordingOf(it) {
  const oldD = oldRankDisplay(it.oldRank);
  if (isTitleRemoval(it)) {
    if (!it.newRank || it.newRank === 'Remove') return `${oldD} title off: remove CC rank`;
    return `${oldD} \u2192 ${newRankDisplay(it.newRank)} (title off)`;
  }
  return `${oldD} \u2192 ${newRankDisplay(it.newRank)}`;
}

// Batched filing for pushes (champions title-set / title-off). Each item
// is { userId | rsn, oldRank, newRank }. Every entry goes onto the
// panel data individually (so each stays clearable with its own button),
// the panel is refreshed ONCE, and the thread gets ONE message listing
// the whole push with ONE CC Updater ping. Same dedupe as addEntry /
// addRsEntry (an item already open on the panel counts as handled but is
// not listed as new). The batch message is tracked, like pingMsgId: the
// entries THIS call created are stamped with batchMsgId, and
// cleanupBatchPosts deletes the post once the last entry carrying that id
// is removed (partial clears leave it). Deduped items are not stamped:
// this message did not announce them.
// Returns the item objects that are on the panel after the call (added or
// already present); throws, with nothing saved, if the save fails, so
// the caller records no guard. A ping failure never fails the filing.
async function addEntriesBatch(guild, items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const at = Math.floor(Date.now() / 1000);
  const handled = [];
  const added = [];
  const createdIds = [];
  // One departed index for the whole batch; the guard filters out
  // anyone who has left since the caller computed its push. A
  // filtered item is NOT in the returned handled set, so the caller
  // records no filing guard for it and a later sweep re-evaluates.
  // All guarding happens BEFORE load() (fix pass, N4): the dedupe /
  // push / save stretch below carries no await, so a concurrent
  // clear or sweep cannot be overwritten by this snapshot.
  const gone = buildGoneIndex();
  const allowed = [];
  // Display names for userId items, resolved in the same pre-load
  // stretch as the guard (Dec 12, 2026) and recorded on the entries
  // created below, so batch lines name their people like any other.
  const names = new Map();
  for (const it of list) {
    if (await guardAllows(guild, { userId: it.userId || null, rsn: it.rsn || null }, it.newRank, gone)) {
      allowed.push(it);
      if (it.userId && !names.has(String(it.userId))) {
        const res = await resolveMember(guild, it.userId);
        const dn = res.state === 'ok' ? displayNameOf(res.member) : null;
        if (dn) names.set(String(it.userId), dn);
      }
    }
  }
  const data = load();
  for (const it of allowed) {
    const newRank = it.newRank;
    const oldRank = it.oldRank || 'None';
    if (it.userId) {
      if (!data.entries.some((e) => e.userId === it.userId && e.newRank === newRank)) {
        const id = `${it.userId}:${newRank}:${at}`;
        const created = { id, userId: it.userId, oldRank, newRank, at, held: false };
        const nm = names.get(String(it.userId));
        if (nm) created.name = nm;
        data.entries.push(created);
        createdIds.push(id);
        added.push(it);
      }
      handled.push(it);
    } else {
      const key = rsnKey(it.rsn);
      if (!key) continue;
      if (!data.entries.some((e) => !e.userId && e.rsnKey === key && e.newRank === newRank)) {
        const id = `rsn:${key}:${newRank}:${at}`;
        data.entries.push({ id, rsn: String(it.rsn), rsnKey: key, oldRank, newRank, at, held: false });
        createdIds.push(id);
        added.push(it);
      }
      handled.push(it);
    }
  }
  if (!added.length) return handled;
  save(data);
  await refreshChecklist(guild);
  // A batch whose every new entry belongs to the test account
  // (by user ID, or by an RSN the link store ties to it) files
  // without the batch ping (Dec 26, 2026). A batch carrying any
  // real member's entry pings for them as it always has.
  const itemIsCanary = (it) => (it.userId
    ? isTestAccount(it.userId)
    : (() => { const o = userIdForRsn(it.rsn); return Boolean(o) && isTestAccount(o); })());
  if (added.every(itemIsCanary)) return handled;
  try {
    const channel = await getChecklistThread(guild);
    if (channel) {
      const links = loadLinks();
      const rows = added.map((it) => batchRowOf(it, names, links));
      const head = `<@&${CC_UPDATER_ROLE_ID}> ${added.length} new CC update${added.length === 1 ? '' : 's'} needed:\n`;
      let body = rows.join('\n');
      if (head.length + body.length > 1900) {
        const kept = [];
        let len = head.length + 60;
        for (const r of rows) { if (len + r.length + 1 > 1900) break; kept.push(r); len += r.length + 1; }
        body = `${kept.join('\n')}\n...and ${rows.length - kept.length} more (see the checklist).`;
      }
      const batchMsg = await channel.send({
        content: head + body,
        allowedMentions: { roles: [CC_UPDATER_ROLE_ID] },
      }).catch((e) => { console.error('[cc-checklist] Batch ping send failed:', e.message); return null; });
      if (batchMsg && batchMsg.id) {
        // Reload before saving so removals made during the send are not clobbered.
        const d2 = load();
        let stamped = false;
        for (const e of d2.entries) {
          if (createdIds.includes(e.id)) { e.batchMsgId = batchMsg.id; stamped = true; }
        }
        if (stamped) save(d2);
      }
    }
  } catch (e) { console.error('[cc-checklist] Batch ping flow failed (entries saved, CC Updaters may not be pinged):', e.message); }
  return handled;
}

// Delete batch posts whose last entry just went. `removed` are the entries
// taken off the panel, `remaining` the entries still on it AFTER the removal.
// A post stays while any remaining entry carries its batchMsgId. Never throws:
// a post that is already gone (safeFetch returns null) is simply skipped.
async function cleanupBatchPosts(guild, removed, remaining) {
  try {
    const stillUsed = new Set((remaining || []).map((e) => e.batchMsgId).filter(Boolean));
    const ids = [...new Set((removed || []).map((e) => e.batchMsgId).filter(Boolean))].filter((id) => !stillUsed.has(id));
    if (!ids.length) return;
    const thread = await getChecklistThread(guild);
    if (!thread) return;
    for (const id of ids) {
      const post = await safeFetch(thread.messages.fetch(id), 'cc-checklist batch cleanup');
      if (post) await post.delete().catch((e) => console.error('[cc-checklist.js] Non-fatal error:', e.message));
    }
  } catch (e) {
    console.error('[cc-checklist] batch cleanup failed:', e.message);
  }
}

// Delete the ping messages of entries that just closed. Shared by
// every close-out below; a ping already gone is simply skipped.
async function deleteEntryPings(guild, removed) {
  const pingIds = removed.map((e) => e.pingMsgId).filter(Boolean);
  if (!pingIds.length) return;
  try {
    const thread = await getChecklistThread(guild);
    if (!thread) return;
    for (const pid of pingIds) {
      const pingMsg = await safeFetch(thread.messages.fetch(pid), 'cc-checklist ping cleanup');
      if (pingMsg) await pingMsg.delete().catch((e) => console.error('[cc-checklist.js] Non-fatal error:', e.message));
    }
  } catch (e) { console.error('[cc-checklist] Ping cleanup failed (stale pings may remain):', e.message); }
}

// The shared close-out: drop every open entry matching `isTheirs`
// from the panel, delete their ping messages, and clean up batch
// posts whose last entry went - the same cleanup the Done button
// does per entry. Returns the entries that were closed.
async function closeEntriesWhere(guild, isTheirs) {
  const data = load();
  const removed = data.entries.filter(isTheirs);
  if (!removed.length) return [];
  data.entries = data.entries.filter((e) => !isTheirs(e));
  const totalPages = Math.ceil(data.entries.length / PER_PAGE);
  if (data.page >= totalPages && data.page > 0) data.page = Math.max(0, totalPages - 1);
  save(data);
  await refreshChecklist(guild);
  await deleteEntryPings(guild, removed);
  await cleanupBatchPosts(guild, removed, data.entries);
  return removed;
}

// Identity match for one member's entries: their userId entries,
// plus RSN-keyed entries for their names (`rsns`, any case) - a
// winner with no linked account is filed by RSN, so a userId-only
// sweep would leave their title entries behind as dead work
// (Dec 9, 2026).
function entriesOfUser(userId, rsns) {
  const keys = new Set((Array.isArray(rsns) ? rsns : []).map(rsnKey).filter(Boolean));
  return (e) => e.userId === userId || (!e.userId && !!e.rsnKey && keys.has(e.rsnKey));
}

// Close every open entry for one member. The leaver cleanup uses
// it twice: at case open (their pending rank jobs are moot) and at
// restore (the removal job is moot). Returns how many entries were
// closed.
async function removeEntriesForUser(guild, userId, rsns = []) {
  const removed = await closeEntriesWhere(guild, entriesOfUser(userId, rsns));
  return removed.length;
}

// Standing swaps (Dec 11, 2026): a member who stops being a member
// (guest / Friend of the Clan) holds no clan rank, so their open
// grant entries - rank-ups, first ranks, title pushes - are moot
// and close. A 'Remove' entry is NOT a grant: it is the remaining
// work, and it stays. Returns the entries that were closed, so the
// caller can clear the champions guards a swept title entry held.
async function closeGrantEntriesForUser(guild, userId, rsns = []) {
  const theirs = entriesOfUser(userId, rsns);
  // Title removals are spared by kind, not by the literal 'Remove':
  // since Dec 22, 2026 a removal carries the rank to set the winner
  // back to, so the old newRank test deleted live removals on a
  // standing swap (deep-check F1, Dec 22, 2026).
  return closeEntriesWhere(guild, (e) => theirs(e) && !isTitleRemoval(e));
}

// The mirror: a member who IS a member again (a swap back) must not
// keep a pending 'Remove CC rank' order - it went stale the moment
// their standing did. Grant entries are untouched (nothing is
// resurrected; seniority re-files what is owed through its sync).
// Returns the entries that were closed. A title removal is matched by
// its winner-kind oldRank as well as the legacy newRank 'Remove':
// since Dec 22, 2026 a removal names the rank to set the winner back
// to ("SOTW Winner -> Acolyte"), so 'Remove' alone no longer finds it.
const WINNER_KIND_RANKS = ['SOTW Winner', 'BOTW Winner', 'ROTW Winner'];
function isTitleRemoval(e) {
  return e.newRank === 'Remove' || WINNER_KIND_RANKS.includes(e.oldRank);
}
async function closeRemoveEntriesForUser(guild, userId, rsns = []) {
  const theirs = entriesOfUser(userId, rsns);
  return closeEntriesWhere(guild, (e) => theirs(e) && isTitleRemoval(e));
}

// Retarget an open title-removal entry to the rank the winner should
// be set back to (Dec 22, 2026: the removal must say what to
// change them back to). A rank-up that lands while the removal waits
// rewrites the removal instead of filing a second entry, and any
// grant entry already open for that same rank is a duplicate of the
// retargeted removal and closes with it. The removal's stale ping
// post is deleted: the retarget does not ping. Returns true when an
// open removal was retargeted.
async function updateOpenEntryRank(guild, userId, rsns, toRank) {
  const theirs = entriesOfUser(userId, rsns);
  const data = load();
  const removal = data.entries.find((e) => theirs(e) && isTitleRemoval(e));
  if (!removal) return false;
  removal.newRank = toRank;
  // The removal's ping post is deleted below (its text names the old
  // target); drop the stored id with it so nothing later chases a
  // dead message (deep-check F4, Dec 22, 2026).
  delete removal.pingMsgId;
  const dupes = data.entries.filter((e) => e !== removal && theirs(e) && e.newRank === toRank && !isTitleRemoval(e));
  data.entries = data.entries.filter((e) => !dupes.includes(e));
  save(data);
  await refreshChecklist(guild);
  await deleteEntryPings(guild, [removal, ...dupes]);
  await cleanupBatchPosts(guild, [removal, ...dupes], data.entries);
  return true;
}

// ---- Staff rank hold (Dec 26, 2026) ----------------------------------
// While a person holds a staff role, their clan chat rank IS
// their staff rank, on their main account and every linked alt.
// The checklist carries that as one standing entry per person,
// flagged staffHold, targeting the staff rank; the entry renders
// the person's full live link list like any other entry, so the
// one entry is the whole job for every account they have. The
// hold record in this store (data.staffHolds) is the memory:
// { rank, confirmedAt } - confirmedAt is written only by the
// Done tap on the hold entry itself (a CC Updater confirming
// they set the rank in game), and a matching confirmed record
// means the hold is satisfied and files nothing. Anything else
// is drift and the entry comes back: the entry wiped (Clear All
// records no confirmation), the staff rank changed under them,
// or the record lost. Ladder entries never stand for a staff
// holder: the reconcile closes any that slipped in, sparing
// title grants and title removals, which are separate work.
// Filings are quiet, like seniority's (Dec 22, 2026).
// The accounts a hold covers are the person's linked accounts
// in the Wise Old Man group (Dec 26, 2026, later the same day):
// the render filters the live link list by the live group list,
// so the entry itself stores no account list. The owner's hold
// is flagged ownerHold off the live owner role: its target
// renders as the in-game key ranks (targetDisplayOf), because
// the owner can only wear the key rank.
const LADDER_RANK_NAMES = new Set(Object.keys(RANK_ROLE_IDS).map((n) => n.split(' ')[0]));

function isLadderGrant(e) {
  return !!e && !e.staffHold && !isTitleRemoval(e) && LADDER_RANK_NAMES.has(e.newRank);
}

// Reconcile the staff treatment for a set of people. Each target
// is { userId, staffRank, oldRank, ownerHold }: staffRank is the
// rank the person should hold (null when they hold no staff
// role, which releases the hold), oldRank is the ladder rank to
// show as the hold entry's starting point when one files, and
// ownerHold marks the owner's hold for the key-rank wording. Guards and name
// resolution run BEFORE the one load -> mutate -> save stretch
// (the N4 rule), and a target whose guard fails (positive
// evidence of a departure) is left entirely to the leaver flows.
// Returns a summary of what moved, for the caller's log line.
async function reconcileStaffHolds(guild, targets) {
  const summary = { filed: [], retargeted: [], closedLadder: [], released: [], confirmed: [] };
  const list = (Array.isArray(targets) ? targets : []).filter((t) => t && t.userId);
  if (!list.length) return summary;
  const guardOk = new Map();
  const nameById = new Map();
  for (const t of list) {
    if (!t.staffRank) continue;
    guardOk.set(t.userId, await guardAllows(guild, { userId: t.userId }, t.staffRank));
    if (!guardOk.get(t.userId)) continue;
    const res = await resolveMember(guild, t.userId);
    if (res.state === 'ok') {
      const dn = displayNameOf(res.member);
      if (dn) nameById.set(t.userId, dn);
    }
  }
  const data = load();
  ensureStaffHolds(data);
  const removed = [];
  let changed = false;
  for (const t of list) {
    const theirs = () => (data.entries || []).filter((e) => e.userId === t.userId);
    const holdEntry = theirs().find((e) => e.staffHold);
    if (!t.staffRank) {
      // No staff role any more: the hold comes off, entry and
      // record alike. Ladder treatment is the caller's business
      // again from the next pass.
      if (holdEntry) {
        removed.push(holdEntry);
        data.entries = data.entries.filter((e) => e !== holdEntry);
        changed = true;
        summary.released.push(t.userId);
      }
      if (data.staffHolds[t.userId]) {
        delete data.staffHolds[t.userId];
        changed = true;
        if (!holdEntry) summary.released.push(t.userId);
      }
      continue;
    }
    if (!guardOk.get(t.userId)) continue;
    // Ladder entries never stand for a staff holder.
    for (const e of theirs()) {
      if (e !== holdEntry && isLadderGrant(e)) {
        removed.push(e);
        data.entries = data.entries.filter((x) => x !== e);
        changed = true;
        summary.closedLadder.push(t.userId);
      }
    }
    const rec = data.staffHolds[t.userId];
    if (holdEntry) {
      if (!!holdEntry.ownerHold !== !!t.ownerHold) {
        // The owner flag follows the live owner role: it keys
        // the key-rank wording on the panel, so it converges on
        // the same passes that file and retarget.
        if (t.ownerHold) holdEntry.ownerHold = true;
        else delete holdEntry.ownerHold;
        changed = true;
      }
      if (holdEntry.newRank !== t.staffRank) {
        // The staff rank changed under them: retarget the hold.
        // The stale ping names the old target, so it goes, the
        // same as a title retarget (deep-check F4 pattern).
        if (holdEntry.pingMsgId) {
          removed.push({ pingMsgId: holdEntry.pingMsgId, batchMsgId: holdEntry.batchMsgId });
          delete holdEntry.pingMsgId;
        }
        holdEntry.newRank = t.staffRank;
        changed = true;
        summary.retargeted.push(t.userId);
      }
      if (!rec || rec.rank !== t.staffRank || rec.confirmedAt) {
        data.staffHolds[t.userId] = { rank: t.staffRank, confirmedAt: null };
        changed = true;
      }
    } else if (rec && rec.rank === t.staffRank && rec.confirmedAt) {
      summary.confirmed.push(t.userId); // the hold is satisfied; nothing files
    } else {
      const at = Math.floor(Date.now() / 1000);
      const entry = {
        id: `${t.userId}:${t.staffRank}:${at}`,
        userId: t.userId,
        oldRank: t.oldRank || 'None',
        newRank: t.staffRank,
        at,
        held: false,
        staffHold: true,
      };
      if (t.ownerHold) entry.ownerHold = true;
      const nm = nameById.get(t.userId);
      if (nm) entry.name = nm;
      data.entries.push(entry);
      data.staffHolds[t.userId] = { rank: t.staffRank, confirmedAt: null };
      changed = true;
      summary.filed.push(t.userId);
    }
  }
  if (changed) {
    save(data);
    await refreshChecklist(guild);
    await deleteEntryPings(guild, removed);
    await cleanupBatchPosts(guild, removed, data.entries);
  }
  return summary;
}

// The confirmation write for a Done tap on a hold entry, and its
// mirror for an Undo of that clear: the record is the only thing
// that tells the next reconcile the rank was actually set.
// Synchronous load -> mutate -> save, no await inside (N4).
function recordStaffHoldConfirmation(entry, confirmed) {
  if (!entry || !entry.staffHold || !entry.userId) return;
  const data = load();
  ensureStaffHolds(data);
  if (confirmed) {
    data.staffHolds[entry.userId] = { rank: entry.newRank, confirmedAt: Math.floor(Date.now() / 1000) };
  } else if (data.staffHolds[entry.userId]) {
    data.staffHolds[entry.userId] = { rank: entry.newRank, confirmedAt: null };
  }
  save(data);
}

// Checklist sweep for the Wise Old Man roster (Dec 22, 2026:
// anyone removed from Wise Old Man is not on the CC checklist). Closes
// every open entry whose owner is off the group list: userId entries
// are judged by their link record (all linked RSNs off the list), RSN
// entries by their name. Users with no link record are left alone -
// an unreadable links file judges nobody (the B-12 rule).
async function closeEntriesForOffGroup(guild, groupNames) {
  const { computeLinkedMemberIds, loadLinks, normName } = require('./membership');
  const links = loadLinks();
  if (!links || !Object.keys(links).length) return 0;
  const inGroup = computeLinkedMemberIds(links, groupNames);
  const group = new Set((groupNames || []).map(normName).filter(Boolean));
  const membership = require('./store').getMembership(guild.id) || {};
  const closed = await closeEntriesWhere(guild, (e) => {
    // A staff hold means hands off, this sweep included (deep-check
    // F3, Dec 22, 2026): a held entry is being worked, not abandoned.
    if (e.held) return false;
    if (e.userId) {
      // Still in the clan on the recorded standing (deep-check F2,
      // Dec 22, 2026): a missing group name for a standing member
      // or guest is a sync case (a rename, a name not yet added),
      // not a departure, and the owed rank work must survive it.
      // Real leavers lose their standing through leaver cleanup,
      // which closes their entries on its own path.
      const rec = membership[e.userId];
      if (rec && (rec.standing === 'member' || rec.standing === 'guest')) return false;
      return !!links[e.userId] && !inGroup.has(e.userId);
    }
    if (e.rsnKey) return !group.has(e.rsnKey);
    return false;
  });
  return closed.length;
}

// One-time cleanup (Dec 3, 2026): drop every open WOM-kind entry
// left from when the sync sweep filed its cases here, delete their
// ping messages, and refresh the panel. Rank entries are untouched.
// Returns how many entries were dropped.
async function dropWomEntries(guild) {
  const data = load();
  const removed = data.entries.filter((e) => e.kind === 'wom');
  if (!removed.length) return 0;
  data.entries = data.entries.filter((e) => e.kind !== 'wom');
  const totalPages = Math.ceil(data.entries.length / PER_PAGE);
  if (data.page >= totalPages && data.page > 0) data.page = Math.max(0, totalPages - 1);
  save(data);
  await refreshChecklist(guild);
  await deleteEntryPings(guild, removed);
  await cleanupBatchPosts(guild, removed, data.entries);
  return removed.length;
}

// Audit line for a Done / Clear All (Dec 15, 2026, deep review
// I3): one line to Mod-Log - the channel standing-watch
// resolutions use (config.standingWatch.logChannelId) - naming
// the staffer who cleared and what was cleared. Before this, a
// closure left no record of who tapped: Tigershrimp's (Dec 12)
// and Nick's (Dec 14) closures both had to be reverse-engineered
// from state diffs and a deleted ping. Best-effort: a failed post
// never blocks the clear itself.
async function auditClear(interaction, entry, clearedCount) {
  try {
    const channelId = config.standingWatch && config.standingWatch.logChannelId;
    if (!channelId || !interaction.client || !interaction.user) return;
    const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
    if (!channel) return;
    const what = entry
      ? `${whoOf(entry)} - ${oldRankDisplay(entry.oldRank)} → **${targetDisplayOf(entry)}**`
      : `all ${clearedCount} entries`;
    await channel.send({
      content: `CC checklist: <@${interaction.user.id}> cleared ${what}.`,
      allowedMentions: { parse: [] },
    });
  } catch (e) {
    console.error('[cc-checklist] audit line failed:', e.message);
  }
}

async function handleCcButton(interaction) {
  const parts = interaction.customId.split(':');
  if (parts[0] !== 'cc') return false;
  const action = parts[1];

  const canUse =
    isStaff(interaction) ||
    interaction.member?.roles?.cache?.has(CC_UPDATER_ROLE_ID);
  if (!canUse) {
    await interaction.reply({ content: 'Only staff and CC Updaters can use the checklist.', ephemeral: true });
    return true;
  }

  let data = load();
  data.page = data.page || 0;

  if (action === 'clearall') {
    const count = data.entries.length;
    if (count === 0) {
      await interaction.reply({ content: 'Nothing to clear.', ephemeral: true });
      return true;
    }
    const confirmRow = new ActionRowBuilder();
    confirmRow.addComponents(
      new ButtonBuilder()
        .setCustomId('cc:confirmclear')
        .setLabel(`Yes, Clear All ${count}`)
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cc:cancelclear')
        .setLabel('Cancel')
        .setStyle(ButtonStyle.Secondary)
    );
    await interaction.reply({
      content: `Clear all ${count} entries? This cannot be undone.`,
      components: [confirmRow],
      ephemeral: true,
    });
    return true;
  }

  if (action === 'confirmclear') {
    // Ack first (Dec 15, 2026, deep review B4): the refresh and the
    // ping cleanup below can pass Discord's 3-second window, and
    // the tapper used to see "interaction failed" for a clear that
    // had in fact happened.
    await interaction.deferUpdate().catch((e) => console.error("[cc-checklist.js] Non-fatal error:", e.message));
    // Reload after the ack (Dec 16, 2026, security hunt B-4): the
    // copy loaded at handler entry is stale by now - a filing or a
    // clear that landed during the ack would be overwritten by the
    // save below. Every mutating branch re-reads before it writes.
    data = load();
    const count = data.entries.length;
    const pingIds = data.entries.map(e => e.pingMsgId).filter(Boolean);
    const clearedEntries = data.entries;
    data.entries = [];
    data.page = 0;
    save(data);
    await refreshChecklist(interaction.guild);
    // Delete all ping messages
    try {
      const thread = await getChecklistThread(interaction.guild);
      if (thread) {
        for (const pid of pingIds) {
          const pingMsg = await safeFetch(thread.messages.fetch(pid), 'cc-checklist ping cleanup');
          if (pingMsg) await pingMsg.delete().catch((e) => console.error("[cc-checklist.js] Non-fatal error:", e.message));
        }
      }
    } catch (e) { console.error('[cc-checklist] Clear-all ping cleanup failed (stale pings may remain):', e.message); }
    await cleanupBatchPosts(interaction.guild, clearedEntries, data.entries);
    await auditClear(interaction, null, count);
    await interaction.editReply({ content: `Cleared ${count} entries.`, components: [] });
    return true;
  }

  if (action === 'cancelclear') {
    await interaction.update({ content: 'Cancelled.', components: [] });
    return true;
  }

  if (action === 'prev' || action === 'next') {
    // Ack first, then re-render (Dec 15, 2026, B4): deferring after
    // the refresh left the tap unacked for the whole panel pass.
    await interaction.deferUpdate().catch((e) => console.error("[cc-checklist.js] Non-fatal error:", e.message));
    data = load(); // reload after the ack (hunt B-4, see confirmclear)
    const totalPages = Math.ceil(data.entries.length / PER_PAGE);
    if (action === 'prev' && data.page > 0) data.page--;
    if (action === 'next' && data.page < totalPages - 1) data.page++;
    save(data);
    await refreshChecklist(interaction.guild);
    return true;
  }

  if (action === 'undoclear') {
    await interaction.deferUpdate().catch((e) => console.error("[cc-checklist.js] Non-fatal error:", e.message));
    const stash = lastCleared.get(parts.slice(2).join(':'));
    if (!stash) {
      await interaction.editReply({ content: 'That undo has expired.', components: [] });
      return true;
    }
    lastCleared.delete(stash.entry.id);
    // The undo re-files through the same fire-time guard as every
    // other filing: a person who has left since the clear does not
    // get their dead entry (and a fresh CC Updater ping) back.
    if (!(await guardAllows(interaction.guild, { userId: stash.entry.userId || null, rsn: stash.entry.rsn || null }, stash.entry.newRank))) {
      await interaction.editReply({ content: 'Not restored: they have left since that entry was cleared.', components: [] });
      return true;
    }
    data = load(); // reload after the guard's await (hunt B-4, see confirmclear)
    // Don't restore a duplicate if the same update came back meanwhile.
    if (!data.entries.some((e) => e.id === stash.entry.id)) {
      data.entries.splice(Math.min(stash.index, data.entries.length), 0, stash.entry);
      save(data);
      // Undoing a hold entry's clear reopens its record as
      // unconfirmed (Dec 26, 2026), so the entry and the record
      // agree again.
      recordStaffHoldConfirmation(stash.entry, false);
      await refreshChecklist(interaction.guild);
      // The original ping was deleted on clear; post a fresh one and
      // link it so a later clear cleans it up the same way.
      try {
        const channel = await getChecklistThread(interaction.guild);
        if (channel) {
          const pingMsg = await channel.send({
            content: `<@&${CC_UPDATER_ROLE_ID}> New CC update needed: ${whoOf(stash.entry)} - ${oldRankDisplay(stash.entry.oldRank)} → **${targetDisplayOf(stash.entry)}**`,
            allowedMentions: { roles: [CC_UPDATER_ROLE_ID] },
          }).catch((e) => { console.error('[cc-checklist] Restore ping send failed:', e.message); return null; });
          if (pingMsg) {
            const d2 = load();
            const e2 = d2.entries.find((e) => e.id === stash.entry.id);
            if (e2) {
              e2.pingMsgId = pingMsg.id;
              save(d2);
            }
          }
        }
      } catch (e) { console.error('[cc-checklist] Restore ping flow failed (entry restored, CC Updaters may not be pinged):', e.message); }
    }
    await interaction.editReply({ content: `Restored ${whoOf(stash.entry)} to the list.`, components: [] });
    return true;
  }

  const wantedId = parts.slice(2).join(':');
  if (action === 'done' || action === 'hold') {
    // Ack first (Dec 15, 2026, B4): refresh + ping delete + batch
    // cleanup can pass the 3-second window. Then RELOAD and re-find
    // the entry (Dec 16, 2026, security hunt B-4): the copy loaded
    // at handler entry went stale during the ack, and splicing the
    // stale copy used to resurrect entries another tap had just
    // cleared (or drop a filing that landed in between).
    await interaction.deferReply({ ephemeral: true }).catch((e) => console.error("[cc-checklist.js] Non-fatal error:", e.message));
    data = load();
    const idx = data.entries.findIndex((e) => e.id === wantedId);
    if (idx < 0) {
      await interaction.editReply({ content: 'Entry not found. The list may have changed.', components: [] });
      return true;
    }
    if (action === 'hold') {
      data.entries[idx].held = !data.entries[idx].held;
      save(data);
      await refreshChecklist(interaction.guild);
      const state = data.entries[idx].held ? 'is on hold' : 'is off hold';
      await interaction.editReply({ content: `Entry #${idx + 1} ${state}.` });
      return true;
    }
    const removed = data.entries.splice(idx, 1)[0];
    // Adjust page if we removed the last entry on the last page
    const totalPages = Math.ceil(data.entries.length / PER_PAGE);
    if (data.page >= totalPages && data.page > 0) data.page = Math.max(0, totalPages - 1);
    save(data);
    // A Done tap on a staff hold entry is the confirmation the
    // hold was waiting for (Dec 26, 2026): the record says the
    // rank is set, so the reconcile files nothing for them until
    // the record drifts. Any other entry writes nothing here.
    recordStaffHoldConfirmation(removed, true);
    await refreshChecklist(interaction.guild);
    // Delete the ping message for this entry
    if (removed.pingMsgId) {
      try {
        const thread = await getChecklistThread(interaction.guild);
        if (thread) {
          const pingMsg = await safeFetch(thread.messages.fetch(removed.pingMsgId), 'cc-checklist ping cleanup');
          if (pingMsg) await pingMsg.delete().catch((e) => console.error("[cc-checklist.js] Non-fatal error:", e.message));
        }
      } catch (e) { console.error('[cc-checklist] Done ping cleanup failed (stale ping may remain):', e.message); }
    }
    await cleanupBatchPosts(interaction.guild, [removed], data.entries);
    await auditClear(interaction, removed, 1);
    // Stash for Undo; keep only the newest few.
    lastCleared.set(removed.id, { entry: removed, index: idx });
    while (lastCleared.size > 10) lastCleared.delete(lastCleared.keys().next().value);
    const undoRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`cc:undoclear:${removed.id}`)
        .setLabel('Undo')
        .setStyle(ButtonStyle.Secondary)
    );
    await interaction.editReply({ content: `Cleared ${whoOf(removed)}.`, components: [undoRow] });
    return true;
  }

  await interaction.reply({ content: 'Entry not found. The list may have changed.', ephemeral: true });
  return true;
}

// No slash commands: /setup-cc-checklist was retired in the
// Dec 10, 2026 command cleanup - the Owner Controls "Repost panels"
// button already refreshes this panel (refreshChecklist).
const commands = [];

module.exports = { load, loadSnapshot, commands, handleCcButton, addEntry, addRsEntry, addEntriesBatch, dropWomEntries, refreshChecklist, reconcileEntryResolution, removeEntriesForUser, closeGrantEntriesForUser, closeRemoveEntriesForUser, updateOpenEntryRank, reconcileStaffHolds, isLadderGrant, closeEntriesForOffGroup, isTitleRemoval, cleanupBatchPosts, newRankDisplay, targetDisplayOf, groupAccountListOf, filedRsnOf, caseIdentityOf, listTextOf, buildCard, buildButtons, buildEmbed, buildPayload, buildHowToPayload, isHowToMessage, HOWTO_TITLE, HOWTO_COLOR, HOWTO_DESCRIPTION, HEADER_ART_FILE, HEADER_ART_NAME };
