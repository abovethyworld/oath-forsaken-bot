// Live comp hub (Dec 19, 2026, overnight betterment scan item 4):
// /comp answers with one card showing the running competition, the
// time left, the live top 3, the caller's own gains and place, and
// the last three past winners from the champions archive. A Refresh
// button re-reads and edits the card in place.
//
// Read-only by design (the owner's ruling, Dec 19, 2026): this module
// never posts to a channel, never pings, and never writes to any
// store. Winner announcements stay the owner's posts.
//
// Where each piece reads from (no second standings engine):
//  - running comp + board: the same WOM reads the website's
//    competitions sync makes (wom.getGroupCompetitions +
//    wom.getCompetition), normalized by competitions.normalizeCompetition,
//    whose standings come from competitions.normalizeStandings
//    (board order = gained, highest first).
//  - caller's linked RSNs: rsn-links.loadLinksSafe (the shared reader),
//    names compared with rsn-links.normRsnName.
//  - past winners: champions.loadChampions (data/champions.json, the
//    archive the champions sweep keeps).
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SlashCommandBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const config = require('../config');
const layouts = require('../layouts');
const { normalizeCompetition } = require('./competitions');
const { loadChampions } = require('./champions');
const { loadLinksSafe, activeRsnOfEntry, normRsnName } = require('../rsn-links');

const PREFIX = 'comphub';
const PAST_WINNERS_MAX = 3;
// One live read serves every /comp and Refresh inside this window,
// so a run of taps costs WOM two calls, not two per tap.
const LIVE_CACHE_MS = 60 * 1000;
const NO_PINGS = { parse: [] };

function timeOf(value) {
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
}

// Gains the way the website's competitions page prints them
// (oathforsaken-react Tools.jsx: "+" + fmt(gained), fmt =
// toLocaleString('en-US')), rounded the way /leaderboard's gains
// board rounds (showoff.js fmtNum).
function fmtGain(n) {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  return `+${Math.round(v).toLocaleString('en-US')}`;
}

