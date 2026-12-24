'use strict';

// The comp recap deck (Wrapped, OSRS blend). Dec 19, 2026:
// "build it with claude". Design: wrapped-osrs-design.md (Dec 19).
//
// One post per finished comp pair: the winners announcement on top,
// Prev and Next flip the slides. The standard deck, in the design's
// order:
//
//   cover, winners, the clan's week, personal best,
//   the drops, the toll, close calls
//
// The personal your-card slide and its button were removed
// (Dec 20, 2026: "remove the part about you or whatever
// and remove the button for checking your self").
//
// One rule runs through everything: no invented numbers. A slide
// whose data is not real for the comp is left out of that deck.
//
// Sources (design section 4):
//  - Wise Old Man comp records (the wrapped-demo comp reading),
//  - the bot's standings snapshots (data/comp-history.json),
//  - Loot-Tracker posts in the achievement gallery (drops),
//  - Sacrifices posts in the achievement gallery (deaths).
// The two gallery channel ids live in config.json
// (wrappedRecap.lootTrackerChannelId / sacrificesChannelId). When a
// channel id is not set, its slide is left out; nothing is guessed.
//
// Button ids use the recap: family so they never collide with the
// demo's wrapped: family in the same thread. Every message and reply
// this module sends carries allowedMentions parse [].

const fs = require('node:fs');
const path = require('node:path');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('../config');
const { DAY_MS } = require('../utils');
const wom = require('../cards/wom');
const rsnLinks = require('../rsn-links');
const staffCard = require('../staff/staff-card');
const demo = require('./wrapped-demo');
const compReader = require('./comp-reader');

// The live example: the BOTW that ended Dec 18, 2026 (HT Zulrah,
// LT Barrows). These two ids ARE the record of that week.
const COMP_IDS = [169934, 169731];

// Drop notes store (see the drop-slide read below): keyed by
// Loot-Tracker post id, one note per drop screenshot.
const DROP_NOTES_FILE = path.join(__dirname, '..', '..', 'data', 'drop-notes.json');
const CACHE_MS = 10 * 60 * 1000;
const NO_MENTIONS = { parse: [] };
// The loot board's "valuable" line (design section 5): the recap
// uses the same line so the two never disagree.
const VALUABLE_GP = 500000;
// Gallery reads page back 100 posts at a time, capped.
const GALLERY_MAX_PAGES = 30;

// The comp's own bosses, as a Killed By field names them. A death
// counts for the toll only when its Killed By names one of these
// (design section 6). The Location field is never read.
const COMP_KILLERS = {
  Zulrah: ['Zulrah'],
  Barrows: ['Ahrim', 'Dharok', 'Guthan', 'Karil', 'Torag', 'Verac'],
};

// Drop rates from the design's section 7 table (OSRS Wiki, checked
// Dec 19, 2026). `any` is the any-unique line the dry framing uses.
const COMP_UNIQUES = {
  Zulrah: {
    any: { rate: 128, per: 'kill', word: 'kills', what: 'any unique' },
    items: {
      'tanzanite fang': 512,
      'magic fang': 512,
      'serpentine visage': 512,
      'uncut onyx': 512,
      'tanzanite mutagen': 3277,
      'magma mutagen': 3277,
      'jar of swamp': 3000,
      'pet snakeling': 4000,
    },
    source: /\bzulrah\b/i,
  },
  Barrows: {
    any: { rate: 15, per: 'chest', word: 'chests', what: 'any Barrows piece' },
    // Any of the 24 brother pieces: one named piece is about 1 in 350.
    itemPattern: /^(ahrim|dharok|guthan|karil|torag|verac)'s\s/i,
    itemRate: 350,
    source: /\bbarrows\b/i,
  },
};

let cache = null; // { at, model }

// ---------------------------------------------------------------- words

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const placeWord = demo.placeWord;

// The week's totals headline names every comp (Dec 20, 2026:
// Low Tier gets its share of the line). "80 Zulrah kills. 6 Barrows
// chests." A KC metric reads as kills; anything else reads as itself.
function metricWord(c) {
  if (/kill|kc/i.test(c.metric)) return 'kills';
  const m = String(c.metric);
  const bare = m.toLowerCase().startsWith(String(c.boss).toLowerCase())
    ? m.slice(String(c.boss).length).trim()
    : m;
  return bare.toLowerCase();
}

