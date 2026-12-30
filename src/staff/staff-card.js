'use strict';

// Shared shaping for the staff thread panel cards (Dec 19,
// 2026: "Build it" on the card-form pictures). Each staff panel
// computes its own words and numbers; this module shapes them into
// the card payload the card service draws (POST /api/cards/
// staff-panel, the Staff Hub renderer) and fetches the picture.
// When the card service is down, callers fall back to the panel's
// own embed payload, so a panel never goes blank.
//
// The readability rules live here once: one fact per line, the name
// first, waits in plain words, a person's name shown once (display
// name, RSN in brackets once where it matters), no raw Discord ids,
// no mascot. Entries that numbered buttons refer to carry their
// number, so the buttons under the card still line up.

const { AttachmentBuilder } = require('discord.js');
const showoff = require('../cards/showoff');
const rsnLinks = require('../rsn-links');
const { DAY_MS, HOUR_MS, fmtDayLong } = require('../utils');

// --- shared words -----------------------------------------------------------

function fmtWaited(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < HOUR_MS) return 'Under An Hour';
  if (ms < DAY_MS) {
    const h = Math.floor(ms / HOUR_MS);
    return `${h} Hour${h === 1 ? '' : 's'}`;
  }
  const d = Math.floor(ms / DAY_MS);
  return `${d} Day${d === 1 ? '' : 's'}`;
}

// fmtDayLong (the calendar-day long form) lives in utils and is
// re-exported below; it stays UTC on purpose - its input is a
// calendar day string, not an instant.

// Instants render on the house clock, America/New_York (Dec 23,
// 2026 fix): a mark made on a December 23 evening ET read as
// "December 24" because the day was taken in UTC, a day ahead of
// the local date. fmtDayLong stays UTC on purpose - its input is
// a calendar day string, not an instant.
const HOUSE_TIME_ZONE = 'America/New_York';
function longDay(ms) {
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: HOUSE_TIME_ZONE,
  });
}

function toneForAge(ms) {
  if (!Number.isFinite(ms) || ms < DAY_MS) return 'today';
  if (ms < 14 * DAY_MS) return 'days';
  return 'overdue';
}

function toneForStage(stage) {
  const s = Math.max(1, stage || 1);
  if (s <= 1) return 'today';
  if (s < 14) return 'days';
  return 'overdue';
}

// One name per person: the display name, with the RSN list in
// brackets once. The rule (Dec 23, 2026, shared with the panel
// embeds through src/rsn-links.js nameForList): a row carries
// exactly one bracket group, and the group carries the list text
// exactly as the shared list render produces it - so when a list
// follows, the name's own trailing bracket groups come off first
// (the approval nickname is "Nickname [RSN]", and a name bracket
// that is not the list, like "Pearls [Dr.Tim]", doubles the same
// way). A name that is only brackets falls back to the list; a
// name equal to the list needs no bracket at all.
function cleanWho(name, rsn) {
  const r = typeof rsn === 'string' ? rsn.trim() : '';
  let n = typeof name === 'string' ? name.trim() : '';
  if (r) {
    n = rsnLinks.nameForList(n);
    if (!n) return r;
    return n.toLowerCase() === r.toLowerCase() ? n : `${n} [${r}]`;
  }
  return n || 'Someone';
}

function contactedNote(contacted, kind, userId) {
  const rec = contacted && typeof contacted === 'object' ? contacted[`${kind}:${userId}`] : null;
  if (!rec || !Number.isFinite(rec.at)) return null;
  const day = longDay(rec.at);
  return day ? `Contacted ${day}` : null;
}

// --- Reminders ---------------------------------------------------------------

