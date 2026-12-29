// Comp Card: one live card per comp in the staff hub, replacing the
// loose Tuesday/Friday comp reminder posts (the owner's directive,
// Dec 26, 2026: "Build that improved version"). The card opens on the
// Tuesday of comp week for the next comp read off the Event Calendar
// and walks the week as four steps in order: poll posted, winner
// picked, Wise Old Man comp created, announcement drafted.
//
// Steps tick from live proof the bot reads itself, never from the
// honor system: a matching poll standing in #voting ticks poll
// posted; a finalised poll winner ticks winner picked; a Wise Old
// Man comp matching the calendar week on name, dates (Friday 10am ET
// to Friday 10am ET), type and metric ticks comp created. A comp
// whose dates or metric do not match is refused and flagged on the
// card with the reason, never ticked.
//
// Ping policy (the one ping-target change in the Dec 26, 2026
// directive): the card pings only about steps still missing, and
// only the week's owner, by user mention, never a role ping. The
// default owner is the owner himself, resolved from config exactly
// like the retired reminder posts resolved him (Dec 22, 2026
// owner-only ruling). A staff Claim tap on the card makes the tapper
// that week's owner and later pings go to the claimant instead.
//
// Thursday the card re-checks: a missing or wrong Wise Old Man comp
// turns the card to an alert state and pings the owner again. Friday
// 10am ET the card verifies the comp actually went live, records it,
// and closes the reminder side. At the week's end the same card
// flips to a winners stage with final standings and the winner
// announcement draft in the owner's format, inside the card thread
// only. The bot never posts the winner announcement anywhere and
// never pings members about it; winner announcements are the owner's
// to post.
//
// Wise Old Man safety: this module only reads Wise Old Man (the
// group competition list and single competitions, through
// src/cards/wom.js). It never creates, edits, or deletes anything
// there, and never reads the group verification code: creation stays
// with staff, inside their own confirmed taps. Comps are full open,
// irons and mains together; no trim wording appears on the card.
//
// The calendar read, the poll sets on record, the choice-to-metric
// map, the poll winner reading, and the announcement draft format are
// carried over from the Comp Week in a Box draft (draft/comp-week-box
// branch, built Dec 21, 2026, never shipped); the proof-ticking,
// claim, ping, and stage rhythm here are new.
const path = require('node:path');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
} = require('discord.js');
const config = require('../config');
const store = require('../store');
const { DAY_MS, ZAMORAK_RED, isStaff, safeFetchResult, deleteThreadNotification } = require('../utils');
const compReminders = require('./comp-reminders');
const { normalizeCompetition } = require('./competitions');
const layouts = require('../layouts');

const TAG = '[comp-card]';
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'comp-card.json');
const WEEK_MS = 7 * DAY_MS;
const NO_PINGS = { parse: [] };

const { nyParts, addDaysYmd } = compReminders._internals;
const compEvents = compReminders._internals.compEvents;

// The week's owner until someone claims it: the owner himself, from
// config like the retired reminders resolved him.
function defaultOwnerId() {
  return (config.compReminders && config.compReminders.pingUserId)
    || (config.reminders && config.reminders.pingUserId) || null;
}

const TYPE_SHORT = { 'Boss of the Week': 'BOTW', 'Skill of the Week': 'SOTW', 'Raid of the Week': 'ROTW' };

// ---- Polls on record (carried from the Comp Week in a Box draft) --------
// Boss of the Week, Dec 8, 2026: two polls, Low Tier and High Tier, 24
// hours. Raid of the Week: the clan's four raid surfaces. Skill of
// the Week: no poll choices on record — the skill is picked directly
// (the running Slayer comp, Dec 18, 2026, was picked with no poll), so
// the poll step carries that note instead of staging a poll.
const POLL_SETS = {
  'Boss of the Week': [
    { tier: 'LT', question: "Low Tier: what should this week's Boss of the Week be?", choices: ['Barrows', 'Brutus', 'Hueycoatl', 'Wildy Six'] },
    { tier: 'HT', question: "High Tier: what should this week's Boss of the Week be?", choices: ['Zulrah', 'Alchemical Hydra', 'All of GWD', 'Yama'] },
  ],
  'Raid of the Week': [
    { tier: null, question: "What should this week's Raid of the Week be?", choices: ['Chambers of Xeric', 'Theatre of Blood', 'Tombs of Amascut', 'The Fractured Archive'] },
  ],
  'Skill of the Week': null,
};

