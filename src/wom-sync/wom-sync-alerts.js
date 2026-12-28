// WOM / Discord sync alerts, posted to the CC Rank Checklist thread.
//
// The Wise Old Man group (26687) is the list the comps and the website
// read, but nothing keeps it in step with Discord on its own: people
// leave, people get approved and are never added, accounts get
// renamed. This module watches for the drift and posts the issues
// to the checklist thread as one embed so staff can fix the group
// by hand (the bot has no WOM write access). It never edits the
// group, pings only the one configured role (see PING_ROLE_ID
// below), and stays silent when the two lists agree.
//
// Three triggers:
//  - A member leaving (guildMemberRemove, wired in index.js): if any
//    of their linked RSNs are still in the group, one leave line.
//  - A staff Remove-from-clan (leaver cleanup's panel path, which
//    calls onClanRemove below): the same removal case and ping at
//    once, even when the person is still in the Discord server
//    (owner ruling, Dec 8, 2026: keep leavers how they are, but a
//    leave pings WOM Sync - clan leave and server leave alike).
//  - A daily sweep (14:00 UTC): members approved over 24h ago who are
//    not in the group yet, group names that match no member's links
//    (possible renames), and a backstop removal pass for members no
//    longer in the guild whose RSNs are still in the group.
//    A missing member whose display name carries an unknown group
//    name is reported once as a likely rename, not as two separate
//    problems. Cases staff have settled (src/wom-sync/sync-settled.js) are
//    not flagged at all; removals are never settled away.
// Removal issues read the departed registry (src/leavers/departed.js) as
// well as the live records: the registry snapshots a member's RSNs
// when they leave, so a later cleanup that marks the record left or
// parks the link cannot silence the removal alert or wipe its
// dedup memory. The sweep prunes the registry as cases resolve.
// The same 14:00 UTC pass also runs the role watch sweep
// (src/staff/role-watch.js): one daily membership-sync pass, two checks,
// each module keeping its own alert state.
// WOM Sync panel (Dec 3, 2026): one standing panel in its own
// "WOM Sync" thread under staff chat (never the CC checklist
// thread), modelled on the CC Rank Checklist panel. Every open
// case is numbered on it, each with a check button that clears it:
// missing / rename / unknown settle the names in
// data/sync-settled.json (rsns only, never userIds), a removal
// clears only after a live recheck finds the names out of the
// group, an applicant case is dismissed in panel state only.
// Each new case posts one ping that mentions the owner role
// only and deletes itself when the case clears. State in
// data/wom-sync-alerts.json holds the thread and panel message
// ids, the cases on the panel, the ping message ids, the
// applicant cases, and `sent` (which keys have been pinged for).
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const store = require('../store');
const { atomicWrite } = require('../store');
const { safeFetch, safeFetchResult, needChannel, isStaff, deleteThreadNotification, DAY_MS } = require('../utils');
const { normName, entryRsns, loadLinks } = require('../membership');
const { isOpenApplication } = require('../applications/application-open');
const staffCard = require('../staff/staff-card');

// The test-account door, read lazily the way needs-attention.js
// reads it (the conversations engine owns the one read of the
// canary ID). A case about the test account still stands on the
// panel; its ping post just carries no role ping (Dec 26, 2026:
// test runs ping nobody, on any path).
let isTestAccountDoor = null;
function isTestAccount(userId) {
  if (!isTestAccountDoor) {
    try { isTestAccountDoor = require('../conversations/conversations').isTestAccount; } catch { isTestAccountDoor = () => false; }
  }
  return isTestAccountDoor(userId);
}
const panelHeader = require('../staff/panel-header');
const { loadSettled, settleRsns } = require('./sync-settled');
const { loadDeparted, saveDeparted, recordDeparture, clearDeparture, womIdsFromLinkEntry } = require('../leavers/departed');
const wom = require('../cards/wom');
const roleWatch = require('../staff/role-watch');
const ccChecklist = require('../cc-checklist');
const layouts = require('../layouts');

// The panel's name in the layout store and Menu Forge.
const SURFACE = 'WOM Sync';

const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'wom-sync-alerts.json');
const SNAPSHOT_FILE = path.join(__dirname, '..', '..', 'data', 'plugin-sync', 'roles-snapshot.json');
const APPROVAL_AGE_MS = DAY_MS;
const SWEEP_HOUR_UTC = 14;
const PANEL_THREAD_NAME = 'WOM Sync';
// The header set (Dec 26, 2026): the panel's thread carries the
// header picture above the panel, kept by the shared door in
// src/staff/panel-header.js the way the settled panels (Modmail,
// Mod-And-Notes) keep theirs. The post id rides the panel state
// as headerPostId beside messageId.
const HEADER_ART_FILE = path.join(__dirname, '..', '..', 'assets', 'wom-sync', 'Wom-Sync-Header-v1.png');
const HEADER_ART_NAME = 'Wom-Sync-Header-v1.png';
const PER_PAGE = 5; // same page size as the CC Rank Checklist panel
const PANEL_TITLE = '⛧ WOM Sync Check ⛧';

// =====================================================================
// ALERT TEXT - approved Nov 29, 2026 (wording pass items 1, 2, 4).
// These strings were ruled on by the clan owner. They live here, in
// this one block, so wording changes land with a single edit. TEXT is the canonical line
// for each issue; LINES is the same content in the shorter form the
// embed shows (the embed title carries the "WOM sync" lead). Posts
// go out as one embed that pings only the owner role below.
// =====================================================================
const TEXT = {
  leave: (name, rsns) => `WOM sync: ${name} left the server. Still in the Wise Old Man group: ${rsns}. Needs removing by hand.`,
  missing: (name, rsns) => `WOM sync: ${name} is a member, but ${rsns} isn't in the Wise Old Man group. Add by hand.`,
  rename: (name, rsns, newName) => `WOM sync: ${name} may have changed RSN. Their link says ${rsns}, the group says ${newName}. Update the link to match.`,
  unknown: (names) => `WOM sync: names in the Wise Old Man group that match no member: ${names}. Could be renames.`,
  // ---- DRAFT strings (Dec 3, 2026), not yet ruled on by the owner. ----
  applicant: (userId, typed, names) => `WOM sync: <@${userId}> applied as ${typed}. Not found on Wise Old Man: ${names}. Check the spelling with them.`,
  ping: (roleMention, text) => `${roleMention} ${text}`,
  stillInGroup: (rsns) => `Still in the Wise Old Man group: ${rsns}. Remove them there first, then tap again.`,
  settleFailed: 'Could not save that as settled: the settled file could not be read. Nothing was changed.',
  checkFailed: 'Could not check the Wise Old Man group right now. Try again in a bit.',
  cleared: (n) => `Cleared case ${n}.`,
  caseGone: 'That case is not on the panel any more.',
  staffOnly: 'Only staff can use the WOM Sync panel.',
  clearAllConfirm: (n) => `Clear all ${n} cases? Missing, renamed and unknown names are settled and stop being flagged. Left-the-server cases only clear once their names are out of the group. This cannot be undone.`,
  clearAllNothing: 'Nothing to clear.',
  clearAllDone: (cleared, kept) => `Cleared ${cleared}.${kept ? ` ${kept} left, still in the group.` : ''}`,
  cancelled: 'Cancelled.',
};

// The only role a WOM sync post may ping: Lord of Chaos, the clan
// owner (config.roles.owner). A config.womSync.pingRoleId override
// pointed the pings at Inquisitor on Dec 16, 2026; the owner removed
// it on Dec 17, 2026 ("don't ping them for wom sync"), so case pings
// go to the owner role again. Setting pingRoleId re-points them.
const PING_ROLE_ID = (config.womSync && config.womSync.pingRoleId) || (config.roles && config.roles.owner) || null;

const LINES = {
  leave: (name, rsns) => `${name} (${rsns}). Remove from the group by hand.`,
  missing: (name, rsns) => `${name}: add ${rsns} to the group.`,
  rename: (name, rsns, newName) => `${name}: link says ${rsns}, group says ${newName}. Update the link to match.`,
  unknown: (names) => `${names}. No member is linked to these; some may be renames.`,
  // DRAFT (Dec 3, 2026): see TEXT.
  applicant: (userId, typed, names) => `<@${userId}> applied as ${typed}. Not found on Wise Old Man: ${names}. Check the spelling with them.`,
};

// Embed sections, in display order: [issue kind, heading].
const HEADINGS = [
  ['remove', 'Left, Still In The Group'],
  ['missing', 'Missing From The Group'],
  ['rename', 'Looks Renamed'],
  ['unknown', 'In The Group, Not A Member'],
  ['applicant', 'Applied, Name Not On Wise Old Man'], // DRAFT (Dec 3, 2026)
];

