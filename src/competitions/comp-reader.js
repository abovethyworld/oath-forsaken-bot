'use strict';

// Comp reader: the comp-history data/model layer for the wrapped
// decks. It holds the standings-snapshot reader for
// data/comp-history.json and the pure comp model builders.
// wrapped-recap.js (the live recap deck) and wrapped-demo.js (the
// one-week demo) both read their comp data through here, so
// neither borrows from the other.

const fs = require('node:fs');
const path = require('node:path');
const wom = require('../cards/wom');

const COMP_IDS = [169934, 169731]; // HT BOTW Zulrah, LT BOTW Barrows
const CACHE_MS = 10 * 60 * 1000;
const HISTORY_FILE = path.join(__dirname, '..', '..', 'data', 'comp-history.json');
const METRIC_BY_BOSS = { Zulrah: 'Zulrah KC', Barrows: 'Barrows chests' };

let cache = null; // { at, model }

function tierOf(title) {
  if (/\bHT\b/.test(title || '')) return 'High Tier';
  if (/\bLT\b/.test(title || '')) return 'Low Tier';
  return 'Tier';
}

function bossOf(title) {
  const words = String(title || '').trim().split(/\s+/);
  return words[words.length - 1] || 'Boss';
}

function standingsOf(comp) {
  const rows = (comp.participations || []).map((p) => ({
    name: (p.player && (p.player.displayName || p.player.username)) || 'Someone',
    username: String((p.player && p.player.username) || '').toLowerCase(),
    gained: Math.max(0, Number(p.progress && p.progress.gained) || 0),
    // Skill comps (SOTW) also carry the XP window and the level
    // window on each participation. Additive only: boss comps hold
    // no levels block, so these read null there and no existing
    // field, value, or slide changes.
    startXp: p.progress && typeof p.progress.start === 'number' ? p.progress.start : null,
    endXp: p.progress && typeof p.progress.end === 'number' ? p.progress.end : null,
    startLevel: p.levels && typeof p.levels.start === 'number' ? p.levels.start : null,
    endLevel: p.levels && typeof p.levels.end === 'number' ? p.levels.end : null,
    levelsGained: p.levels && typeof p.levels.gained === 'number' ? p.levels.gained : null,
  }));
  rows.sort((a, b) => b.gained - a.gained || a.name.localeCompare(b.name));
  for (const row of rows) {
    row.place = rows.filter((r) => r.gained > row.gained).length + 1;
  }
  return rows;
}

function compModel(comp) {
  const boss = bossOf(comp.title);
  const rows = standingsOf(comp);
  const scorers = rows.filter((r) => r.gained > 0);
  return {
    id: comp.id || null,
    tier: tierOf(comp.title),
    boss,
    metric: METRIC_BY_BOSS[boss] || `${boss} KC`,
    rows,
    total: rows.reduce((sum, r) => sum + r.gained, 0),
    tookPart: rows.length,
    scorers,
    winner: scorers[0] || null,
    startsAt: comp.startsAt ? Math.floor(Date.parse(comp.startsAt) / 1000) : null,
    endsAt: comp.endsAt ? Math.floor(Date.parse(comp.endsAt) / 1000) : null,
  };
}

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const MONTHS_TITLE = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// The bot's own standings snapshots (src/competitions/competitions.js writes
// data/comp-history.json, a few a day). The first snapshot holding
// any gain names who was first on the board, and the day by which
// they were there. The snapshots run hours apart, so this is a
// day, never a moment; the slide words it that way.
function firstOnBoard(snapshots, compId) {
  const mine = (snapshots || [])
    .filter((s) => s && s.compId === compId)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  for (const s of mine) {
    const scorers = Object.entries(s.ranks || {})
      .filter(([, v]) => v && v.gained > 0)
      .sort((a, b) => (b[1].gained - a[1].gained) || a[0].localeCompare(b[0]));
    if (scorers.length) {
      const at = new Date(s.at);
      return {
        name: scorers[0][0],
        gained: scorers[0][1].gained,
        dayText: `${WEEKDAYS[at.getUTCDay()]}, ${MONTHS_TITLE[at.getUTCMonth()]} ${at.getUTCDate()}`,
      };
    }
  }
  return null;
}

function loadSnapshots() {
  // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
  const data = require('../store').loadJsonPlain(HISTORY_FILE, () => null);
  return Array.isArray(data && data.snapshots) ? data.snapshots : [];
}

// Pure: the four shared slide payloads (wrapped-slide card shape).
// The look follows the recap language researched on
// Dec 19, 2026: one fact per screen, the number enormous, the
// headline states the insight, loud colour per slide, supporting
// numbers only as a bottom tile row.
// Boss art for the OSRS blend look: Zulrah carries a form per
// slide, Barrows is the brothers' lineup. Null for other bosses.
function bossArt(comp, form) {
  if (!comp) return null;
  if (comp.boss === 'Zulrah') return `zulrah-${form || 'serpentine'}`;
  if (comp.boss === 'Barrows') return 'barrows-lineup';
  return null;
}