// Poll choice -> Wise Old Man metric(s) and the name the comp
// carries. Combined choices ride the multi-metric shape.
const CHOICE_METRICS = {
  Barrows: { metrics: ['barrows_chests'], label: 'Barrows' },
  Brutus: { metrics: ['brutus'], label: 'Brutus' },
  Hueycoatl: { metrics: ['hueycoatl'], label: 'Hueycoatl' },
  'Wildy Six': { metrics: ['artio', 'spindel', 'calvarion', 'callisto', 'venenatis', 'vetion'], label: 'Wildy Six' },
  Zulrah: { metrics: ['zulrah'], label: 'Zulrah' },
  'Alchemical Hydra': { metrics: ['alchemical_hydra'], label: 'Alchemical Hydra' },
  'All of GWD': { metrics: ['commander_zilyana', 'kril_tsutsaroth', 'general_graardor', 'kreearra', 'nex'], label: 'All of GWD' },
  Yama: { metrics: ['yama'], label: 'Yama' },
  'Chambers of Xeric': { metrics: ['chambers_of_xeric'], label: 'Chambers of Xeric' },
  'Theatre of Blood': { metrics: ['theatre_of_blood'], label: 'Theatre of Blood' },
  'Tombs of Amascut': { metrics: ['tombs_of_amascut'], label: 'Tombs of Amascut' },
  'The Fractured Archive': { metrics: ['the_fractured_archive'], label: 'The Fractured Archive' },
};

// Other names a created comp's title may carry for the same choice
// (the owner named the Dec 25, 2026 Raid of the Week comp "TOA").
const LABEL_ALIASES = {
  'Tombs of Amascut': ['TOA'],
};

const TEXT = {
  title: (short) => `⛧ Comp Week — ${short} ⛧`,
  alertTitle: (short) => `⚠ Comp Week — ${short} — needs fixing ⚠`,
  staffOnly: 'That button is for staff only.',
  noWeek: 'No comp week is open on the card right now.',
  steps: { poll: 'Poll posted', winner: 'Winner picked', create: 'Wise Old Man comp created', announce: 'Announcement drafted' },
  missing: 'Still missing',
  done: 'Done',
  refused: 'Refused',
  notApplicable: 'Not needed',
  sotwPollNote: 'No poll for Skill of the Week — the skill is picked directly.',
  ownerLine: (id) => (id ? `**Owner this week:** <@${id}>` : '**Owner this week:** the owner (no ping target set)'),
  claimedNote: (id) => `Claimed by <@${id}> — pings for this week go to them.`,
  liveLine: (at) => `**Live:** verified <t:${Math.floor(at / 1000)}:F> — the comp is running on Wise Old Man. The reminder side is closed.`,
  notLiveLine: (reason) => `**Live check:** the comp did not verify as live at the Friday check — ${reason}. The reminder side is closed.`,
  winnersTitle: (short) => `⛧ Comp Week — ${short} — Winners ⛧`,
  winnersDraftNote: 'The winner announcement draft is posted below, in this thread only, ready for the owner to post. The bot does not post it anywhere.',
  tuePing: (week, missing) => `${week.name} starts <t:${Math.floor(new Date(week.startISO).getTime() / 1000)}:F>. Still missing: ${missing.join(', ')}.`,
  thuPing: (week, reason) => `Thursday check: the Wise Old Man comp for ${week.name} ${reason}. There is still time to fix it before <t:${Math.floor(new Date(week.startISO).getTime() / 1000)}:F>.`,
};

// ---- Week staging ---------------------------------------------------------

function emptySteps() {
  return {
    poll: { state: 'open' },
    winner: { state: 'open' },
    create: { state: 'open' },
    announce: { state: 'open' },
  };
}

function stageWeek(comp) {
  const steps = emptySteps();
  if (!POLL_SETS[comp.name]) {
    steps.poll = { state: 'na', note: TEXT.sotwPollNote };
  }
  const startMs = comp.start.getTime();
  return {
    key: comp.startYmd,
    name: comp.name,
    short: TYPE_SHORT[comp.name] || comp.name,
    startISO: comp.start.toISOString(),
    startYmd: comp.startYmd,
    endISO: new Date(startMs + WEEK_MS).toISOString(),
    tuesdayYmd: addDaysYmd(comp.startYmd, -3),
    thursdayYmd: addDaysYmd(comp.startYmd, -1),
    steps,
    stage: 'setup',
    alert: false,
    alertReason: null,
    ownerId: null, // null = the default owner
    claimedBy: null,
    threadId: null,
    messageId: null,
    pings: {},
    liveCheck: null,
    standings: null,
    winner: null,
  };
}