const EMBED_COLOR = 0xA31621;
const HOUSE_RED = 0xA31621; // the hub's frame red (card-style run, Surface 1)
const EMBED_FOOTER = "Fixed cases aren't posted again. The bot changes nothing in the group; adds, removals and renames are done by hand. Hit ✅ once a case is fixed by hand. Clear All settles the list.";

// The standing embed when nothing is open. One line, kept in the
// same shape as the Role Sync panel's all-clear.
const ALL_CLEAR = 'Nothing Open. Discord And The Wise Old Man Group Match.';

// Panel cases in display order: the existing heading order, ties kept
// in the order the sweep produced them. Numbering follows this order.
function orderCases(cases) {
  const rank = new Map(HEADINGS.map(([kind], i) => [kind, i]));
  return (cases || [])
    .filter((c) => c && c.line && rank.has(c.kind))
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank.get(a.c.kind) - rank.get(b.c.kind) || a.i - b.i)
    .map((x) => x.c);
}

// Short stable id for a case key, for button custom ids (keys can be
// long, ids are capped at 100 characters).
function caseId(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
}

function clampLine(line) {
  return line.length > 700 ? `${line.slice(0, 697)}...` : line;
}

function pageCount(total) {
  return Math.max(1, Math.ceil(total / PER_PAGE));
}

// The name a case's Done button carries (Dec 24, 2026, the house
// style: the person's name on the button, not the case number).
// Cases built by the sweep carry their display name; a case from
// stored state predating the field falls back to its first RSN,
// and only a case with neither falls back to its number.
function buttonNameOf(c, num) {
  const name = c && typeof c.name === 'string' ? c.name.trim() : '';
  if (name) return name.slice(0, 80);
  const rsn = c && Array.isArray(c.rsns) && c.rsns.length ? String(c.rsns[0]).trim() : '';
  if (rsn) return rsn.slice(0, 80);
  return `${num}`;
}

// The panel's words and buttons for an ordered case list: one embed
// shape (a page of cases, numbered across pages, grouped under their
// headings) plus button rows - one named check button per case, page
// flips when the cases pass one page, and Clear All. It never mentions
// anyone (the ping is its own message). buildPayload below turns this
// into the posted message; the embed shape stays the words' single
// source (its title, description and footer are the card-service-down
// text, word for word).
function buildPanelPayload(cases, page = 0) {
  const list = orderCases(cases);
  const embed = { title: PANEL_TITLE, color: EMBED_COLOR, footer: { text: EMBED_FOOTER } };
  if (!list.length) {
    embed.description = ALL_CLEAR;
    return { embeds: [embed], components: [], allowedMentions: { parse: [] } };
  }
  const pages = pageCount(list.length);
  const pg = Math.min(Math.max(0, page || 0), pages - 1);
  const start = pg * PER_PAGE;
  const slice = list.slice(start, start + PER_PAGE);
  const sections = [];
  for (const [kind, heading] of HEADINGS) {
    const rows = [];
    slice.forEach((c, i) => {
      if (c.kind === kind) rows.push(`**${start + i + 1}.** ${clampLine(c.line)}`);
    });
    if (rows.length) sections.push(`**${heading}**\n${rows.join('\n')}`);
  }
  embed.description = sections.join('\n\n');
  if (pages > 1) embed.footer = { text: `${EMBED_FOOTER} Page ${pg + 1} of ${pages} (${list.length} total).` };

  const doneRow = new ActionRowBuilder();
  slice.forEach((c, i) => {
    doneRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`womsync:done:${caseId(c.key)}`)
        .setLabel(buttonNameOf(c, start + i + 1))
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('\u2705'),
    );
  });
  const navRow = new ActionRowBuilder();
  if (pages > 1) {
    navRow.addComponents(
      new ButtonBuilder().setCustomId('womsync:prev').setLabel('Prev').setStyle(ButtonStyle.Secondary)
        .setEmoji('\u25c0\ufe0f').setDisabled(pg === 0),
      new ButtonBuilder().setCustomId('womsync:next').setLabel('Next').setStyle(ButtonStyle.Secondary)
        .setEmoji('\u25b6\ufe0f').setDisabled(pg >= pages - 1),
    );
  }
  navRow.addComponents(
    new ButtonBuilder().setCustomId('womsync:clearall').setLabel('Clear All').setStyle(ButtonStyle.Secondary).setEmoji('🗑️'),
  );
  return { embeds: [embed], components: [doneRow, navRow], allowedMentions: { parse: [] } };
}

// The panel post in the new card style (Dec 24, 2026, Surface 6 of
// the card-style run): one red container holding the card picture
// (or, when the card service is down, the panel's words as text), a
// divider, then the button rows. Built here, not in the shared
// staff-card helper: panelMessage is the helper Surface 4 froze for
// this surface, so this module shapes its own payload and the
// helper stays untouched. A pre-style post cannot take the new
// style by edit (Discord sets the style at creation), so the first
// refresh after the conversion deletes the old post and the new
// post takes its place and its pin (see updatePanel).
function buildPayload(files, built) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (files) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL('attachment://wom-sync.png').setDescription('WOM Sync'),
    ));
  } else {
    const embed = built.embeds[0];
    const parts = [`## ${embed.title}`, embed.description];
    if (embed.footer && embed.footer.text) parts.push(embed.footer.text);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.join('\n\n')));
  }
  const rows = built.components || [];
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

// The Discord user a case is about: the userId field where the
// case carries one, else the ID its key embeds (applicant, remove,
// missing and rename keys all carry it as the second segment).
// The unknown kind names WOM players with no Discord user at all
// and returns null.
function caseSubjectId(c) {
  if (!c) return null;
  if (c.userId) return String(c.userId);
  const m = /^[^:]+:(\d{17,20})(?::|$)/.exec(String(c.key || ''));
  return m ? m[1] : null;
}

// The ping for one new case: the configured ping role only, nobody else.
function buildPingPayload(c) {
  const subjectId = caseSubjectId(c);
  if (subjectId && isTestAccount(subjectId)) {
    return { content: c.text || c.line, allowedMentions: { parse: [] } };
  }
  if (!PING_ROLE_ID) return { content: c.text || c.line, allowedMentions: { parse: [] } };
  return {
    content: TEXT.ping(`<@&${PING_ROLE_ID}>`, c.text || c.line),
    allowedMentions: { roles: [PING_ROLE_ID] },
  };
}

// What is on the panel, as one comparable string: case keys plus
// their rendered lines in display order, and the page. A nick change
// moves the signature even when the keys stand still.
function signatureOf(cases, page = 0) {
  return JSON.stringify([page || 0, orderCases(cases).map((i) => [i.key, i.line])]);
}

// ---- Name matching --------------------------------------------------
// Same loose comparison as src/membership.js (case, underscores and
// spacing folded), plus the alt-notation lesson from the roster sync:
// a recorded name like "Main | Alt" or "Main / Alt" matches the group
// when any one part does, so every part becomes a candidate key.
function nameKeys(rsn) {
  const raw = String(rsn || '');
  const keys = new Set();
  const full = normName(raw);
  if (full) keys.add(full);
  for (const part of raw.split(/[|/]/)) {
    const key = normName(part);
    if (key) keys.add(key);
  }
  return [...keys];
}

// Every RSN one link record claims for a member: the linked list plus
// the plugin-verified list, deduped by normalized full name.
function memberRsns(entry) {
  const out = [];
  const seen = new Set();
  const verified = entry && Array.isArray(entry.verified) ? entry.verified : [];
  for (const rsn of [...entryRsns(entry), ...verified]) {
    if (typeof rsn !== 'string' || !rsn.trim()) continue;
    const key = normName(rsn);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(rsn.trim());
  }
  return out;
}

// Normalized name -> the group's own spelling of it, first wins.
function groupIndex(groupNames) {
  const map = new Map();
  for (const name of groupNames || []) {
    const key = normName(name);
    if (key && !map.has(key)) map.set(key, String(name).trim());
  }
  return map;
}

// The member's RSNs that are in the group, in the group's spelling
// (that is the spelling staff have to find to remove them).
function rsnsInGroup(entry, gIndex) {
  const out = [];
  const seen = new Set();
  for (const rsn of memberRsns(entry)) {
    for (const key of nameKeys(rsn)) {
      const display = gIndex.get(key);
      if (display && !seen.has(key)) {
        seen.add(key);
        out.push(display);
      }
    }
  }
  return out;
}

