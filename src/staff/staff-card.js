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

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

// --- shared words -----------------------------------------------------------

function fmtWaited(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < HOUR_MS) return 'under an hour';
  if (ms < DAY_MS) {
    const h = Math.floor(ms / HOUR_MS);
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  const d = Math.floor(ms / DAY_MS);
  return `${d} day${d === 1 ? '' : 's'}`;
}

function fmtDayLong(day) {
  if (!day) return null;
  const dt = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

function longDay(ms) {
  if (!Number.isFinite(ms)) return null;
  return fmtDayLong(new Date(ms).toISOString().slice(0, 10));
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

// One name per person: the display name, with the RSN in brackets
// once where it differs. Rows can arrive with the name already
// carrying the bracketed RSN; strip it (repeatedly) before adding
// it once.
function cleanWho(name, rsn) {
  let n = typeof name === 'string' ? name.trim() : '';
  const r = typeof rsn === 'string' ? rsn.trim() : '';
  if (r) {
    // Drop every trailing bracket that repeats the RSN (rows can
    // arrive pre-bracketed, sometimes twice), then add it back
    // once, keeping the filed casing: "Odin [Bax Da Boy]" filed
    // with "Bax da boy" linked is the same RSN shown once.
    let filedBracket = null;
    for (;;) {
      const m = / \[([^\]]+)\]$/.exec(n);
      if (!m || m[1].toLowerCase() !== r.toLowerCase()) break;
      if (filedBracket === null) filedBracket = m[1];
      n = n.slice(0, -m[0].length).trim();
    }
    if (filedBracket !== null) {
      // When the name itself IS the RSN ("Ben Lad Iron" filed as
      // "Ben Lad Iron [Ben Lad Iron]"), the bracket adds nothing.
      if (!n) return filedBracket;
      return n.toLowerCase() === r.toLowerCase() ? n : `${n} [${filedBracket}]`;
    }
  }
  if (!n) n = r;
  if (!n) return 'Someone';
  return r && r.toLowerCase() !== n.toLowerCase() ? `${n} [${r}]` : n;
}

function contactedNote(contacted, kind, userId) {
  const rec = contacted && typeof contacted === 'object' ? contacted[`${kind}:${userId}`] : null;
  if (!rec || !Number.isFinite(rec.at)) return null;
  const day = longDay(rec.at);
  return day ? `contacted ${day}` : null;
}

// --- Reminders ---------------------------------------------------------------

// rows/contacted are reminder-panel's own loadRows output and state.
// Not-applied and guest entries carry the same continuous numbers
// the Mark contacted buttons use. The card shows ONE page of the
// panel's flat list (Dec 23, 2026, the CC-pattern rebuild): the
// same five-at-a-time cut reminder-panel's panelPage makes - flat
// order not applied, guests, gone quiet; quiet rows filtered to
// mark > 0 and sorted longest-quiet first, as this card has always
// drawn them, which is the order the panel lists them in - so the
// picture shows exactly the people the buttons under it can mark.
// The verdict still counts the FULL list, with the checklist
// card's page note when the list runs past one page.
const REMINDER_PER_PAGE = 5; // reminder-panel's PER_PAGE, the CC checklist's page size
function reminderCard(rows, contacted, now, page = 0) {
  const safe = rows && typeof rows === 'object' ? rows : { notApplied: [], guests: [], goneQuiet: [] };
  const naAll = safe.notApplied || [];
  const guestAll = safe.guests || [];
  const quietAll = (safe.goneQuiet || [])
    .filter((r) => r && r.mark > 0)
    .slice()
    .sort((a, b) => (b.days || 0) - (a.days || 0));
  const flat = [
    ...naAll.map((r, i) => ({ kind: 'na', r, num: i + 1 })),
    ...guestAll.map((r, i) => ({ kind: 'guest', r, num: naAll.length + i + 1 })),
    ...quietAll.map((r) => ({ kind: 'gq', r })),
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
      chip: { text: `day ${Math.max(1, r.stage || 1)}`, tone: toneForStage(r.stage) },
    };
  });
  const guestEntries = slice.filter((e) => e.kind === 'guest').map(({ r, num }) => {
    const bits = [];
    const since = longDay(r.since);
    if (since) bits.push(`Guest since ${since}`);
    const note = contactedNote(contacted, 'guest', r.userId);
    if (note) bits.push(note);
    return {
      name: `${num}. ${cleanWho(r.name, r.rsns || r.rsn)}`,
      facts: bits.length ? bits.join(', ') : null,
      chip: { text: `day ${Math.max(1, r.stage || 1)}`, tone: toneForStage(r.stage) },
    };
  });
  const quietEntries = slice.filter((e) => e.kind === 'gq').map(({ r }) => {
    const bits = [];
    if (r.standing) bits.push(r.standing);
    bits.push(r.lastActive ? `last active ${fmtDayLong(r.lastActive)}` : 'never active');
    const note = contactedNote(contacted, 'gq', r.userId);
    if (note) bits.push(note);
    return {
      name: cleanWho(r.name, r.rsns || r.rsn),
      facts: bits.join(', '),
      chip: { text: `${r.days} days quiet`, tone: toneForAge((r.days || 0) * DAY_MS) },
    };
  });
  const groups = [];
  if (naEntries.length) groups.push({ label: 'Not applied yet', entries: naEntries });
  if (guestEntries.length) groups.push({ label: 'Guests to check in with', entries: guestEntries });
  if (quietEntries.length) groups.push({ label: 'Gone quiet', entries: quietEntries });
  const parts = [];
  const applied = naAll.length;
  const guests = guestAll.length;
  if (applied) parts.push(`${applied} not applied`);
  if (guests) parts.push(`${guests} guest${guests === 1 ? '' : 's'} to check in with`);
  if (quietAll.length) parts.push(`${quietAll.length} gone quiet`);
  return {
    title: 'Reminders',
    verdict: parts.length
      ? `${parts.join(', ')}.${totalPages > 1 ? ` Page ${p + 1} of ${totalPages}.` : ''}`
      : 'Nothing waiting on reminders.',
    sections: [groups.length
      ? { title: 'Reminders', groups }
      : { title: 'Reminders', calm: 'Nothing waiting on reminders.' }],
    refreshedText: 'Reminders panel',
    footer: 'The numbered buttons match the numbered people.',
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
      chip: waited ? { text: `waiting ${waited}`, tone: toneForAge(now - seenAt) } : null,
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
    ? `${list.length} case${list.length === 1 ? '' : 's'} open.${pages > 1 ? ` Page ${pg + 1} of ${pages}.` : ''}`
    : 'Nothing open. Discord and the Wise Old Man group match.';
  return {
    title: 'WOM Sync Check',
    verdict,
    sections: [groups.length
      ? { title: 'WOM Sync', groups }
      : { title: 'WOM Sync', calm: 'Nothing open. Discord and the Wise Old Man group match.' }],
    refreshedText: 'WOM Sync panel',
    footer: 'The numbered buttons match the numbered cases.',
  };
}

// --- Controls panels (Staff Controls, Owner Controls) -------------------------

// Lines arrive as "Name - words" (staff) or "**Name** — words"
// (owner). Both become one entry: the name carries the weight, the
// words sit under it.
function controlsCard({ title, verdict, sectionTitle, lines }) {
  const entries = (lines || []).map((line) => {
    let s = String(line || '').replace(/\*\*/g, '');
    let cut = s.indexOf(' — ');
    if (cut < 0) cut = s.indexOf(' - ');
    if (cut < 0) return { name: s };
    return { name: s.slice(0, cut).trim(), facts: s.slice(cut + 3).trim() };
  });
  return {
    title,
    verdict,
    sections: [{ title: sectionTitle, groups: [{ entries }] }],
    refreshedText: `${title} panel`,
    footer: 'One tap per job.',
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
  womCard,
  controlsCard,
  cardFiles,
  panelMessage,
};