// The next comp the card works: the first calendar comp whose week
// has not ended yet (a running week keeps its card).
function nextComp(events, now = Date.now()) {
  const comps = compEvents(events);
  for (const c of comps) {
    if (c.start.getTime() + WEEK_MS > now) return c;
  }
  return null;
}

function ownerOf(week) {
  return week.ownerId || defaultOwnerId();
}

// Steps that still need doing, for the card and the Tuesday ping.
// 'na' and 'done' never count; a refused step counts as missing work
// with its reason carried on the card.
function missingSteps(week) {
  const out = [];
  for (const key of ['poll', 'winner', 'create', 'announce']) {
    const s = week.steps[key];
    if (s && (s.state === 'open' || s.state === 'refused')) out.push(key);
  }
  return out;
}

// ---- Poll proof -------------------------------------------------------------

// The winner of a closed Discord poll: the answer with the most
// votes once the poll is finalised. Null while it is still open or
// on a tie.
function pollWinner(message) {
  const poll = message && message.poll;
  if (!poll || !poll.resultsFinalized) return null;
  const answers = [...(poll.answers && poll.answers.values ? poll.answers.values() : [])];
  let best = null;
  for (const answer of answers) {
    if (!best || (answer.voteCount || 0) > (best.voteCount || 0)) best = answer;
  }
  if (!best) return null;
  const tied = answers.filter((a) => (a.voteCount || 0) === (best.voteCount || 0));
  return tied.length === 1 ? best.text : null;
}

// Match #voting messages against the week's poll sets. Returns
// { found: [{ tier, messageId, winner }], missingTiers: [tier,...] }
// or null when this comp type has no poll sets on record.
function pollProof(week, messages) {
  const sets = POLL_SETS[week.name];
  if (!sets) return null;
  const startMs = new Date(week.startISO).getTime();
  const windowOpen = startMs - 4 * DAY_MS;
  const byTier = new Map();
  for (const msg of messages || []) {
    const poll = msg && msg.poll;
    if (!poll || !poll.question || typeof poll.question.text !== 'string') continue;
    const ts = msg.createdTimestamp || 0;
    if (ts < windowOpen || ts > startMs) continue;
    const wanted = poll.question.text.trim();
    const set = sets.find((s) => s.question.toLowerCase() === wanted.toLowerCase());
    if (!set) continue;
    const key = set.tier || 'only';
    if (!byTier.has(key)) byTier.set(key, { tier: set.tier, messageId: msg.id, winner: pollWinner(msg) });
  }
  const found = sets.map((s) => byTier.get(s.tier || 'only')).filter(Boolean);
  const missingTiers = sets.filter((s) => !byTier.has(s.tier || 'only')).map((s) => s.tier);
  return { found, missingTiers };
}

// ---- Wise Old Man proof -------------------------------------------------------

// The metric family a choice allows on its comp: the mapped metrics
// plus each metric's _expert variant (the Dec 25, 2026 Raid of the
// Week comp carries tombs_of_amascut and tombs_of_amascut_expert).
function metricFamily(choice) {
  const entry = CHOICE_METRICS[choice];
  if (!entry) return null;
  const fam = new Set();
  for (const m of entry.metrics) { fam.add(m); fam.add(`${m}_expert`); }
  return fam;
}

function labelsFor(choice) {
  const entry = CHOICE_METRICS[choice];
  if (!entry) return [];
  return [entry.label, ...(LABEL_ALIASES[entry.label] || [])];
}

// The label a created comp's title carries for this week, read off
// the title itself ("Oath Forsaken ROTW TOA" -> "TOA"), or null when
// the title is not this week's shape.
function titleLabel(week, title) {
  const prefix = `Oath Forsaken ${week.short} `;
  const lt = `Oath Forsaken LT ${week.short} `;
  const ht = `Oath Forsaken HT ${week.short} `;
  const t = String(title || '');
  for (const p of [lt, ht, prefix]) {
    if (t.startsWith(p)) return t.slice(p.length).trim() || null;
  }
  return null;
}