function rsnsMissing(entry, gIndex) {
  return memberRsns(entry).filter((rsn) => !nameKeys(rsn).some((key) => gIndex.has(key)));
}

function keyPart(rsns) {
  return rsns.map(normName).filter(Boolean).sort().join(',');
}

// The removal issue for one user, shared by the leave handler and the
// sweep backstop so the same departure only ever alerts once. The
// optional keyTokens replace the name-based key part: a departure
// matched by WOM player id keys on the id, so the dedup memory
// survives the in-game rename that made the id match necessary.
// With no ids involved the key is exactly the historical one.
function removeIssue(userId, inGroupRsns, keyTokens) {
  if (!inGroupRsns.length) return null;
  const part = Array.isArray(keyTokens) && keyTokens.length
    ? [...new Set(keyTokens)].sort().join(',')
    : keyPart(inGroupRsns);
  return { key: `remove:${userId}:${part}`, rsns: inGroupRsns };
}

// Match one departed-style record ({ rsns, womIds }) against the
// group, by name first (the historical match) and then by WOM
// player id: a snapshot RSN whose recorded id belongs to a current
// group member is in the group under that member's CURRENT name,
// even when the name itself no longer matches anything (an in-game
// rename after the departure). Returns the display names to post
// (the group's own current spelling), the dedup key tokens (names
// for name matches, `id:<n>` for id matches), and the current names
// the id matches explain (so they are not also reported as unknown
// group names). groupIds is a Map of playerId -> display name, or
// null when the caller holds no ids: the result is then exactly the
// name-only behaviour.
function departedGroupMatch(record, gIndex, groupIds) {
  const displays = [];
  const tokens = [];
  const seenDisplay = new Set();
  for (const display of rsnsInGroup(record || {}, gIndex)) {
    const key = normName(display);
    if (!key || seenDisplay.has(key)) continue;
    seenDisplay.add(key);
    displays.push(display);
    tokens.push(key);
  }
  const idNames = [];
  const womIds = record && record.womIds && typeof record.womIds === 'object' ? record.womIds : {};
  if (groupIds) {
    const matchedIds = new Set();
    for (const rsn of Array.isArray(record && record.rsns) ? record.rsns : []) {
      const id = womIds[normName(rsn)];
      if (typeof id !== 'number' || matchedIds.has(id)) continue;
      const display = groupIds.get(id);
      if (!display) continue;
      // An id that resolves to a name the name pass already matched
      // adds nothing: the match (and its historical dedup key) is
      // the name's. Only a name the name pass could not see - the
      // rename - keys on the id and explains the new name.
      const key = normName(display);
      if (!key || seenDisplay.has(key)) continue;
      matchedIds.add(id);
      seenDisplay.add(key);
      displays.push(display);
      idNames.push(display);
      tokens.push(`id:${id}`);
    }
  }
  return { displays, tokens, idNames };
}

// One group read for the alert paths: display names plus the
// playerId -> current name map, from the same single WOM GET the
// names alone used to take (src/cards/wom.js getGroupMemberIds). Null
// when the fetch failed, exactly like getGroupMembers. The ids are
// an enrichment over the name list, never a new dependency: when
// the id read is unavailable the names alone still drive the sweep
// (an empty id map is the historical name-only behaviour).
async function fetchGroup() {
  const rows = typeof wom.getGroupMemberIds === 'function'
    ? await wom.getGroupMemberIds(config.womGroupId)
    : null;
  if (!rows) {
    const names = await wom.getGroupMembers(config.womGroupId);
    return names ? { names, byId: new Map() } : null;
  }
  const names = [];
  const byId = new Map();
  for (const row of rows) {
    names.push(row.name);
    if (typeof row.playerId === 'number' && !byId.has(row.playerId)) byId.set(row.playerId, row.name);
  }
  return { names, byId };
}

// Pure sweep: given the recorded standings, the link store, the live
// group list, who is still in the guild, a name resolver, and the
// settled cases, work out every open issue. Returns the issues
// (with dedup keys, the exact lines to post, and for the settleable
// kinds the names a check button settles) in a stable order:
// removals, renames, missing, unknown. The panel orders them by
// HEADINGS when it numbers them.
function computeSweep({ membership, links, groupNames, groupIds, inGuild, nameOf, now, settled, departed }) {
  const gIndex = groupIndex(groupNames);
  const gIds = groupIds instanceof Map ? groupIds : null;
  const resolve = typeof nameOf === 'function' ? nameOf : (id) => `user ${id}`;
  const settledUsers = settled && settled.userIds ? settled.userIds : new Set();
  const settledRsns = settled && settled.rsns ? settled.rsns : new Set();
  const removals = [];
  const missingList = [];
  const records = membership && typeof membership === 'object' ? membership : {};
  const linkMap = links && typeof links === 'object' ? links : {};

  // Departed registry first: a departure snapshot outranks the live
  // record and link, which a cleanup may have marked left or parked.
  // Same issue key as the record path below, so the two never post
  // the same departure twice and the dedup memory carries over.
  const departedMap = departed && typeof departed === 'object' ? departed : {};
  const coveredDeparted = new Set();
  // Current group names that a departed player's id match explains:
  // they are that player's removal case, not unknown-name mysteries.
  const departedIdNames = new Set();
  for (const [userId, dep] of Object.entries(departedMap)) {
    // A panel clan-removal (via 'panel') flags even when the person
    // is still in the guild - they left the clan, not the server.
    // A plain server-leave entry for someone back in the guild is a
    // rejoin that the rejoin hook missed: stay silent.
    if (!dep || (inGuild.has(userId) && dep.via !== 'panel')) continue;
    const snapshot = {
      rsns: Array.isArray(dep.rsns) ? dep.rsns : [],
      womIds: dep.womIds && typeof dep.womIds === 'object' ? dep.womIds : {},
    };
    const match = departedGroupMatch(snapshot, gIndex, gIds);
    for (const display of match.idNames) {
      for (const key of nameKeys(display)) departedIdNames.add(key);
    }
    const issue = removeIssue(userId, match.displays, match.tokens);
    if (!issue) continue;
    coveredDeparted.add(userId);
    const rsns = issue.rsns.join(', ');
    const who = dep.name || resolve(userId);
    removals.push({
      ...issue,
      kind: 'remove',
      name: who,
      line: LINES.leave(who, rsns),
      text: TEXT.leave(who, rsns),
    });
  }

  for (const [userId, rec] of Object.entries(records)) {
    if (!rec || (rec.standing !== 'member' && rec.standing !== 'guest')) continue;
    const entry = linkMap[userId];
    if (!entry) continue;
    if (!inGuild.has(userId)) {
      if (coveredDeparted.has(userId)) continue;
      // The backstop path matches by player id too, off the ids the
      // link record itself holds: same rename, same dropped alert.
      const held = memberRsns(entry);
      const match = departedGroupMatch(
        { rsns: held, womIds: womIdsFromLinkEntry(entry, held) }, gIndex, gIds);
      const issue = removeIssue(userId, match.displays, match.tokens);
      if (issue) {
        const rsns = issue.rsns.join(', ');
        removals.push({
          ...issue,
          kind: 'remove',
          name: resolve(userId),
          line: LINES.leave(resolve(userId), rsns),
          text: TEXT.leave(resolve(userId), rsns),
        });
      }
      continue;
    }
    if (rec.standing !== 'member') continue;
    if (settledUsers.has(userId)) continue;
    const at = typeof rec.at === 'number' ? rec.at : 0;
    if (now - at < APPROVAL_AGE_MS) continue;
    const missing = rsnsMissing(entry, gIndex)
      .filter((rsn) => !settledRsns.has(normName(rsn)));
    if (missing.length) {
      missingList.push({
        userId,
        rsns: missing,
        issue: {
          key: `missing:${userId}:${keyPart(missing)}`,
          kind: 'missing',
          userId,
          name: resolve(userId),
          rsns: missing,
          settle: missing,
          line: LINES.missing(resolve(userId), missing.join(', ')),
          text: TEXT.missing(resolve(userId), missing.join(', ')),
        },
      });
    }
  }

  // Group names no link record explains. Any entry in the link store
  // counts, member or guest: a name somebody holds is not a rename
  // mystery even when its owner is not a recorded member. A settled
  // name is explained by the ruling, so it is not listed either.
  const known = new Set();
  for (const entry of Object.values(linkMap)) {
    for (const rsn of memberRsns(entry)) {
      for (const key of nameKeys(rsn)) known.add(key);
    }
  }
  // A departed snapshot explains its names too: they are a removal
  // case above, not an unknown-name mystery.
  for (const dep of Object.values(departedMap)) {
    if (!dep || !Array.isArray(dep.rsns)) continue;
    for (const rsn of dep.rsns) {
      for (const key of nameKeys(rsn)) known.add(key);
    }
  }
  // And the current names of id-matched departed players (collected
  // in the departed pass above): a renamed leaver's new name is
  // their removal case, never an unknown-name mystery.
  for (const key of departedIdNames) known.add(key);
  const unknown = [];
  for (const [key, display] of gIndex) {
    if (!known.has(key) && !settledRsns.has(key)) unknown.push(display);
  }

  // Rename pairing: an unknown group name that appears in exactly
  // one missing member's display name is that member's new name.
  // One rename line replaces the member's missing line and the
  // name's place in the unknown list. When the name could belong
  // to more than one missing member, nothing pairs and the plain
  // lines stand - the sweep never guesses between people.
  const renames = [];
  const pairedUsers = new Set();
  const pairedNames = new Set();
  for (const display of unknown) {
    const key = normName(display);
    const candidates = missingList.filter(
      (m) => !pairedUsers.has(m.userId) && normName(resolve(m.userId)).includes(key),
    );
    if (candidates.length !== 1) continue;
    pairedUsers.add(candidates[0].userId);
    pairedNames.add(display);
    renames.push({
      key: `rename:${candidates[0].userId}:${key}`,
      kind: 'rename',
      userId: candidates[0].userId,
      name: resolve(candidates[0].userId),
      settle: [...candidates[0].rsns, display],
      line: LINES.rename(resolve(candidates[0].userId), candidates[0].rsns.join(', '), display),
      text: TEXT.rename(resolve(candidates[0].userId), candidates[0].rsns.join(', '), display),
    });
  }

  const issues = [...removals, ...renames];
  for (const m of missingList) {
    if (!pairedUsers.has(m.userId)) issues.push(m.issue);
  }
  const remainingUnknown = unknown.filter((d) => !pairedNames.has(d));
  if (remainingUnknown.length) {
    remainingUnknown.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    issues.push({
      key: `unknown:${keyPart(remainingUnknown)}`,
      kind: 'unknown',
      name: remainingUnknown.join(', '),
      settle: [...remainingUnknown],
      line: LINES.unknown(remainingUnknown.join(', ')),
      text: TEXT.unknown(remainingUnknown.join(', ')),
    });
  }
  return issues;
}