// rows/contacted are reminder-panel's own loadRows output and state.
// The two cards (Dec 24, 2026, the split): reminderCard draws the
// stage view only (not applied, guests, and since Dec 30, 2026
// the guest extension check-ins and member reach-outs), goneQuietCard the quiet
// view only; each is handed its own view's rows, so no row from
// one group can appear on the other group's card. Each card shows
// ONE page of its own list: the same five-at-a-time cut
// reminder-panel's panelPage makes over that view - so the picture
// shows exactly the people the named buttons under it can mark.
// The verdict still counts the FULL list of its own view, with
// the checklist card's page note when the list runs past one page.
// Rows arrive through reminder-panel's render view (visibleRows),
// so every stage chip here has landed; the chip prints the stage
// as it stands (the Math.max(1, ...) floor that once disguised a
// not-yet-due stage 0 as "Day 1" came out with the Dec 30, 2026
// rules fix - the view now keeps those rows off the card).
const REMINDER_PER_PAGE = 5; // reminder-panel's PER_PAGE, the CC checklist's page size
function reminderCard(rows, contacted, now, page = 0) {
  const safe = rows && typeof rows === 'object' ? rows : { notApplied: [], guests: [], goneQuiet: [] };
  const naAll = safe.notApplied || [];
  const guestAll = safe.guests || [];
  const extAll = safe.guestExt || [];
  const reachAll = safe.memberReach || [];
  const flat = [
    ...naAll.map((r, i) => ({ kind: 'na', r, num: i + 1 })),
    ...guestAll.map((r, i) => ({ kind: 'guest', r, num: naAll.length + i + 1 })),
    ...extAll.map((r, i) => ({ kind: 'ext', r, num: naAll.length + guestAll.length + i + 1 })),
    ...reachAll.map((r, i) => ({ kind: 'm90', r, num: naAll.length + guestAll.length + extAll.length + i + 1 })),
  ];
  const totalPages = Math.max(1, Math.ceil(flat.length / REMINDER_PER_PAGE));
  const p = Math.min(Math.max(0, Number.isFinite(page) ? page : 0), totalPages - 1);
  const slice = flat.slice(p * REMINDER_PER_PAGE, p * REMINDER_PER_PAGE + REMINDER_PER_PAGE);
  const naEntries = slice.filter((e) => e.kind === 'na').map(({ r, num }) => {
    const bits = [];
    const joined = longDay(r.since);
    if (joined) bits.push(`Joined ${joined}`);
    const note = contactedNote(contacted, 'na', r.userId);
    if (note) bits.push(note);
    return {
      name: `${num}. ${cleanWho(r.name, r.rsns || r.rsn)}`,
      facts: bits.length ? bits.join(', ') : null,
      chip: { text: `Day ${r.stage}`, tone: toneForStage(r.stage) },
    };
  });
  const guestEntries = slice.filter((e) => e.kind === 'guest').map(({ r, num }) => {
    const bits = [];
    const since = longDay(r.since);
    if (since) bits.push(`Guest Since ${since}`);
    const note = contactedNote(contacted, 'guest', r.userId);
    if (note) bits.push(note);
    return {
      name: `${num}. ${cleanWho(r.name, r.rsns || r.rsn)}`,
      facts: bits.length ? bits.join(', ') : null,
      chip: { text: `Day ${r.stage}`, tone: toneForStage(r.stage) },
    };
  });
  // The new clan rules' groups (Dec 30, 2026): the guest
  // extension check-ins and the member 90-day reach-outs draw in
  // the same shape under their own labels, after the guest group.
  const extEntries = slice.filter((e) => e.kind === 'ext').map(({ r, num }) => {
    const bits = [];
    const since = longDay(r.since);
    if (since) bits.push(`Guest Since ${since}`);
    const ends = longDay(r.extendedUntil);
    if (ends) bits.push(`Extended Time Ends ${ends}`);
    const note = contactedNote(contacted, 'ext', r.userId);
    if (note) bits.push(note);
    return {
      name: `${num}. ${cleanWho(r.name, r.rsns || r.rsn)}`,
      facts: bits.length ? bits.join(', ') : null,
      chip: { text: 'Extension', tone: 'overdue' },
    };
  });
  const reachEntries = slice.filter((e) => e.kind === 'm90').map(({ r, num }) => {
    const bits = [];
    if (r.standing) bits.push(r.standing);
    bits.push(r.lastActive ? `Last Active ${fmtDayLong(r.lastActive)}` : 'Never Active');
    const note = contactedNote(contacted, 'm90', r.userId);
    if (note) bits.push(note);
    return {
      name: `${num}. ${cleanWho(r.name, r.rsns || r.rsn)}`,
      facts: bits.join(', '),
      chip: { text: `${r.days} Days Inactive`, tone: toneForAge((r.days || 0) * DAY_MS) },
    };
  });
  const groups = [];
  if (naEntries.length) groups.push({ label: 'Not Applied Yet', entries: naEntries });
  if (guestEntries.length) groups.push({ label: 'Guests To Check In With', entries: guestEntries });
  if (extEntries.length) groups.push({ label: 'Guest Extensions', entries: extEntries });
  if (reachEntries.length) groups.push({ label: 'Member Reach-Outs', entries: reachEntries });
  const parts = [];
  const applied = naAll.length;
  const guests = guestAll.length;
  if (applied) parts.push(`${applied} Not Applied`);
  if (guests) parts.push(`${guests} Guest${guests === 1 ? '' : 's'} To Check In With`);
  if (extAll.length) parts.push(`${extAll.length} Guest Extension${extAll.length === 1 ? '' : 's'}`);
  if (reachAll.length) parts.push(`${reachAll.length} Member Reach-Out${reachAll.length === 1 ? '' : 's'}`);
  return {
    title: 'Reminders',
    verdict: parts.length
      ? `${parts.join(', ')}.${totalPages > 1 ? ` Page ${p + 1} of ${totalPages}.` : ''}`
      : 'Nothing Waiting On Reminders.',
    sections: [groups.length
      ? { title: 'Reminders', groups }
      : { title: 'Reminders', calm: 'Nothing Waiting On Reminders.' }],
    refreshedText: 'Reminders Panel',
    // An empty card carries no named-buttons footer (Dec 24,
    // 2026, the quiet card's sibling rule): there are no people
    // above for buttons to match. The calm line says the whole
    // state.
    footer: flat.length ? 'The named buttons match the people above.' : '',
  };
}