function choiceForLabel(label) {
  for (const [choice, entry] of Object.entries(CHOICE_METRICS)) {
    if (entry.label === label || (LABEL_ALIASES[entry.label] || []).includes(label)) return choice;
  }
  return null;
}

// Judge the group's competition list against the week. Outcomes:
//  { state: 'done', comp, label } — a comp matches on name, dates,
//    and metric family.
//  { state: 'refused', reason } — a comp stands that purports to be
//    this week's but its dates or metric do not match.
//  { state: 'open' } — no candidate stands yet.
function matchWomComp(week, rawComps, knownChoice) {
  const startMs = new Date(week.startISO).getTime();
  const endMs = startMs + WEEK_MS;
  const comps = (Array.isArray(rawComps) ? rawComps : [])
    .map((c) => { try { return normalizeCompetition(c, null); } catch { return null; } })
    .filter(Boolean);
  const near = comps.filter((c) => {
    const s = new Date(c.startsAt).getTime();
    return titleLabel(week, c.title) || (Number.isFinite(s) && Math.abs(s - startMs) <= 3 * DAY_MS);
  });
  let refused = null;
  for (const c of near) {
    const label = titleLabel(week, c.title);
    if (!label) continue; // a different comp that happens to sit near the window
    const s = new Date(c.startsAt).getTime();
    const e = new Date(c.endsAt).getTime();
    if (s !== startMs || e !== endMs) {
      refused = { state: 'refused', reason: `"${c.title}" runs ${c.startsAt} to ${c.endsAt}, not the calendar window (Friday 10am ET to Friday 10am ET).` };
      continue;
    }
    const choice = knownChoice || choiceForLabel(label);
    const fam = choice ? metricFamily(choice) : null;
    const metrics = Array.isArray(c.metrics) && c.metrics.length ? c.metrics : (c.metric ? [c.metric] : []);
    if (fam && metrics.length && !metrics.every((m) => fam.has(m))) {
      refused = { state: 'refused', reason: `"${c.title}" counts ${metrics.join(', ')}, which does not match the picked ${choice}.` };
      continue;
    }
    if (choice && !labelsFor(choice).includes(label)) {
      refused = { state: 'refused', reason: `"${c.title}" is not the picked ${choice}.` };
      continue;
    }
    return { state: 'done', comp: c, label };
  }
  return refused || { state: 'open' };
}

// ---- Drafts (the owner's format: bold headers, Discord timestamps) ---------

function announcementDraft(week, comp) {
  const start = Math.floor(new Date(week.startISO).getTime() / 1000);
  const end = Math.floor(new Date(week.endISO).getTime() / 1000);
  return [
    `# **${comp.title.toUpperCase()}**`,
    '',
    `Forsaken, the next clan comp is set. **${comp.title}** runs from <t:${start}:F> to <t:${end}:F>.`,
    '',
    '## **How it counts**',
    '',
    'Every gain on the comp metric counts from the start. Link your RSN with /profile if you have not, so your name is on the board from the first hour.',
    '',
    '## **Where to watch it**',
    '',
    'Run /comp in the server to see the top 3 and your own place while it runs.',
    '',
    'Good luck, Forsaken.',
  ].join('\n');
}

const fmtGain = (n) => Number(n || 0).toLocaleString('en-US');

// Final standings from a competition's normalised rows: the top 3,
// best first. Rows are { rsn, gained }.
function standingsOf(comp) {
  const rows = (comp && Array.isArray(comp.standings) ? comp.standings : [])
    .filter((r) => r && r.rsn)
    .map((r) => ({ rsn: r.rsn, gained: Number(r.gained || 0) }))
    .sort((a, b) => b.gained - a.gained);
  return rows.slice(0, 3);
}

function winnerDraft(week, standings) {
  const start = Math.floor(new Date(week.startISO).getTime() / 1000);
  const end = Math.floor(new Date(week.endISO).getTime() / 1000);
  const winner = standings[0];
  const lines = [
    `# **${week.name.toUpperCase()} — FINAL STANDINGS**`,
    '',
    `Forsaken, **${week.name}** has closed. The week ran from <t:${start}:F> to <t:${end}:F>.`,
    '',
    '## **Standings**',
    '',
    ...standings.map((r, i) => `${i + 1}. **${r.rsn}** — ${fmtGain(r.gained)}`),
    '',
    '## **Winner**',
    '',
    winner ? `Congratulations to **${winner.rsn}**, this week's ${week.name} winner.` : 'No standings were recorded for this week.',
    '',
    'Thank you to everyone who took part. The next comp is on the calendar.',
  ];
  return lines.join('\n');
}