// ---- Alert state ----------------------------------------------------
// Only this feature's own file is ever written. A corrupt or missing
// file reads as a first run rather than throwing, and a file from
// before the panel (just { sent, messageId, sig }) loads with every
// newer field empty.
//   sent       key -> ms it was first pinged for (the ping dedup)
//   threadId   the WOM Sync thread; messageId the panel message in it
//   cases      what the panel shows now (the button handlers read it)
//   pings      key -> the ping message id, deleted when the case clears
//   appCases   userId -> open applicant name case (never swept away)
//   page       the panel page being shown
//   cleanedOld / ccDropped  one-time migration flags
function emptyState() {
  return {
    sent: {}, messageId: null, sig: null, threadId: null, cases: [], pings: {},
    appCases: {}, page: 0, cleanedOld: false, ccDropped: false, headerPostId: null,
  };
}

function loadState() {
  const out = emptyState();
  try {
    // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
    const raw = require('../store').loadJsonPlain(STATE_FILE, () => null);
    if (!raw || typeof raw !== 'object') return out;
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? { ...v } : {});
    out.sent = obj(raw.sent);
    out.messageId = typeof raw.messageId === 'string' ? raw.messageId : null;
    out.sig = typeof raw.sig === 'string' ? raw.sig : null;
    out.threadId = typeof raw.threadId === 'string' ? raw.threadId : null;
    out.cases = Array.isArray(raw.cases) ? raw.cases.filter((c) => c && typeof c.key === 'string') : [];
    out.pings = obj(raw.pings);
    out.appCases = obj(raw.appCases);
    out.page = Number.isInteger(raw.page) && raw.page > 0 ? raw.page : 0;
    out.cleanedOld = raw.cleanedOld === true;
    out.ccDropped = raw.ccDropped === true;
    out.headerPostId = typeof raw.headerPostId === 'string' ? raw.headerPostId : null;
  } catch { /* first run or unreadable: start empty */ }
  return out;
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    sent: state.sent,
    messageId: state.messageId || null,
    sig: state.sig || null,
    threadId: state.threadId || null,
    cases: state.cases || [],
    pings: state.pings || {},
    appCases: state.appCases || {},
    page: state.page || 0,
    cleanedOld: !!state.cleanedOld,
    ccDropped: !!state.ccDropped,
    headerPostId: state.headerPostId || null,
  });
}

// Drop `sent` keys whose issue is no longer in the current set (the
// member was removed from the group, added to it, or the name matched
// again). Returns true when anything changed. Only `sent` is pruned:
// applicant cases live in appCases and end by their own rule.
function pruneState(state, currentKeys) {
  let changed = false;
  for (const key of Object.keys(state.sent)) {
    if (!currentKeys.has(key)) {
      delete state.sent[key];
      changed = true;
    }
  }
  return changed;
}

// State writers run one at a time: a button tap, the sweep and a
// leave can all land together, and each reads then rewrites the file.
let lockTail = Promise.resolve();
function withLock(fn) {
  const run = lockTail.then(fn, fn);
  lockTail = run.catch(() => {});
  return run;
}

// ---- Applicant cases ----------------------------------------------------
function applicantCase(userId, rec) {
  const names = (rec.names || []).join(', ');
  return {
    key: `applicant:${userId}`,
    kind: 'applicant',
    userId,
    name: names || (rec.typed ? String(rec.typed) : ''),
    line: LINES.applicant(userId, rec.typed, names),
    text: TEXT.applicant(userId, rec.typed, names),
  };
}

function applicantCases(state) {
  return Object.entries(state.appCases || {}).map(([userId, rec]) => applicantCase(userId, rec));
}

// The recruit flow's hook (the apply-form job): file, or refresh, the
// "name not on Wise Old Man" case for one applicant. Async, never
// throws, true when the case is on the panel. Filing again for the
// same user replaces the line and posts no second ping.
async function addApplicantNameCase(client, { userId, typed, names } = {}) {
  try {
    const id = userId ? String(userId) : '';
    const dropped = (Array.isArray(names) ? names : [names]).map((n) => String(n || '').trim()).filter(Boolean);
    if (!client || !id || !dropped.length) return false;
    // Presence + open-application checks (Dec 9, 2026): a case is
    // filed only for someone who is still in the guild with an
    // application actually open. An approved applicant (standing
    // member/guest), a departed one, or an id with no submitted
    // application never gets a case - before tonight the case was
    // filed on the caller's word alone and could outlive the
    // application by weeks.
    // The one open-application rule (src/applications/application-open.js): a
    // case is filed only for an application that is actually open;
    // a decided application (approved Friend included) never gets
    // a case.
    const app = store.getApplicationFull(config.guildId, id);
    const openCtx = {
      standing: store.getMembership(config.guildId) || {},
      decidedThreads: store.getDecidedThreads(config.guildId),
      decisions: store.getApplicationStats(config.guildId),
    };
    if (!isOpenApplication(id, app, openCtx)) return false;
    try {
      const guild = client.guilds && client.guilds.cache ? client.guilds.cache.get(config.guildId) : null;
      const { presenceOf } = require('../actionable');
      if ((await presenceOf(guild, id)) === false) return false;
    } catch { /* presence unknown: file as before */ }
    return await withLock(async () => {
      const state = loadState();
      state.appCases[id] = {
        typed: String(typed || '').trim() || dropped.join(', '),
        names: dropped,
        at: (state.appCases[id] && state.appCases[id].at) || Date.now(),
      };
      const sweepCases = state.cases.filter((c) => c.kind !== 'applicant');
      const action = await updatePanel(client, state, [...sweepCases, ...applicantCases(state)]);
      saveState(state);
      return action !== null;
    });
  } catch (err) {
    console.error('[wom-sync] applicant case failed:', err.message);
    return false;
  }
}