function shortDay(ms) {
  const d = new Date(ms);
  return `${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function longDay(ms) {
  const d = new Date(ms);
  return `${WEEKDAYS[d.getUTCDay()]}, ${MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function windowText(win) {
  const end = new Date(win.end);
  return `${shortDay(win.start)} to ${shortDay(win.end)}, ${end.getUTCFullYear()}`;
}

function fmtGp(n) {
  if (!Number.isFinite(n)) return '?';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function norm(name) {
  return String(name || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------- gallery post parsing
//
// DropTracker posts one embed per drop (Loot-Tracker) and per death
// (Sacrifices). The design names the Sacrifices fields: the player,
// the time, Value Lost, Location, and on most posts Killed By. The
// readers below pull fields BY NAME and keep the post's own Discord
// timestamp as the time. A post they cannot read a player from is
// skipped, never guessed.

function fieldOf(embed, re) {
  const f = ((embed && embed.fields) || []).find((x) => re.test(String((x && x.name) || '').trim()));
  if (!f) return null;
  const v = String(f.value || '').replace(/[*_`~|]/g, '').trim();
  return v || null;
}

function playerOf(embed) {
  const fromField = fieldOf(embed, /^(player|rsn|name)$/i);
  if (fromField) return fromField;
  const author = embed && embed.author && String(embed.author.name || '').trim();
  if (author) return author;
  return null;
}

// Only bot or webhook posts count: members can type free text in the
// gallery channels (channel audit, Nov 27), and a typed post must
// never be read as a drop or a death.
function fromFeed(message) {
  if (!message) return false;
  if (message.webhookId) return true;
  return Boolean(message.author && message.author.bot);
}

function parseGp(text) {
  if (!text) return null;
  const m = /([\d][\d,.]*)\s*([kmb])?/i.exec(String(text));
  if (!m) return null;
  let n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] || '').toLowerCase();
  if (unit === 'k') n *= 1e3;
  if (unit === 'm') n *= 1e6;
  if (unit === 'b') n *= 1e9;
  return Math.round(n);
}


// The real DropTracker post layout (checked live Dec 19, 2026 against
// the Loot-Tracker and Sacrifices channels): the player is the link
// text in the message content, the item is the embed title behind an
// item emoji, the value and drop rate sit in the embed description,
// and the source boss is the first part of the screenshot file name.
function playerFromContent(message) {
  const text = String((message && message.content) || '');
  const m = /\[([^\]]+)\]\(https:\/\/www\.droptracker\.io\/players\//.exec(text);
  return m ? m[1].trim() : null;
}

function sourceFromAttachments(message, item) {
  const atts = message && message.attachments;
  const list = !atts ? [] : (Array.isArray(atts) ? atts : [...atts.values()]);
  const name = list.length && list[0] && list[0].name ? String(list[0].name) : null;
  if (!name) return null;
  const parts = name.replace(/\.[a-z0-9]+$/i, '').split('_');
  if (parts.length < 3 || /^submission$/i.test(parts[0])) return null;
  parts.pop();
  if (item) {
    const slug = item.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').split('_');
    if (parts.length > slug.length
      && parts.slice(parts.length - slug.length).join('_').toLowerCase() === slug.join('_')) {
      parts.splice(parts.length - slug.length);
    }
  }
  return parts.length ? parts.join(' ') : null;
}

function deathFromMessage(message) {
  if (!fromFeed(message)) return null;
  const embed = (message.embeds || [])[0];
  if (!embed) return null;
  const player = playerFromContent(message) || playerOf(embed);
  if (!player) return null;
  return {
    id: message.id || null,
    at: Number(message.createdTimestamp) || 0,
    player,
    killedBy: fieldOf(embed, /^killed\s*by$/i),
  };
}

function dropFromMessage(message) {
  if (!fromFeed(message)) return null;
  const embed = (message.embeds || [])[0];
  if (!embed) return null;
  const player = playerFromContent(message) || playerOf(embed);
  const rawTitle = embed.title ? String(embed.title).trim() : null;
  const item = fieldOf(embed, /^item$/i)
    || (rawTitle ? rawTitle.replace(/^<a?:[^>]+>\s*/, '') : null);
  if (!player || !item) return null;
  const geValue = /G\/E Value:\s*`([^`]+)`/.exec(String(embed.description || ''));
  return {
    id: message.id || null,
    at: Number(message.createdTimestamp) || 0,
    player,
    item,
    value: parseGp(geValue ? geValue[1] : fieldOf(embed, /value/i)),
    source: sourceFromAttachments(message, item) || fieldOf(embed, /^(source|from|npc|boss)$/i),
  };
}

// Personal-Best posts (DropTracker): the content names the
// player, the embed title names the boss, the description
// carries "Time achieved: **1:07.2**".
function pbFromMessage(message) {
  if (!fromFeed(message)) return null;
  const embed = (message.embeds || [])[0];
  if (!embed) return null;
  const player = playerFromContent(message);
  const boss = embed.title ? String(embed.title).replace(/:tada:/g, '').trim() : null;
  const tm = /Time achieved:\s*\*\*([0-9]+):([0-9]{2})(?:\.([0-9]+))?\*\*/.exec(String(embed.description || ''));
  if (!player || !boss || !tm) return null;
  const seconds = Number(tm[1]) * 60 + Number(tm[2]) + (tm[3] ? Number('0.' + tm[3]) : 0);
  return { id: message.id || null, at: Number(message.createdTimestamp) || 0, player, boss, seconds };
}

function shortPb(seconds) {
  const t = Math.floor(seconds);
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}

// The PB story: one player, one comp boss, at least two posts in
// the window, and the last faster than the first. The biggest
// time drop wins the slide.
function pbOf(records, win, comps) {
  const inside = (records || []).filter((r) => r && r.at >= win.start && r.at <= win.end);
  let best = null;
  for (const c of comps || []) {
    const rows = inside.filter((r) => r.boss.toLowerCase().includes(String(c.boss).toLowerCase()));
    const byPlayer = new Map();
    for (const r of rows) {
      const key = r.player.toLowerCase();
      if (!byPlayer.has(key)) byPlayer.set(key, []);
      byPlayer.get(key).push(r);
    }
    for (const runs of byPlayer.values()) {
      if (runs.length < 2) continue;
      runs.sort((a, b) => a.at - b.at);
      const first = runs[0];
      const last = runs[runs.length - 1];
      const gain = first.seconds - last.seconds;
      if (gain <= 0) continue;
      if (!best || gain > best.gain || (gain === best.gain && last.seconds < best.last.seconds)) {
        best = { player: last.player, boss: c.boss, comp: c, first, last, gain, runs: runs.length };
      }
    }
  }
  return best;
}

// Pages back through one gallery channel until the posts reach the
// window start. Returns { records, reachedStart } or null when the
// channel is not set or cannot be read.
async function readGallery(client, channelId, sinceMs, parse) {
  if (!client || !channelId) return null;
  const chan = await client.channels.fetch(channelId).catch(() => null);
  if (!chan || typeof chan.isTextBased !== 'function' || !chan.isTextBased()) return null;
  const records = [];
  let before;
  let reachedStart = false;
  for (let page = 0; page < GALLERY_MAX_PAGES; page += 1) {
    const batch = await chan.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    if (!batch) return null;
    if (!batch.size) { reachedStart = true; break; }
    let oldest = Infinity;
    for (const m of batch.values()) {
      oldest = Math.min(oldest, m.createdTimestamp);
      const rec = parse(m);
      if (rec) records.push(rec);
    }
    if (oldest <= sinceMs) { reachedStart = true; break; }
    before = batch.last().id;
  }
  return { records, reachedStart };
}

// ------------------------------------------------------------- pure model

function compWindow(comps) {
  const starts = comps.map((c) => c.startsAt).filter(Number.isFinite);
  const ends = comps.map((c) => c.endsAt).filter(Number.isFinite);
  if (!starts.length || !ends.length) return null;
  return { start: Math.min(...starts) * 1000, end: Math.max(...ends) * 1000 };
}

function inWindow(at, win) {
  return Number.isFinite(at) && at >= win.start && at <= win.end;
}

function killersFor(comps) {
  const out = [];
  for (const c of comps) {
    for (const k of COMP_KILLERS[c.boss] || [c.boss]) out.push({ name: k, boss: c.boss });
  }
  return out;
}

// The comp boss a Killed By value names, or null. Whole words only:
// "Ahrim the Blighted" names Ahrim; "Zulrah" names Zulrah.
function killerBoss(killedBy, killers) {
  if (typeof killedBy !== 'string' || !killedBy.trim()) return null;
  for (const k of killers) {
    if (new RegExp(`\\b${escapeRe(k.name)}\\b`, 'i').test(killedBy)) return k.boss;
  }
  return null;
}

// The toll: Sacrifices posts inside the window whose Killed By names
// one of the comp's own bosses. Posts with no Killed By never count.
// Location is never read.
function tollOf(deaths, win, comps) {
  const killers = killersFor(comps);
  const inside = (deaths || []).filter((d) => d && inWindow(d.at, win));
  const counted = [];
  let noKiller = 0;
  for (const d of inside) {
    if (typeof d.killedBy !== 'string' || !d.killedBy.trim()) { noKiller += 1; continue; }
    const boss = killerBoss(d.killedBy, killers);
    if (boss) counted.push({ ...d, boss });
  }
  const tally = (keyOf) => {
    const map = new Map();
    for (const d of counted) {
      const k = keyOf(d);
      map.set(k, (map.get(k) || 0) + 1);
    }
    return [...map.entries()].map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count || String(a.key).localeCompare(String(b.key)));
  };
  return {
    total: counted.length,
    counted,
    postsInWindow: inside.length,
    noKiller,
    byPlayer: tally((d) => d.player),
    byBoss: tally((d) => d.boss),
    byDay: tally((d) => new Date(d.at).toISOString().slice(0, 10)),
  };
}

// A comp unique: the item is on the boss's section 7 list AND the
// post names the comp boss as its source. A post with no source is
// never counted as a comp unique.
function uniqueRate(drop, comp) {
  const u = COMP_UNIQUES[comp.boss];
  if (!u || !drop || !drop.source || !u.source.test(drop.source)) return null;
  const item = norm(drop.item);
  if (u.items && Object.prototype.hasOwnProperty.call(u.items, item)) return u.items[item];
  if (u.itemPattern && u.itemPattern.test(String(drop.item || '').trim())) return u.itemRate;
  return null;
}

// The comp boss a drop's Source names, or null. Dec 20, 2026:
// "In the drops it can only be ones related to those bosses." A drop
// shows anywhere in the recap only when its post names one of the
// comp's own bosses as its source, the same bosses-only rule the
// toll runs on for deaths (design section 6). A post with no source
// never counts.
function dropBoss(drop, comps) {
  if (!drop || !drop.source) return null;
  for (const c of comps) {
    const u = COMP_UNIQUES[c.boss];
    if (u && u.source.test(drop.source)) return c.boss;
  }
  return null;
}

function dropsOf(drops, win, comps) {
  const inside = (drops || []).filter((d) => d && inWindow(d.at, win));
  const byValue = (a, b) => (b.value || 0) - (a.value || 0) || a.at - b.at;
  const uniques = [];
  for (const d of inside) {
    for (const c of comps) {
      const rate = uniqueRate(d, c);
      if (rate) { uniques.push({ ...d, comp: c, rate }); break; }
    }
  }
  uniques.sort((a, b) => b.rate - a.rate || byValue(a, b));
  const atBoss = inside
    .map((d) => ({ ...d, boss: dropBoss(d, comps) }))
    .filter((d) => d.boss);
  const valuable = atBoss.filter((d) => Number.isFinite(d.value) && d.value >= VALUABLE_GP).sort(byValue);
  return { inside, uniques, atBoss, valuable };
}

// First on the board, from the standings snapshots: the first
// snapshot holding any gain names the first scorer. When that
// snapshot already holds two or more scorers, the snapshots cannot
// say who was first, and the slide is left out.
function firstScorer(snapshots, compId) {
  const mine = (snapshots || [])
    .filter((s) => s && s.compId === compId)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  for (const s of mine) {
    const scorers = Object.entries(s.ranks || {}).filter(([, v]) => v && v.gained > 0);
    if (!scorers.length) continue;
    if (scorers.length > 1) return null;
    const at = Date.parse(s.at);
    return { name: scorers[0][0], gained: scorers[0][1].gained, at, dayText: longDay(at), snapshots: mine.length };
  }
  return null;
}

// A player's gain in each snapshot, oldest first.
function snapshotTrail(snapshots, compId, name) {
  const key = norm(name);
  return (snapshots || [])
    .filter((s) => s && s.compId === compId)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))
    .map((s) => {
      const hit = Object.entries(s.ranks || {}).find(([n]) => norm(n) === key);
      return { at: Date.parse(s.at), gained: hit && hit[1] ? Number(hit[1].gained) || 0 : 0 };
    });
}

// The real fight for close calls: the smallest gap between two
// scorers at the top (1st v 2nd), or 2nd v 3rd when that gap is
// smaller. A comp with one scorer has no gap and offers none.
function closestFight(comps) {
  let best = null;
  for (const c of comps) {
    const s = c.scorers;
    for (let i = 0; i + 1 < s.length && i < 2; i += 1) {
      const gap = s[i].gained - s[i + 1].gained;
      if (!best || gap < best.gap) best = { comp: c, ahead: s[i], behind: s[i + 1], gap };
    }
  }
  return best;
}

function bossArt(comp, form) {
  if (!comp) return null;
  if (comp.boss === 'Zulrah') return `zulrah-${form || 'serpentine'}`;
  if (comp.boss === 'Barrows') return 'barrows-lineup';
  return null;
}

function compLabel(c) {
  return `${c.id} (${c.tier}, ${c.boss})`;
}

// Three names under the question: the winner and the next two in
// the standings. A tier with fewer than three entrants gets no quiz.
function guessOptions(comp) {
  if (!comp || !comp.winner || comp.rows.length < 3) return null;
  const picks = comp.rows.slice(0, 3).map((r) => r.name);
  return [...picks].sort((a, b) => a.localeCompare(b));
}

// Builds the whole deck. comps: [high, low] from compReader.compModel.
// drops / deaths: { records, reachedStart } from the gallery
// readers, or null when the channel is not set or unreadable.
function buildRecap({ comps, snapshots = [], drops = null, deaths = null, pbs = null }) {
  const list = (comps || []).filter(Boolean);
  const high = list[0];
  const win = compWindow(list);
  const endDate = win ? new Date(win.end) : null;
  const kicker = endDate
    ? `BOSS OF THE WEEK · ${MONTHS_LONG[endDate.getUTCMonth()].toUpperCase()} ${endDate.getUTCDate()}, ${endDate.getUTCFullYear()}`
    : 'BOSS OF THE WEEK';
  const slides = [];
  const womSrc = (c) => `Wise Old Man competition ${compLabel(c)}`;

  // 0. Cover.
  if (high && win) {
    slides.push({
      id: 'cover', kind: 'cover', kicker,
      headline: 'Boss of the Week',
      bosses: list.map((c) => `${c.tier}: ${c.boss}`),
      art: bossArt(high),
      art2: list[1] ? bossArt(list[1]) : null,
      note: windowText(win),
      ...(high.boss === 'Zulrah' ? { variant: 'photo', photo: 'zulrah-wizard' } : {}),
    });
  }

  // The guess slide is out of the deck (Dec 20, 2026:
  // "Remove slide 2 its dumb"). The guess buttons, the vote
  // store and the answer code stay in place below: an old deck
  // post's buttons still answer "That question has closed.",
  // and nothing in the live deck points at them.

  // 2. Winners, one per tier, biggest number first.
  const winners = list.filter((c) => c.winner);
  if (winners.length) {
    const block = (c) => ({
      value: String(c.winner.gained),
      label: c.metric.toUpperCase(),
      sub: `${c.winner.name} · ${c.tier} winner`,
    });
    const slide = {
      id: 'winners', color: 'crimson', kicker,
      headline: winners.length > 1 ? 'The winners.' : `${winners[0].winner.name} took ${winners[0].tier}.`,
      hero: block(winners[0]),
      art: bossArt(winners[0]),
      winnerCards: winners.map((c) => ({ tier: c.tier === 'Low Tier' ? 'low' : 'high', compId: c.id })),
      receipts: [
        `Source: ${winners.map(womSrc).join(' and ')}, final standings.`,
        win ? `Window: ${windowText(win)}.` : null,
        ...winners.map((c) => `${c.tier}: ${c.winner.name} gained ${c.winner.gained} ${c.metric}, 1st of ${c.tookPart}.`),
        'These are gains inside the window, not lifetime totals.',
      ],
    };
    if (winners[1]) {
      slide.second = block(winners[1]);
      slide.art2 = bossArt(winners[1]);
    }
    if (list.some((c) => c.boss === 'Barrows')) {
      slide.variant = 'photostat';
      slide.photo = 'barrows-bloodmoon';
    }
    slides.push(slide);
  }

  // 3. The clan's week.
  if (high) {
    const everyone = new Set();
    const scored = new Set();
    for (const c of list) {
      for (const r of c.rows) everyone.add(r.username);
      for (const r of c.scorers) scored.add(r.username);
    }
    const tiles = [];
    for (const c of list.slice(1)) tiles.push({ value: String(c.total), label: `${c.metric} in ${c.tier}` });
    tiles.push({ value: String(everyone.size), label: 'in the comp' });
    tiles.push({ value: String(scored.size), label: 'scored' });
    slides.push({
      id: 'week', color: 'violet', kicker,
      ...(high.boss === 'Zulrah' ? { variant: 'photostat', photo: 'fighting-zulrah', photoBright: 0.30, photoBlur: 1.6 } : {}),
      headline: list.length > 1
        ? `${list.map((c) => `${c.total} ${c.boss} ${metricWord(c)}`).join('. ')}.`
        : (/kill|kc/i.test(high.metric) ? `The clan killed ${high.boss} ${high.total} times.` : `${high.total} ${high.metric} in one week.`),
      art: bossArt(high),
      hero: { value: String(high.total), label: `${high.metric.toUpperCase()} · CLAN TOTAL`, sub: `${high.boss} · ${high.tier}` },
      tiles: tiles.slice(0, 3),
      receipts: [
        `Source: ${list.map(womSrc).join(' and ')}, final standings summed.`,
        win ? `Window: ${windowText(win)}.` : null,
        ...list.map((c) => `${c.tier}: ${c.total} ${c.metric} from ${plural(c.scorers.length, 'scorer', 'scorers')}, ${c.tookPart} in the comp.`),
        `${everyone.size} different players were in the comp; ${scored.size} scored in at least one tier.`,
      ],
    });
  }

  // 4. Personal best (Dec 20, 2026: the PB slide swaps
  // in for first on the board). From the Personal-Best posts:
  // one player's fastest arc at a comp boss inside the week.
  const pbData = pbs && pbs.reachedStart && win ? pbOf(pbs.records, win, list) : null;
  if (pbData) {
    slides.push({
      id: 'pb', color: 'royal', kicker,
      headline: `${pbData.player} set a new ${pbData.boss} best.`,
      art: bossArt(pbData.comp, 'magma'),
      hero: {
        value: shortPb(pbData.last.seconds),
        label: `NEW ${pbData.boss.toUpperCase()} BEST`,
        sub: `The old best was ${shortPb(pbData.first.seconds)}.`,
      },
      receipts: [
        'Source: Personal-Best posts in the achievement gallery.',
        win ? `Window: ${windowText(win)}.` : null,
        `${pbData.player} posted ${pbData.runs} ${pbData.boss} personal bests in the window, from ${shortPb(pbData.first.seconds)} down to ${shortPb(pbData.last.seconds)}.`,
      ],
    });
  }

  // 5. The drops (Loot-Tracker). Left out when the posts do not
  // cover the window or none fall inside it.
  const dropData = drops && drops.reachedStart && win ? dropsOf(drops.records, win, list) : null;
  if (dropData && dropData.inside.length) {
    const slide = dropsSlide(dropData, list, kicker, win);
    if (slide) slides.push(slide);
  }

  // 6. The toll (Sacrifices). Left out when the posts do not cover
  // the window.
  const tollData = deaths && deaths.reachedStart && win ? tollOf(deaths.records, win, list) : null;
  if (tollData) slides.push(tollSlide(tollData, list, kicker, win));

  // 7. Close calls: the real fight. Left out when no tier had two
  // scorers.
  const fight = closestFight(list);
  if (fight) {
    const c = fight.comp;
    slides.push({
      id: 'close', color: 'ember', kicker,
      who: fight.behind.name,
      headline: fight.gap > fight.behind.gained
        ? `${placeWord(fight.ahead.place)} place was a runaway.`
        : `The closest fight was for ${placeWord(fight.ahead.place)}.`,
      art: bossArt(c, 'tanzanite'),
      hero: {
        value: placeWord(fight.behind.place),
        label: `${c.tier.toUpperCase()} · ${c.boss.toUpperCase()}`,
        sub: `${fight.behind.gained} ${c.metric}, ${fight.gap} behind ${fight.ahead.name}`,
      },
      receipts: [
        `Source: ${womSrc(c)}, final standings.`,
        win ? `Window: ${windowText(win)}.` : null,
        `${placeWord(fight.ahead.place)}: ${fight.ahead.name}, ${fight.ahead.gained} ${c.metric}. ${placeWord(fight.behind.place)}: ${fight.behind.name}, ${fight.behind.gained} ${c.metric}. Gap: ${fight.gap}.`,
      ],
    });
  }

  slides.forEach((s, i) => {
    s.theme = 'osrs';
    s.footer = `OATH FORSAKEN · SLIDE ${i + 1} OF ${slides.length}`;
    if (Array.isArray(s.receipts)) s.receipts = s.receipts.filter(Boolean);
    // Drop notes (Dec 20, 2026: the drop slide shows the
    // clog luck): a drop whose post carries a note in the data
    // store (data/drop-notes.json, keyed by the Loot-Tracker post
    // id; moved out of config.json Dec 23, 2026 and read through
    // the store door, so a corrupt file quarantines and alerts
    // instead of silently reading as no notes) wears its luck
    // score, its KC line and its item icon on the slide. The feed
    // itself carries none of the three; the note is the record,
    // read off the player's own drop screenshot.
    if (s.id === 'drops' && s.dropId) {
      const notes = require('../store').loadJsonSafe(DROP_NOTES_FILE, () => ({}),
        (v) => !!v && typeof v === 'object' && !Array.isArray(v));
      const note = notes[s.dropId];
      if (note) {
        if (Number.isFinite(note.score)) s.score = note.score;
        if (typeof note.kcLine === 'string' && note.kcLine) s.kcLine = note.kcLine;
        if (typeof note.icon === 'string' && note.icon) s.icon = note.icon;
      }
    }
  });
  return { comps: list, window: win, kicker, slides, toll: tollData, drops: dropData, snapshots };
}

function dryLine(c) {
  const u = COMP_UNIQUES[c.boss];
  if (!u) return null;
  const owed = c.total < u.any.rate ? 'that is still normal luck' : 'the rolls stayed dry';
  return `${c.total} ${c.boss} ${u.any.word}, no unique. At 1 in ${u.any.rate} for ${u.any.what}, ${owed}.`;
}

function dropsSlide(data, comps, kicker, win) {
  const receipts = [
    'Source: Loot-Tracker posts in the achievement gallery.',
    `Window: ${windowText(win)}.`,
    `${plural(data.inside.length, 'drop post', 'drop posts')} inside the window; ${plural(data.atBoss.length, 'drop', 'drops')} from ${comps.map((c) => c.boss).join(' or ')}; ${data.valuable.length} of those at or over ${fmtGp(VALUABLE_GP)} gp.`,
    `Comp uniques posted from ${comps.map((c) => c.boss).join(' or ')}: ${data.uniques.length}.`,
  ];
  const tilesFrom = (rows) => rows.slice(0, 2).map((d) => ({
    value: Number.isFinite(d.value) ? fmtGp(d.value) : '?',
    label: `${d.item}, ${d.player}`,
  }));
  const base = { id: 'drops', kind: 'drops', color: 'gold', kicker };
  if (data.uniques.length) {
    const u = data.uniques[0];
    receipts.push(`Crowned: ${u.item}, ${u.player}, ${shortDay(u.at)}, from ${u.source}. Rate 1 in ${u.rate}.`);
    // Under the crown, the biggest drops from the comp's own
    // bosses still show (design section 5, as ruled Dec 20, 2026):
    // other uniques first, then the biggest valuable comp-boss
    // drops that are not already on the slide. Drops from anywhere
    // else never show.
    const keyOf = (d) => `${d.id}|${d.at}|${d.item}|${d.player}`;
    const shown = new Set([keyOf(u), ...data.uniques.slice(1).map(keyOf)]);
    const big = data.valuable.filter((d) => !shown.has(keyOf(d)));
    if (big.length) receipts.push(`Biggest: ${big[0].item}, ${fmtGp(big[0].value)} gp, ${big[0].player}, ${shortDay(big[0].at)}.`);
    return {
      ...base,
      headline: `${u.player} hit the 1 in ${u.rate}.`,
      item: u.item,
      who: u.player,
      dropId: u.id,
      hero: { value: `1 IN ${u.rate}`, label: u.item.toUpperCase(), sub: longDay(u.at) },
      tiles: tilesFrom([...data.uniques.slice(1), ...big]),
      receipts,
    };
  }
  const dry = comps.map(dryLine).filter(Boolean);
  if (data.valuable.length) {
    const top = data.valuable[0];
    receipts.push(`Biggest: ${top.item}, ${fmtGp(top.value)} gp, ${top.player}, ${shortDay(top.at)}.`);
    return {
      ...base,
      headline: 'No comp unique. Here is the week\'s biggest drop.',
      item: top.item,
      who: top.player,
      hero: { value: fmtGp(top.value), label: top.item.toUpperCase(), sub: longDay(top.at) },
      tiles: tilesFrom(data.valuable.slice(1)),
      note: dry.join(' '),
      receipts,
    };
  }
  // Nothing valuable and no unique: the dry chase is the story.
  const c = comps[0];
  if (!dry.length) return null;
  return {
    ...base,
    headline: 'No unique this week.',
    item: null,
    hero: { value: String(c.total), label: `${c.metric.toUpperCase()} · NO UNIQUE`, sub: dryLine(c) },
    note: dry.slice(1).join(' '),
    receipts,
  };
}

function tollSlide(t, comps, kicker, win) {
  const bossNames = comps.map((c) => c.boss);
  const receipts = [
    'Source: Sacrifices posts in the achievement gallery.',
    `Window: ${windowText(win)}.`,
    `${plural(t.postsInWindow, 'death post', 'death posts')} inside the window. ${t.total} name ${bossNames.join(' or ')} in Killed By and count here.`,
    `${plural(t.noKiller, 'post has', 'posts have')} no Killed By and ${t.noKiller === 1 ? 'is' : 'are'} not counted. Location is never read.`,
    ...t.byPlayer.slice(0, 10).map((p) => `${p.key}: ${p.count}.`),
    'This is a floor: a death with no named killer cannot be counted.',
  ];
  const base = {
    id: 'toll', kind: 'toll', color: 'gold', kicker, receipts,
    ...(comps.some((c) => c.boss === 'Zulrah') ? { variant: 'photostat', photo: 'zul-andra' } : {}),
  };
  if (!t.total) {
    return {
      ...base,
      headline: `No deaths at ${bossNames.join(' or ')} on record.`,
      hero: { value: '0', label: 'DEATHS AT THE COMP BOSSES', sub: bossNames.join(' · ') },
    };
  }
  const topBoss = t.byBoss[0];
  const topPlayer = t.byPlayer[0];
  const topDay = t.byDay[0];
  const dayMs = Date.parse(`${topDay.key}T00:00:00Z`);
  return {
    ...base,
    headline: t.byBoss.length === 1
      ? `${plural(t.total, 'death', 'deaths')} at ${topBoss.key}.`.replace(/^./, (ch) => ch.toUpperCase())
      : `${t.total} deaths at the comp bosses.`,
    hero: {
      value: String(t.total),
      label: 'DEATHS AT THE COMP BOSSES',
      sub: t.byBoss.map((b) => `${b.key} ${b.count}`).join(' · '),
    },
    tiles: [
      { value: String(topPlayer.count), label: `${topPlayer.key}, most deaths` },
      { value: String(topDay.count), label: `${longDay(dayMs)}, the worst day` },
    ],
  };
}

// ----------------------------------------------------------- personal bits

function winnerCardPayload(model, tier) {
  const want = tier === 'low' ? 'Low Tier' : 'High Tier';
  const c = model.comps.find((x) => x.tier === want && x.winner);
  if (!c) return null;
  return {
    theme: 'osrs', color: 'crimson',
    kicker: `WINNER CARD · ${model.kicker}`,
    headline: c.winner.name,
    art: bossArt(c),
    hero: { value: String(c.winner.gained), label: c.metric.toUpperCase(), sub: `${c.tier} · 1st of ${c.tookPart}` },
    footer: `OATH FORSAKEN · ${c.tier.toUpperCase()} WINNER`,
  };
}

// Guess first: index into the guess slide's options. Pure.
function guessReply(model, index) {
  const slide = model.slides.find((s) => s.id === 'guess');
  if (!slide) return null;
  const pick = slide.options[Number(index)];
  if (!pick) return null;
  const correct = pick === slide.answer;
  return {
    correct,
    pick,
    content: correct
      ? `Right. ${pick} took it. Tap Next for the numbers.`
      : `Not ${pick}. Tap Next for the answer.`,
  };
}

// --------------------------------------------------------------- receipts

function receiptsText(model, n) {
  const slide = model.slides[n - 1];
  if (!slide || !Array.isArray(slide.receipts) || !slide.receipts.length) return null;
  return `**Receipts: slide ${n}**\n${slide.receipts.join('\n')}`;
}

// --------------------------------------------------------------- discord

function cardPayload(slide) {
  // The slide id rides along: the card service's deck renderer
  // dispatches on it (Claude pass, Dec 20, 2026). The drop id
  // stays home: it only keys the config's drop notes.
  const { receipts, winnerCards, answer, compId, dropId, ...card } = slide;
  return card;
}

function components(model, n) {
  const slide = model.slides[n - 1];
  const rows = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`recap:prev:${n}`).setLabel('◀ Prev').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`recap:next:${n}`).setLabel('Next ▶').setStyle(ButtonStyle.Secondary),
  )];
  if (!slide) return rows;
  const extra = [];
  if (slide.id === 'guess') {
    slide.options.forEach((name, i) => extra.push(
      new ButtonBuilder().setCustomId(`recap:guess:${i}`).setLabel(name.slice(0, 80)).setStyle(ButtonStyle.Success),
    ));
  }
  if (Array.isArray(slide.receipts) && slide.receipts.length) {
    extra.push(new ButtonBuilder().setCustomId(`recap:receipts:${n}`).setLabel('Receipts').setStyle(ButtonStyle.Secondary));
  }
  for (const w of slide.winnerCards || []) {
    extra.push(new ButtonBuilder().setCustomId(`recap:winnercard:${w.tier}`)
      .setLabel(`${w.tier === 'low' ? 'Low' : 'High'} Tier winner card`).setStyle(ButtonStyle.Secondary));
  }
  if (extra.length) rows.push(new ActionRowBuilder().addComponents(...extra.slice(0, 5)));
  return rows;
}

const VOTES_FILE = path.join(__dirname, '..', '..', 'data', 'recap-votes.json');

function loadVotes() {
  // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
  const data = require('../store').loadJsonPlain(VOTES_FILE, () => null);
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function saveVotes(votes) {
  // Stage 5: the store's atomic write (temp + fsync + rename)
  // replaces the hand-rolled temp + rename, and follows
  // STORE_BACKEND like every other store write.
  require('../store').atomicWrite(VOTES_FILE, votes);
}

// First tap counts (Dec 20, 2026): a member's first guess on a
// deck is the vote of record. Later taps change nothing. Pure over
// the votes map so tests can drive it.
function recordVote(votes, compId, userId, pick, correct, at) {
  const key = String(compId);
  if (!votes[key] || typeof votes[key] !== 'object') votes[key] = {};
  const book = votes[key];
  if (book[userId]) return { recorded: false, vote: book[userId] };
  const vote = { pick, correct: !!correct, at: Number(at) || 0 };
  book[userId] = vote;
  return { recorded: true, vote };
}

function voteTally(votes, compId) {
  const book = (votes && votes[String(compId)]) || {};
  const rows = Object.values(book);
  return { total: rows.length, right: rows.filter((v) => v && v.correct).length };
}

function galleryIds() {
  const cfg = (config && config.wrappedRecap) || {};
  return {
    loot: cfg.lootTrackerChannelId || null,
    deaths: cfg.sacrificesChannelId || null,
    pb: cfg.personalBestChannelId || null,
  };
}

async function loadModel(client) {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.model;
  const comps = [];
  for (const id of COMP_IDS) {
    const comp = await wom.getCompetition(id);
    if (!comp || !Array.isArray(comp.participations)) return null;
    comps.push(compReader.compModel(comp));
  }
  comps.sort((a, b) => (a.tier === 'High Tier' ? -1 : 0) - (b.tier === 'High Tier' ? -1 : 0));
  const win = compWindow(comps);
  const ids = galleryIds();
  const since = win ? win.start : Date.now();
  const [drops, deaths, pbs] = await Promise.all([
    readGallery(client, ids.loot, since, dropFromMessage).catch(() => null),
    readGallery(client, ids.deaths, since, deathFromMessage).catch(() => null),
    readGallery(client, ids.pb, since, pbFromMessage).catch(() => null),
  ]);
  const model = buildRecap({ comps, snapshots: compReader.loadSnapshots(), drops, deaths, pbs });
  cache = { at: Date.now(), model };
  return model;
}

const CARD_DOWN_TEXT = 'The card service is down right now. Try again in a bit.';
const NOT_LOADING = 'The recap is not loading right now. Try again in a bit.';

async function slideMessagePayload(n, client) {
  const model = await loadModel(client);
  if (!model) return null;
  const slide = model.slides[n - 1];
  if (!slide) return null;
  let content = '';
  if (n === 1) {
    let mentions = new Map();
    try { mentions = demo.mentionMap(rsnLinks.loadLinksSafe()); } catch { mentions = new Map(); }
    content = demo.announcementText(model, mentions);
  }
  const payload = cardPayload(slide);
  payload.bar = [n, model.slides.length];
  const files = await staffCard.cardFiles('recap.png', payload, '/wrapped-slide');
  // Card down: the demo's fallback shape. No payload, so the
  // caller leaves the post as it is and answers privately.
  if (!files) return null;
  return { content, embeds: [], files, attachments: [], components: components(model, n), allowedMentions: NO_MENTIONS };
}

async function replyPrivate(interaction, body) {
  // handleRecapButton acks the press before anything loads, so the
  // private answer rides a follow-up; the plain reply is only the
  // fallback for a press that was never acked.
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ ...body, ephemeral: true, allowedMentions: NO_MENTIONS });
  } else {
    await interaction.reply({ ...body, ephemeral: true, allowedMentions: NO_MENTIONS });
  }
}

