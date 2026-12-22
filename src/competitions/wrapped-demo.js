'use strict';

// Wrapped demo (Dec 19, 2026, the owner: "Try building it and show me
// what you think that could be like."): a flip-through recap of the
// BOTW that ended Dec 18, 2026, posted in Bot-Commands-Staff only.
// Slides: the winners, the clan's week, first on the board (when
// the bot's standings snapshots hold one), the close calls, and a
// personal card each tapper sees alone. Every number is computed
// from the two Wise Old Man competitions at read time; nothing is
// typed in by hand beyond the two competition ids, which ARE the
// record of that week.
//
// This is a demo, not a winner announcement: it never posts on its
// own and never pings. the owner posts the real winners himself.

const fs = require('node:fs');
const path = require('node:path');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('../config');
const wom = require('../cards/wom');
const rsnLinks = require('../rsn-links');
const staffCard = require('../staff/staff-card');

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

// Reverse map from the bot's RSN links: normalized RSN -> user id,
// so the announcement can tag the winners the way an official
// post does. Any linked RSN counts, not just the active one.
function mentionMap(links) {
  const map = new Map();
  for (const [userId, entry] of Object.entries(links || {})) {
    const rsns = Array.isArray(entry && entry.rsns) ? entry.rsns : [];
    if (entry && typeof entry.rsn === 'string') rsns.push(entry.rsn);
    for (const r of rsns) {
      const key = rsnLinks.normRsnName(r);
      if (key && !map.has(key)) map.set(key, userId);
    }
  }
  return map;
}

function tagFor(row, mentions) {
  const id = mentions && mentions.get(rsnLinks.normRsnName(row.username));
  return id ? `<@${id}> (${row.name})` : row.name;
}

// The opening slide's post text, in the owner's announcement format:
// hyped opener, First Place per tier, the clan-total brag, a
// standout shoutout, the week as Discord timestamps, warm close.
// Built only from the comp data and the link map; no hand numbers.
function announcementText(model, mentions) {
  const demoCfg = (config && config.wrappedDemo) || {};
  const WINNER_EMOJI = demoCfg.winnerEmoji || '';
  const BOTW_ROLE = demoCfg.announceRoleId ? `<@&${demoCfg.announceRoleId}>` : '';
  const lines = [];
  lines.push(WINNER_EMOJI ? `# ${WINNER_EMOJI} BOSS OF THE WEEK WINNERS ${WINNER_EMOJI}` : '# BOSS OF THE WEEK WINNERS');
  lines.push('');
  const tookPart = model.comps[0] ? model.comps[0].tookPart : 0;
  lines.push(`The first Boss of the Week in Oath Forsaken history is done, and it went OFF. Both tiers ran all week, with ${tookPart} of the Forsaken in the field. Here are the two who took it home.`);
  const brag = {
    Zulrah: (c) => `${c.winner.name} buried ${c.tier}: ${c.winner.gained} of the clan's ${c.total} Zulrah KC came from one account.`,
    Barrows: () => 'Every chest the clan cracked open this week came from one account. A one-person Low Tier.',
  };
  for (const c of model.comps) {
    lines.push('');
    lines.push(`## ${c.tier === 'High Tier' ? '⚔️' : '🏆'} ${c.tier.toUpperCase()}: ${c.boss.toUpperCase()}`);
    lines.push(`**First Place: ${tagFor(c.winner, mentions)}**`);
    lines.push(`**${c.winner.gained} ${c.metric}.** ${brag[c.boss] ? brag[c.boss](c) : ''}`.trim());
    lines.push(`**Clan total: ${c.total} ${c.metric}**`);
  }
  const runners = model.comps.map((c) => ({ c, row: c.scorers[1] })).filter((x) => x.row);
  if (runners.length) {
    lines.push('');
    lines.push('## 📣 SHOUTOUT');
    for (const { c, row } of runners) {
      lines.push(`**${tagFor(row, mentions)}** takes ${placeWord(row.place)} in ${c.tier} with **${row.gained} ${c.metric}**, the only other score on the board. Everyone else is still chasing.`);
    }
  }
  const first = model.comps[0];
  if (first && first.startsAt && first.endsAt) {
    lines.push('');
    lines.push(`**The week ran <t:${first.startsAt}:F> to <t:${first.endsAt}:F>.**`);
  }
  lines.push('');
  lines.push(`${BOTW_ROLE ? `${BOTW_ROLE} ` : ''}Winners, your BOTW Winner ranks are already on the board. Everyone else: flip through the slides under this post for the full week in numbers, then get ready. The next one is already calling.`);
  lines.push('');
  lines.push('⛧ **Oath Forsaken** ⛧');
  return lines.join('\n');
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
  try {
    const data = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    return Array.isArray(data && data.snapshots) ? data.snapshots : [];
  } catch {
    return [];
  }
}

// Pure: the four shared slide payloads (wrapped-slide card shape).
// The look follows the recap language the owner ordered researched on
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