// Every sweep re-checks each open applicant case: it clears when every
// dropped name resolves on Wise Old Man (getStats, not group
// membership) or the applicant's rsn-links hold the name. A failed
// lookup keeps the case. It also clears when the application itself
// is gone (Dec 9, 2026): the record is removed on deny and on an
// applicant's leave, and an approved applicant holds a standing -
// in every case the application is closed and the case has nothing
// left to chase. Mutates state.appCases; returns true on change.
async function recheckApplicantCases(state) {
  let changed = false;
  const links = loadLinks();
  for (const [userId, rec] of Object.entries(state.appCases)) {
    const app = store.getApplicationFull(config.guildId, userId);
    const standing = (store.getMembership(config.guildId) || {})[userId];
    if (!app || standing) {
      delete state.appCases[userId];
      changed = true;
      continue;
    }
    const linked = new Set(memberRsns(links[userId]).map(normName));
    let allOk = true;
    for (const name of rec.names || []) {
      if (linked.has(normName(name))) continue;
      let stats = null;
      try { stats = await wom.getStats(name); } catch { stats = null; }
      if (!stats || stats.notFound) { allOk = false; break; }
    }
    if (allOk) {
      delete state.appCases[userId];
      changed = true;
    }
  }
  return changed;
}

// Clear one applicant's case outright (Dec 9, 2026): called when the
// application closes - denied, or the applicant leaves - so the case
// leaves the panel the same hour, not at the next daily sweep.
// Never throws; true when a case was open.
async function clearApplicantNameCase(client, userId) {
  try {
    const id = userId ? String(userId) : '';
    if (!id) return false;
    return await withLock(async () => {
      const state = loadState();
      if (!state.appCases || !state.appCases[id]) return false;
      delete state.appCases[id];
      if (client) {
        const sweepCases = state.cases.filter((c) => c.kind !== 'applicant');
        await updatePanel(client, state, [...sweepCases, ...applicantCases(state)]);
      }
      saveState(state);
      return true;
    });
  } catch (err) {
    console.error('[wom-sync] applicant case clear failed:', err.message);
    return false;
  }
}

// ---- Panel home ---------------------------------------------------------
// The "WOM Sync" thread under Bot-Commands-Staff
// (config.womSync.panelChannelId), like the other staff panels: the
// stored id first, then a search of active and archived threads by
// name in that parent only, else a new thread. A stored thread whose
// parent is not the configured one is abandoned (never deleted from
// here). Never the CC checklist thread. Returns the thread or null.
async function findPanelThread(client, state) {
  const parentId = config.womSync && config.womSync.panelChannelId;
  let id = null;
  if (state.threadId) {
    let existing = null;
    let fetchErr = null;
    try { existing = await client.channels.fetch(state.threadId); } catch (err) { fetchErr = err; }
    if (!existing && fetchErr && fetchErr.code !== 10003 && fetchErr.code !== 10008) {
      // Transient Discord error (network, 5xx, rate limit): the
      // thread may well still exist. Leave every stored id
      // untouched and skip this pass - wiping them here posted a
      // duplicate panel and orphaned the old pings (Dec 12, 2026,
      // the panel class fix; cc-checklist's rule).
      console.error('[wom-sync] panel thread fetch failed (transient), stored ids kept:', fetchErr.message);
      return null;
    }
    if (existing && parentId && existing.parentId !== parentId) existing = null;
    if (existing) id = existing.id;
    else {
      state.threadId = null;
      state.messageId = null;
      state.sig = null;
      state.pings = {};
    }
  }
  if (!id) {
    const parent = parentId ? await needChannel(client, parentId, 'wom-sync panel parent') : null;
    if (!parent || !parent.threads) return null;
    let found = null;
    try {
      const active = await parent.threads.fetchActive();
      found = [...active.threads.values()].find((t) => t.name === PANEL_THREAD_NAME) || null;
    } catch { /* fall through to archived */ }
    if (!found) {
      try {
        const archived = await parent.threads.fetchArchived({ limit: 100 });
        found = [...archived.threads.values()].find((t) => t.name === PANEL_THREAD_NAME) || null;
      } catch { /* fall through to create */ }
    }
    if (!found) {
      try {
        found = await parent.threads.create({
          name: PANEL_THREAD_NAME,
          autoArchiveDuration: 10080,
          type: ChannelType.PublicThread,
          reason: 'WOM Sync panel',
        });
        await deleteThreadNotification(parent, found);
      } catch (err) {
        console.error('[wom-sync] could not create the WOM Sync thread:', err.message);
        return null;
      }
    }
    id = found.id;
    // A different thread than the one the panel message lived in.
    if (state.threadId !== id) {
      state.messageId = null;
      state.sig = null;
      state.pings = {};
    }
    state.threadId = id;
  }
  const threadId = state.threadId;
  return needChannel(client, threadId, 'wom-sync panel thread');
}

// First-run cleanup of the old posts: the bot's own WOM Sync Check
// embeds in the CC Rank Checklist thread (the old posts were never
// tracked), found in its last 100 messages.
async function clearOldSyncEmbeds(client) {
  const ccThreadId = config.ccChecklist && config.ccChecklist.threadId;
  if (!ccThreadId || !client.user || !client.user.id) return true;
  try {
    const old = await client.channels.fetch(ccThreadId);
    if (!old || !old.messages || typeof old.messages.fetch !== 'function') return false;
    const fetched = await old.messages.fetch({ limit: 100 });
    for (const msg of fetched ? [...fetched.values()] : []) {
      if (!msg || !msg.author || msg.author.id !== client.user.id) continue;
      const title = msg.embeds && msg.embeds[0] && (msg.embeds[0].title || (msg.embeds[0].data && msg.embeds[0].data.title));
      if (title !== PANEL_TITLE) continue;
      await msg.delete().catch(() => {});
    }
    return true;
  } catch (err) {
    console.error('[wom-sync] old embed cleanup failed:', err.message);
    return false;
  }
}

// First-run migrations, each flagged in state once it has succeeded:
// the old posts out of the CC thread, the old WOM entries out of
// the CC checklist.
async function runMigrations(client, state) {
  if (!state.cleanedOld && await clearOldSyncEmbeds(client)) state.cleanedOld = true;
  if (!state.ccDropped) {
    try {
      const guild = client.guilds && client.guilds.cache.get(config.guildId);
      if (guild) {
        const n = await ccChecklist.dropWomEntries(guild);
        if (n) console.log(`WOM sync: dropped ${n} old WOM entries from the CC checklist.`);
        state.ccDropped = true;
      }
    } catch (err) {
      console.error('[wom-sync] CC checklist WOM drop failed:', err.message);
    }
  }
}

async function deleteMessage(channel, id) {
  if (!id || !channel || !channel.messages) return;
  const msg = await safeFetch(channel.messages.fetch(id), 'wom-sync ping cleanup');
  if (msg) await msg.delete().catch(() => {});
}