// ---- State ---------------------------------------------------------------------

function loadState() {
  return store.loadJsonSafe(STATE_FILE, () => ({ week: null, past: {} }),
    (v) => !!v && typeof v === 'object' && !Array.isArray(v)) || { week: null, past: {} };
}

function saveState(state) {
  store.atomicWrite(STATE_FILE, { week: state.week || null, past: state.past || {} });
}

// ---- The card thread -------------------------------------------------------------

async function ensureThread(client, week) {
  const parentId = (config.staffControls && config.staffControls.parentChannelId)
    || (config.compReminders && config.compReminders.channelId);
  if (week.threadId) {
    const res = await safeFetchResult(client.channels.fetch(week.threadId), 'comp card thread');
    if (res.value) return res.value;
    if (!res.gone && res.error && res.error.code !== 10003) return null; // transient: keep the id, retry next pass
    week.threadId = null;
    week.messageId = null;
  }
  const parent = parentId ? await client.channels.fetch(parentId).catch(() => null) : null;
  if (!parent || !parent.threads) return null;
  const name = `Comp Week — ${week.short} · ${week.startYmd}`;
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
        reason: 'Comp card for the week',
      });
      await deleteThreadNotification(parent, found);
    } catch (err) {
      console.error(`${TAG} could not create the card thread:`, err.message);
      return null;
    }
  }
  if (found.archived) { try { await found.setArchived(false); } catch { /* the next pass retries */ } }
  week.threadId = found.id;
  return found;
}

// ---- Rendering ---------------------------------------------------------------------

function stepLine(label, step) {
  if (!step || step.state === 'open') return `⬜ **${label}:** still missing${step && step.note ? ` — ${step.note}` : ''}`;
  if (step.state === 'done') return `✅ **${label}:** done${step.note ? ` — ${step.note}` : ''}`;
  if (step.state === 'refused') return `⚠ **${label}:** refused — ${step.reason || ''}`;
  if (step.state === 'na') return `➖ **${label}:** not needed — ${step.note || ''}`;
  return `⬜ **${label}:** still missing`;
}

function cardPayload(week) {
  const start = Math.floor(new Date(week.startISO).getTime() / 1000);
  const end = Math.floor(new Date(week.endISO).getTime() / 1000);
  const lines = [];
  lines.push(`**${week.name}** — <t:${start}:F> to <t:${end}:F>`);
  lines.push(TEXT.ownerLine(ownerOf(week)));
  if (week.claimedBy) lines.push(TEXT.claimedNote(week.ownerId));
  lines.push('');
  for (const key of ['poll', 'winner', 'create', 'announce']) {
    lines.push(stepLine(TEXT.steps[key], week.steps[key]));
  }
  if (week.alert && week.stage === 'setup') {
    lines.push('', `**Needs fixing:** ${week.alertReason || 'a step above is refused or still missing.'}`);
  }
  if (week.liveCheck) {
    lines.push('', week.liveCheck.ok ? TEXT.liveLine(week.liveCheck.at) : TEXT.notLiveLine(week.liveCheck.reason || 'no matching comp was live'));
  }
  if (week.stage === 'winners') {
    lines.push('', '## Final standings');
    if (Array.isArray(week.standings) && week.standings.length) {
      week.standings.forEach((r, i) => lines.push(`${i + 1}. **${r.rsn}** — ${fmtGain(r.gained)}`));
    } else {
      lines.push('No standings were recorded for this week.');
    }
    lines.push('', TEXT.winnersDraftNote);
  }
  const title = week.stage === 'winners' ? TEXT.winnersTitle(week.short)
    : (week.alert && week.stage === 'setup' ? TEXT.alertTitle(week.short) : TEXT.title(week.short));
  const embed = new EmbedBuilder().setTitle(title).setColor(ZAMORAK_RED).setDescription(lines.join('\n'));
  const claim = new ButtonBuilder()
    .setCustomId('compcard:claim').setLabel('Claim This Week').setStyle(ButtonStyle.Primary)
    .setDisabled(week.stage !== 'setup');
  const refresh = new ButtonBuilder()
    .setCustomId('compcard:refresh').setLabel('Refresh').setStyle(ButtonStyle.Secondary);
  const payload = { embeds: [embed], components: [new ActionRowBuilder().addComponents(claim, refresh)], allowedMentions: NO_PINGS };
  return layouts.applyLayout('Competition Card', payload, { slots: cardSlots(week, start), editsInPlace: true });
}

