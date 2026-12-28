'use strict';

// Wrapped demo (Dec 19, 2026, Owner: "Try building it and show me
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
// own and never pings. The owner posts the real winners himself.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('../config');
const rsnLinks = require('../rsn-links');
const staffCard = require('../staff/staff-card');
const compReader = require('./comp-reader');
const layouts = require('../layouts');

// The comp data/model layer lives in comp-reader.js; this module
// keeps the demo UI and re-exports the reader's model functions
// so existing callers see the same surface as before.
const {
  COMP_IDS, compModel, buildModel, loadModel, placeWord, firstOnBoard, bossArt,
} = compReader;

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

function components(current) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`wrapped:prev:${current}`).setLabel('◀ Prev').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`wrapped:next:${current}`).setLabel('Next ▶').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('wrapped:mine').setLabel('Your card').setStyle(ButtonStyle.Primary),
  )];
}

// The layout store's "Wrapped Deck", shared by the three decks
// (this demo, the SOTW demo, the recap). The template's words are
// the opening slide's post, so only slide 1 takes a stored layout;
// the later slides carry no words, only the picture and the live
// buttons. Every button row is live (per-slide paging, guesses,
// receipts), so the template's rows give way to the deck's own
// rows (its id prefix and the template's recap: rows). Presses edit
// the post, so the style is pinned. A slot the template repeats
// takes the value its first use stands for in the built-in post.
function deckSlots(model, mentions, n) {
  const slots = { Slide: n };
  const c = model && Array.isArray(model.comps) ? model.comps[0] : model;
  if (!c) return slots;
  if (c.tookPart != null) slots.Count = c.tookPart;
  if (c.tier) slots.Tier = String(c.tier);
  if (c.boss) slots.Boss = String(c.boss);
  if (c.metric) slots.Metric = String(c.metric);
  if (c.winner) {
    slots['Member mention'] = tagFor(c.winner, mentions);
    slots.RSN = String(c.winner.name);
  }
  if (c.scorers && c.scorers[1]) slots.Place = placeWord(c.scorers[1].place);
  if (c.startsAt) slots.Date = c.startsAt;
  return slots;
}

function applyDeckLayout(payload, n, model, mentions, idPrefix) {
  if (n !== 1 || !payload) return payload;
  return layouts.applyLayout('Wrapped Deck', payload, {
    slots: deckSlots(model, mentions || new Map(), n),
    liveRows: [...new Set(['recap:', idPrefix])],
    editsInPlace: true,
  });
}

async function slideMessagePayload(n) {
  const model = await loadModel();
  if (!model) return null;
  const files = await staffCard.cardFiles('wrapped.png', model.slides[n - 1], '/wrapped-slide');
  if (!files) return null;
  let content = '';
  let mentions = new Map();
  if (n === 1) {
    try { mentions = mentionMap(rsnLinks.loadLinksSafe()); } catch { mentions = new Map(); }
    content = announcementText(model, mentions);
  }
  const payload = { content, embeds: [], files, attachments: [], components: components(n), allowedMentions: { parse: [] } };
  return applyDeckLayout(payload, n, model, mentions, 'wrapped:');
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
  deckSlots, applyDeckLayout,
  handleWrappedButton, _clearCache: () => compReader._clearCache(),
};