// ---- Panel update ---------------------------------------------------------
// Bring the panel in line with a full case list (sweep issues plus
// applicant cases): post or edit the panel, post one owner-only ping
// per new case, delete the ping of every case that is gone. Mutates
// state (the caller saves). Returns 'posted' / 'edited' / 'silent',
// or null when the panel could not be reached (nothing was changed,
// so the caller's pings stay owed).
async function updatePanel(client, state, cases, { force = false } = {}) {
  if (!client) return null;
  await runMigrations(client, state);
  const channel = await findPanelThread(client, state);
  if (!channel || typeof channel.send !== 'function') return null;
  // The header (the header set, Dec 26, 2026): the shared door
  // keeps the header post standing pinned above the panel before
  // the panel is touched. A transient header read skips the whole
  // pass, the same shape as a transient panel fetch below:
  // nothing changed, so the caller's pings stay owed. A header
  // that (re)posted in this pass, or a panel found standing above
  // its header, re-posts the panel under the header through the
  // conversion branch below; the panel keeps its own pin state
  // either way (it stands unpinned; only the header is pinned).
  const header = await panelHeader.ensurePanelHeader({
    channel,
    botId: client.user ? client.user.id : null,
    tag: '[wom-sync]',
    artFile: HEADER_ART_FILE,
    artName: HEADER_ART_NAME,
    headerPostId: state.headerPostId || null,
    panelPostId: state.messageId || null,
    recordHeaderPostId: (id) => { state.headerPostId = id; },
  });
  if (header.unknown) return null;
  const list = orderCases(cases);
  const keys = new Set(list.map((c) => c.key));
  pruneState(state, keys);

  // Keep the page in range, then work out the panel message.
  const pages = pageCount(list.length);
  state.page = Math.min(Math.max(0, state.page || 0), pages - 1);
  // The card form (Dec 19, 2026): the same page of cases as a
  // picture, the case buttons under it unchanged. The form rides the
  // signature so a card-service outage and recovery each re-render
  // the panel once; the style marker (v2, Dec 24, 2026) rides it too,
  // so the first pass after the card-style conversion re-renders once.
  const cardFileList = await staffCard.cardFiles('wom-sync.png',
    staffCard.womCard(list, state.page, PER_PAGE, state.sent, Date.now(), HEADINGS));
  // The stored layout's version rides the signature too, so an
  // owner's edit (or its removal) re-renders the panel once.
  const sig = `${signatureOf(list, state.page)}:${cardFileList ? 'card' : 'text'}:v2${layouts.sigPart(SURFACE)}`;
  let action = 'silent';
  try {
    let msg = null;
    if (state.messageId) {
      const res = await safeFetchResult(channel.messages.fetch(state.messageId), 'wom-sync panel');
      if (res.error && !res.gone) {
        // Temporary Discord error (not 10008): skip this update
        // rather than post a duplicate panel. Nothing was changed,
        // so the caller's pings stay owed (Dec 12, 2026).
        console.warn('[wom-sync] panel update skipped (fetch failed, not Unknown Message).');
        return null;
      }
      msg = res.value;
    }
    const built = buildPanelPayload(list, state.page);
    // The owner's stored layout (src/layouts) posts in place of the
    // built-in frame when one stands and passes the payload check;
    // the per-case and paging rows stay live.
    const payload = layouts.applyPanelLayout(SURFACE, buildPayload(cardFileList, built), { liveRows: ['womsync:'] });
    if (!msg) {
      const posted = await channel.send(payload);
      state.messageId = posted.id;
      state.sig = sig;
      action = 'posted';
    } else if ((msg.flags && typeof msg.flags.has === 'function'
      && !msg.flags.has(MessageFlags.IsComponentsV2))
      || header.posted || panelHeader.headerBelowPanel(header.msg, msg)) {
      // Conversion (Dec 24, 2026): a pre-style post cannot take the
      // new card style by edit, so the first refresh that finds one
      // deletes it and the fresh post below takes its place and its
      // pin. A message whose flags cannot be read is left to the
      // plain edit path. A failed delete posts nothing: the next
      // refresh retries rather than duplicating the panel. The
      // header set (Dec 26, 2026) folds its own re-post into the
      // same branch: a header that posted in this pass, or a panel
      // standing above its header, takes the delete-and-repost
      // path so the panel lands under the header.
      const pinNew = !!msg.pinned;
      try {
        await msg.delete();
      } catch (err) {
        console.error('[wom-sync] old post delete failed:', err.message);
        return null;
      }
      const posted = await channel.send(payload);
      state.messageId = posted.id;
      state.sig = sig;
      action = 'posted';
      if (pinNew && typeof posted.pin === 'function') {
        await posted.pin().catch((err) => console.error('[wom-sync] pin failed:', err.message));
      }
    } else if (force || state.sig !== sig) {
      await msg.edit(payload);
      state.sig = sig;
      action = 'edited';
    }
  } catch (err) {
    console.error('[wom-sync] panel update failed:', err.message);
    return null;
  }
  state.cases = list;

  // Pings: a ping goes out for a key never pinged for; a ping whose
  // case is gone comes down.
  for (const [key, pingId] of Object.entries(state.pings)) {
    if (keys.has(key)) continue;
    await deleteMessage(channel, pingId);
    delete state.pings[key];
  }
  for (const c of list) {
    if (state.sent[c.key]) continue;
    try {
      const ping = await channel.send(buildPingPayload(c));
      state.pings[c.key] = ping.id;
      state.sent[c.key] = Date.now();
    } catch (err) {
      console.error('[wom-sync] ping failed:', err.message);
    }
  }
  return action;
}

// The fallback both removal handlers share when the full issue
// list could not be computed (guild presence unavailable): a gap
// in the inputs is not drift, so only post when there is no panel
// yet and this case was never alerted. The next daily sweep
// rebuilds the full list either way.
async function postLoneRemoveCase(client, issue, who) {
  return withLock(async () => {
    const state = loadState();
    if (state.messageId || state.sent[issue.key]) return false;
    const action = await updatePanel(client, state, [
      { ...issue, kind: 'remove', name: who, line: LINES.leave(who, issue.rsns.join(', ')), text: TEXT.leave(who, issue.rsns.join(', ')) },
      ...applicantCases(state),
    ]);
    saveState(state);
    return action !== null;
  });
}

// ---- Leave handler ----------------------------------------------------
// Called from the guildMemberRemove handler in index.js, alongside
// the connect-code revoke (which it does not touch). Never throws.
async function onMemberLeave(client, member) {
  try {
    if (!member || !member.id) return false;
    // Presence here is the RSN link, not the membership record
    // (Dec 23, 2026): a Friend of the Clan holds no record by
    // design, and the old record gate skipped their departure
    // exactly the way the leaver-cleanup gate did - no snapshot,
    // no removal alert, even with their names still in the group.
    // The link gate below is the real test: no link, no RSNs to
    // match against the group, nothing to snapshot or alert on.
    const entry = loadLinks()[member.id];
    if (!entry || !memberRsns(entry).length) return false;

    // Snapshot the departure now, before anything else can change:
    // the sweep's removal check reads this registry, so a later
    // cleanup of the record or the link cannot silence it. Recorded
    // even when the WOM fetch below fails - a failed fetch is not
    // drift, but the departure still happened.
    const name = member.displayName || (member.user && member.user.username) || `user ${member.id}`;
    const heldRsns = memberRsns(entry);
    const heldIds = womIdsFromLinkEntry(entry, heldRsns);
    recordDeparture(member.id, name, heldRsns, 'leave', heldIds);

    const group = await fetchGroup();
    if (!group) {
      // WOM is unreachable: a failed fetch is not drift. Log and skip.
      console.warn('[wom-sync] leave check skipped: WOM group fetch failed.');
      return false;
    }
    const match = departedGroupMatch(
      { rsns: heldRsns, womIds: heldIds }, groupIndex(group.names), group.byId);
    const issue = removeIssue(member.id, match.displays, match.tokens);
    if (!issue) return false;

    // The standing embed is the only post: run the same apply path
    // as the sweep, which recomputes every open issue (this
    // departure included, via the registry snapshot above).
    const issues = await collectIssues(client);
    if (issues) return applyIssues(client, issues);

    // The sweep could not compute (guild presence unavailable):
    // the shared lone-case fallback decides whether to post.
    return await postLoneRemoveCase(client, issue, name);
  } catch (err) {
    console.error('[wom-sync] leave alert failed:', err.message);
    return false;
  }
}

// ---- Clan-removal handler ----------------------------------------------
// Called from the leaver cleanup's panel path (src/leavers/leaver-cleanup.js)
// after a staff Remove-from-clan case opens. The person left the
// clan but may still be in the Discord server, so neither the leave
// hook nor (before the via-'panel' registry handling) the sweep
// would ever flag them. Same shape as the leave handler: snapshot
// the departure, then run the shared apply path, which recomputes
// every open issue - this removal included, via the registry
// snapshot - and posts the case with one owner-only ping. The
// removal issue key is the sweep's own key, so the daily sweep
// dedups against it (state.sent) and never reports it twice.
// Standing is untouched here by design (owner ruling, Dec 8, 2026:
// keep them how they are - no Guest / Friend landing). Never throws.
async function onClanRemove(client, { userId, name, rsns } = {}) {
  try {
    const id = userId ? String(userId) : '';
    const held = (Array.isArray(rsns) ? rsns : [])
      .filter((r) => typeof r === 'string' && r.trim())
      .map((r) => r.trim());
    if (!client || !id || !held.length) return false;
    const who = typeof name === 'string' && name ? name : `user ${id}`;
    recordDeparture(id, who, held, 'panel');

    const group = await fetchGroup();
    if (!group) {
      // WOM is unreachable: a failed fetch is not drift. The registry
      // snapshot above keeps the case for the next daily sweep.
      console.warn('[wom-sync] clan-remove check skipped: WOM group fetch failed.');
      return false;
    }
    // The cleanup's own record (made when the case opened) merged
    // the link's player ids into the registry entry; match on them
    // as well as the names, like the sweep does.
    const dep = loadDeparted()[id];
    const match = departedGroupMatch(
      { rsns: held, womIds: dep && dep.womIds ? dep.womIds : {} },
      groupIndex(group.names), group.byId);
    const issue = removeIssue(id, match.displays, match.tokens);
    if (!issue) return false;

    const issues = await collectIssues(client);
    if (issues) return applyIssues(client, issues);

    // Same fallback as the leave handler: only post when there is
    // no panel yet and this case was never alerted.
    return await postLoneRemoveCase(client, issue, who);
  } catch (err) {
    console.error('[wom-sync] clan-remove alert failed:', err.message);
    return false;
  }
}

