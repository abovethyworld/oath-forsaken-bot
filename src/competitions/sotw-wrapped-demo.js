'use strict';

// SOTW Wrapped demo (Dec 26, 2026): a flip-through deck for the
// Slayer Skill of the Week (Wise Old Man competition 170822), in
// the same wrapped slide shape and through the same renderer as
// the BOTW demo in wrapped-demo.js. Every number comes from the
// competition record at read time: final standings, XP gains,
// start and end Slayer levels, and closing XP totals. A slide
// with no real data in the record is left out of the deck.
//
// This is a demo, not a winner announcement: it never posts on
// its own and never pings. The owner posts the real winners
// himself.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const rsnLinks = require('../rsn-links');
const staffCard = require('../staff/staff-card');
const wom = require('../cards/wom');
const compReader = require('./comp-reader');

const { placeWord } = compReader;

const COMP_ID = 170822;
const CACHE_MS = 10 * 60 * 1000;
const KICKER = 'SKILL OF THE WEEK · DECEMBER 25, 2026';

let cache = null; // { at, model }

const fmt = (n) => Number(n || 0).toLocaleString('en-US');

// "82 to 84" when the level moved, "99" when it held. Null when
// the record carries no level window for the row.
function levelText(row) {
  if (!row || row.startLevel == null || row.endLevel == null) return null;
  return row.startLevel === row.endLevel ? String(row.endLevel) : `${row.startLevel} to ${row.endLevel}`;
}

function levelLine(row) {
  const text = levelText(row);
  return text ? `Slayer ${text}` : null;
}

// The shared comp model, with the metric label overridden to
// "Slayer XP" here only: compModel labels the metric from the
// title's last word, which would read "Slayer KC" for this comp.
// The override lives in this module; comp-reader.js is untouched
// by it, so the BOTW decks keep their labels.
function sotwModel(comp) {
  const model = compReader.compModel(comp);
  model.metric = 'Slayer XP';
  model.totalLevels = model.rows.reduce((sum, r) => sum + (r.levelsGained || 0), 0);
  return model;
}

// Pure: the seven slides, in the wrapped-demo slide shape. A
// slide joins the deck only when the record holds its data.
function buildSlides(model) {
  const slides = [];
  const { winner, scorers } = model;
  const runner = scorers[1] || null;

  if (winner) {
    slides.push({
      kicker: KICKER, color: 'crimson',
      headline: 'One winner took the Slayer week.',
      hero: {
        value: fmt(winner.gained),
        label: 'SLAYER XP',
        sub: `${winner.name} · ${placeWord(winner.place)} place`,
      },
      ...(runner ? {
        second: {
          value: fmt(runner.gained),
          label: 'SLAYER XP',
          sub: `${runner.name} · ${placeWord(runner.place)} place`,
        },
      } : {}),
    });
  }

  if (model.rows.length) {
    slides.push({
      kicker: KICKER, color: 'violet',
      headline: 'The whole clan. One week.',
      hero: {
        value: fmt(model.total),
        label: 'SLAYER XP · CLAN TOTAL',
        sub: 'Skill of the Week · Slayer',
      },
      tiles: [
        { value: String(model.tookPart), label: 'entered' },
        { value: String(scorers.length), label: 'scored' },
        { value: String(model.totalLevels), label: 'Slayer levels gained' },
      ],
    });
  }

  if (winner && runner) {
    const third = scorers[2] || null;
    slides.push({
      kicker: KICKER, color: 'ember',
      headline: 'So close at the top.',
      hero: {
        value: placeWord(runner.place),
        label: runner.name.toUpperCase(),
        sub: `${fmt(runner.gained)} Slayer XP, ${fmt(winner.gained - runner.gained)} behind ${winner.name}`,
      },
      ...(third ? { note: `${third.name} took ${placeWord(third.place)} with ${fmt(third.gained)} Slayer XP.` } : {}),
    });
  }

  // The level rush: the two biggest level gains of the week. The
  // subs carry gained XP only; no level-gain count is printed for
  // the second row (the brief's locked wording for this slide).
  const rush = model.rows
    .filter((r) => (r.levelsGained || 0) > 0 && levelText(r))
    .sort((a, b) => (b.levelsGained - a.levelsGained) || (b.gained - a.gained));
  if (rush.length) {
    const [first, second] = rush;
    slides.push({
      kicker: KICKER, color: 'royal',
      headline: 'The level rush.',
      hero: {
        value: levelText(first),
        label: first.name.toUpperCase(),
        sub: `${fmt(first.gained)} Slayer XP`,
      },
      ...(second ? {
        second: {
          value: levelText(second),
          label: second.name.toUpperCase(),
          sub: `${fmt(second.gained)} Slayer XP`,
        },
      } : {}),
    });
  }

  const boardSlide = (heroRow, tileRows) => ({
    kicker: KICKER, color: 'teal',
    headline: 'The rest of the board.',
    hero: {
      value: placeWord(heroRow.place),
      label: heroRow.name.toUpperCase(),
      sub: `${fmt(heroRow.gained)} Slayer XP${levelLine(heroRow) ? ` · ${levelLine(heroRow)}` : ''}`,
    },
    tiles: tileRows.map((r) => ({
      value: placeWord(r.place),
      label: `${r.name} · ${fmt(r.gained)} Slayer XP${levelLine(r) ? ` · ${levelLine(r)}` : ''}`,
    })),
  });
  if (scorers.length >= 6) slides.push(boardSlide(scorers[2], scorers.slice(3, 6)));
  if (scorers.length >= 10) slides.push(boardSlide(scorers[6], scorers.slice(7, 10)));

  slides.push({
    kicker: KICKER, color: 'teal', surface: 'parchment',
    headline: 'Your week is on its own card.',
    hero: {
      value: 'YOU',
      label: 'YOUR PLACE · YOUR GAINS',
      sub: 'Only the person who taps sees it.',
    },
    note: 'Tap Your card under this post.',
  });

  slides.forEach((s, i) => {
    s.theme = 'osrs';
    s.footer = `OATH FORSAKEN · SLIDE ${i + 1} OF ${slides.length}`;
  });
  return slides;
}