// Slot values for "Competition Card": the values cardPayload puts
// in its own frame. [Date] is the week's start and [End date] its
// end; [Member mention] is the week's owner.
function cardSlots(week, start) {
  const slots = { Competition: String(week.name), Date: start };
  const end = Math.floor(new Date(week.endISO).getTime() / 1000);
  if (Number.isFinite(end)) slots['End date'] = end;
  const owner = ownerOf(week);
  if (owner) slots['Member mention'] = `<@${owner}>`;
  // The claimed line names the owner, the value cardPayload prints
  // there when the week is claimed.
  if (week.claimedBy && week.ownerId) slots['Claimed by mention'] = `<@${week.ownerId}>`;
  if (week.alert && week.stage === 'setup') slots.Reason = week.alertReason || 'a step above is refused or still missing.';
  const create = week.steps && week.steps.create;
  if (create && create.note) slots.Note = String(create.note);
  if (week.stage === 'winners' && Array.isArray(week.standings) && week.standings.length) {
    slots.RSN = String(week.standings[0].rsn);
    slots.Count = fmtGain(week.standings[0].gained);
  }
  return slots;
}

async function renderCard(thread, week) {
  const payload = cardPayload(week);
  let msg = null;
  if (week.messageId) {
    const res = await safeFetchResult(thread.messages.fetch(week.messageId), 'comp card');
    if (res.value) msg = res.value;
    else if (!res.gone && res.error) return false; // transient: keep the id
    else week.messageId = null;
  }
  if (msg) { await msg.edit(payload).catch(() => null); return true; }
  msg = await thread.send(payload).catch(() => null);
  if (msg) week.messageId = msg.id;
  return !!msg;
}

// ---- The proof pass -------------------------------------------------------------------

function womReads(deps) {
  if (deps.getGroupCompetitions) return deps;
  const wom = require('../cards/wom');
  return { getGroupCompetitions: wom.getGroupCompetitions, getCompetition: wom.getCompetition };
}

async function fetchVotingMessages(client, deps) {
  if (deps.fetchVotingMessages) return deps.fetchVotingMessages();
  const id = config.channels && config.channels.voting;
  if (!id) return [];
  const channel = await client.channels.fetch(id).catch(() => null);
  if (!channel || !channel.messages) return [];
  const msgs = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  return msgs ? [...msgs.values()] : [];
}

// Run every proof the bot can read itself and tick the steps that
// earn it. Mutates week.steps. Returns the list of created comps.
async function applyProofs(client, week, deps, thread) {
  const now = typeof deps.now === 'number' ? deps.now : Date.now();
  // Polls and the winner they picked.
  let winnerChoices = [];
  if (POLL_SETS[week.name]) {
    const messages = await fetchVotingMessages(client, deps).catch(() => []);
    const proof = pollProof(week, messages);
    if (proof) {
      if (proof.missingTiers.length === 0 && proof.found.length) {
        week.steps.poll = { state: 'done', note: 'Poll standing in #voting.', polls: proof.found };
      } else if (proof.found.length) {
        const missingNames = proof.missingTiers.map((t) => (t ? `${t} poll` : 'poll')).join(', ');
        week.steps.poll = { state: 'open', note: `Found in #voting: ${proof.found.map((f) => f.tier || 'the poll').join(', ')}. Still missing: ${missingNames}.`, polls: proof.found };
      }
      const winners = proof.found.map((f) => f.winner).filter(Boolean);
      if (proof.missingTiers.length === 0 && winners.length === proof.found.length && winners.length) {
        winnerChoices = winners;
        week.steps.winner = { state: 'done', note: `Picked: ${winners.join(' and ')}.`, choices: winners };
      } else if (winners.length) {
        week.steps.winner = { state: 'open', note: `Picked so far: ${winners.join(', ')}.`, choices: winners };
        winnerChoices = winners;
      }
    }
  }
  // The Wise Old Man comp.
  const { getGroupCompetitions } = womReads(deps);
  const rawComps = await getGroupCompetitions(config.womGroupId).catch(() => null);
  let createdComps = [];
  if (Array.isArray(rawComps)) {
    const expected = winnerChoices.length ? winnerChoices : [null];
    const results = expected.map((choice) => matchWomComp(week, rawComps, choice));
    if (results.every((r) => r.state === 'done')) {
      createdComps = [...new Map(results.map((r) => [r.comp.id, r.comp])).values()];
      week.steps.create = {
        state: 'done',
        note: createdComps.map((c) => `On Wise Old Man: ${c.title}`).join(' · '),
        comps: createdComps.map((c) => ({ id: c.id, title: c.title })),
      };
      // The winner can also be read off the created comp itself when
      // no finalised poll stands (the comp exists, so a pick was made).
      if (week.steps.winner.state !== 'done' && createdComps.length) {
        const labels = createdComps.map((c) => titleLabel(week, c.title)).filter(Boolean);
        if (labels.length) {
          week.steps.winner = { state: 'done', note: `Picked: ${labels.join(' and ')} (read from the created comp).`, choices: labels.map((l) => choiceForLabel(l) || l) };
        }
      }
    } else {
      const refused = results.find((r) => r.state === 'refused');
      if (refused) week.steps.create = { state: 'refused', reason: refused.reason };
      else if (week.steps.create.state !== 'done') week.steps.create = { state: 'open' };
    }
  }
  // The announcement draft: the bot's own step, done in the thread
  // once the comp stands created.
  if (week.steps.create.state === 'done' && week.steps.announce.state !== 'done' && thread) {
    const comps = week.steps.create.comps || [];
    const ids = [];
    for (const c of comps) {
      const sent = await thread.send({ content: announcementDraft(week, c), allowedMentions: NO_PINGS }).catch(() => null);
      if (sent) ids.push(sent.id);
    }
    if (ids.length) {
      week.steps.announce = { state: 'done', note: 'The draft is posted in this thread, for the owner to copy and post.', drafts: ids };
    }
  }
  return createdComps;
}