// The Gone Quiet card: the quiet list alone. Quiet rows filtered
// to mark > 0 and sorted longest-quiet first, as this card has
// always drawn them, which is the order the panel lists them in.
function goneQuietCard(rows, contacted, now, page = 0) {
  const safe = rows && typeof rows === 'object' ? rows : { goneQuiet: [] };
  const quietAll = (safe.goneQuiet || [])
    .filter((r) => r && r.mark > 0)
    .slice()
    .sort((a, b) => (b.days || 0) - (a.days || 0));
  const totalPages = Math.max(1, Math.ceil(quietAll.length / REMINDER_PER_PAGE));
  const p = Math.min(Math.max(0, Number.isFinite(page) ? page : 0), totalPages - 1);
  const slice = quietAll.slice(p * REMINDER_PER_PAGE, p * REMINDER_PER_PAGE + REMINDER_PER_PAGE);
  const quietEntries = slice.map((r) => {
    const bits = [];
    if (r.standing) bits.push(r.standing);
    bits.push(r.lastActive ? `Last Active ${fmtDayLong(r.lastActive)}` : 'Never Active');
    const note = contactedNote(contacted, 'gq', r.userId);
    if (note) bits.push(note);
    return {
      name: cleanWho(r.name, r.rsns || r.rsn),
      facts: bits.join(', '),
      chip: { text: `${r.days} Days Quiet`, tone: toneForAge((r.days || 0) * DAY_MS) },
    };
  });
  return {
    title: 'Gone Quiet',
    verdict: quietAll.length
      ? `${quietAll.length} Gone Quiet.${totalPages > 1 ? ` Page ${p + 1} of ${totalPages}.` : ''}`
      : 'Nobody Is On The Quiet List.',
    sections: [quietEntries.length
      ? { title: 'Gone Quiet', groups: [{ label: 'Gone Quiet', entries: quietEntries }] }
      : { title: 'Gone Quiet', calm: 'Nobody Is On The Quiet List.' }],
    refreshedText: 'Gone Quiet Panel',
    // An empty card carries no named-buttons footer (Dec 24,
    // 2026, owner correction): there are no people above for
    // buttons to match. The calm line says the whole state.
    footer: quietAll.length ? 'The named buttons match the people above.' : '',
  };
}

// --- WOM Sync ------------------------------------------------------------------

// "Wolf (Rolitin). Remove from the group by hand." splits into the
// person's name (parens become brackets) and what staff need to do.
function caseParts(line) {
  const s = String(line || '');
  const cut = s.indexOf('. ');
  const head = cut > 0 ? s.slice(0, cut) : s;
  const rest = cut > 0 ? s.slice(cut + 2) : '';
  return { name: head.replace('(', '[').replace(')', ']'), action: rest || null };
}