function buildDeck(comp) {
  const model = sotwModel(comp);
  return { ...model, slides: buildSlides(model) };
}

// Pure: the personal card for one RSN (or the no-result card),
// in the same wrapped-slide shape as the shared slides.
function yourCardModel(model, rsn) {
  const base = {
    kicker: 'YOUR CARD · SKILL OF THE WEEK', color: 'teal', theme: 'osrs',
    footer: 'ONLY YOU CAN SEE THIS',
  };
  // Match through the one name fold (rsn-links.normRsnName) on
  // both sides, per the structure guard: no local fold copy here.
  const key = rsnLinks.normRsnName(rsn);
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
  const row = model.rows.find((r) => rsnLinks.normRsnName(r.username) === key);
  if (!row) {
    return {
      ...base,
      headline: 'You sat this one out.',
      hero: { value: '0', label: 'NOT IN THIS SOTW', sub: 'The next one is coming.' },
    };
  }
  const display = row.name || rsn;
  if (row.gained <= 0) {
    return {
      ...base,
      headline: `Your SOTW, ${display}.`,
      hero: {
        value: '—',
        label: 'SKILL OF THE WEEK · SLAYER',
        sub: `Took part, no score. The clan total was ${fmt(model.total)} Slayer XP.`,
      },
    };
  }
  const tiles = [];
  const lvl = levelText(row);
  if (lvl) tiles.push({ value: lvl, label: 'Slayer level' });
  if (row.endXp != null) tiles.push({ value: fmt(row.endXp), label: 'closing Slayer XP' });
  return {
    ...base,
    headline: `Your SOTW, ${display}.`,
    hero: {
      value: placeWord(row.place),
      label: 'SKILL OF THE WEEK · SLAYER',
      sub: `${fmt(row.gained)} Slayer XP, ${placeWord(row.place)} of ${model.tookPart}`,
    },
    ...(tiles.length ? { tiles } : {}),
  };
}

function components(current) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`sotwwrapped:prev:${current}`).setLabel('◀ Prev').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`sotwwrapped:next:${current}`).setLabel('Next ▶').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('sotwwrapped:mine').setLabel('Your card').setStyle(ButtonStyle.Primary),
  )];
}

async function loadModel() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.model;
  const comp = await wom.getCompetition(COMP_ID);
  if (!comp || !Array.isArray(comp.participations)) return null;
  const model = buildDeck(comp);
  cache = { at: Date.now(), model };
  return model;
}

async function slideMessagePayload(n) {
  const model = await loadModel();
  if (!model) return null;
  const files = await staffCard.cardFiles('sotw-wrapped.png', model.slides[n - 1], '/wrapped-slide');
  if (!files) return null;
  const content = n === 1
    ? 'Staff demo: the Slayer Skill of the Week (Wise Old Man competition 170822) as a flip-through deck. This is a demo, not a winner announcement.'
    : '';
  // The layout store's "Wrapped Deck" (wrapped-demo.applyDeckLayout).
  let mentions = new Map();
  if (n === 1) {
    try { mentions = require('./wrapped-demo').mentionMap(rsnLinks.loadLinksSafe()); } catch { mentions = new Map(); }
  }
  return require('./wrapped-demo').applyDeckLayout(
    { content, embeds: [], files, attachments: [], components: components(n), allowedMentions: { parse: [] } },
    n, model, mentions, 'sotwwrapped:',
  );
}

async function handleSotwWrappedButton(interaction) {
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
    const files = await staffCard.cardFiles('sotw-wrapped-mine.png', payload, '/wrapped-slide');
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
  COMP_ID, KICKER, sotwModel, buildSlides, buildDeck, yourCardModel,
  components, slideMessagePayload, handleSotwWrappedButton,
  _clearCache: () => { cache = null; },
};