// Recompute the panel from the live inputs (Dec 9, 2026): called at
// the end of a leave / rejoin / case open / case restore, so the
// panel's picture never waits for the daily sweep to catch up.
// Never throws; true when the panel changed.
async function refreshPanel(client) {
  try {
    if (!client) return false;
    const issues = await collectIssues(client);
    if (!issues) return false;
    return await applyIssues(client, issues);
  } catch (err) {
    console.error('[wom-sync] panel refresh failed:', err.message);
    return false;
  }
}

// ---- Rejoin -----------------------------------------------------------
// Called from the guildMemberAdd handler in index.js: a rejoin ends
// the departed case, so the removal alert stands down. A PANEL
// removal is the exception (Dec 9, 2026): while its cleanup case is
// still open, the departure record stays - clearing it would let
// the sweep go quiet about someone staff removed who has not been
// restored. Never throws.
async function onMemberRejoin(client, userId) {
  try {
    if (!userId) return;
    const id = String(userId);
    const dep = loadDeparted()[id];
    let keep = false;
    if (dep && dep.via === 'panel') {
      try {
        const c = require('../leavers/leaver-cleanup').getCase(id);
        keep = !!(c && c.openedBy === 'panel');
      } catch { /* no cleanup module state: clear as before */ }
    }
    if (!keep) clearDeparture(id);
    if (client) await refreshPanel(client);
  } catch (err) {
    console.error('[wom-sync] rejoin clear failed:', err.message);
  }
}

// ---- Daily sweep ------------------------------------------------------
// Who is still in the guild. `live` says whether the answer came
// from a FRESH member fetch: the strict fetch first, then the
// shared cache (which may serve a minutes-old copy after a failed
// fetch), then the roles snapshot file (up to 5 minutes old).
// Issue computation may use any of them, but the departed prune
// below acts only on a live list (Dec 15, 2026, deep review B10):
// on a failed fetch the snapshot can still show a person who just
// left, and pruning their brand-new leave entry against it would
// delete the departure the leave hook recorded moments earlier.
// Null when no source can answer, so the sweep fails closed
// instead of guessing at drift.
async function guildPresence(guild) {
  const shape = (members, live) => ({
    ids: new Set(members.keys()),
    live,
    nameOf: (id) => {
      const m = members.get(id);
      return m ? m.displayName || (m.user && m.user.username) || `user ${id}` : `user ${id}`;
    },
  });
  try {
    const { getMembersStrict, getMembers } = require('../guild-cache');
    const fresh = await getMembersStrict(guild);
    if (fresh) return shape(fresh, true);
    const cached = await getMembers(guild);
    if (cached) return shape(cached, false);
  } catch { /* fall through to the snapshot */ }
  try {
    const snap = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
    if (snap && snap.members && typeof snap.members === 'object') {
      return { ids: new Set(Object.keys(snap.members)), live: false, nameOf: (id) => `user ${id}` };
    }
  } catch { /* no snapshot yet */ }
  return null;
}

// The current issue list, or null when a source the sweep depends
// on is unavailable (no guild, WOM down, guild presence unknown):
// a gap in the inputs is not drift, so the sweep stays silent.
async function collectIssues(client) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) return null;
  const group = await fetchGroup();
  if (!group) {
    console.warn('[wom-sync] sweep skipped: WOM group fetch failed.');
    return null;
  }
  const groupNames = group.names;
  const presence = await guildPresence(guild);
  if (!presence) {
    console.warn('[wom-sync] sweep skipped: guild membership unavailable.');
    return null;
  }
  // Prune the departed registry against this run's facts before
  // computing. A server-leave entry ends when the person is back
  // in the guild: the rejoin / restore / approval paths clear
  // their own entries (clearDeparture), and this presence prune
  // is the backstop for a rejoin the bot never saw. A panel
  // clan-removal entry is exempt from the presence prune - that
  // person is expected to still be in the guild - and keeps its
  // Dec 9, 2026 lifecycle: it ends when none of its snapshot RSNs
  // remain in the group (by name OR by player id, so a departed
  // player who renamed in game keeps their entry until the id
  // itself is out of the group), or on restore / rejoin.
  //
  // A server-leave entry does NOT end when its RSNs leave the
  // group (fixed Dec 14, 2026). That condition resolves the
  // removal ALERT - computeSweep simply raises no issue for an
  // entry whose names match nothing in the group - but the
  // registry is also the durable departed record behind the
  // departed gate (src/actionable.js), written to survive
  // whatever later happens to the record or the link. Deleting a
  // leave entry on the group match wiped the record of departed
  // people whose RSNs were never in the group at all
  // (Tigershrimp, written Dec 12, 2026 and gone by the next
  // morning's backup; Not Niko, pruned by the Dec 14, 2026 daily
  // sweep) while their cases were still open and their records
  // still said left. Leave entries now persist until the person
  // is back in the guild or a restore / approval clears them.
  const departed = loadDeparted();
  const gIndex = groupIndex(groupNames);
  let departedChanged = false;
  for (const [userId, dep] of Object.entries(departed)) {
    // The presence backstop prunes only against a LIVE member list:
    // a stale cache or snapshot answer never deletes a leave entry
    // (Dec 15, 2026, deep review B10 - fail closed, like the
    // checklist resolution check).
    const backInGuild = presence.live && presence.ids.has(userId) && !(dep && dep.via === 'panel');
    let panelDone = false;
    if (dep && dep.via === 'panel') {
      const snapshot = {
        rsns: Array.isArray(dep.rsns) ? dep.rsns : [],
        womIds: dep && dep.womIds && typeof dep.womIds === 'object' ? dep.womIds : {},
      };
      panelDone = !departedGroupMatch(snapshot, gIndex, group.byId).displays.length;
    }
    if (backInGuild || panelDone) {
      delete departed[userId];
      departedChanged = true;
    }
  }
  if (departedChanged) saveDeparted(departed);
  return computeSweep({
    membership: store.getMembership(config.guildId),
    links: loadLinks(),
    groupNames,
    groupIds: group.byId,
    inGuild: presence.ids,
    nameOf: presence.nameOf,
    now: Date.now(),
    settled: loadSettled(),
    departed,
  });
}

// Line the panel up with one computed issue list: applicant cases
// ride along (they are never pruned by the issue set), the panel and
// pings follow. Returns true when the panel changed (posted or
// edited). The sweep passes { sweep: true } to re-check the open
// applicant cases first.
async function applyIssues(client, issues, { sweep = false } = {}) {
  return withLock(async () => {
    const state = loadState();
    if (sweep) await recheckApplicantCases(state);
    const cases = [...issues, ...applicantCases(state)];
    const before = Object.keys(state.sent).length;
    const action = await updatePanel(client, state, cases);
    if (action === null) {
      if (sweep) saveState(state); // applicant clears still stand
      return false;
    }
    saveState(state);
    if (action !== 'silent') {
      console.log(`WOM sync: panel ${action} (${cases.length} open, ${Object.keys(state.sent).length - before} new).`);
    }
    return action !== 'silent';
  });
}

async function runSweep(client, { rethrow = false } = {}) {
  try {
    if (!client) return false;
    const issues = await collectIssues(client);
    if (!issues) return false;
    return await applyIssues(client, issues, { sweep: true });
  } catch (err) {
    console.error('[wom-sync] sweep failed:', err.message);
    if (rethrow) throw err; // lets run() record the failure and alert Bot Health
    return false;
  }
}

// ---- Buttons ------------------------------------------------------------------
// What the check button does for one case. Returns 'cleared', 'kept'
// (a removal whose names are still in the group; `rsns` says which),
// or 'failed' (the live recheck could not reach Wise Old Man).
// freshKeys (fix pass): the keys of the issues a fresh recompute
// just produced, or null when the recompute was unavailable. A
// settleable case (missing / rename / unknown) that is no longer a
// live issue is NOT settled - the panel case was stale, the world
// already resolved it, and writing the names into sync-settled
// would silence a future real alert for them. It simply clears
// from the panel in the rebuild that follows.
async function settleCase(state, c, freshKeys = null) {
  if (c.kind === 'applicant') {
    // Panel state only: settling the name would silence a later real
    // missing-from-group alert for it once they are a member.
    delete state.appCases[c.userId];
    return { result: 'cleared' };
  }
  if (c.kind === 'remove') {
    // Removals are never settled away: clear only when the names are
    // really out of the group right now.
    const group = await fetchGroup();
    if (!group) return { result: 'failed' };
    const still = rsnsInGroup({ rsns: c.rsns || [] }, groupIndex(group.names));
    if (still.length) return { result: 'kept', rsns: still };
    // A departed player who renamed in game fails the name check
    // while their player id is still in the group: the case is
    // kept, under the current name, until the id itself is out.
    const userId = typeof c.key === 'string' ? c.key.split(':')[1] : null;
    const dep = userId ? loadDeparted()[userId] : null;
    if (dep && dep.womIds) {
      const byId = departedGroupMatch(
        { rsns: dep.rsns || [], womIds: dep.womIds }, groupIndex(group.names), group.byId);
      if (byId.displays.length) return { result: 'kept', rsns: byId.displays };
    }
    return { result: 'cleared' };
  }
  if (freshKeys && !freshKeys.has(c.key)) return { result: 'cleared' };
  if (settleRsns(c.settle || []) === null) return { result: 'failed', why: 'settle' };
  return { result: 'cleared' };
}