// Pure: the personal card for one RSN (or the no-result card),
// in the same wrapped-slide shape as the shared slides.
function yourCardModel(model, rsn) {
  const base = {
    kicker: 'YOUR CARD · BOSS OF THE WEEK', color: 'teal', theme: 'osrs',
    footer: 'ONLY YOU CAN SEE THIS',
  };
  const key = String(rsn || '').trim().toLowerCase();
  if (!key) {
    return {
      ...base,
      headline: 'No name linked yet.',
      hero: {
        value: '?',
        label: 'NO RUNESCAPE NAME LINKED',
        sub: 'Ask staff to link your RSN, then tap Your card again.',
      },
    };
  }
  const results = [];
  for (const c of model.comps) {
    const row = c.rows.find((r) => r.username === key);
    if (row) results.push({ comp: c, row });
  }
  if (!results.length) {
    return {
      ...base,
      headline: 'You sat this one out.',
      hero: { value: '0', label: 'NOT IN THIS BOTW', sub: 'The next one is coming.' },
    };
  }
  // The hero is the better result: a score beats no score, then the
  // better place wins.
  results.sort((a, b) => {
    const ga = a.row.gained > 0 ? 0 : 1;
    const gb = b.row.gained > 0 ? 0 : 1;
    if (ga !== gb) return ga - gb;
    return a.row.place - b.row.place;
  });
  const best = results[0];
  const rest = results.slice(1);
  const display = best.row.name || rsn;
  return {
    ...base,
    art: bossArt(best.comp),
    headline: `Your BOTW, ${display}.`,
    hero: {
      value: best.row.gained > 0 ? placeWord(best.row.place) : '—',
      label: `${best.comp.tier.toUpperCase()} · ${best.comp.boss.toUpperCase()}`,
      sub: best.row.gained > 0
        ? `${best.row.gained} ${best.comp.metric}, ${placeWord(best.row.place)} of ${best.comp.tookPart}`
        : `Took part, no score. The clan total was ${best.comp.total} ${best.comp.metric}.`,
    },
    tiles: rest.map(({ comp: c, row }) => ({
      value: row.gained > 0 ? placeWord(row.place) : '—',
      label: row.gained > 0
        ? `${c.tier} · ${row.gained} ${c.metric}`
        : `${c.tier} · took part, no score`,
    })),
  };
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

function components(current) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`wrapped:prev:${current}`).setLabel('◀ Prev').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`wrapped:next:${current}`).setLabel('Next ▶').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('wrapped:mine').setLabel('Your card').setStyle(ButtonStyle.Primary),
  )];
}

async function slideMessagePayload(n) {
  const model = await loadModel();
  if (!model) return null;
  const files = await staffCard.cardFiles('wrapped.png', model.slides[n - 1], '/wrapped-slide');
  if (!files) return null;
  let content = '';
  if (n === 1) {
    let mentions = new Map();
    try { mentions = mentionMap(rsnLinks.loadLinksSafe()); } catch { mentions = new Map(); }
    content = announcementText(model, mentions);
  }
  return { content, embeds: [], files, attachments: [], components: components(n), allowedMentions: { parse: [] } };
}

async function handleWrappedButton(interaction) {
  const parts = interaction.customId.split(':');
  const action = parts[1];
  if (action === 'mine') {
    const model = await loadModel();
    if (!model) {
      await interaction.reply({ content: 'The recap is not loading right now. Try again in a bit.', ephemeral: true });
      return;
    }
    let rsn = null;
    try { rsn = rsnLinks.activeRsnOf(interaction.user.id, rsnLinks.loadLinksSafe()); } catch { rsn = null; }
    const payload = yourCardModel(model, rsn);
    const files = await staffCard.cardFiles('wrapped-mine.png', payload, '/wrapped-slide');
    if (files) {
      await interaction.reply({ embeds: [], files, ephemeral: true, allowedMentions: { parse: [] } });
    } else {
      await interaction.reply({ content: payload.headline || 'Your card is not loading right now.', ephemeral: true });
    }
    return;
  }
  const model = await loadModel();
  if (!model) {
    await interaction.reply({ content: 'The recap is not loading right now. Try again in a bit.', ephemeral: true });
    return;
  }
  const total = model.slides.length;
  const current = Math.min(total, Math.max(1, Number(parts[2]) || 1));
  const next = action === 'next' ? (current % total) + 1 : ((current + total - 2) % total) + 1;
  const payload = await slideMessagePayload(next);
  if (!payload) {
    await interaction.reply({ content: 'The recap is not loading right now. Try again in a bit.', ephemeral: true });
    return;
  }
  await interaction.deferUpdate();
  await interaction.message.edit(payload);
}

module.exports = {
  COMP_IDS, compModel, buildModel, yourCardModel, placeWord, firstOnBoard,
  mentionMap, announcementText, components, slideMessagePayload,
  handleWrappedButton, _clearCache: () => { cache = null; },
};