function ordinal(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const last = n % 10;
  if (last === 1) return `${n}st`;
  if (last === 2) return `${n}nd`;
  if (last === 3) return `${n}rd`;
  return `${n}th`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// "Ends in 2 days 4 hours" from the comp's own end time: the largest
// two units, in words.
function timeLeftText(endsAt, now) {
  const end = timeOf(endsAt);
  if (end == null) return 'End time not set';
  const ms = end - now;
  if (ms <= 0) return 'Ending now';
  const mins = Math.floor(ms / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return h > 0 ? `Ends in ${plural(d, 'day')} ${plural(h, 'hour')}` : `Ends in ${plural(d, 'day')}`;
  if (h > 0) return m > 0 ? `Ends in ${plural(h, 'hour')} ${plural(m, 'minute')}` : `Ends in ${plural(h, 'hour')}`;
  return `Ends in ${plural(Math.max(1, m), 'minute')}`;
}

// The card's fields as plain data. Pure: no Discord, no network.
//   input.status       'running' | 'none' | 'unavailable'
//   input.comp         { title, endsAt, ... } (running only)
//   input.board        [{ rsn, gained }] in board order
//   input.caller       null (no RSN link), or { rsn, place: null }
//                      (linked, not on the board), or
//                      { rsn, gained, place } (on the board)
//   input.pastWinners  [{ title, endsAt, winner }] or null (read failed)
//   input.now          ms
function buildCompCardData(input) {
  const {
    status, comp, board, caller, pastWinners, now,
  } = input || {};
  const t = typeof now === 'number' ? now : Date.now();
  const rows = Array.isArray(board) ? board : [];
  const out = {
    status: status === 'running' || status === 'none' ? status : 'unavailable',
    title: 'Competitions',
    timeLeft: null,
    statusLine: null,
    top3: [],
    boardLine: null,
    callerLine: null,
    callerLinked: caller != null,
    pastWinners: [],
    pastWinnersLine: null,
  };

  if (out.status === 'running' && comp) {
    out.title = comp.title || 'Competition';
    out.timeLeft = timeLeftText(comp.endsAt, t);
    out.top3 = rows
      .filter((r) => r && r.rsn && typeof r.gained === 'number' && r.gained > 0)
      .slice(0, 3)
      .map((r, i) => ({ place: i + 1, rsn: r.rsn, gained: fmtGain(r.gained) }));
    if (!out.top3.length) out.boardLine = 'No gains on the board yet.';
    if (!caller) {
      out.callerLine = 'Link your RSN to see your own place here.';
    } else if (caller.place == null) {
      out.callerLine = `${caller.rsn} is not on this comp's board yet.`;
    } else {
      out.callerLine = `You: ${caller.rsn}, ${ordinal(caller.place)} of ${rows.length} with ${fmtGain(caller.gained)}.`;
    }
  } else if (out.status === 'none') {
    out.statusLine = 'No comp is running right now.';
  } else {
    out.status = 'unavailable';
    out.statusLine = 'Standings are unavailable right now. Press Refresh in a few minutes.';
  }

  if (pastWinners == null) {
    out.pastWinnersLine = 'Past winners could not be read right now.';
  } else {
    out.pastWinners = pastWinners
      .filter((p) => p && p.title && p.winner)
      .slice()
      .sort((a, b) => (timeOf(b.endsAt) || 0) - (timeOf(a.endsAt) || 0))
      .slice(0, PAST_WINNERS_MAX)
      .map((p) => ({ title: p.title, winner: p.winner }));
    if (!out.pastWinners.length) out.pastWinnersLine = 'No past winners on record yet.';
  }
  return out;
}

// ---- Reads ---------------------------------------------------------

function womReads(deps) {
  if (deps.getGroupCompetitions && deps.getCompetition) return deps;
  const wom = require('../cards/wom');
  return { getGroupCompetitions: wom.getGroupCompetitions, getCompetition: wom.getCompetition };
}

let liveCache = null; // { at, value }

// The running comp and its board. Running = started and not yet
// ended, the same split competitions.syncCompetitions makes; when
// more than one runs, the earliest start wins (the sync's ranking).
// Returns { status: 'running', comp, board } | { status: 'none' } |
// { status: 'unavailable' }. Never throws.
async function readLive(deps = {}) {
  const now = typeof deps.now === 'number' ? deps.now : Date.now();
  const cacheMs = typeof deps.cacheMs === 'number' ? deps.cacheMs : LIVE_CACHE_MS;
  if (liveCache && cacheMs > 0 && now - liveCache.at < cacheMs) return liveCache.value;
  let value;
  try {
    const { getGroupCompetitions, getCompetition } = womReads(deps);
    const comps = await getGroupCompetitions(deps.groupId || config.womGroupId);
    if (!Array.isArray(comps)) {
      value = { status: 'unavailable' };
    } else {
      const running = comps
        .filter((c) => {
          if (!c || c.id == null) return false;
          const s = timeOf(c.startsAt);
          const e = timeOf(c.endsAt);
          return s != null && s <= now && (e == null || e > now);
        })
        .sort((a, b) => timeOf(a.startsAt) - timeOf(b.startsAt));
      if (!running.length) {
        value = { status: 'none' };
      } else {
        const full = await getCompetition(running[0].id);
        if (!full) value = { status: 'unavailable' };
        else {
          const comp = normalizeCompetition(running[0], full);
          value = { status: 'running', comp, board: comp.standings };
        }
      }
    }
  } catch (err) {
    console.error('Comp hub: standings read failed:', err.message);
    value = { status: 'unavailable' };
  }
  // Only a good read is cached; a failure retries on the next tap.
  if (value.status !== 'unavailable') liveCache = { at: now, value };
  return value;
}

// The caller's row: null when they have no RSN link; otherwise their
// best-placed linked RSN on the board (active RSN first on a tie), or
// { rsn: activeRsn, place: null } when none of them is on it.
function callerRowFor(userId, board, links) {
  const entry = links && links[userId];
  const active = activeRsnOfEntry(entry);
  if (!active) return null;
  const rsns = [active, ...(Array.isArray(entry.rsns) ? entry.rsns : []), entry.rsn]
    .filter((r) => typeof r === 'string' && r.trim());
  const wanted = new Set(rsns.map(normRsnName));
  const rows = Array.isArray(board) ? board : [];
  const i = rows.findIndex((r) => r && wanted.has(normRsnName(r.rsn)));
  if (i < 0) return { rsn: active, place: null };
  return { rsn: rows[i].rsn, gained: rows[i].gained, place: i + 1 };
}

// Completed comps from the champions archive, as { title, endsAt,
// winner } (winner = the first of the recorded top 3). null when the
// archive cannot be read.
function readPastWinners(deps = {}) {
  try {
    const load = deps.loadChampions || loadChampions;
    const now = typeof deps.now === 'number' ? deps.now : Date.now();
    const recorded = load();
    if (!Array.isArray(recorded)) return null;
    return recorded
      .filter((c) => c && c.winners && c.winners[0] && c.winners[0].rsn)
      .filter((c) => { const e = timeOf(c.endsAt); return e != null && e <= now; })
      .map((c) => ({ title: c.title || 'Competition', endsAt: c.endsAt, winner: c.winners[0].rsn }));
  } catch (err) {
    console.error('Comp hub: champions read failed:', err.message);
    return null;
  }
}

async function gatherCardData(userId, deps = {}) {
  const now = typeof deps.now === 'number' ? deps.now : Date.now();
  const live = await readLive({ ...deps, now });
  let caller = null;
  if (live.status === 'running') {
    let links = {};
    try { links = (deps.loadLinks || loadLinksSafe)(); } catch { links = {}; }
    caller = callerRowFor(userId, live.board, links);
  }
  return buildCompCardData({
    status: live.status,
    comp: live.comp,
    board: live.board,
    caller,
    pastWinners: readPastWinners({ ...deps, now }),
    now,
  });
}

// ---- Render --------------------------------------------------------

function refreshId(userId) {
  return `${PREFIX}:refresh:${userId}`;
}

const HOUSE_RED = 0xA31621; // the card-style frame red (Surface 1)

// The reply in Discord's new card style (Surface 13): one house-red
// container carrying the Components V2 flag, no embeds, and never a
// content field beside the flag (Discord rejects that pairing live).
// Card up: the drawn comp card picture stands in the gallery slot.
// Card down: the surface's exact words stand as container text (the
// title as the heading, the fallback lines under it), with the
// card-down footer line as a small line at the foot when footLine is
// given. The button rows stand inside the frame under a divider.
function buildPayload(data, { buf = null, rows = [], footLine = null } = {}) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (buf) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL('attachment://comp.png').setDescription(data.title || 'Competitions'),
    ));
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder()
      .setContent([`## ${data.title}`, ...fallbackLines(data)].join('\n')));
    if (footLine) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footLine}`));
    }
  }
  if (rows.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...rows);
  }
  // embeds: [] is load-bearing on the edit path: an edit that omits
  // the field is read as keeping the message's old embeds, and
  // Discord rejects embeds beside the V2 flag (50035, proven live at
  // this surface's first deploy).
  const payload = {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: NO_PINGS,
  };
  if (buf) {
    payload.files = [new AttachmentBuilder(buf, { name: 'comp.png' })];
  } else {
    payload.files = [];
    payload.attachments = [];
  }
  return payload;
}

function refreshRow(userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(refreshId(userId)).setLabel('Refresh').setStyle(ButtonStyle.Secondary),
  );
}

function buildCardPayload(data, userId) {
  return buildPayload(data, { rows: [refreshRow(userId)] });
}

// The headline lines the plain fallback carries (the same words
// the embed shows, minus its field split).
function fallbackLines(data) {
  const lines = [];
  if (data.status === 'running') {
    lines.push(data.timeLeft);
    if (data.top3.length) {
      for (const r of data.top3) lines.push(`${r.place}. ${r.rsn}  ${r.gained}`);
    } else {
      lines.push(data.boardLine);
    }
    lines.push(data.callerLine);
  } else {
    lines.push(data.statusLine);
  }
  const past = data.pastWinners.length
    ? data.pastWinners.map((p) => `${p.title}: won by ${p.winner}`).join('\n')
    : data.pastWinnersLine;
  if (past) lines.push('', 'Past winners', past);
  return lines.filter((l) => typeof l === 'string');
}

// The /comp reply (Dec 21, 2026): a drawn card from the card
// service, the same data the embed carried. Card down: the plain
// fallback with the headline lines. An unlinked caller on a running
// comp also gets the Link RSN button under the card.
//
// Card style (Surface 13): both forms stand in the new style. The
// drawn card rides in the frame's gallery slot; the fallback is the
// surface's exact words as container text, never an embed. The
// fallback's words still come from showoff.cardDownEmbed (the shared
// builder stays the source of its footer line for the other card
// commands): when it builds a classic embed (a test fake may), its
// title, lines, and footer line are read back and carried as text;
// since Surface 15 it builds the new style itself, and its footer
// line is read back from its container's small foot line; when it has
// nothing to show it returns the shared card-down line, which stands
// as container text here (a content field cannot ride beside the
// new-style flag; Discord rejects the pairing live).
// The /comp reply through the layout store (template "/comp
// Answer"). Refresh edits the reply in place, so a stored layout
// keeps the built-in message style.
async function compCardPayload(data, userId, deps = {}) {
  const built = await builtCompCardPayload(data, userId, deps);
  const drawn = Array.isArray(built.files) && built.files.length > 0;
  return layouts.applyLayout('/comp Answer', built, {
    editsInPlace: true,
    slots: { ...(drawn ? { Picture: 'attachment://comp.png' } : {}), 'Member ID': String(userId) },
  });
}

async function builtCompCardPayload(data, userId, deps = {}) {
  const showoff = require('../cards/showoff');
  const fetchCard = deps.fetchCard || showoff.fetchCard;
  const cardDownEmbed = deps.cardDownEmbed || showoff.cardDownEmbed;
  const rows = [refreshRow(userId)];
  if (data.status === 'running' && !data.callerLinked) {
    const { rsnLinkRow } = require('../teams');
    rows.push(...rsnLinkRow());
  }
  const buf = await fetchCard('/comp', data).catch(() => null);
  if (buf) return buildPayload(data, { buf, rows });
  const down = cardDownEmbed({ title: data.title, lines: fallbackLines(data) });
  if (down && Array.isArray(down.embeds) && down.embeds.length) {
    const embed = down.embeds[0].toJSON();
    const footLine = embed.footer && embed.footer.text ? embed.footer.text : null;
    return buildPayload(data, { rows, footLine });
  }
  // Card style (Surface 15): the shared card-down builder now answers
  // in the new style itself, so its footer line rides as the small
  // line at the foot of its container. Read it back from there; the
  // comp hub's own words and shape stand exactly as this surface
  // left them.
  if (down && down.flags && Array.isArray(down.components) && down.components.length) {
    let footLine = null;
    try {
      const json = down.components[0].toJSON();
      for (const part of json.components || []) {
        const text = part && typeof part.content === 'string' ? part.content : '';
        if (text.startsWith('-# ')) footLine = text.slice(3);
      }
    } catch { /* no footer read: the hub's text form stands without it */ }
    return buildPayload(data, { rows, footLine });
  }
  const line = down && typeof down.content === 'string' && down.content.trim()
    ? down.content
    : 'The card service is down right now. Try again in a bit.';
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(line));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(...rows);
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    files: [],
    attachments: [],
    components: [container],
    allowedMentions: NO_PINGS,
  };
}

// ---- Handlers ------------------------------------------------------

async function handleCompCommand(interaction, deps = {}) {
  await interaction.deferReply();
  const userId = interaction.user.id;
  const data = await gatherCardData(userId, deps);
  await interaction.editReply(await compCardPayload(data, userId, deps));
}

// Refresh: anyone may tap it (the data is public on the website). The
// caller line stays the original caller's (their id rides in the
// customId), so a tap by someone else never swaps in their place.
async function handleCompHubButton(interaction, deps = {}) {
  const [, action, ownerId] = String(interaction.customId || '').split(':');
  if (action !== 'refresh') return;
  await interaction.deferUpdate();
  const userId = ownerId || interaction.user.id;
  const data = await gatherCardData(userId, deps);
  const payload = await compCardPayload(data, userId, deps);
  // Conversion (Surface 13): a reply posted before the card style
  // takes the new style on its first Refresh tap, edited in place:
  // a classic message edited with the V2 flag reads back converted
  // (proven live against Discord at this surface's build, a classic
  // embed post edited to flag 32768 with no embeds). No delete, no
  // repost: the module stays read-only, as its ruling requires.
  await interaction.editReply(payload);
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('comp')
      .setDescription('The running clan comp: time left, top 3, your place, past winners'),
    run: (interaction) => handleCompCommand(interaction),
  },
];

function _resetCache() { liveCache = null; }

module.exports = {
  commands,
  buildCompCardData,
  buildCardPayload,
  buildPayload,
  compCardPayload,
  fallbackLines,
  callerRowFor,
  readLive,
  readPastWinners,
  gatherCardData,
  handleCompCommand,
  handleCompHubButton,
  refreshId,
  timeLeftText,
  fmtGain,
  PREFIX,
  _resetCache,
};