async function handleRecapButton(interaction) {
  const parts = interaction.customId.split(':');
  const action = parts[1];
  // Answer first: the model load (WOM reads plus three gallery
  // reads) can pass Discord's 3-second ack window on a cold cache.
  await interaction.deferUpdate().catch(() => {});
  const model = await loadModel(interaction.client);
  if (!model) {
    await replyPrivate(interaction, { content: NOT_LOADING });
    return;
  }
  if (action === 'guess') {
    const r = guessReply(model, parts[2]);
    if (!r) {
      await replyPrivate(interaction, { content: 'That question has closed.' });
      return;
    }
    const slide = model.slides.find((s) => s.id === 'guess');
    const votes = loadVotes();
    const { recorded, vote } = recordVote(votes, slide.compId, interaction.user.id, r.pick, r.correct, Date.now());
    if (!recorded) {
      await replyPrivate(interaction, { content: `Your vote is already in for ${vote.pick}. First tap counts.` });
      return;
    }
    try { saveVotes(votes); } catch { /* a failed save never eats the answer */ }
    await replyPrivate(interaction, { content: `${r.content} Your vote is in.` });
    return;
  }
  if (action === 'receipts') {
    const text = receiptsText(model, Number(parts[2]));
    await replyPrivate(interaction, { content: text || 'This slide has no receipts.' });
    return;
  }
  if (action === 'winnercard') {
    const payload = winnerCardPayload(model, parts[2]);
    if (!payload) {
      await replyPrivate(interaction, { content: 'That tier had no winner.' });
      return;
    }
    const files = await staffCard.cardFiles('recap-winner.png', payload, '/wrapped-slide');
    if (files) await replyPrivate(interaction, { embeds: [], files });
    else await replyPrivate(interaction, { content: `${payload.headline}: ${payload.hero.value} ${payload.hero.label.toLowerCase()}, ${payload.hero.sub}.` });
    return;
  }
  if (action !== 'next' && action !== 'prev') return;
  const total = model.slides.length;
  const current = Math.min(total, Math.max(1, Number(parts[2]) || 1));
  const next = action === 'next' ? (current % total) + 1 : ((current + total - 2) % total) + 1;
  const payload = await slideMessagePayload(next, interaction.client);
  if (!payload) {
    await replyPrivate(interaction, { content: NOT_LOADING });
    return;
  }
  await interaction.message.edit(payload);
}

module.exports = {
  COMP_IDS, COMP_KILLERS, COMP_UNIQUES, VALUABLE_GP,
  buildRecap, tollOf, dropsOf, dropBoss, killerBoss, uniqueRate, firstScorer, closestFight,
  deathFromMessage, dropFromMessage, pbFromMessage, pbOf, shortPb, parseGp, readGallery,
  guessReply, recordVote, voteTally, loadVotes, receiptsText, winnerCardPayload,
  components, cardPayload, slideMessagePayload, handleRecapButton,
  _clearCache: () => { cache = null; },
};