// cases arrive ordered (womSync.orderCases); the card shows the
// same page the numbered buttons cover. sent is the panel state's
// { key: ms } map of when each case was first seen. headings is the
// panel's own [[kind, label]] list, in display order.
function womCard(cases, page, perPage, sent, now, headings) {
  const list = Array.isArray(cases) ? cases : [];
  const pages = Math.max(1, Math.ceil(list.length / perPage));
  const pg = Math.min(Math.max(0, page || 0), pages - 1);
  const start = pg * perPage;
  const slice = list.slice(start, start + perPage);
  const byKind = new Map();
  slice.forEach((c, i) => {
    const parts = caseParts(c.line);
    const seenAt = sent && Number.isFinite(sent[c.key]) ? sent[c.key] : null;
    const waited = seenAt ? fmtWaited(now - seenAt) : null;
    const entry = {
      name: `${start + i + 1}. ${parts.name}`,
      facts: parts.action,
      chip: waited ? { text: `Waiting ${waited}`, tone: toneForAge(now - seenAt) } : null,
    };
    if (!byKind.has(c.kind)) byKind.set(c.kind, []);
    byKind.get(c.kind).push(entry);
  });
  const groups = [];
  for (const [kind, label] of headings || []) {
    if (byKind.has(kind)) groups.push({ label, entries: byKind.get(kind) });
  }
  for (const [kind, entries] of byKind) {
    if (!(headings || []).some(([k]) => k === kind)) groups.push({ label: kind, entries });
  }
  const verdict = list.length
    ? `${list.length} Case${list.length === 1 ? '' : 's'} Open.${pages > 1 ? ` Page ${pg + 1} of ${pages}.` : ''}`
    : 'Nothing Open. Discord And The Wise Old Man Group Match.';
  return {
    title: 'WOM Sync Check',
    verdict,
    sections: [groups.length
      ? { title: 'WOM Sync', groups }
      : { title: 'WOM Sync', calm: 'Nothing Open. Discord And The Wise Old Man Group Match.' }],
    refreshedText: 'WOM Sync panel',
    footer: 'The numbered buttons match the numbered cases.',
  };
}

// --- Controls panels (Staff Controls, Owner Controls) -------------------------

// Lines arrive as "Name - words" (staff) or "**Name** — words"
// (owner). Both become one entry: the name carries the weight, the
// words sit under it.
//
// Grouped (hub cards pass, Dec 27, 2026): a panel may hand its
// lines as groups ([{ label, lines }]) so the card draws them under
// short labels a staffer can scan - the same rows, the same words,
// in the same order as the button rows under the card. A plain
// lines list still draws as one group. No section header: the
// card's title already names it, and the name stands once.
function controlsEntry(line) {
  const s = String(line || '').replace(/\*\*/g, '');
  let cut = s.indexOf(' — ');
  if (cut < 0) cut = s.indexOf(' - ');
  if (cut < 0) return { name: s };
  return { name: s.slice(0, cut).trim(), facts: s.slice(cut + 3).trim() };
}

function controlsCard({ title, verdict, sectionTitle, lines, groups }) {
  // Each group stands as its own section under the house header
  // (caps over the red rule), its rows joined in one frame.
  const sections = Array.isArray(groups) && groups.length
    ? groups.map((g) => ({
      title: g.label || '',
      joined: true,
      groups: [{ entries: (g.lines || []).map(controlsEntry) }],
    }))
    : [{ title: sectionTitle, groups: [{ entries: (lines || []).map(controlsEntry) }] }];
  // The picture carries no verdict line: "one tap each" and
  // "every reply is private" only explain the buttons, and staff
  // cards explain themselves by layout (cards-improve pass). The
  // embed path keeps its own intro text.
  return {
    title,
    verdict: '',
    sections,
    refreshedText: `${title} panel`,
    footer: '',
  };
}

// --- fetching -------------------------------------------------------------------

// The picture for a payload, or null when the card service is
// unreachable (callers then use their embed payload).
async function cardFiles(fileName, payload, route = '/staff-panel') {
  const png = await showoff.fetchCard(route, payload).catch(() => null);
  if (!png) return null;
  return [new AttachmentBuilder(png, { name: fileName })];
}

// The message payload for a panel: the card picture with the
// panel's own components, or the fallback payload with any old
// picture cleared.
function panelMessage(files, components, fallback) {
  if (files) {
    return {
      embeds: [],
      files,
      attachments: [],
      components,
      allowedMentions: { parse: [] },
    };
  }
  return { ...fallback, attachments: [] };
}

module.exports = {
  DAY_MS,
  fmtWaited,
  fmtDayLong,
  longDay,
  toneForAge,
  toneForStage,
  cleanWho,
  caseParts,
  reminderCard,
  goneQuietCard,
  womCard,
  controlsCard,
  cardFiles,
  panelMessage,
};
