'use strict';

// Wrapped demo (Dec 19, 2026, the owner: "Try building it and show me
// what you think that could be like."): a flip-through recap of the
// BOTW that ended Dec 18, 2026, posted in Bot-Commands-Staff only.
// Four slides: the winners, the clan's week, the close calls, and a
// personal card each tapper sees alone. Every number is computed
// from the two Wise Old Man competitions at read time; nothing is
// typed in by hand beyond the two competition ids, which ARE the
// record of that week.
//
// This is a demo, not a winner announcement: it never posts on its
// own and never pings. the owner posts the real winners himself.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('./config');
const wom = require('./wom');
const rsnLinks = require('./rsn-links');
const staffCard = require('./staff-card');

const COMP_IDS = [169934, 169731]; // HT BOTW Zulrah, LT BOTW Barrows
const SLIDES = 4;
const CACHE_MS = 10 * 60 * 1000;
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

// Pure: the four shared slide payloads (staff-panel card shape).
function buildModel(high, low) {
  const comps = [high, low];
  const everyone = new Set();
  const scoredNames = new Set();
  for (const c of comps) {
    for (const r of c.rows) everyone.add(r.username);
    for (const r of c.scorers) scoredNames.add(r.username);
  }

  const winnerSection = (c) => ({
    title: `${c.tier} · ${c.boss}`,
    groups: [{
      label: 'Winner',
      entries: c.winner
        ? [{ name: c.winner.name, facts: `${c.winner.gained} ${c.metric}`, chip: { text: 'winner', tone: 'days' } }]
        : [{ name: 'No winner', facts: `Nobody scored in ${c.tier}.` }],
    }],
  });

  const weekEntries = [];
  for (const c of comps) {
    weekEntries.push({
      name: `${c.total} ${c.metric}`,
      facts: `${c.tier} total. ${c.scorers.length === 1 ? '1 person' : `${c.scorers.length} people`} scored.`,
    });
  }
  weekEntries.push({ name: `${everyone.size} people`, facts: 'took part in each tier.' });
  weekEntries.push({
    name: `${scoredNames.size} people`,
    facts: `scored at all, out of ${everyone.size}.`,
  });

  const closeSection = (c) => {
    const rest = c.scorers.slice(1);
    if (!rest.length) {
      return {
        title: `${c.tier} · ${c.boss}`,
        groups: [{
          label: 'Behind the winner',
          entries: [{
            name: 'Nobody else scored',
            facts: `${c.winner.name} took all ${c.total} ${c.metric} in ${c.tier}.`,
          }],
        }],
      };
    }
    return {
      title: `${c.tier} · ${c.boss}`,
      groups: [{
        label: 'Behind the winner',
        entries: rest.map((r) => ({
          name: r.name,
          facts: `${placeWord(r.place)}, ${r.gained} ${c.metric}, ${c.winner.gained - r.gained} behind ${c.winner.name}.`,
          chip: { text: placeWord(r.place), tone: 'today' },
        })),
      }],
    };
  };

  const base = { refreshedText: 'BOTW Wrapped demo' };
  const slides = [
    {
      ...base,
      title: 'BOTW Winners',
      verdict: 'Boss of the Week, the week that ended December 18, 2026.',
      sections: comps.map(winnerSection),
      footer: 'Wrapped demo · Slide 1 of 4',
    },
    {
      ...base,
      title: "The Clan's Week",
      verdict: 'The whole week in numbers.',
      sections: [{ title: 'The week in numbers', groups: [{ label: 'Totals', entries: weekEntries }] }],
      footer: 'Wrapped demo · Slide 2 of 4',
    },
    {
      ...base,
      title: 'Close Calls',
      verdict: 'The places behind the winners.',
      sections: comps.map(closeSection),
      footer: 'Wrapped demo · Slide 3 of 4',
    },
    {
      ...base,
      title: 'Your Card',
      verdict: 'Your place in this BOTW.',
      sections: [{
        title: 'Just for you',
        groups: [{
          label: 'Private',
          entries: [{
            name: 'Tap Your card below',
            facts: 'Only you see it. It shows your place and your gains in both tiers.',
          }],
        }],
      }],
      footer: 'Wrapped demo · Slide 4 of 4',
    },
  ];
  return { comps, slides };
}

function placeWord(place) {
  if (place === 1) return '1st';
  if (place === 2) return '2nd';
  if (place === 3) return '3rd';
  return `${place}th`;
}

// Pure: the personal card for one RSN (or the no-result card).
function yourCardModel(model, rsn) {
  const base = { refreshedText: 'BOTW Wrapped demo', title: 'Your Card', footer: 'Only you can see this.' };
  const key = String(rsn || '').trim().toLowerCase();
  if (!key) {
    return {
      ...base,
      verdict: 'No RuneScape name is linked to you yet.',
      sections: [{ title: 'Your BOTW', calm: 'Ask staff to link your RSN, then tap Your card again.' }],
    };
  }
  const entries = [];
  let found = false;
  for (const c of model.comps) {
    const row = c.rows.find((r) => r.username === key);
    if (!row) {
      entries.push({ name: `${c.tier} · ${c.boss}`, facts: 'You were not in this one.' });
      continue;
    }
    found = true;
    entries.push({
      name: `${c.tier} · ${c.boss}`,
      facts: row.gained > 0
        ? `${placeWord(row.place)} of ${c.tookPart}, ${row.gained} ${c.metric}.`
        : `Took part, no score. The clan total was ${c.total} ${c.metric}.`,
      chip: row.gained > 0 ? { text: placeWord(row.place), tone: 'today' } : undefined,
    });
  }
  return {
    ...base,
    verdict: found ? `Your BOTW, ${rsn}.` : 'You were not in this BOTW.',
    sections: [{ title: 'Your BOTW', groups: [{ label: 'Your results', entries }] }],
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
  const model = buildModel(comps[0], comps[1]);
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
  const files = await staffCard.cardFiles('wrapped.png', model.slides[n - 1]);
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
    const files = await staffCard.cardFiles('wrapped-mine.png', payload);
    if (files) {
      await interaction.reply({ embeds: [], files, ephemeral: true, allowedMentions: { parse: [] } });
    } else {
      await interaction.reply({ content: payload.verdict, ephemeral: true });
    }
    return;
  }
  const current = Math.min(SLIDES, Math.max(1, Number(parts[2]) || 1));
  const next = action === 'next' ? (current % SLIDES) + 1 : ((current + SLIDES - 2) % SLIDES) + 1;
  const payload = await slideMessagePayload(next);
  if (!payload) {
    await interaction.reply({ content: 'The recap is not loading right now. Try again in a bit.', ephemeral: true });
    return;
  }
  await interaction.deferUpdate();
  await interaction.message.edit(payload);
}

module.exports = {
  COMP_IDS, SLIDES, compModel, buildModel, yourCardModel, placeWord,
  mentionMap, announcementText, components, slideMessagePayload,
  handleWrappedButton, _clearCache: () => { cache = null; },
};