// The fresh issue keys for a button tap: one recompute, shared by
// every case the tap settles. Null when the recompute cannot run
// (callers then settle from the panel's own list, as before).
async function freshIssueKeys(client) {
  try {
    const issues = await collectIssues(client);
    return issues ? new Set(issues.map((i) => i.key)) : null;
  } catch {
    return null;
  }
}

async function rebuildAfterButtons(client, state, clearedKeys) {
  // Truth first: recompute every case. When the inputs are gone, keep
  // the panel's own list minus what was just cleared.
  const issues = await collectIssues(client);
  const sweepCases = issues || state.cases.filter((c) => c.kind !== 'applicant' && !clearedKeys.has(c.key));
  await updatePanel(client, state, [...sweepCases, ...applicantCases(state)], { force: true });
  saveState(state);
}

async function handleWomSyncButton(interaction) {
  const parts = interaction.customId.split(':');
  if (parts[0] !== 'womsync') return false;
  const action = parts[1];
  const client = interaction.client;
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return true;
  }

  if (action === 'prev' || action === 'next') {
    await withLock(async () => {
      const state = loadState();
      const pages = pageCount(state.cases.length);
      if (action === 'prev' && state.page > 0) state.page -= 1;
      if (action === 'next' && state.page < pages - 1) state.page += 1;
      await updatePanel(client, state, state.cases, { force: true });
      saveState(state);
    });
    await interaction.deferUpdate().catch(() => {});
    return true;
  }

  if (action === 'cancelclear') {
    await interaction.update({ content: TEXT.cancelled, components: [] });
    return true;
  }

  if (action === 'clearall') {
    const count = loadState().cases.length;
    if (!count) {
      await interaction.reply({ content: TEXT.clearAllNothing, ephemeral: true });
      return true;
    }
    const confirmRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('womsync:confirmclear').setLabel(`Yes, Clear All ${count}`).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('womsync:cancelclear').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    await interaction.reply({ content: TEXT.clearAllConfirm(count), components: [confirmRow], ephemeral: true });
    return true;
  }

  if (action === 'confirmclear') {
    await interaction.deferUpdate().catch(() => {});
    const out = await withLock(async () => {
      const state = loadState();
      const freshKeys = await freshIssueKeys(client);
      const cleared = new Set();
      let kept = 0;
      let failed = 0;
      for (const c of [...state.cases]) {
        let r;
        try { r = await settleCase(state, c, freshKeys); } catch (err) {
          console.error('[wom-sync] clear failed:', err.message);
          r = { result: 'failed' };
        }
        if (r.result === 'cleared') cleared.add(c.key);
        else if (r.result === 'kept') kept += 1;
        else failed += 1;
      }
      await rebuildAfterButtons(client, state, cleared);
      return { cleared: cleared.size, kept: kept + failed };
    });
    await interaction.editReply({ content: TEXT.clearAllDone(out.cleared, out.kept), components: [] }).catch(() => {});
    return true;
  }

  if (action === 'done') {
    const id = parts.slice(2).join(':');
    await interaction.deferReply({ ephemeral: true }).catch(() => {});
    const out = await withLock(async () => {
      const state = loadState();
      const idx = orderCases(state.cases).findIndex((c) => caseId(c.key) === id);
      if (idx < 0) return { gone: true };
      const c = orderCases(state.cases)[idx];
      let r;
      try { r = await settleCase(state, c, await freshIssueKeys(client)); } catch (err) {
        console.error('[wom-sync] settle failed:', err.message);
        r = { result: 'failed' };
      }
      if (r.result === 'cleared') await rebuildAfterButtons(client, state, new Set([c.key]));
      return { r, n: idx + 1 };
    });
    let content;
    if (out.gone) content = TEXT.caseGone;
    else if (out.r.result === 'kept') content = TEXT.stillInGroup(out.r.rsns.join(', '));
    else if (out.r.result === 'failed') content = out.r.why === 'settle' ? TEXT.settleFailed : TEXT.checkFailed;
    else content = TEXT.cleared(out.n);
    await interaction.editReply({ content }).catch(() => {});
    return true;
  }
  return false;
}

// One run a day at 14:00 UTC (a quiet hour for the clan): a timeout
// to the first run, then a plain 24h interval like the other daily
// loops in index.js.
function msUntilNextSweep(now = new Date()) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), SWEEP_HOUR_UTC, 0, 0, 0);
  let delay = next - now.getTime();
  if (delay <= 0) delay += 24 * 3600 * 1000;
  return delay;
}

// The most recent daily slot (SWEEP_HOUR_UTC) that has already
// arrived. A boot after the slot used to wait for tomorrow's slot
// even when today's pass never ran (a deploy near 14:00 UTC skipped
// a full day of drift and role repair); the start check below
// compares the recorded lastOk against this.
function lastSlotMs(now = new Date()) {
  const slot = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), SWEEP_HOUR_UTC, 0, 0, 0);
  return now.getTime() >= slot ? slot : slot - 24 * 3600 * 1000;
}

function sweepDue(now = new Date()) {
  try {
    const st = require('../job-status').readStatus();
    const lastOk = st && st['wom-sync-sweep'] && st['wom-sync-sweep'].lastOk;
    const t = lastOk ? Date.parse(lastOk) : NaN;
    return !Number.isFinite(t) || t < lastSlotMs(now);
  } catch {
    return false;
  }
}

function startWomSyncAlerts(client, run) {
  // One daily pass for both membership-sync sweeps: the WOM drift
  // check above and the role watch in src/staff/role-watch.js.
  // B36a: with a run(name, fn) wrapper from index.js the sweeps record
  // lastOk and report failures to Bot Health.
  const track = typeof run === 'function' ? run : (name, fn) => Promise.resolve().then(fn).catch(() => {});
  const runDailyPass = () => {
    track('wom-sync-sweep', () => runSweep(client, { rethrow: true }));
    track('role-watch-sweep', () => roleWatch.runSweep(client, { rethrow: true }));
  };
  // Re-anchor to the wall-clock slot after every pass (the old
  // setInterval drifted by each pass's runtime), and if today's
  // slot already passed without a recorded run, catch up shortly
  // after boot instead of waiting for tomorrow.
  const scheduleNext = () => {
    const t = setTimeout(() => { runDailyPass(); scheduleNext(); }, msUntilNextSweep());
    if (typeof t.unref === 'function') t.unref();
  };
  if (sweepDue()) {
    const t0 = setTimeout(() => { runDailyPass(); scheduleNext(); }, 60 * 1000);
    if (typeof t0.unref === 'function') t0.unref();
  } else {
    scheduleNext();
  }
}

module.exports = {
  TEXT,
  LINES,
  HEADINGS,
  PING_ROLE_ID,
  PANEL_THREAD_NAME,
  HEADER_ART_FILE,
  HEADER_ART_NAME,
  PER_PAGE,
  buildPanelPayload,
  buildPayload,
  buttonNameOf,
  buildPingPayload,
  orderCases,
  caseId,
  nameKeys,
  memberRsns,
  groupIndex,
  rsnsInGroup,
  departedGroupMatch,
  rsnsMissing,
  removeIssue,
  computeSweep,
  loadState,
  saveState,
  pruneState,
  signatureOf,
  updatePanel,
  findPanelThread,
  applyIssues,
  collectIssues,
  refreshPanel,
  addApplicantNameCase,
  clearApplicantNameCase,
  recheckApplicantCases,
  handleWomSyncButton,
  settleCase,
  onMemberLeave,
  onClanRemove,
  onMemberRejoin,
  runSweep,
  msUntilNextSweep,
  lastSlotMs,
  sweepDue,
  startWomSyncAlerts,
  APPROVAL_AGE_MS,
};