// ---- Pings ------------------------------------------------------------------------------

async function sendOwnerPing(thread, week, text) {
  const owner = ownerOf(week);
  if (!owner) return false;
  const sent = await thread.send({ content: `<@${owner}> ${text}`, allowedMentions: { users: [owner] } }).catch(() => null);
  return !!sent;
}

// ---- The winners stage ----------------------------------------------------------------------

async function runWinnersStage(client, week, deps) {
  const thread = await ensureThread(client, week);
  if (!thread) return false;
  const { getGroupCompetitions, getCompetition } = womReads(deps);
  const list = await getGroupCompetitions(config.womGroupId).catch(() => null);
  const comps = (week.steps.create && week.steps.create.comps) || [];
  let standings = [];
  for (const c of comps) {
    const entry = Array.isArray(list) ? list.find((x) => x && x.id === c.id) : null;
    const full = await getCompetition(c.id).catch(() => null);
    if (!entry || !full) continue;
    const norm = normalizeCompetition(entry, full);
    standings = standings.concat(standingsOf(norm));
  }
  standings.sort((a, b) => b.gained - a.gained);
  standings = standings.slice(0, 3);
  if (!standings.length && comps.length) return false; // no readable standings yet; retry next pass
  week.standings = standings;
  week.winner = standings.length ? standings[0].rsn : null;
  if (!week.winnerDraftId) {
    const sent = await thread.send({ content: winnerDraft(week, standings), allowedMentions: NO_PINGS }).catch(() => null);
    if (sent) week.winnerDraftId = sent.id;
  }
  week.stage = 'winners';
  week.alert = false;
  await renderCard(thread, week);
  return true;
}

// ---- The rhythm ------------------------------------------------------------------------------