function buildModel(high, low, snapshots = []) {
  const comps = [high, low];
  const everyone = new Set();
  const scoredNames = new Set();
  for (const c of comps) {
    for (const r of c.rows) everyone.add(r.username);
    for (const r of c.scorers) scoredNames.add(r.username);
  }
  const endDate = high.endsAt
    ? new Date(high.endsAt * 1000)
    : null;
  const kicker = endDate
    ? `BOSS OF THE WEEK · ${MONTHS[endDate.getUTCMonth()]} ${endDate.getUTCDate()}, ${endDate.getUTCFullYear()}`
    : 'BOSS OF THE WEEK';

  const winnerBlock = (c) => (c.winner
    ? {
      value: String(c.winner.gained),
      label: c.metric.toUpperCase(),
      sub: `${c.winner.name} · ${c.tier} winner`,
    }
    : { value: '0', label: c.metric.toUpperCase(), sub: `Nobody scored in ${c.tier}` });

  const chase = comps.find((c) => c.scorers.length > 1) || null;
  const other = chase ? comps.find((c) => c !== chase) : null;
  let closeSlide;
  if (chase) {
    const runner = chase.scorers[1];
    let note = '';
    if (other && other.winner && other.scorers.length <= 1) {
      note = `${other.tier} had no chase. ${other.winner.name} took all ${other.total} ${other.metric}.`;
    } else if (other && other.scorers.length > 1) {
      const o = other.scorers[1];
      note = `${other.tier}: ${o.name} took ${placeWord(o.place)} with ${o.gained} ${other.metric}.`;
    }
    closeSlide = {
      kicker, color: 'ember', headline: 'So close at the top.',
      art: bossArt(chase, 'tanzanite'),
      hero: {
        value: placeWord(runner.place),
        label: `${chase.tier.toUpperCase()} · ${chase.boss.toUpperCase()}`,
        sub: `${runner.name} · ${runner.gained} ${chase.metric}, ${chase.winner.gained - runner.gained} behind ${chase.winner.name}`,
      },
      note,
    };
  } else {
    closeSlide = {
      kicker, color: 'ember', headline: 'Nobody got close.',
      art: bossArt(high),
      hero: winnerBlock(high),
      note: 'Both tiers were runaways.',
    };
  }

  const slides = [
    {
      kicker, color: 'crimson',
      headline: high.winner && low.winner
        ? 'Two winners took the whole week.'
        : 'The week had its winners.',
      hero: winnerBlock(high),
      second: winnerBlock(low),
      art: bossArt(high),
      art2: bossArt(low),
    },
    {
      kicker, color: 'violet',
      headline: 'The whole clan. One week.',
      art: bossArt(high),
      hero: {
        value: String(high.total),
        label: `${high.metric.toUpperCase()} · CLAN TOTAL`,
        sub: `${high.boss} · ${high.tier}`,
      },
      tiles: [
        { value: String(low.total), label: `${low.metric} in ${low.tier}` },
        { value: String(everyone.size), label: 'took part in each tier' },
        { value: String(scoredNames.size), label: 'scored at all' },
      ],
    },
    closeSlide,
    {
      kicker, color: 'teal', surface: 'parchment',
      headline: 'Your week is on its own card.',
      hero: {
        value: 'YOU',
        label: 'YOUR PLACE · YOUR GAINS',
        sub: 'Only the person who taps sees it.',
      },
      note: 'Tap Your card under this post.',
    },
  ];

  // First on the board, from the bot's standings snapshots. High
  // Tier's first scorer leads; the slide exists only when the
  // snapshots hold one.
  const firstComp = comps.find((c) => firstOnBoard(snapshots, c.id)) || null;
  if (firstComp) {
    const first = firstOnBoard(snapshots, firstComp.id);
    slides.splice(2, 0, {
      kicker, color: 'royal',
      headline: 'Someone had to start it.',
      art: bossArt(firstComp, 'magma'),
      hero: {
        value: '1ST',
        label: 'FIRST ON THE BOARD',
        sub: `${first.name} · ${first.gained} ${firstComp.metric}, on the board by ${first.dayText}`,
      },
    });
  }
  slides.forEach((s, i) => {
    s.theme = 'osrs';
    s.footer = `OATH FORSAKEN · SLIDE ${i + 1} OF ${slides.length}`;
  });
  return { comps, slides };
}

function placeWord(place) {
  if (place === 1) return '1st';
  if (place === 2) return '2nd';
  if (place === 3) return '3rd';
  return `${place}th`;
}

async function loadModel() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.model;
  const comps = [];
  for (const id of COMP_IDS) {
    const comp = await wom.getCompetition(id);
    if (!comp || !Array.isArray(comp.participations)) return null;
    comps.push(compModel(comp));
  }
  comps.sort((a, b) => (a.tier === 'High Tier' ? -1 : 1));
  const model = buildModel(comps[0], comps[1], loadSnapshots());
  cache = { at: Date.now(), model };
  return model;
}

module.exports = {
  HISTORY_FILE, COMP_IDS, loadSnapshots, compModel, standingsOf, tierOf, bossOf,
  buildModel, loadModel, placeWord, firstOnBoard, bossArt,
  _clearCache: () => { cache = null; },
};