async function runCompCard(client, deps = {}) {
  const now = typeof deps.now === 'number' ? deps.now : Date.now();
  const state = loadState();
  const fetchEvents = deps.fetchEvents || require('../community/event-calendar').fetchEvents;
  const events = await fetchEvents().catch(() => null);

  // A stored week that has ended flips to its winners stage first.
  if (state.week && now >= new Date(state.week.endISO).getTime() && state.week.stage !== 'winners') {
    const ok = await runWinnersStage(client, state.week, { ...deps, now }).catch((err) => {
      console.error(`${TAG} winners stage failed:`, err.message);
      return false;
    });
    if (ok) {
      state.past[state.week.key] = {
        name: state.week.name, short: state.week.short,
        winner: state.week.winner, threadId: state.week.threadId,
      };
      state.week = null;
    }
  }

  // Stage the calendar's next week when no live week is being worked.
  if (events && !state.week) {
    const target = nextComp(events, now);
    if (target) state.week = stageWeek(target);
  } else if (events && state.week && state.week.stage === 'winners') {
    const target = nextComp(events, now);
    if (target && target.startYmd !== state.week.key) state.week = stageWeek(target);
  }

  const week = state.week;
  if (!week) { saveState(state); return 0; }
  if (week.stage === 'winners') { saveState(state); return 0; }

  const today = nyParts(new Date(now));
  // The card opens on the Tuesday of comp week; before that the week
  // waits staged with no card standing.
  if (today.ymd < week.tuesdayYmd && !week.threadId) { saveState(state); return 0; }

  const thread = await ensureThread(client, week);
  if (!thread) { saveState(state); return 0; }

  await applyProofs(client, week, { ...deps, now }, thread);

  const startMs = new Date(week.startISO).getTime();
  if (week.stage === 'setup' && now >= startMs) {
    // Friday 10am ET: verify the comp actually went live, record it,
    // and close the reminder side either way.
    const ok = week.steps.create.state === 'done';
    week.liveCheck = { at: now, ok, reason: ok ? null : 'no matching comp stood created at the start' };
    week.stage = 'live';
    week.alert = !ok;
  }

  if (week.stage === 'setup') {
    if (week.steps.create.state === 'refused') {
      week.alert = true;
      week.alertReason = week.steps.create.reason;
    } else if (week.steps.create.state === 'done') {
      week.alert = false;
      week.alertReason = null;
    }
    // Tuesday: one ping about whatever is still missing.
    if (today.ymd === week.tuesdayYmd && today.hour >= 8 && !week.pings.tue) {
      const missing = missingSteps(week);
      if (missing.length && await sendOwnerPing(thread, week, TEXT.tuePing(week, missing.map((k) => TEXT.steps[k])))) {
        week.pings.tue = new Date(now).toISOString();
      } else if (!missing.length) {
        week.pings.tue = new Date(now).toISOString();
      }
    }
    // Thursday: re-check. A missing or wrong comp alerts and pings.
    if (today.ymd === week.thursdayYmd && today.hour >= 8 && !week.pings.thu) {
      const create = week.steps.create;
      if (create.state === 'refused' || create.state === 'open') {
        week.alert = true;
        week.alertReason = create.state === 'refused' ? create.reason : 'No Wise Old Man comp for this week stands created yet.';
        const reason = create.state === 'refused' ? 'does not match the calendar week' : 'is still missing';
        if (await sendOwnerPing(thread, week, TEXT.thuPing(week, reason))) {
          week.pings.thu = new Date(now).toISOString();
        }
      } else {
        week.pings.thu = new Date(now).toISOString();
      }
    }
  }

  await renderCard(thread, week);
  saveState(state);
  return 1;
}

// ---- Buttons --------------------------------------------------------------------------------------

async function handleCompCardButton(interaction, deps = {}) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const [, action] = interaction.customId.split(':');
  const state = loadState();
  const week = state.week;
  if (!week) {
    await interaction.reply({ content: TEXT.noWeek, ephemeral: true });
    return;
  }
  if (action === 'claim') {
    if (week.stage !== 'setup') {
      await interaction.reply({ content: 'This week is past the setup stage; the owner for it no longer changes who gets pinged.', ephemeral: true });
      return;
    }
    week.ownerId = interaction.user.id;
    week.claimedBy = (interaction.member && interaction.member.displayName) || interaction.user.username;
    saveState(state);
    await interaction.reply({ content: `You own this comp week. Pings about missing steps go to you now.`, ephemeral: true });
    const thread = await interaction.client.channels.fetch(week.threadId).catch(() => null);
    if (thread) await renderCard(thread, week);
    return;
  }
  if (action === 'refresh') {
    await interaction.deferUpdate().catch(() => {});
    await runCompCard(interaction.client, deps);
  }
}

module.exports = {
  runCompCard,
  handleCompCardButton,
  TEXT,
  POLL_SETS,
  CHOICE_METRICS,
  STATE_FILE,
  stageWeek,
  nextComp,
  pollWinner,
  pollProof,
  matchWomComp,
  metricFamily,
  titleLabel,
  choiceForLabel,
  announcementDraft,
  winnerDraft,
  standingsOf,
  missingSteps,
  ownerOf,
  cardPayload,
  loadState,
  saveState,
  applyProofs,
  runWinnersStage,
};
