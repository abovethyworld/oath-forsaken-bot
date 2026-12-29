// !-prefixed show-off commands: !kc <activity> [name], !clog <activity|total> [name],
// !profile [name], !leaderboard. Needs the Message Content privileged intent
// (code + portal toggle).
const { AttachmentBuilder, SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags } = require('discord.js');
const womMod = require('./wom');
const { getStats, getCachedStats, statsFetchedAt, kcStandings, skillStandings, memberStandsKeys, mergedPlayers, getPlayerGains, getGainsTotals, updatePlayer, searchPlayers, GAINS_PERIODS, beginWriteBatch, endWriteBatch } = require('./wom');
const { runRefresh, peekRefresh } = require('../refresh');
const { getClogPageWithItems, getClogPages, getClogTotal, getClogSummary, getProfile, getCachedClogTotal, getCachedClogPage, getCachedClogPageItems, seedCollectionLog, hasCachedClogPages } = require('./runeprofile');
const { ACTIVITIES, kcColumnsForTeam, clogPageForActivity, rsnLinkRow, getStatedBadge, setStatedBadge, womBadgeFor, badgeForAccount, BADGE_WORDS } = require('../teams');
const { getRsn, loadRsnLinks, getRsnEntry } = require('../rsn-links');
const { decodePng } = require('./party-board');
const { getItemIcon } = require('./item-icons');
const { luckForPage, itemLuckScores, dryReport, scoredCounters, pluginCountersFor, inDryView } = require('./luck');

// A player's full luck counter set: WOM boss/activity
// counts plus any plugin-synced log-header counters.
const countersFor = (stats, rsn) => ({
  ...(stats && stats.kc ? stats.kc : {}),
  ...pluginCountersFor(rsn),
});
const { bountyAutocompleteChoices } = require('../community/bounty');
const { loadGroupNames, RSN_SHAPE } = require('../membership');
const config = require('../config');
const fs = require('fs');
const path = require('path');
const layouts = require('../layouts');

// Layout store surfaces (the owner's stored versions of these frames,
// src/layouts). Each name is the templates pack's, minus " (template)".
// With no stored layout every builder below posts exactly as built.
const LAYOUT = {
  kc: 'Cards — /kc Answer Frame',
  clog: 'Cards — /clog Answer Frame',
  hub: 'Cards — /profile Answer Frame',
  skills: 'Cards — /skills Answer Frame',
  total: 'Cards — /total Answer Frame',
  leaderboard: 'Cards — /leaderboard Answer Frame',
  dry: 'Cards — /dry Answer Frame',
  dryList: 'Cards — /dry List Answer Frame',
  gains: 'Cards — /gains Answer Frame',
  cardDown: 'Cards — Card-Down Fallback',
  cardDownPlain: 'Cards — Card Service Down Plain Reply',
  profileDown: 'Cards — /profile Card-Down Fallback',
  compare: 'Cards — /compare Answer Frame',
};

const RSN_RE = RSN_SHAPE;

// Per-user cooldown across every show-off command (! and slash share one
// bucket). The window exists to protect the WOM/RuneProfile paced queues;
// members get told once per window instead of silent nothing. The window
// starts when a lookup actually fires (inside the payload builders, via
// noteUse), never on a failed validation, so a typo costs nothing. The
// global API limiters still cap total traffic regardless.
const COOLDOWN_MS = 10_000;
const lastUseAt = new Map();
const lastNotifyAt = new Map();

function pruneCooldownMaps(now) {
  if (lastUseAt.size < 1000) return;
  for (const [uid, at] of lastUseAt) {
    if (now - at > COOLDOWN_MS) lastUseAt.delete(uid);
  }
  for (const [uid, at] of lastNotifyAt) {
    if (now - at > COOLDOWN_MS) lastNotifyAt.delete(uid);
  }
}

// The cooldown is per command family (Nov 2, 2026): running
// /kc no longer blocks a /compare right after. Buttons never
// consume it; only a real lookup firing inside a payload does.
function checkCooldown(userId, family, now = Date.now()) {
  pruneCooldownMaps(now);
  const key = `${userId}:${family || 'card'}`;
  const last = lastUseAt.get(key) || 0;
  const waitMs = COOLDOWN_MS - (now - last);
  if (waitMs <= 0) return { wait: 0, notify: false };
  const notified = lastNotifyAt.get(key) || 0;
  const notify = now - notified >= COOLDOWN_MS;
  if (notify) lastNotifyAt.set(key, now);
  return { wait: Math.ceil(waitMs / 1000), notify };
}

function noteUse(userId, family, now = Date.now()) {
  lastUseAt.set(`${userId}:${family || 'card'}`, now);
}

function cooldownText(wait) {
  return `Too many lookups at once. Try again in ${wait}s.`;
}


function prettyMetric(key) {
  return key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function fmtKc(n) {
  return typeof n === 'number' ? `${n.toLocaleString('en-US')} KC` : '-';
}

// Unlinked users get the Link RSN button right on the reply, so they never
// have to go hunting for it. One line, one job: get them linked. Passing a
// name for a one-off lookup stays supported, but the reply does not push
// it: an unlinked user typing a showoff command wants their own stats.
function unlinkedPayload() {
  return { content: 'No RSN linked yet. Press below to link yours.', components: rsnLinkRow() };
}

// Name: explicit arg wins, else the author's linked RSN.
function resolveName(args, authorId) {
  const named = args.join(' ').trim().replace(/\s+/g, ' ');
  if (named) {
    if (!RSN_RE.test(named)) return { error: 'That name has characters RuneScape does not allow. Try again.' };
    return { rsn: named };
  }
  const linked = getRsn(authorId);
  if (!linked) return { payload: unlinkedPayload() };
  return { rsn: linked };
}

// Activities can be typed as two words ("toa expert", "cox cm") — fold
// them into the underscored key when the pair matches.
function takeActivity(args, table) {
  // Apostrophes never decide a match: "phosani's" and "phosanis"
  // are the same ask, and members type both.
  const clean = (s) => s.toLowerCase().replace(/['’]/g, '');
  if (args.length >= 2) {
    const two = `${clean(args[0])}_${clean(args[1])}`;
    if (table[two]) {
      args.splice(0, 2);
      return two;
    }
  }
  return clean(args.shift() || '');
}

// !dry only: take the activity off the front of the args
// when the front actually names one. takeActivity always
// shifts a token, which eats a player name whole; !dry
// <name> must reach the driest list instead.
function takeDryActivity(args) {
  const clean = (s) => String(s).toLowerCase().replace(/['’]/g, '');
  if (args.length >= 2) {
    const two = `${clean(args[0])}_${clean(args[1])}`;
    if (KC_KEYS[two]) {
      args.splice(0, 2);
      return two;
    }
  }
  if (args.length && KC_KEYS[clean(args[0])]) return clean(args.shift());
  return null;
}

// Payload builders: return what to reply with ({ files }, { embeds }, or
// { content }), shared by the !-commands and the slash commands.
// !kc beyond the team-finder activities: every other kill-count
// metric Wise Old Man tracks. Team activities stay in ACTIVITIES
// (teams.js) so the Find a Team panel is untouched; this table is
// show-off only. Multi-metric cards group the variants members
// expect together (Dagannoth Kings, Gauntlet, clue tiers).
const KC_ACTIVITIES = {
  sire: { name: 'Abyssal Sire', cols: [{ metric: 'abyssal_sire' }] },
  hydra: { name: 'Alchemical Hydra', cols: [{ metric: 'alchemical_hydra' }] },
  amoxliatl: { name: 'Amoxliatl', cols: [{ metric: 'amoxliatl' }] },
  araxxor: { name: 'Araxxor', cols: [{ metric: 'araxxor' }] },
  barrows: { name: 'Barrows', cols: [{ metric: 'barrows_chests', label: 'Chests' }] },
  bh: { name: 'Bounty Hunter', cols: [{ metric: 'bounty_hunter_hunter', label: 'Hunter' }, { metric: 'bounty_hunter_rogue', label: 'Rogue' }] },
  brutus: { name: 'Brutus', cols: [{ metric: 'brutus' }] },
  bryophyta: { name: 'Bryophyta', cols: [{ metric: 'bryophyta' }] },
  cerberus: { name: 'Cerberus', cols: [{ metric: 'cerberus' }] },
  chaos_ele: { name: 'Chaos Elemental', cols: [{ metric: 'chaos_elemental' }] },
  chaos_elemental: { name: 'Chaos Elemental', cols: [{ metric: 'chaos_elemental' }] },
  chaos_fanatic: { name: 'Chaos Fanatic', cols: [{ metric: 'chaos_fanatic' }] },
  clues: { name: 'Clue Scrolls', cols: [{ metric: 'clue_scrolls_all', label: 'All' }, { metric: 'clue_scrolls_beginner', label: 'Beginner' }, { metric: 'clue_scrolls_easy', label: 'Easy' }, { metric: 'clue_scrolls_medium', label: 'Medium' }, { metric: 'clue_scrolls_hard', label: 'Hard' }, { metric: 'clue_scrolls_elite', label: 'Elite' }, { metric: 'clue_scrolls_master', label: 'Master' }] },
  colosseum: { name: 'Fortis Colosseum', cols: [{ metric: 'sol_heredit', label: 'Sol Heredit' }, { metric: 'colosseum_glory', label: 'Glory' }] },
  zilyana: { name: 'Commander Zilyana', cols: [{ metric: 'commander_zilyana' }] },
  commander_zilyana: { name: 'Commander Zilyana', cols: [{ metric: 'commander_zilyana' }] },
  corp: { name: 'Corporeal Beast', cols: [{ metric: 'corporeal_beast' }] },
  crazy_arch: { name: 'Crazy Archaeologist', cols: [{ metric: 'crazy_archaeologist' }] },
  crazy_archaeologist: { name: 'Crazy Archaeologist', cols: [{ metric: 'crazy_archaeologist' }] },
  dks: { name: 'Dagannoth Kings', cols: [{ metric: 'dagannoth_rex', label: 'Rex' }, { metric: 'dagannoth_prime', label: 'Prime' }, { metric: 'dagannoth_supreme', label: 'Supreme' }] },
  dagannoth_kings: { name: 'Dagannoth Kings', cols: [{ metric: 'dagannoth_rex', label: 'Rex' }, { metric: 'dagannoth_prime', label: 'Prime' }, { metric: 'dagannoth_supreme', label: 'Supreme' }] },
  deranged_arch: { name: 'Deranged Archaeologist', cols: [{ metric: 'deranged_archaeologist' }] },
  deranged_archaeologist: { name: 'Deranged Archaeologist', cols: [{ metric: 'deranged_archaeologist' }] },
  doom: { name: 'Doom of Mokhaiotl', cols: [{ metric: 'doom_of_mokhaiotl' }] },
  duke: { name: 'Duke Sucellus', cols: [{ metric: 'duke_sucellus' }] },
  fractured_archive: { name: 'The Fractured Archive', cols: [{ metric: 'the_fractured_archive' }] },
  tfa: { name: 'The Fractured Archive', cols: [{ metric: 'the_fractured_archive' }] },
  gauntlet: { name: 'The Gauntlet', cols: [{ metric: 'the_gauntlet', label: 'Gauntlet' }, { metric: 'the_corrupted_gauntlet', label: 'Corrupted Gauntlet' }] },
  cg: { name: 'The Gauntlet', cols: [{ metric: 'the_gauntlet', label: 'Gauntlet' }, { metric: 'the_corrupted_gauntlet', label: 'Corrupted Gauntlet' }] },
  graardor: { name: 'General Graardor', cols: [{ metric: 'general_graardor' }] },
  mole: { name: 'Giant Mole', cols: [{ metric: 'giant_mole' }] },
  grotesque_guardians: { name: 'Grotesque Guardians', cols: [{ metric: 'grotesque_guardians' }] },
  gg: { name: 'Grotesque Guardians', cols: [{ metric: 'grotesque_guardians' }] },
  hespori: { name: 'Hespori', cols: [{ metric: 'hespori' }] },
  jad: { name: 'Fight Caves', cols: [{ metric: 'tztok_jad', label: 'TzTok-Jad' }] },
  fight_caves: { name: 'Fight Caves', cols: [{ metric: 'tztok_jad', label: 'TzTok-Jad' }] },
  zuk: { name: 'The Inferno', cols: [{ metric: 'tzkal_zuk', label: 'TzKal-Zuk' }] },
  inferno: { name: 'The Inferno', cols: [{ metric: 'tzkal_zuk', label: 'TzKal-Zuk' }] },
  kq: { name: 'Kalphite Queen', cols: [{ metric: 'kalphite_queen' }] },
  kbd: { name: 'King Black Dragon', cols: [{ metric: 'king_black_dragon' }] },
  kraken: { name: 'Kraken', cols: [{ metric: 'kraken' }] },
  kree: { name: 'Kree\'arra', cols: [{ metric: 'kreearra' }] },
  kreearra: { name: 'Kree\'arra', cols: [{ metric: 'kreearra' }] },
  kril: { name: 'K\'ril Tsutsaroth', cols: [{ metric: 'kril_tsutsaroth' }] },
  kril_tsutsaroth: { name: 'K\'ril Tsutsaroth', cols: [{ metric: 'kril_tsutsaroth' }] },
  leviathan: { name: 'The Leviathan', cols: [{ metric: 'the_leviathan' }] },
  lms: { name: 'Last Man Standing', cols: [{ metric: 'last_man_standing' }] },
  mad_angel: { name: 'The Mad Angel', cols: [{ metric: 'mad_angel' }] },
  maggot_king: { name: 'Maggot King', cols: [{ metric: 'maggot_king' }] },
  mimic: { name: 'The Mimic', cols: [{ metric: 'mimic' }] },
  nightmare: { name: 'The Nightmare', cols: [{ metric: 'nightmare', label: 'Nightmare' }, { metric: 'phosanis_nightmare', label: "Phosani's" }] },
  phosani: { name: "Phosani's Nightmare", cols: [{ metric: 'phosanis_nightmare' }] },
  phosanis: { name: "Phosani's Nightmare", cols: [{ metric: 'phosanis_nightmare' }] },
  tombs: { name: 'Tombs of Amascut', cols: [{ metric: 'tombs_of_amascut', label: 'Normal' }, { metric: 'tombs_of_amascut_expert', label: 'Expert' }] },
  tombs_of_amascut: { name: 'Tombs of Amascut', cols: [{ metric: 'tombs_of_amascut', label: 'Normal' }, { metric: 'tombs_of_amascut_expert', label: 'Expert' }] },
  moons: { name: 'Moons of Peril', cols: [{ metric: 'lunar_chests', label: 'Lunar Chests' }] },
  moons_of_peril: { name: 'Moons of Peril', cols: [{ metric: 'lunar_chests', label: 'Lunar Chests' }] },
  muspah: { name: 'Phantom Muspah', cols: [{ metric: 'phantom_muspah' }] },
  phantom_muspah: { name: 'Phantom Muspah', cols: [{ metric: 'phantom_muspah' }] },
  obor: { name: 'Obor', cols: [{ metric: 'obor' }] },
  pvp_arena: { name: 'PvP Arena', cols: [{ metric: 'pvp_arena' }] },
  sarachnis: { name: 'Sarachnis', cols: [{ metric: 'sarachnis' }] },
  scorpia: { name: 'Scorpia', cols: [{ metric: 'scorpia' }] },
  scurrius: { name: 'Scurrius', cols: [{ metric: 'scurrius' }] },
  shellbane: { name: 'Shellbane Gryphon', cols: [{ metric: 'shellbane_gryphon' }] },
  skotizo: { name: 'Skotizo', cols: [{ metric: 'skotizo' }] },
  soul_wars: { name: 'Soul Wars', cols: [{ metric: 'soul_wars_zeal', label: 'Zeal' }] },
  sw: { name: 'Soul Wars', cols: [{ metric: 'soul_wars_zeal', label: 'Zeal' }] },
  thermy: { name: 'Thermonuclear Smoke Devil', cols: [{ metric: 'thermonuclear_smoke_devil' }] },
  vardorvis: { name: 'Vardorvis', cols: [{ metric: 'vardorvis' }] },
  vorkath: { name: 'Vorkath', cols: [{ metric: 'vorkath' }] },
  whisperer: { name: 'The Whisperer', cols: [{ metric: 'the_whisperer' }] },
  zulrah: { name: 'Zulrah', cols: [{ metric: 'zulrah' }] },
};

// Every key !kc accepts: team activities plus the table above.
const KC_KEYS = { ...ACTIVITIES, ...KC_ACTIVITIES };

function kcEntry(key) {
  if (Object.hasOwn(ACTIVITIES, key)) return { name: ACTIVITIES[key].name, cols: kcColumnsForTeam({ activity: key }) };
  const extra = Object.hasOwn(KC_ACTIVITIES, key) ? KC_ACTIVITIES[key] : null;
  if (extra) return { name: extra.name, cols: extra.cols };
  return null;
}

// The JSON body for the website KC card: the boss's numbers plus the
// player's standing on it across the tracked cache, and (when known)
// the collection log strip for the same boss, so !kc and !clog for one
// boss post the same combined card.
function kcCardBody(rsn, entry, st, clog, luck, pets) {
  const primary = entry.cols[0];
  const me = rsn.toLowerCase();
  const perCol = entry.cols.map((c) => {
    let standings = [];
    try { standings = kcStandings(c.metric); } catch { /* cache only */ }
    const idx = standings.findIndex((r) => r.name === me);
    return { standings, rank: idx >= 0 ? idx + 1 : null };
  });
  // Ranks: every variant on the card carries
  // its own clan rank, and multi-variant cards add a combined
  // rank and total. Two exceptions: Clue Scrolls, whose first
  // column already is the combined total, and the Fortis
  // Colosseum, whose second column is Glory, not kills, so its
  // rank stays on Sol Heredit kills alone.
  const isClues = primary.metric === 'clue_scrolls_all';
  const combined = entry.cols.length > 1 && entry.name !== 'Fortis Colosseum';
  let standings;
  let myKc;
  let rankLabel = null;
  if (isClues) {
    standings = perCol[0].standings;
    myKc = st.kc ? st.kc[primary.metric] : null;
    rankLabel = 'Combined rank';
  } else if (combined) {
    const totals = new Map();
    for (const p of perCol) {
      for (const row of p.standings) {
        totals.set(row.name, (totals.get(row.name) || 0) + row.kc);
      }
    }
    standings = [...totals.entries()]
      .map(([name, kc]) => ({ name, kc }))
      .sort((x, y) => y.kc - x.kc);
    const myVals = entry.cols.map((c) => (st.kc ? st.kc[c.metric] : null));
    myKc = myVals.every((v) => typeof v !== 'number')
      ? null
      : myVals.reduce((s, v) => s + (typeof v === 'number' ? v : 0), 0);
    rankLabel = 'Combined rank';
  } else {
    standings = perCol[0].standings;
    myKc = st.kc ? st.kc[primary.metric] : null;
  }
  const rankIdx = typeof myKc === 'number'
    ? standings.findIndex((r) => r.name === me)
    : -1;
  // The clan facts on this card (the rank, the "of N" count, the
  // clan total the renderer turns into the total line and the
  // share-of-clan tile) are member facts (Dec 27, 2026 ruling:
  // Friends unranked, members counted against members only). They
  // ride the body only when the player holds a member claim,
  // tested against the same claim set the standings count over.
  // A Friend or a searched stranger carries their own numbers and
  // nothing of the clan's. The test is the claim, not a place in
  // the standings: a member with no kills on this boss yet holds
  // no rank here but keeps the clan total line, unchanged. The
  // name is folded through membership's normName, the fold the
  // claim set is built with; this file's own normName folds
  // differently and is not the test here.
  let memberClaim = rankIdx >= 0;
  if (!memberClaim) {
    try {
      const claims = memberStandsKeys();
      memberClaim = !!(claims && claims.has(require('../membership').normName(rsn)));
    } catch { memberClaim = false; }
  }
  return {
    rsn,
    boss: entry.name,
    metric: primary.metric,
    entries: entry.cols.map((c, i) => {
      const n = st.kc ? st.kc[c.metric] : null;
      return {
        label: c.label || (entry.cols.length === 1 ? 'Kill count' : prettyMetric(c.metric)),
        value: typeof n === 'number' ? n.toLocaleString('en-US') : '-',
        // The All column of clues carries no line of its own: its
        // rank is the combined rank in the rank tile.
        rank: combined && !(isClues && i === 0) ? perCol[i].rank : null,
      };
    }),
    kcValue: typeof myKc === 'number' ? myKc : null,
    rank: rankIdx >= 0 ? rankIdx + 1 : null,
    rankLabel,
    // The player's own combined KC for the Total tile.
    // Clues stay off it: their All tile already is
    // the total. Single-variant cards and the Colosseum have none.
    totalValue: combined && !isClues && typeof myKc === 'number' ? myKc : null,
    totalLabel: combined && !isClues
      ? ((lbVariantInfo(entry) || {}).totalTitle || `${entry.name.replace(/^The /, '')} Total`)
      : null,
    rankOf: memberClaim ? standings.length : null,
    clanTotal: memberClaim && standings.length ? standings.reduce((s, r) => s + r.kc, 0) : null,
    members: memberClaim ? standings.length : null,
    badge: cardBadgeFor(rsn, st ? st.accountType : null),
    clog: clog || null,
    luck: luck || null,
    pets: pets || null,
  };
}

// The skill standings live in wom.js (its exported skillStandings
// door, counted over the member claims: Dec 27, 2026 ruling,
// Friends unranked, members counted against members only). This
// module reads them through that door; its own local copy stood
// only until the wom branch landed, and dropped for the export in
// this chain step, so the count has one home.
function skillRank(rsn, skillKey) {
  const idx = skillStandings(skillKey)
    .findIndex((r) => r.name === rsn.toLowerCase());
  return idx >= 0 ? idx + 1 : null;
}

// Leaderboard swap button: any card that
// shows a clan rank carries one. Pressing it swaps the card
// itself into the matching board, compare-style, with a Back
// button that restores the card. The backId encodes how to
// rebuild the card the board replaced.
function lbSwapRow(boardArg, backId) {
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`lbswap:${boardArg}:${backId}`)
    .setLabel('Leaderboard')
    .setStyle(ButtonStyle.Danger));
}

function lbBackRow(backId) {
  // The button names the card it returns to:
  // a bare "Back" does not say where it goes.
  const segs = String(backId || '').split(':');
  let label = 'Back';
  if (segs[0] === 'kc') label = '\u2190 KC card';
  else if (segs[0] === 'skills') label = '\u2190 Skills card';
  else if (segs[0] === 'skill' && segs[1]) {
    label = `\u2190 ${segs[1].charAt(0).toUpperCase() + segs[1].slice(1)} card`;
  } else if (segs[0] === 'cmpboss' || segs[0] === 'cmpskill') label = '\u2190 Compare card';
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`lbback:${backId}`)
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary));
}

// Card bridges (Nov 2, 2026): a boss's KC card and dry card
// swap into each other on the same message, the way cards swap
// into boards. The clue dry card bridges to the clue summary
// card instead; it has no single KC card.
function bridgeRow(target, key, rsn) {
  const enc = String(rsn).replace(/ /g, '_');
  const label = target === 'dry' ? 'Dry card' : target === 'clues' ? 'Clues card' : 'KC card';
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`bridge:${target}:${key}:${enc}`)
      .setLabel(label)
      .setStyle(ButtonStyle.Danger));
}

// Dead-press answer for buttons and menus whose encoded state can no
// longer be read (cards posted before a format change). One shared
// note so the press never just does nothing (ruling 2026-11-21).
const STALE_CARD_NOTE = 'That card is too old to update. Run the command again for a fresh one.';
async function staleCardNote(interaction) {
  const note = { content: STALE_CARD_NOTE, ephemeral: true };
  if (interaction.deferred || interaction.replied) await interaction.followUp(note).catch(() => {});
  else await interaction.reply(note).catch(() => {});
}

// ---- Card presses (Dec 21, 2026) ---------------------------------------
// Every press on a posted card answers Discord first and draws second:
// Discord allows 3 seconds, and a first look or a slow card takes longer.
// Only a finished picture ever replaces the card. Anything else (card
// service down, a gate, an empty board, a crash) goes to the presser
// privately, and the card everyone else is looking at stays as it was.
const CARD_FAILED_NOTE = 'That card could not be made. Try again in a bit, and tell staff if it keeps happening.';

// A member's own typing, safe to repeat back: no markdown, no mentions.
function echoed(text) {
  return String(text || '').replace(/[^\w '’:.-]/g, '').replace(/_/g, ' ').trim().slice(0, 40) || 'that';
}
// Puts a line above a card, before anything the card already says.
function withNote(payload, line) {
  return { ...payload, content: payload.content ? `${line}\n${payload.content}` : line };
}

async function pressAck(interaction) {
  if (interaction.deferred || interaction.replied) return;
  await interaction.deferUpdate().catch(() => {});
}

function idOf(comp) {
  return String((comp && (comp.customId || (comp.data && comp.data.custom_id))) || '');
}
function rowHas(row, prefix) {
  return ((row && row.components) || []).some((c) => idOf(c).startsWith(prefix));
}

// The private half of a press. Setup buttons (Link RSN, Account Type)
// stay on the note; a card's own view controls do not, because they
// belong to the card that is still in the channel. keepRows is for a
// profile opened from another card, whose buttons are not there yet.
async function pressNote(interaction, payload, keepRows = false) {
  // Card style (Surface 15): a new-style payload (a card-down fallback
  // is the one that reaches here) is carried whole as the private
  // note, so its container stands instead of the stale-card line.
  if (payload && payload.flags) {
    const note = {
      flags: payload.flags,
      embeds: [],
      components: payload.components || [],
      ephemeral: true,
    };
    await interaction.followUp(note).catch(() => {});
    return;
  }
  const note = { ephemeral: true };
  if (payload && payload.content) note.content = payload.content;
  if (payload && payload.embeds && payload.embeds.length) note.embeds = payload.embeds;
  if (!note.content && !note.embeds) note.content = STALE_CARD_NOTE;
  const rows = ((payload && payload.components) || [])
    .filter((r) => keepRows || rowHas(r, 'team:'));
  if (rows.length) note.components = rows;
  await interaction.followUp(note).catch(() => {});
}

// build: async () => payload. Returns true when the card was swapped.
async function pressSwap(interaction, build, { keepRows = false } = {}) {
  await pressAck(interaction);
  let payload;
  try {
    payload = await build();
  } catch (e) {
    console.error('[showoff] card press failed:', e && e.stack ? e.stack : e);
    payload = { content: CARD_FAILED_NOTE };
  }
  if (payload && payload.files && payload.files.length) {
    await interaction.editReply(hubMsg(payload)).catch(() => {});
    return true;
  }
  // A message with no picture on it (a profile whose card is not ready,
  // an empty board) has nothing to lose: its own controls keep working
  // on it, in place.
  const pics = interaction.message && interaction.message.attachments;
  const textOnly = !!pics && pics.size === 0;
  if (textOnly && payload && payload.content
    && (payload.components || []).some((r) => !rowHas(r, 'team:'))) {
    await interaction.editReply(hubMsg(payload)).catch(() => {});
    return true;
  }
  await pressNote(interaction, payload, keepRows);
  return false;
}

// Discord allows five rows on a message. A return button takes its own
// row while there is room; on a full message it joins a button row that
// has space (the board's Open profile row first).
function attachBack(rows, backRow, max = 5) {
  if (!backRow) return rows;
  if (rows.length < max) return [...rows, backRow];
  const extra = backRow.components.length;
  const fits = (r) => r.components.every((c) => (c.data || c).type === 2) && r.components.length + extra <= 5;
  let i = rows.findIndex((r) => rowHas(r, 'lbprof:') && fits(r));
  if (i < 0) for (let k = rows.length - 1; k >= 0 && i < 0; k--) if (fits(rows[k])) i = k;
  if (i < 0) return [...rows, backRow];
  return rows.map((r, k) => (k === i ? joinRows(r, backRow) : r));
}
function joinRows(a, b) {
  return new ActionRowBuilder().addComponents(...a.components, ...b.components);
}

async function handleBridgeButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const target = parts[1];
  const key = parts[2];
  const rsn = String(parts.slice(3).join(':') || '').replace(/_/g, ' ');
  if (!rsn) return staleCardNote(interaction);
  if (!['kc', 'dry', 'dryc', 'clues'].includes(target)) return staleCardNote(interaction);
  const uid = interaction.user.id;
  await pressSwap(interaction, async () => {
    if (target === 'kc') return kcPayload(key, rsn, uid);
    if (target === 'dry') return dryPayload(key, rsn, uid);
    if (target === 'dryc') return key === 'all' ? dryCluesAllPayload(rsn, uid) : dryCluePayload(key, rsn, uid);
    const payload = await clogPayload('clues', rsn, uid);
    // The summary has no buttons of its own, so landing here
    // from a dry card would dead-end. Give it the way back: a
    // Dry card button for the exact dry card the presser came
    // from (a tier, or 'all' for the all-tiers report). Key
    // '-' marks buttons posted before origins were recorded;
    // those still land clean, with nothing attached.
    if (payload && payload.files && key && key !== '-') {
      return {
        ...payload,
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`bridge:dryc:${key}:${rsn.replace(/ /g, '_')}`)
            .setLabel('Dry card')
            .setStyle(ButtonStyle.Danger),
        )],
      };
    }
    return payload;
  });
}

// Card Refresh: force one player's Wise Old Man update now,
// charged to the tapper under the rules in refresh.js, then
// rebuild the same card in place with the new numbers.
// Feedback comes first, because the pull and the rebuild take
// seconds while the tapper stares at the card: a refused tap
// is answered on the spot as the interaction's first response,
// and a working tap gets its "refreshing" reply inside the
// acknowledgement window, before any slow work starts. The
// card itself is edited on its own message once the fresh
// payload lands, and the private reply is edited into the
// result line last. deps is the test seam (the pull, the
// clock, the state file); buttons.js passes none.
async function handleRefreshButton(interaction, deps = {}) {
  const uid = interaction.user.id;
  const customId = String(interaction.customId || '');
  const parts = customId.split(':');
  const kind = parts[1];
  let rsn = '';
  let rebuild = null;
  let isHub = false;
  if (kind === 'kc' || kind === 'dry') {
    const key = parts[2];
    rsn = String(parts.slice(3).join(':') || '').replace(/_/g, ' ');
    if (rsn) {
      rebuild = kind === 'kc'
        ? () => kcPayload(key, rsn, uid)
        : () => dryPayload(key, rsn, uid);
    }
  } else if (kind === 'hub') {
    const st = hubDecode(customId.slice('refresh:hub:'.length));
    rsn = st.rsn;
    isHub = true;
    if (rsn) rebuild = () => hubRender(st, uid);
  }
  if (!rsn || !rebuild) return staleCardNote(interaction);
  const lockedLine = (m) => `That name was just refreshed. It is locked for about ${m} more minute${m === 1 ? '' : 's'}.`;
  // Pre-flight: refused taps end here, answered instantly.
  const say = (content) => interaction.reply({ content, ephemeral: true }).catch(() => {});
  const peek = peekRefresh({ userId: uid, rsn, now: deps.now, file: deps.file });
  if (peek.outcome === 'busy') return say('That name is being refreshed right now. Give it a few seconds.');
  if (peek.outcome === 'locked') return say(lockedLine(peek.minutes));
  if (peek.outcome === 'empty') return say('You are out of refreshes for today. Cards keep working off the saved numbers.');
  // Clear: the tapper sees this at once, before the pull.
  await interaction.reply({ content: 'Refreshing that name now.', ephemeral: true }).catch(() => {});
  const edit = (content) => interaction.editReply({ content }).catch(() => {});
  const res = await runRefresh({ userId: uid, rsn, updateFn: deps.updateFn || updatePlayer, now: deps.now, file: deps.file });
  if (res.outcome === 'busy') return edit('That name is being refreshed right now. Give it a few seconds.');
  if (res.outcome === 'locked') return edit(lockedLine(res.minutes));
  if (res.outcome === 'empty') return edit('You are out of refreshes for today. Cards keep working off the saved numbers.');
  if (res.outcome !== 'ok') return edit('The update did not go through. Nothing was spent, try again in a bit.');
  const payload = await rebuild().catch(() => null);
  const left = `${res.remaining} refresh${res.remaining === 1 ? '' : 'es'}`;
  if (payload && payload.files) {
    if (isHub) {
      await interaction.message.edit(hubMsg(payload)).catch(() => {});
    } else {
      await interaction.message.edit({
        content: payload.content || '',
        files: payload.files,
        attachments: [],
        components: payload.components || [],
      }).catch(() => {});
    }
    return edit(`Refreshed. You have ${left} left today.`);
  }
  // No new picture: the card stays, and the presser gets the plain
  // version (or the reason) instead of a "Refreshed" that changed nothing.
  if (payload) await pressNote(interaction, payload);
  return edit(`The numbers are refreshed, but the card could not be redrawn. You have ${left} left today.`);
}

async function handleLbSwapButton(interaction) {
  const parts = interaction.customId.split(':');
  let boardArg;
  let backSegs;
  if (parts[1] === 'overall') { boardArg = 'overall'; backSegs = parts.slice(2); }
  else { boardArg = `${parts[1]}:${parts[2]}`; backSegs = parts.slice(3); }
  await pressSwap(interaction, async () => {
    const payload = await leaderboardPayload(interaction.user.id, boardArg, true);
    return { ...payload, components: attachBack(payload.components || [], lbBackRow(backSegs.join(':'))) };
  });
}

async function handleLbBackButton(interaction) {
  const parts = interaction.customId.split(':');
  const kind = parts[1];
  const un = (s) => String(s || '').replace(/_/g, ' ');
  const uid = interaction.user.id;
  let build = null;
  if (kind === 'kc' && parts[3]) {
    build = () => kcPayload(parts[2], un(parts[3]), uid);
  } else if (kind === 'skills' && parts[2]) {
    build = () => skillsPayload(un(parts[2]), uid);
  } else if (kind === 'skill' && parts[3]) {
    build = () => skillPayload(un(parts[3]), parts[2], uid);
  } else if (kind === 'cmpboss') {
    const pair = decodePair(parts[3]);
    if (pair) build = () => compareViewRender('boss', parts[2], pair.a, pair.b, pair.owner);
  } else if (kind === 'cmpskill') {
    const pair = decodePair(parts[3]);
    if (pair) build = () => compareSkillsPayload(pair.a, pair.b, uid, pair.owner, { skill: parts[2] });
  }
  if (!build) return staleCardNote(interaction);
  await pressSwap(interaction, build);
}

// Load a clog page's obtained items with their icons (decoded for the
// in-bot renderer, base64 for the website card). Icons fetch in
// parallel through the paced item-icon queue.
async function loadClogItems(res) {
  // EVERY item on the page, obtained and missing: missing items
  // render as dark silhouettes, the way the game log shows them.
  // Entries carry their item id so callers pair scores by id,
  // never by position.
  return Promise.all((res.items || []).slice(0, 250).map(async (it) => {
    let icon = null;
    let iconB64 = null;
    const p = await getItemIcon(it.id, it.name).catch(() => null);
    if (p) {
      try {
        const raw = fs.readFileSync(p);
        icon = decodePng(raw);
        iconB64 = raw.toString('base64');
      } catch { icon = null; }
    }
    return { id: it.id, icon, qty: it.quantity || 0, iconB64 };
  }));
}



// The compare boss card's per-player clog strip + luck line. One
// RuneProfile page fetch feeds both: the strip draws obtained items,
// the luck engine scores the full page (obtained and missing)
// against the player's counters. Never throws.
async function bossClogLuck(rsn, key, counters) {
  const page = CLOG_PAGES[key] || clogPageForActivity(key);
  if (!page) return { clog: null, luck: null };
  try {
    const res = await getClogPageWithItems(rsn, page[0], page[1]);
    if (!res || res.notFound) return { clog: null, luck: null };
    // Full strip: EVERY item on the page (obtained and
    // missing), each scored item carrying its luck percentile
    // (the plugin's overall luck, 0-100).
    const scores = itemLuckScores(counters, res.items || []);
    const fullItems = await Promise.all((res.items || []).map(async (it) => ({
      qty: it.quantity || 0,
      has: (it.quantity || 0) > 0,
      score: scores[it.id] != null ? scores[it.id] : null,
      icon: await petIconB64(it.id, it.name),
    })));
    return {
      clog: {
        obtained: res.obtained,
        total: res.total,
        items: fullItems,
      },
      luck: luckForPage(counters,
        (res.items || []).map((it) => ({ id: it.id, qty: it.quantity || 0 }))),
      pageItems: res.items || [],
    };
  } catch {
    return { clog: null, luck: null };
  }
}

// Pets in compare: the All Pets page is the
// source of truth for which clog items are pets. A boss card
// attaches the pet(s) on that boss's own page; a skill card
// attaches the skill's pet(s).
const SKILL_PETS = {
  agility: ['Giant Squirrel'],
  fishing: ['Heron'],
  woodcutting: ['Beaver'],
  thieving: ['Rocky'],
  farming: ['Tangleroot'],
  runecraft: ['Rift guardian'],
  hunter: ['Herbi', 'Baby chinchompa', 'Quetzin', 'Mr McGroot'],
  mining: ['Rock golem'],
  firemaking: ['Phoenix'],
  sailing: ['Soup'],
};

async function allPetsItems(rsn) {
  try {
    const res = await getClogPageWithItems(rsn, 'Other', 'All Pets');
    if (!res || res.notFound || !Array.isArray(res.items)) return null;
    return res.items;
  } catch { return null; }
}

async function petIconB64(id, name) {
  const p = await getItemIcon(id, name).catch(() => null);
  if (!p) return null;
  try { return fs.readFileSync(p).toString('base64'); } catch { return null; }
}

// Cache-only on purpose: petIdSet's one caller is the compare
// clogs page build, which must never wait on the RuneProfile
// request queue (see cachedPage).
async function petIdSet(aName, bName) {
  const ids = new Set();
  for (const rsn of [aName, bName]) {
    const page = cachedPage(rsn, 'Other', 'All Pets');
    if (page && Array.isArray(page.items)) {
      for (const it of page.items) ids.add(it.id);
    }
  }
  return ids;
}

async function petsForSide(pageItems, petIds) {
  if (!Array.isArray(pageItems) || !petIds || !petIds.size) return null;
  const found = pageItems.filter((it) => petIds.has(it.id));
  if (!found.length) return null;
  return Promise.all(found.map(async (it) => ({
    name: it.name,
    has: (it.quantity || 0) > 0,
    icon: await petIconB64(it.id, it.name),
  })));
}


// ─── Account-type gate ───────────────────────────────────────────────
// A member's own account gets no card until its game mode is stated.
// Looking up someone else is never gated. Returns the setup reply, or
// null when the card may run. A missing statement heals itself: WOM's
// account type is looked up (cached read first) and, when it maps to a
// badge, stored exactly as the Account Type button stores it. When WOM
// cannot settle the name (group ironman family, not on WOM, lookup
// failed) the setup reply stands, and that outcome is remembered per
// (user, rsn) for 10 minutes so a run of cards fires one lookup.
const GATE_MEMO_MS = 10 * 60 * 1000;
const gateMemo = new Map();

async function autoStateBadge(userId, rsn, maxMs) {
  const key = `${userId}:${String(rsn).toLowerCase()}`;
  const memo = gateMemo.get(key);
  if (memo && Date.now() - memo < GATE_MEMO_MS) return false;
  let timer = null;
  let timedOut = false;
  let st = null;
  try {
    const lookup = Promise.resolve().then(() => womMod.getStats(rsn)).catch(() => null);
    st = maxMs
      ? await Promise.race([lookup, new Promise((r) => { timer = setTimeout(() => { timedOut = true; r(null); }, maxMs); })])
      : await lookup;
  } finally {
    if (timer) clearTimeout(timer);
  }
  const badge = st && !st.notFound ? womBadgeFor(st.accountType) : null;
  if (badge) {
    setStatedBadge(userId, rsn, badge);
    return true;
  }
  // A timed-out lookup keeps running and fills the stats cache, so the
  // next command settles it; do not memoise it as unsettleable.
  if (!timedOut) lruTouch(gateMemo, key, Date.now());
  return false;
}

// maxMs (optional) bounds the WOM lookup for callers that have not yet
// acknowledged the interaction.
async function ownAccountGate(userId, rsn, maxMs) {
  if (!userId || !rsn) return null;
  const entry = getRsnEntry(userId);
  if (!entry.rsns.some((r) => r.toLowerCase() === String(rsn).toLowerCase())) return null;
  if (getStatedBadge(userId, rsn)) return null;
  if (await autoStateBadge(userId, rsn, maxMs)) return null;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('team:badge')
      .setLabel('Account Type')
      .setStyle(ButtonStyle.Danger)
      .setEmoji({ name: 'accounttype', id: config.teams?.emojis?.accounttype })
  );
  if (entry.rsns.length > 1) {
    row.addComponents(
      new ButtonBuilder().setCustomId('team:rsnswitch').setLabel('Switch RSN').setStyle(ButtonStyle.Danger).setEmoji('⚔️')
    );
  }
  return {
    content: `Set the account type for **${rsn}** first. Press **Account Type**, pick its mode, then run the command again.`,
    components: [row],
  };
}

// A Profile button on a standalone card: swaps the message into
// the /profile hub on the same player at the matching tab. The
// sub value carries the sub-view (boss key, skill key, dry
// activity, gains period); '-' means none.
function encName(rsn) {
  return String(rsn).replace(/ /g, '_');
}

function withProfileButton(payload, tab, sub, rsn) {
  if (!payload || !payload.files) return payload;
  const btn = new ButtonBuilder()
    .setCustomId(`prof:${tab}:${sub || '-'}:${encName(rsn)}`)
    .setLabel('Profile')
    .setStyle(ButtonStyle.Secondary);
  const comps = [...(payload.components || [])];
  const compType = (c) => (c && typeof c.type === 'number' ? c.type
    : (c && c.data && typeof c.data.type === 'number' ? c.data.type : null));
  const btnRow = comps.findIndex((r) => (r.components || []).some((c) => compType(c) === 2));
  if (btnRow >= 0 && comps[btnRow].components.length < 5) {
    comps[btnRow] = ActionRowBuilder.from(comps[btnRow]).addComponents(btn);
  } else {
    comps.push(new ActionRowBuilder().addComponents(btn));
  }
  return { ...payload, components: comps };
}

// Age of the Wise Old Man snapshot behind a card, as the small
// line over the card image: a member can see how old the
// numbers are before spending a refresh on them.
function updatedAgoText(fetchedAt, now = Date.now()) {
  if (typeof fetchedAt !== 'number' || !fetchedAt) return null;
  const mins = Math.floor((now - fetchedAt) / 60000);
  if (mins < 1) return 'Updated just now';
  if (mins < 60) return `Updated ${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Updated ${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `Updated ${days} day${days === 1 ? '' : 's'} ago`;
}

function updatedLineFor(rsn) {
  return updatedAgoText(statsFetchedAt(rsn));
}

// Refresh button on the number cards, joining the button rows
// the way the Profile button does. The label carries the
// The label carries no count: a tap charges the tapper, not the
// member whose action rendered the card, so a count here would
// quote the wrong person's allowance (ruling 2026-11-21).
function withRefreshButton(payload, refreshId, userId) {
  if (!payload || !payload.files) return payload;
  const btn = new ButtonBuilder()
    .setCustomId(refreshId)
    .setLabel('Refresh')
    .setStyle(ButtonStyle.Secondary);
  const comps = [...(payload.components || [])];
  const compType = (c) => (c && typeof c.type === 'number' ? c.type
    : (c && c.data && typeof c.data.type === 'number' ? c.data.type : null));
  const btnRow = comps.findIndex((r) => (r.components || []).some((c) => compType(c) === 2));
  if (btnRow >= 0 && comps[btnRow].components.length < 5) {
    comps[btnRow] = ActionRowBuilder.from(comps[btnRow]).addComponents(btn);
  } else {
    comps.push(new ActionRowBuilder().addComponents(btn));
  }
  return { ...payload, components: comps };
}

async function kcPayload(activity, rsn, userId) {
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  const entry = activity ? kcEntry(activity) : null;
  if (!entry) {
    return { content: activity
      ? `There is no boss or activity called **${echoed(activity)}**. Type /kc and pick one from the list.`
      : 'Pick a boss or activity first. Type /kc and choose one from the list.' };
  }
  if (userId) noteUse(userId, 'kc'); // a real lookup fires: start the cooldown
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch (err) {
    return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  }
  if (!st) return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  if (st.notFound) return { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` };
  if (!entry.cols.length) return { content: `No kill count is tracked for ${entry.name}.` };
  // Website card first: same numbers, share-card style, plus
  // the player's standing on this boss. The collection log
  // block is the full strip with luck scores, from the same
  // one-fetch path as compare. No separate pet line: the pet
  // is an item on the page and shows in the strip.
  const cl = await bossClogLuck(rsn, activity, countersFor(st, rsn));
  const body = kcCardBody(rsn, entry, st, cl.clog, cl.luck, null);
  const card = await fetchCard('/kc', body);
  if (card) {
    const rows = [];
    if (body.rank) rows.push(lbSwapRow(`boss:${activity}`, `kc:${activity}:${rsn.replace(/ /g, '_')}`));
    if (dryScoredKeys().some((k) => kcEntry(k).name === entry.name)) rows.push(bridgeRow('dry', activity, rsn));
    const base = {
      files: [new AttachmentBuilder(card, { name: 'kc.png' })],
      components: rows,
    };
    const line = updatedLineFor(rsn);
    if (line) base.content = line;
    return cardFrame(LAYOUT.kc, withRefreshButton(withProfileButton(base, 'pvm', activity, rsn),
      `refresh:kc:${activity}:${encName(rsn)}`, userId), { Activity: activity, RSN: encName(rsn) });
  }
  return cardDownFrame({
    title: `${rsn}: ${entry.name}`,
    lines: [
      ...(body.entries || []).map((e) => `**${e.label}:** ${e.value}`),
      ...(body.rank ? [`**${body.rankLabel || 'Clan rank'}:** #${body.rank} of ${body.rankOf}`] : []),
    ],
  });
}

// !dry <boss> [name]: one player's drop luck on one boss, from
// the same engine that scores the compare strips. Raids and
// the wilderness boss pairs are not scored and say so.
// Canonical scored bosses for /dry: one entry per boss name, only
// bosses the luck table can score (raids and the wilderness boss
// pairs are excluded in the table itself). First key wins per name,
// so aliases keep working when typed but never list twice.
function dryScoredKeys() {
  const scored = scoredCounters();
  const seen = new Set();
  const out = [];
  for (const k of Object.keys(KC_KEYS)) {
    const e = kcEntry(k);
    if (!e || seen.has(e.name)) continue;
    if (!(CLOG_PAGES[k] || clogPageForActivity(k))) continue;
    if (!e.cols.some((c) => scored.has(c.metric))) continue;
    seen.add(e.name);
    out.push(k);
  }
  return out;
}

function dryAutocompleteChoices(focused) {
  const q = String(focused || '').toLowerCase();
  return dryScoredKeys()
    .map((value) => ({ name: kcEntry(value).name, value }))
    .concat([{ name: 'Clue Scrolls (all tiers)', value: 'clue:all' }],
      CLUE_TIERS.map(([label]) => ({
        name: `${label} Clue Scrolls`, value: `clue:${label.toLowerCase()}`,
      })))
    .filter((c) => !q || c.name.toLowerCase().includes(q) || c.value.includes(q))
    .slice(0, 25);
}

async function dryPayload(activity, rsn, userId) {
  if (activity && String(activity).startsWith('clue:')) {
    const tier = String(activity).slice(5);
    if (tier === 'all') return dryCluesAllPayload(rsn, userId);
    return dryCluePayload(tier, rsn, userId);
  }
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  const entry = activity ? kcEntry(activity) : null;
  if (!entry) {
    return { content: `There is no boss called **${echoed(activity)}** to check. Type /dry and pick one from the list, or leave the boss empty for the driest drops overall.` };
  }
  if (userId) noteUse(userId, 'dry');
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch {
    return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  }
  if (!st) return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  if (st.notFound) return { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` };
  const metric = entry.cols.length ? entry.cols[0].metric : null;
  // The Gauntlet is one boss with two counters: gauge the KC across
  // both, the way its luck items are scored (each at its own rates).
  let kc = metric && st.kc ? st.kc[metric] : null;
  if (entry.name === 'The Gauntlet' && st.kc) {
    kc = (st.kc.the_gauntlet || 0) + (st.kc.the_corrupted_gauntlet || 0) || null;
  }
  if (!kc) return { content: `**${rsn}** has no ${entry.name} kills yet, so there is no luck to check.` };
  const page = CLOG_PAGES[activity] || clogPageForActivity(activity);
  if (!page) return { content: `${entry.name} has no collection log page to score.` };
  const res = await getClogPageWithItems(rsn, page[0], page[1]).catch(() => null);
  if (!res || res.notFound) {
    const prof = await getProfile(rsn).catch(() => null);
    if (prof && !prof.notFound && prof.account) {
      return { content: pageNotSyncedText(rsn, userId, `${page[1]} page`, `the ${page[1]} page`) };
    }
    return { content: `The collection log is not synced for **${rsn}** yet, so there is nothing to score. ${syncSteps(rsn, userId)}` };
  }
  const report = dryReport(countersFor(st, rsn),
    (res.items || []).map((it) => ({ id: it.id, qty: it.quantity || 0 })));
  if (!report) {
    const scored = scoredCounters();
    if (!entry.cols.some((c) => scored.has(c.metric))) {
      return { content: `No luck scoring for ${entry.name}. Raids and the wilderness boss pairs are not scored.` };
    }
    return { content: pageNotSyncedText(rsn, userId, `${page[1]} page`, `the ${page[1]} page`) };
  }
  const withIcons = async (list) => Promise.all(list.map(async (e) => ({
    ...e, icon: e.id ? await petIconB64(e.id, e.name) : null,
  })));
  const card = await fetchCard('/dry', {
    boss: entry.name, metric, rsn, kc, word: report.word,
    badge: cardBadgeFor(rsn, st ? st.accountType : null),
    missing: await withIcons(report.missing),
    obtained: await withIcons(report.obtained),
  });
  if (card) {
    const base = {
      files: [new AttachmentBuilder(card, { name: 'dry.png' })],
      components: [bridgeRow('kc', activity, rsn)],
    };
    const line = updatedLineFor(rsn);
    if (line) base.content = line;
    return cardFrame(LAYOUT.dry, withRefreshButton(withProfileButton(base, 'dry', activity, rsn),
      `refresh:dry:${activity}:${encName(rsn)}`, userId), { Activity: activity, RSN: encName(rsn) });
  }
  return cardDownFrame({
    title: `${rsn}: ${entry.name} luck`,
    lines: [
      `**Kill count:** ${Number(kc).toLocaleString('en-US')}`,
      ...(report.word ? [`**Luck:** ${report.word}`] : []),
      ...(report.missing || []).slice(0, 5).map((m) => `Missing: ${m.name}`),
    ],
  });
}

// !dry clues: one dry report across all six clue tiers. Each
// item scores against its own tier's completions (the counters
// map carries them all), and every row names its tier. The
// word is the merged verdict across the whole clue log.
async function dryCluesAllPayload(rsn, userId) {
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  if (userId) noteUse(userId, 'dry');
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch {
    return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  }
  if (!st) return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  if (st.notFound) return { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` };
  const kc = st.kc ? st.kc.clue_scrolls_all : null;
  if (!kc) return { content: `**${rsn}** has not completed any clues yet, so there is no luck to check.` };
  const pages = await Promise.all(CLUE_TIERS.map(async ([label, title]) => {
    const res = await getClogPageWithItems(rsn, 'Clues', title).catch(() => null);
    return { label, res };
  }));
  const tierOf = {};
  const items = [];
  let anyPage = false;
  for (const { label, res } of pages) {
    if (!res || res.notFound) continue;
    anyPage = true;
    for (const it of res.items || []) {
      if (it.id in tierOf) continue;
      tierOf[it.id] = label;
      items.push({ id: it.id, qty: it.quantity || 0 });
    }
  }
  if (!anyPage) {
    const prof = await getProfile(rsn).catch(() => null);
    if (prof && !prof.notFound && prof.account) {
      return { content: pageNotSyncedText(rsn, userId, 'Clues section', 'each clue page') };
    }
    return { content: `The collection log is not synced for **${rsn}** yet, so there is nothing to score. ${syncSteps(rsn, userId)}` };
  }
  const report = dryReport(countersFor(st, rsn), items);
  if (!report) return { content: pageNotSyncedText(rsn, userId, 'Clues section', 'each clue page') };
  const withIcons = async (list) => Promise.all(list.map(async (e) => ({
    ...e,
    name: `${e.name} (${tierOf[e.id] || '?'})`,
    icon: e.id ? await petIconB64(e.id, e.name) : null,
  })));
  const card = await fetchCard('/dry', {
    boss: 'Clue Scrolls', metric: 'clue_scrolls_all', rsn, kc, word: report.word,
    badge: cardBadgeFor(rsn, st.accountType),
    missing: await withIcons(report.missing),
    obtained: await withIcons(report.obtained),
  });
  if (card) {
    return withProfileButton({
      files: [new AttachmentBuilder(card, { name: 'dry.png' })],
      components: [bridgeRow('clues', 'all', rsn)],
    }, 'dry', 'clue:all', rsn);
  }
  return cardDownPlain();
}

// !dry on a name alone: the personal driest list.
// Every missing scored drop across the log,
// ranked worst first, with category buttons that filter the
// list in place and a picker that drills into the page
// behind a drop (the existing per-boss / per-tier dry card,
// wearing return buttons). Categories are the collection
// log's own sections minus Raids, which luck never scores.
const DRY_LIST_CATS = ['all', 'Bosses', 'Clues', 'Minigames', 'Other'];
// The three dry views: Uniques is the
// headline list (legit drops only, clues quarantined,
// Barrows and Moons hidden), Clues is clue dryness alone,
// Full clog is the whole scored list with its category
// buttons. Every dry list surface opens on Uniques.
const DRY_VIEWS = ['uniques', 'clues', 'full'];
const DRY_VIEW_LABELS = { uniques: 'Uniques', clues: 'Clues', full: 'Full clog' };

// Hub state for the dry list rides in st.ui: a view name, or
// 'full:<cat>' while browsing the Full clog categories.
// Older states carried a bare category; those read as the
// Full clog view at that category. Anything else (including
// the blank state a fresh Dry tab opens with) is Uniques.
function dryUiParse(ui) {
  const s = String(ui || '');
  if (s === 'uniques' || s === 'clues') return { view: s, cat: 'all' };
  if (s === 'full') return { view: 'full', cat: 'all' };
  if (s.startsWith('full:')) {
    const cat = s.slice(5);
    return { view: 'full', cat: DRY_LIST_CATS.includes(cat) ? cat : 'all' };
  }
  if (DRY_LIST_CATS.includes(s)) return { view: 'full', cat: s };
  return { view: 'uniques', cat: 'all' };
}

const dryListMemo = new Map();

function dryListUnits(rsn, st) {
  const counters = countersFor(st, rsn);
  const seen = new Set();
  const byId = new Map();
  for (const [key, pair] of Object.entries(CLOG_PAGES)) {
    const tab = pair[0];
    const title = pair[1];
    if (!DRY_LIST_CATS.includes(tab)) continue;
    const pk = `${tab}|${title}`;
    if (seen.has(pk)) continue;
    seen.add(pk);
    const page = getCachedClogPageItems(rsn, tab, title);
    if (!page || !page.items.length) continue;
    const rep = dryReport(counters, page.items);
    if (!rep) continue;
    for (const m of rep.missing) {
      const cur = byId.get(m.id);
      if (!cur || m.score < cur.score) {
        byId.set(m.id, { ...m, tab, page: title, actKey: key });
      }
    }
  }
  return [...byId.values()]
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
}

// The driest-list units for one player, memoized briefly: the
// hub Dry tab needs the same units for its drill-in picker, and
// rebuilding them per press is the slow path that starved the
// slash ack before (Nov 2, 2026).
function dryListUnitsMemo(rsn, st) {
  const memoKey = String(rsn).toLowerCase();
  const memo = dryListMemo.get(memoKey);
  if (memo && Date.now() - memo.at < 5 * 60 * 1000) return memo.units;
  const units = dryListUnits(rsn, st);
  if (units.length) dryListMemo.set(memoKey, { at: Date.now(), units });
  return units;
}

function dryDrillTarget(u) {
  if (u.tab === 'Clues') {
    const t = CLUE_TIERS.find((x) => x[1] === u.page);
    return t ? `c:${t[2]}` : null;
  }
  return kcEntry(u.actKey) ? `b:${u.actKey}` : null;
}

// Category buttons hide the categories that hold nothing scored
// for this player (set Nov 2, 2026): a button that opens an
// empty card is noise. 'all' and the open category always show;
// without a present set (unknown), everything shows.
function dryCatRow(cat, rsn, present) {
  const enc = String(rsn).replace(/ /g, '_');
  const btn = (c, label) => new ButtonBuilder()
    .setCustomId(`drycat:${c}:${enc}`)
    .setLabel(label)
    .setStyle(c === cat ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(c === cat);
  const show = (c) => c === 'all' || c === cat || !present || present.has(c);
  const row = new ActionRowBuilder();
  if (show('all')) row.addComponents(btn('all', 'All'));
  if (show('Bosses')) row.addComponents(btn('Bosses', 'Bosses'));
  if (show('Clues')) row.addComponents(btn('Clues', 'Clues'));
  if (show('Minigames')) row.addComponents(btn('Minigames', 'Minigames'));
  if (show('Other')) row.addComponents(btn('Other', 'Other'));
  return row;
}

function dryPickRow(scope, rsn, units) {
  const byPage = new Map();
  for (const u of units) {
    const target = dryDrillTarget(u);
    if (!target) continue;
    const cur = byPage.get(u.page);
    if (!cur || u.score < cur.score) byPage.set(u.page, { page: u.page, score: u.score, target });
  }
  const pages = [...byPage.values()].sort((a, b) => a.score - b.score).slice(0, 24);
  if (!pages.length) return null;
  const enc = String(rsn).replace(/ /g, '_');
  const label = scope === 'Bosses' ? 'Pick a boss to open its page'
    : scope === 'Clues' || scope === 'clues' ? 'Pick a tier to open its page'
      : 'Pick a page to open';
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`drypick:${scope}:${enc}`)
      .setPlaceholder(label)
      .addOptions(pages.map((p) => ({ label: p.page.slice(0, 100), value: p.target }))));
}

function dryHubReturnRow(cat, rsn) {
  const enc = String(rsn).replace(/ /g, '_');
  const mk = (c, label) => new ButtonBuilder()
    .setCustomId(`drycat:${c}:${enc}`)
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary);
  const row = new ActionRowBuilder();
  if (cat && cat !== 'all') row.addComponents(mk(cat, `\u2190 ${cat} driest`));
  row.addComponents(mk('all', cat && cat !== 'all' ? 'Driest list' : '\u2190 Driest list'));
  return row;
}

// The view switcher on the dry list card: three buttons,
// the open view lit and disabled.
function dryViewRow(view, rsn) {
  const enc = String(rsn).replace(/ /g, '_');
  const btn = (v) => new ButtonBuilder()
    .setCustomId(`dryview:${v}:${enc}`)
    .setLabel(DRY_VIEW_LABELS[v])
    .setStyle(v === view ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(v === view);
  return new ActionRowBuilder().addComponents(DRY_VIEWS.map(btn));
}

// Return from a drilled-in dry page to the view list the
// presser came from.
function dryViewReturnRow(view, rsn) {
  const enc = String(rsn).replace(/ /g, '_');
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`dryview:${view}:${enc}`)
    .setLabel('\u2190 Driest list')
    .setStyle(ButtonStyle.Secondary));
}

async function dryListPayload(rsn, userId, view = 'uniques', cat = 'all') {
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  if (userId) noteUse(userId, 'dry');
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch {
    return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  }
  if (!st) return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  if (st.notFound) return { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` };
  if (!DRY_VIEWS.includes(view)) view = 'uniques';
  if (!DRY_LIST_CATS.includes(cat)) cat = 'all';
  const units = dryListUnitsMemo(rsn, st);
  if (!units.length) {
    return { content: hasCachedClogPages(rsn)
      ? `There are no missing drops to rank for **${rsn}** yet. To check one boss, type /dry and pick it from the list.`
      : `The collection log is not synced for **${rsn}** yet, so there is nothing to rank. ${syncSteps(rsn, userId)}` };
  }
  const viewUnits = units.filter((u) => inDryView(u.cls, view));
  const filtered = view === 'full' && cat !== 'all'
    ? viewUnits.filter((u) => u.tab === cat) : viewUnits;
  const top = filtered.slice(0, 10);
  const withIcons = async (list) => Promise.all(list.map(async (e) => ({
    ...e, icon: e.id ? await petIconB64(e.id, e.name) : null,
  })));
  const cardCat = view === 'uniques' ? 'Uniques' : view === 'clues' ? 'Clues' : cat;
  const card = await fetchCard('/dry-list', {
    rsn, cat: cardCat, badge: cardBadgeFor(rsn, st ? st.accountType : null),
    rows: (await withIcons(top)).map((e) => ({
      id: e.id, name: e.name, page: e.pool || e.page, score: e.score,
      dryness: typeof e.dryness === 'number' ? Math.round(e.dryness * 100) : null,
      pieces: e.pieces || null, icon: e.icon,
      rateText: e.rate && Math.round(1 / e.rate) >= 2 ? `1/${Math.round(1 / e.rate)}` : null,
      kc: e.kc || null,
    })),
  });
  if (!card) return cardDownPlain();
  const components = [dryViewRow(view, rsn)];
  if (view === 'full') {
    components.push(dryCatRow(cat, rsn, new Set(units.map((u) => u.tab))));
  }
  const pick = dryPickRow(view === 'full' ? cat : view, rsn, filtered);
  if (pick) components.push(pick);
  components.push(new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`prof:dry:list:${encName(rsn)}`).setLabel('Profile').setStyle(ButtonStyle.Secondary)));
  return cardFrame(LAYOUT.dryList, {
    files: [new AttachmentBuilder(card, { name: 'dry-list.png' })],
    components,
  }, { RSN: encName(rsn) });
}

async function handleDryCatButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const cat = parts[1];
  const rsn = String(parts.slice(2).join(':') || '').replace(/_/g, ' ');
  if (!rsn || !DRY_LIST_CATS.includes(cat)) return staleCardNote(interaction);
  await pressSwap(interaction, () => dryListPayload(rsn, interaction.user.id, 'full', cat));
}

async function handleDryViewButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const view = parts[1];
  const rsn = String(parts.slice(2).join(':') || '').replace(/_/g, ' ');
  if (!rsn || !DRY_VIEWS.includes(view)) return staleCardNote(interaction);
  await pressSwap(interaction, () => dryListPayload(rsn, interaction.user.id, view, 'all'));
}

async function handleDryPickSelect(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const cat = parts[1];
  const rsn = String(parts.slice(2).join(':') || '').replace(/_/g, ' ');
  const value = String((interaction.values || [])[0] || '');
  if (!rsn || !value) return staleCardNote(interaction);
  await pressSwap(interaction, async () => {
    let payload = null;
    if (value.startsWith('b:')) payload = await dryPayload(value.slice(2), rsn, interaction.user.id);
    else if (value.startsWith('c:')) payload = await dryCluePayload(value.slice(2), rsn, interaction.user.id);
    if (!payload || !payload.files) return payload;
    // The return row goes back to the list the picker sat
    // on: a Full clog category, or the view itself.
    const back = DRY_LIST_CATS.includes(cat) ? dryHubReturnRow(cat, rsn)
      : DRY_VIEWS.includes(cat) ? dryViewReturnRow(cat, rsn) : null;
    return { ...payload, components: attachBack(payload.components || [], back) };
  });
}

// !dry hard clues: one tier of the clue log, scored like a
// boss page (the tier's completions are the counter). The
// summary card already proves the scoring; this is the full
// dry report for a single tier.
async function dryCluePayload(tierKey, rsn, userId) {
  const t = CLUE_TIERS.find((x) => x[2] === tierKey);
  if (!t) return { content: 'Pick a clue tier from beginner to master. Type /dry and choose it from the list.' };
  const [label, title, , metric] = t;
  const name = `${label} Clue Scrolls`;
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  if (userId) noteUse(userId, 'dry');
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch {
    return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  }
  if (!st) return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  if (st.notFound) return { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` };
  const kc = st.kc ? st.kc[metric] : null;
  if (!kc) return { content: `**${rsn}** has not completed any ${label.toLowerCase()} clues yet, so there is no luck to check.` };
  const res = await getClogPageWithItems(rsn, 'Clues', title).catch(() => null);
  if (!res || res.notFound) {
    const prof = await getProfile(rsn).catch(() => null);
    if (prof && !prof.notFound && prof.account) {
      return { content: pageNotSyncedText(rsn, userId, `${title} page`, `the ${title} page`) };
    }
    return { content: `The collection log is not synced for **${rsn}** yet, so there is nothing to score. ${syncSteps(rsn, userId)}` };
  }
  const report = dryReport(countersFor(st, rsn),
    (res.items || []).map((it) => ({ id: it.id, qty: it.quantity || 0 })));
  if (!report) return { content: pageNotSyncedText(rsn, userId, `${title} page`, `the ${title} page`) };
  const withIcons = async (list) => Promise.all(list.map(async (e) => ({
    ...e, icon: e.id ? await petIconB64(e.id, e.name) : null,
  })));
  const card = await fetchCard('/dry', {
    boss: name, metric, rsn, kc, word: report.word,
    badge: cardBadgeFor(rsn, st.accountType),
    missing: await withIcons(report.missing),
    obtained: await withIcons(report.obtained),
  });
  if (card) {
    return withProfileButton({
      files: [new AttachmentBuilder(card, { name: 'dry.png' })],
      components: [bridgeRow('clues', tierKey, rsn)],
    }, 'dry', `clue:${tierKey}`, rsn);
  }
  return cardDownPlain();
}

async function handleDryCommand(message, args) {
  const cd = checkCooldown(message.author.id, 'dry');
  if (cd.wait) { if (cd.notify) await message.reply(cooldownText(cd.wait)).catch(() => {}); return; }
  const joined = args.join(' ').toLowerCase();
  if (/\bclues?\b|\bscrolls?\b/.test(joined)) {
    const t = CLUE_TIERS.find(([label]) => joined.includes(label.toLowerCase()));
    if (!t) {
      const rest = args.filter((a) => !['clue', 'clues', 'scroll', 'scrolls'].includes(String(a).toLowerCase()));
      const r = resolveName(rest, message.author.id);
      if (r.error) { await message.reply(r.error).catch(() => {}); return; }
      if (r.payload) { await message.reply(r.payload).catch(() => {}); return; }
      await replyPayload(message, r.rsn, dryCluesAllPayload(r.rsn, message.author.id));
      return;
    }
    const drop = new Set(['clue', 'clues', 'scroll', 'scrolls',
      ...CLUE_TIERS.map(([label]) => label.toLowerCase())]);
    const rest = args.filter((a) => !drop.has(String(a).toLowerCase()));
    const r = resolveName(rest, message.author.id);
    if (r.error) { await message.reply(r.error).catch(() => {}); return; }
    if (r.payload) { await message.reply(r.payload).catch(() => {}); return; }
    await replyPayload(message, r.rsn, dryCluePayload(t[2], r.rsn, message.author.id));
    return;
  }
  const activity = takeDryActivity(args);
  const { rsn, error, payload } = resolveName(args, message.author.id);
  if (error) { await message.reply(error).catch(() => {}); return; }
  if (payload) { await message.reply(payload).catch(() => {}); return; }
  if (!activity) {
    await replyPayload(message, rsn, dryListPayload(rsn, message.author.id));
    return;
  }
  await replyPayload(message, rsn, dryPayload(activity, rsn, message.author.id));
}

// !gains [name] [day|week|month|year]: XP and KC gained over
// the period, read from Wise Old Man deltas (src/wom
// getPlayerGains: their snapshot history, normalized + file
// cached). The bot's own daily snapshots keep recording as an
// independent backup but no longer feed this card.
const GAINS_PERIOD_DAYS = { day: 1, week: 7, month: 30, year: 365 };
const GAINS_PERIOD_LABEL = { day: 'Day', week: 'Week', month: 'Month', year: 'Year' };

function gainsPeriod(p) {
  if (p === 7 || p === '7') return 'week';
  if (p === 30 || p === '30') return 'month';
  if (p === 1 || p === '1') return 'day';
  if (p === 365 || p === '365') return 'year';
  const s = String(p || '').toLowerCase();
  return GAINS_PERIODS.includes(s) ? s : 'week';
}

function gainsPeriodRow(period, rsn) {
  const enc = String(rsn).replace(/ /g, '_');
  const btn = (p) => new ButtonBuilder()
    .setCustomId(`gains:${p}:${enc}`)
    .setLabel(GAINS_PERIOD_LABEL[p])
    .setStyle(p === period ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(p === period);
  return new ActionRowBuilder().addComponents(
    btn('day'), btn('week'), btn('month'), btn('year'));
}

async function gainsPayload(rsn, periodIn, userId) {
  const period = gainsPeriod(periodIn);
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  if (userId) noteUse(userId, 'gains');
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch {
    return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  }
  if (!st) return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  if (st.notFound) return { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` };
  const g = await getPlayerGains(rsn, period);
  if (!g) return { content: `There are no gains to show for **${rsn}** yet. A new name needs a day or two before numbers show.` };
  const card = await fetchCard('/gains', {
    rsn, badge: cardBadgeFor(rsn, st.accountType), spanDays: GAINS_PERIOD_DAYS[period],
    totalXp: g.totalXp, totalKc: g.totalKc,
    skills: g.skills.slice(0, 5), bosses: g.bosses.slice(0, 5),
  });
  if (card) {
    return cardFrame(LAYOUT.gains, withProfileButton({
      files: [new AttachmentBuilder(card, { name: 'gains.png' })],
      components: [gainsPeriodRow(period, rsn)],
    }, 'gains', period, rsn), { RSN: encName(rsn) });
  }
  return cardDownPlain();
}

// Period flip on a posted gains card. Open to everyone like
// the compare and leaderboard view controls; a press that hits
// the account-type gate (only possible for the card owner on
// their own unstated account) answers privately instead of
// replacing the card.
async function handleGainsButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const period = gainsPeriod(parts[1]);
  const rsn = String(parts.slice(2).join(':') || '').replace(/_/g, ' ');
  if (!rsn) return staleCardNote(interaction);
  await pressSwap(interaction, () => gainsPayload(rsn, period, interaction.user.id));
}

async function handleGainsCommand(message, args) {
  const cd = checkCooldown(message.author.id, 'gains');
  if (cd.wait) { if (cd.notify) await message.reply(cooldownText(cd.wait)).catch(() => {}); return; }
  let period = 'week';
  const rest = [];
  for (const a of args) {
    const low = String(a).toLowerCase();
    if (low === 'day' || low === 'daily') period = 'day';
    else if (low === 'week' || low === 'weekly') period = 'week';
    else if (low === 'month' || low === 'monthly') period = 'month';
    else if (low === 'year' || low === 'yearly') period = 'year';
    else rest.push(a);
  }
  const { rsn, error, payload } = resolveName(rest, message.author.id);
  if (error) { await message.reply(error).catch(() => {}); return; }
  if (payload) { await message.reply(payload).catch(() => {}); return; }
  await replyPayload(message, rsn, gainsPayload(rsn, period, message.author.id));
}

async function handleKcCommand(message, args) {
  const cd = checkCooldown(message.author.id, 'kc');
  if (cd.wait) { if (cd.notify) await message.reply(cooldownText(cd.wait)).catch(() => {}); return; }
  const activity = takeActivity(args, KC_KEYS);
  const { rsn, error, payload } = resolveName(args, message.author.id);
  if (error) { await message.reply(error).catch(() => {}); return; }
  if (payload) { await message.reply(payload).catch(() => {}); return; }
  await replyPayload(message, rsn, kcPayload(activity, rsn, message.author.id));
}

function progressBar(obtained, total) {
  const filled = total > 0 ? Math.round((obtained / total) * 10) : 0;
  const pct = total > 0 ? Math.round((obtained / total) * 100) : 0;
  return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)} ${obtained}/${total} (${pct}%)`;
}

const CLOG_SYNC_STEPS = 'To sync it: install the RuneProfile plugin in RuneLite, log in on that account, open your Collection Log, then press the RuneProfile button in the top-left. There is no RSN to type in; it reads the account you\'re on.';
// Only the person who plays an account can sync it, so a lookup of
// someone else says that instead of handing out steps that cannot work.
const CLOG_SYNC_OTHER = 'Only they can sync it, with the RuneProfile plugin in RuneLite.';
function isOwnRsn(userId, rsn) {
  const entry = userId ? getRsnEntry(userId) : null;
  return !!entry && (entry.rsns || []).some((r) => r.toLowerCase() === String(rsn).toLowerCase());
}
function syncSteps(rsn, userId) {
  return isOwnRsn(userId, rsn) ? CLOG_SYNC_STEPS : CLOG_SYNC_OTHER;
}
function noProfileText(rsn, userId) {
  return isOwnRsn(userId, rsn)
    ? `**${rsn}** has not been synced to RuneProfile yet. ${CLOG_SYNC_STEPS}`
    : `**${rsn}** has no RuneProfile profile, so there is no collection log to show. ${CLOG_SYNC_OTHER}`;
}
// One page missing from a log that is otherwise synced.
function pageNotSyncedText(rsn, userId, what, open) {
  return isOwnRsn(userId, rsn)
    ? `The ${what} is not synced for **${rsn}** yet. Open the Collection Log in game, go to ${open}, then press the RuneProfile button in the top-left.`
    : `The ${what} is not synced for **${rsn}** yet. They need to open that page in game, then press the RuneProfile button in the top-left of the Collection Log.`;
}

// !clog covers the whole collection log: every RuneProfile page,
// grouped by tab. Keys are the short names members type; common
// aliases point at the same page. Page names must match
// RuneProfile exactly (the paired wildy bosses live on combined
// pages: "Venenatis and Spindel", "Callisto and Artio",
// "Vet'ion and Calvar'ion").
const CLOG_PAGES = {
  toa: ['Raids', 'Tombs of Amascut'],
  toa_expert: ['Raids', 'Tombs of Amascut'],
  cox: ['Raids', 'Chambers of Xeric'],
  cox_cm: ['Raids', 'Chambers of Xeric'],
  tob: ['Raids', 'Theatre of Blood'],
  tob_hard: ['Raids', 'Theatre of Blood'],
  fractured_archive: ['Raids', 'The Fractured Archive'],
  tfa: ['Raids', 'The Fractured Archive'],
  abyssal_sire: ['Bosses', 'Abyssal Sire'],
  sire: ['Bosses', 'Abyssal Sire'],
  alchemical_hydra: ['Bosses', 'Alchemical Hydra'],
  hydra: ['Bosses', 'Alchemical Hydra'],
  amoxliatl: ['Bosses', 'Amoxliatl'],
  araxxor: ['Bosses', 'Araxxor'],
  barrows: ['Bosses', 'Barrows Chests'],
  barrows_chests: ['Bosses', 'Barrows Chests'],
  brutus: ['Bosses', 'Brutus'],
  bryophyta: ['Bosses', 'Bryophyta'],
  callisto: ['Bosses', 'Callisto and Artio'],
  cerberus: ['Bosses', 'Cerberus'],
  chaos_elemental: ['Bosses', 'Chaos Elemental'],
  chaos_ele: ['Bosses', 'Chaos Elemental'],
  chaos_fanatic: ['Bosses', 'Chaos Fanatic'],
  commander_zilyana: ['Bosses', 'Commander Zilyana'],
  zilyana: ['Bosses', 'Commander Zilyana'],
  corporeal_beast: ['Bosses', 'Corporeal Beast'],
  corp: ['Bosses', 'Corporeal Beast'],
  crazy_archaeologist: ['Bosses', 'Crazy Archaeologist'],
  crazy_arch: ['Bosses', 'Crazy Archaeologist'],
  dagannoth_kings: ['Bosses', 'Dagannoth Kings'],
  dks: ['Bosses', 'Dagannoth Kings'],
  deranged_archaeologist: ['Bosses', 'Deranged Archaeologist'],
  deranged_arch: ['Bosses', 'Deranged Archaeologist'],
  doom_of_mokhaiotl: ['Bosses', 'Doom of Mokhaiotl'],
  doom: ['Bosses', 'Doom of Mokhaiotl'],
  duke_sucellus: ['Bosses', 'Duke Sucellus'],
  duke: ['Bosses', 'Duke Sucellus'],
  fight_caves: ['Bosses', 'The Fight Caves'],
  jad: ['Bosses', 'The Fight Caves'],
  fortis_colosseum: ['Bosses', 'Fortis Colosseum'],
  colosseum: ['Bosses', 'Fortis Colosseum'],
  gauntlet: ['Bosses', 'The Gauntlet'],
  cg: ['Bosses', 'The Gauntlet'],
  general_graardor: ['Bosses', 'General Graardor'],
  graardor: ['Bosses', 'General Graardor'],
  giant_mole: ['Bosses', 'Giant Mole'],
  mole: ['Bosses', 'Giant Mole'],
  grotesque_guardians: ['Bosses', 'Grotesque Guardians'],
  gg: ['Bosses', 'Grotesque Guardians'],
  hespori: ['Bosses', 'Hespori'],
  huey: ['Bosses', 'The Hueycoatl'],
  inferno: ['Bosses', 'The Inferno'],
  zuk: ['Bosses', 'The Inferno'],
  kalphite_queen: ['Bosses', 'Kalphite Queen'],
  kq: ['Bosses', 'Kalphite Queen'],
  king_black_dragon: ['Bosses', 'King Black Dragon'],
  kbd: ['Bosses', 'King Black Dragon'],
  kraken: ['Bosses', 'Kraken'],
  kreearra: ['Bosses', 'Kree\'arra'],
  kree: ['Bosses', 'Kree\'arra'],
  kril_tsutsaroth: ['Bosses', 'K\'ril Tsutsaroth'],
  kril: ['Bosses', 'K\'ril Tsutsaroth'],
  leviathan: ['Bosses', 'The Leviathan'],
  mad_angel: ['Bosses', 'The Mad Angel'],
  maggot_king: ['Bosses', 'Maggot King'],
  moons_of_peril: ['Bosses', 'Moons of Peril'],
  moons: ['Bosses', 'Moons of Peril'],
  nex: ['Bosses', 'Nex'],
  nm: ['Bosses', 'The Nightmare'],
  obor: ['Bosses', 'Obor'],
  phantom_muspah: ['Bosses', 'Phantom Muspah'],
  muspah: ['Bosses', 'Phantom Muspah'],
  royals: ['Bosses', 'Royal Titans'],
  sarachnis: ['Bosses', 'Sarachnis'],
  scorpia: ['Bosses', 'Scorpia'],
  scurrius: ['Bosses', 'Scurrius'],
  shellbane_gryphon: ['Bosses', 'Shellbane Gryphon'],
  shellbane: ['Bosses', 'Shellbane Gryphon'],
  skotizo: ['Bosses', 'Skotizo'],
  tempoross: ['Bosses', 'Tempoross'],
  thermonuclear_smoke_devil: ['Bosses', 'Thermonuclear Smoke Devil'],
  thermy: ['Bosses', 'Thermonuclear Smoke Devil'],
  vardorvis: ['Bosses', 'Vardorvis'],
  venenatis: ['Bosses', 'Venenatis and Spindel'],
  vetion: ['Bosses', 'Vet\'ion and Calvar\'ion'],
  vorkath: ['Bosses', 'Vorkath'],
  whisperer: ['Bosses', 'The Whisperer'],
  wintertodt: ['Bosses', 'Wintertodt'],
  yama: ['Bosses', 'Yama'],
  zalcano: ['Bosses', 'Zalcano'],
  zulrah: ['Bosses', 'Zulrah'],
  clues_beginner: ['Clues', 'Beginner Treasure Trails'],
  clues_easy: ['Clues', 'Easy Treasure Trails'],
  clues_medium: ['Clues', 'Medium Treasure Trails'],
  clues_hard: ['Clues', 'Hard Treasure Trails'],
  clues_elite: ['Clues', 'Elite Treasure Trails'],
  clues_master: ['Clues', 'Master Treasure Trails'],
  beginner_clues: ['Clues', 'Beginner Treasure Trails'],
  easy_clues: ['Clues', 'Easy Treasure Trails'],
  medium_clues: ['Clues', 'Medium Treasure Trails'],
  hard_clues: ['Clues', 'Hard Treasure Trails'],
  elite_clues: ['Clues', 'Elite Treasure Trails'],
  master_clues: ['Clues', 'Master Treasure Trails'],
  beginner_clue: ['Clues', 'Beginner Treasure Trails'],
  easy_clue: ['Clues', 'Easy Treasure Trails'],
  medium_clue: ['Clues', 'Medium Treasure Trails'],
  hard_clue: ['Clues', 'Hard Treasure Trails'],
  elite_clue: ['Clues', 'Elite Treasure Trails'],
  master_clue: ['Clues', 'Master Treasure Trails'],
  nightmare: ['Bosses', 'The Nightmare'],
  phosani: ['Bosses', 'The Nightmare'],
  phosanis: ['Bosses', 'The Nightmare'],
  tombs: ['Raids', 'Tombs of Amascut'],
  tombs_of_amascut: ['Raids', 'Tombs of Amascut'],
  clues_hard_rare: ['Clues', 'Hard Treasure Trails (Rare)'],
  clues_elite_rare: ['Clues', 'Elite Treasure Trails (Rare)'],
  clues_master_rare: ['Clues', 'Master Treasure Trails (Rare)'],
  clues_shared: ['Clues', 'Shared Treasure Trail Rewards'],
  clues: ['Clues', 'Shared Treasure Trail Rewards'],
  scrolls_beginner: ['Clues', 'Beginner Treasure Trails'],
  scrolls_easy: ['Clues', 'Easy Treasure Trails'],
  scrolls_medium: ['Clues', 'Medium Treasure Trails'],
  scrolls_hard: ['Clues', 'Hard Treasure Trails'],
  scrolls_elite: ['Clues', 'Elite Treasure Trails'],
  scrolls_master: ['Clues', 'Master Treasure Trails'],
  beginner_scrolls: ['Clues', 'Beginner Treasure Trails'],
  easy_scrolls: ['Clues', 'Easy Treasure Trails'],
  medium_scrolls: ['Clues', 'Medium Treasure Trails'],
  hard_scrolls: ['Clues', 'Hard Treasure Trails'],
  elite_scrolls: ['Clues', 'Elite Treasure Trails'],
  master_scrolls: ['Clues', 'Master Treasure Trails'],
  beginner_scroll: ['Clues', 'Beginner Treasure Trails'],
  easy_scroll: ['Clues', 'Easy Treasure Trails'],
  medium_scroll: ['Clues', 'Medium Treasure Trails'],
  hard_scroll: ['Clues', 'Hard Treasure Trails'],
  elite_scroll: ['Clues', 'Elite Treasure Trails'],
  master_scroll: ['Clues', 'Master Treasure Trails'],
  scrolls_hard_rare: ['Clues', 'Hard Treasure Trails (Rare)'],
  scrolls_elite_rare: ['Clues', 'Elite Treasure Trails (Rare)'],
  scrolls_master_rare: ['Clues', 'Master Treasure Trails (Rare)'],
  scrolls_shared: ['Clues', 'Shared Treasure Trail Rewards'],
  scrolls: ['Clues', 'Shared Treasure Trail Rewards'],
  scroll_cases: ['Clues', 'Scroll Cases'],
  ba: ['Minigames', 'Barbarian Assault'],
  barracuda_trials: ['Minigames', 'Barracuda Trials'],
  brimhaven_agility_arena: ['Minigames', 'Brimhaven Agility Arena'],
  brimhaven: ['Minigames', 'Brimhaven Agility Arena'],
  castle_wars: ['Minigames', 'Castle Wars'],
  cw: ['Minigames', 'Castle Wars'],
  fishing_trawler: ['Minigames', 'Fishing Trawler'],
  trawler: ['Minigames', 'Fishing Trawler'],
  giants_foundry: ['Minigames', 'Giants\' Foundry'],
  foundry: ['Minigames', 'Giants\' Foundry'],
  gnome_restaurant: ['Minigames', 'Gnome Restaurant'],
  gotr: ['Minigames', 'Guardians of the Rift'],
  hallowed_sepulchre: ['Minigames', 'Hallowed Sepulchre'],
  sepulchre: ['Minigames', 'Hallowed Sepulchre'],
  last_man_standing: ['Minigames', 'Last Man Standing'],
  lms: ['Minigames', 'Last Man Standing'],
  magic_training_arena: ['Minigames', 'Magic Training Arena'],
  mta: ['Minigames', 'Magic Training Arena'],
  mahogany_homes: ['Minigames', 'Mahogany Homes'],
  mastering_mixology: ['Minigames', 'Mastering Mixology'],
  mixology: ['Minigames', 'Mastering Mixology'],
  pest_control: ['Minigames', 'Pest Control'],
  pc: ['Minigames', 'Pest Control'],
  rogues_den: ['Minigames', 'Rogues\' Den'],
  shades_of_mortton: ['Minigames', 'Shades of Mort\'ton'],
  shades: ['Minigames', 'Shades of Mort\'ton'],
  soul_wars: ['Minigames', 'Soul Wars'],
  sw: ['Minigames', 'Soul Wars'],
  temple_trekking: ['Minigames', 'Temple Trekking'],
  tithe_farm: ['Minigames', 'Tithe Farm'],
  tithe: ['Minigames', 'Tithe Farm'],
  trouble_brewing: ['Minigames', 'Trouble Brewing'],
  vale_totems: ['Minigames', 'Vale Totems'],
  volcanic_mine: ['Minigames', 'Volcanic Mine'],
  aerial_fishing: ['Other', 'Aerial Fishing'],
  all_pets: ['Other', 'All Pets'],
  pets: ['Other', 'All Pets'],
  boat_paints: ['Other', 'Boat Paints'],
  camdozaal: ['Other', 'Camdozaal'],
  champions_challenge: ['Other', 'Champion\'s Challenge'],
  chompy_bird_hunting: ['Other', 'Chompy Bird Hunting'],
  chompy: ['Other', 'Chompy Bird Hunting'],
  champions: ['Other', 'Champion\'s Challenge'],
  colossal_wyrm_agility: ['Other', 'Colossal Wyrm Agility'],
  colossal_wyrm: ['Other', 'Colossal Wyrm Agility'],
  creature_creation: ['Other', 'Creature Creation'],
  cyclopes: ['Other', 'Cyclopes'],
  elder_chaos_druids: ['Other', 'Elder Chaos Druids'],
  forestry: ['Other', 'Forestry'],
  fossil_island_notes: ['Other', 'Fossil Island Notes'],
  fossil_notes: ['Other', 'Fossil Island Notes'],
  gloughs_experiments: ['Other', 'Glough\'s Experiments'],
  gloughs: ['Other', 'Glough\'s Experiments'],
  hunter_guild: ['Other', 'Hunter Guild'],
  lost_schematics: ['Other', 'Lost Schematics'],
  monkey_backpacks: ['Other', 'Monkey Backpacks'],
  motherlode_mine: ['Other', 'Motherlode Mine'],
  mlm: ['Other', 'Motherlode Mine'],
  my_notes: ['Other', 'My Notes'],
  ocean_encounters: ['Other', 'Ocean Encounters'],
  random_events: ['Other', 'Random Events'],
  revenants: ['Other', 'Revenants'],
  revs: ['Other', 'Revenants'],
  rooftop_agility: ['Other', 'Rooftop Agility'],
  rooftops: ['Other', 'Rooftop Agility'],
  sailing_miscellaneous: ['Other', 'Sailing Miscellaneous'],
  sailing: ['Other', 'Sailing Miscellaneous'],
  sea_treasures: ['Other', 'Sea Treasures'],
  shayzien_armour: ['Other', 'Shayzien Armour'],
  shayzien: ['Other', 'Shayzien Armour'],
  shooting_stars: ['Other', 'Shooting Stars'],
  skilling_pets: ['Other', 'Skilling Pets'],
  slayer: ['Other', 'Slayer'],
  tormented_demons: ['Other', 'Tormented Demons'],
  tds: ['Other', 'Tormented Demons'],
  tzhaar: ['Other', 'TzHaar'],
  miscellaneous: ['Other', 'Miscellaneous'],
  misc: ['Other', 'Miscellaneous'],
  // wag: no Wilderness Agility page exists in the collection log.
};

function clogPageForCommand(key) {
  return CLOG_PAGES[key] || null;
}


// Drawn card in the in-game chat style: "{rsn}: {Page} (x/y)" + item icons.
// Clue tiers for the !clog clues summary card: display label, clog page
// title, clue-rates.json tier key, WOM completion metric.
const CLUE_TIERS = [
  ['Beginner', 'Beginner Treasure Trails', 'beginner', 'clue_scrolls_beginner'],
  ['Easy', 'Easy Treasure Trails', 'easy', 'clue_scrolls_easy'],
  ['Medium', 'Medium Treasure Trails', 'medium', 'clue_scrolls_medium'],
  ['Hard', 'Hard Treasure Trails', 'hard', 'clue_scrolls_hard'],
  ['Elite', 'Elite Treasure Trails', 'elite', 'clue_scrolls_elite'],
  ['Master', 'Master Treasure Trails', 'master', 'clue_scrolls_master'],
];
const CLUE_PAGE_METRIC = {
  'Beginner Treasure Trails': 'clue_scrolls_beginner',
  'Easy Treasure Trails': 'clue_scrolls_easy',
  'Medium Treasure Trails': 'clue_scrolls_medium',
  'Hard Treasure Trails': 'clue_scrolls_hard',
  'Elite Treasure Trails': 'clue_scrolls_elite',
  'Master Treasure Trails': 'clue_scrolls_master',
  'Shared Treasure Trail Rewards': 'clue_scrolls_all',
};
// Wiki casket drop rates per tier (tools/build-clue-rates.js), keyed by
// lowercased item name for matching against clog page item names.
const CLUE_RATES_LC = {};
try {
  const raw = require('./clue-rates.json');
  for (const [tier, table] of Object.entries(raw)) {
    CLUE_RATES_LC[tier] = {};
    for (const [name, rate] of Object.entries(table)) CLUE_RATES_LC[tier][name.toLowerCase()] = rate;
  }
} catch { /* rates missing: summary renders without the rarest tiles */ }

async function clueSummaryPayload(rsn, userId) {
  if (userId) noteUse(userId, 'clog'); // a real lookup fires: start the cooldown
  await ensureSynced(rsn);
  const st = await getStats(rsn).catch(() => null);
  const kc = st && !st.notFound && st.kc ? st.kc : {};
  const rows = [];
  let anyPage = false;
  for (const [label, title, tierKey, metric] of CLUE_TIERS) {
    const completed = typeof kc[metric] === 'number' ? kc[metric] : null;
    const res = await getClogPageWithItems(rsn, 'Clues', title).catch(() => null);
    if (!res || res.notFound) {
      rows.push({ tier: label, completed, obtained: null, total: null, items: [] });
      continue;
    }
    anyPage = true;
    const scores = st && !st.notFound
      ? itemLuckScores(countersFor(st, rsn), res.items || []) : {};
    const rates = CLUE_RATES_LC[tierKey] || {};
    const rarest = (res.items || [])
      .filter((it) => (it.quantity || 0) > 0 && rates[it.name.toLowerCase()] != null)
      .sort((a, b) => rates[a.name.toLowerCase()] - rates[b.name.toLowerCase()])
      .slice(0, 4);
    const drawn = await loadClogItems({ items: rarest });
    rows.push({
      tier: label, completed, obtained: res.obtained, total: res.total,
      items: drawn.map((d) => ({
        icon: d.iconB64,
        score: scores[d.id] != null ? scores[d.id] : null,
      })),
    });
  }
  const shared = await getClogPageWithItems(rsn, 'Clues', 'Shared Treasure Trail Rewards').catch(() => null);
  if (shared && !shared.notFound) {
    anyPage = true;
    rows.push({ tier: 'Shared Rewards', completed: null, obtained: shared.obtained, total: shared.total, items: [] });
  }
  if (!anyPage) return { content: noProfileText(rsn, userId) };
  const card = await fetchCard('/clue-summary', {
    rsn, badge: cardBadgeFor(rsn, null),
    totalCompleted: typeof kc.clue_scrolls_all === 'number' ? kc.clue_scrolls_all : null,
    rows,
  });
  if (card) return { files: [new AttachmentBuilder(card, { name: 'clues.png' })] };
  return cardDownPlain();
}

async function clogPayload(key, rsn, userId) {
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  if (!key) return { content: 'Add a page name, like `!clog zulrah`, or use `!clog total` for the whole log.' };
  await ensureSynced(rsn);
  if (key === 'clues' || key === 'scrolls') {
    return cardFrame(LAYOUT.clog, withProfileButton(await clueSummaryPayload(rsn, userId), 'clogs', 'clues', rsn),
      { Page: 'clues', RSN: encName(rsn) });
  }
  if (key === 'total') {
    if (userId) noteUse(userId, 'clog'); // a real lookup fires: start the cooldown
    const res = await getClogSummary(rsn).catch(() => null);
    if (!res) return { content: 'Could not reach the collection log service right now. Try again in a bit.' };
    if (res.notFound) return { content: noProfileText(rsn, userId) };
    // Spruced total card extras: the player's rank on the clogs
    // board and every cached page sitting one item from complete.
    // Both read local caches only, never a fetch.
    let rank = null;
    try {
      const board = lbBuildBoard({ ...lbDefaultState(), v: 'clogs', k: 'total' }, await rankedNames());
      const ri = board.rows.findIndex((r) => normName(r.name) === normName(rsn));
      if (ri >= 0) rank = ri + 1;
    } catch { /* rank is decoration; the card posts without it */ }
    const oneAway = [];
    const seenPages = new Set();
    for (const pair of Object.values(CLOG_PAGES)) {
      const pk = `${pair[0]}|${pair[1]}`;
      if (seenPages.has(pk)) continue;
      seenPages.add(pk);
      const page = getCachedClogPage(rsn, pair[0], pair[1]);
      if (page && !page.notFound && page.total > 1 && page.total - page.obtained === 1) {
        oneAway.push({ name: pair[1], obtained: page.obtained, total: page.total });
      }
    }
    oneAway.sort((a, b) => a.name.localeCompare(b.name));
    const card = await fetchCard('/clog-total', {
      rsn, badge: cardBadgeFor(rsn, null), obtained: res.obtained, total: res.total, tabs: res.tabs,
      rank, oneAway: oneAway.slice(0, 8),
    });
    if (card) {
      return cardFrame(LAYOUT.clog, withProfileButton({ files: [new AttachmentBuilder(card, { name: 'clog.png' })] }, 'clogs', 'total', rsn),
        { Page: 'total', RSN: encName(rsn) });
    }
    return cardDownFrame({
      title: `${rsn}: collection log`,
      lines: [
        `**Total:** ${Number(res.obtained).toLocaleString('en-US')} / ${Number(res.total).toLocaleString('en-US')}`
          + (res.total > 0 ? ` (${((res.obtained / res.total) * 100).toFixed(1)}%)` : ''),
        ...(rank ? [`**Clan rank:** #${rank}`] : []),
      ],
    });
  }
  const page = clogPageForCommand(key);
  if (!page) {
    const wag = key === 'wag';
    return { content: wag
      ? 'Wilderness Agility has no collection log page to show.'
      : `There is no collection log page called **${echoed(key)}**. Type /clog and pick one from the list, or pick Total for the whole log.` };
  }
  if (userId) noteUse(userId, 'clog'); // a real lookup fires: start the cooldown
  const res = await getClogPageWithItems(rsn, page[0], page[1]).catch(() => null);
  if (!res) return { content: 'Could not reach the collection log service right now. Try again in a bit.' };
  if (res.notFound) return { content: noProfileText(rsn, userId) };
  const drawn = await loadClogItems(res);
  // A boss page and its KC are one combined card: when this page's
  // activity has kill counts, post the KC card with this page as its
  // clog strip, exactly what !kc posts for the same boss.
  const kcEnt = kcEntry(key);
  if (kcEnt && kcEnt.cols.length) {
    const st = await getStats(rsn).catch(() => null);
    if (st && !st.notFound) {
      const counters = countersFor(st, rsn);
      const scores = itemLuckScores(counters, res.items || []);
      const strip = {
        obtained: res.obtained,
        total: res.total,
        items: drawn.map((d) => ({
          qty: d.qty,
          has: (d.qty || 0) > 0,
          score: scores[d.id] != null ? scores[d.id] : null,
          icon: d.iconB64,
        })),
      };
      const luck = luckForPage(counters,
        (res.items || []).map((it) => ({ id: it.id, qty: it.quantity || 0 })));
      const body = kcCardBody(rsn, kcEnt, st, strip, luck, null);
      const combined = await fetchCard('/kc', body);
      if (combined) {
        return cardFrame(LAYOUT.clog, withProfileButton({
          files: [new AttachmentBuilder(combined, { name: 'clog.png' })],
          // The same card !kc posts, so it carries the same
          // Leaderboard swap when it shows a rank.
          components: body.rank
            ? [lbSwapRow(`boss:${key}`, `kc:${key}:${rsn.replace(/ /g, '_')}`)]
            : [],
        }, 'clogs', key, rsn), { Page: key, RSN: encName(rsn) });
      }
    }
  }
  const st2 = await getStats(rsn).catch(() => null);
  const pageScores = st2 && !st2.notFound
    ? itemLuckScores(countersFor(st2, rsn), res.items || []) : {};
  const pageMetric = CLUE_PAGE_METRIC[page[1]];
  const completed = pageMetric && st2 && !st2.notFound && st2.kc
    && typeof st2.kc[pageMetric] === 'number' ? st2.kc[pageMetric] : null;
  const card = await fetchCard('/clog-page', {
    rsn, badge: cardBadgeFor(rsn, st2 ? st2.accountType : null),
    page: page[1],
    obtained: res.obtained,
    total: res.total,
    completed,
    items: drawn.map((d) => ({
      qty: d.qty, icon: d.iconB64,
      has: (d.qty || 0) > 0,
      score: pageScores[d.id] != null ? pageScores[d.id] : null,
    })),
  });
  if (card) {
    return cardFrame(LAYOUT.clog, withProfileButton({ files: [new AttachmentBuilder(card, { name: 'clog.png' })] }, 'clogs', key, rsn),
      { Page: key, RSN: encName(rsn) });
  }
  return cardDownFrame({
    title: `${rsn}: ${page[1]}`,
    lines: [
      `**Obtained:** ${res.obtained} / ${res.total}`
        + (res.total > 0 ? ` (${((res.obtained / res.total) * 100).toFixed(1)}%)` : ''),
    ],
  });
}

async function handleClogCommand(message, args) {
  const cd = checkCooldown(message.author.id, 'clog');
  if (cd.wait) { if (cd.notify) await message.reply(cooldownText(cd.wait)).catch(() => {}); return; }
  const key = takeActivity(args, CLOG_PAGES);
  const { rsn, error, payload } = resolveName(args, message.author.id);
  if (error) { await message.reply(error).catch(() => {}); return; }
  if (payload) { await message.reply(payload).catch(() => {}); return; }
  await replyPayload(message, rsn, clogPayload(key, rsn, message.author.id));
}

const SITE_BASE = 'https://oathforsaken.cc';
// The card renderer is the card service in services/card-service/,
// running on the bot VM (the website proxies to it). CARD_API_URL
// overrides the base URL (the CI smoke suite points it at a local
// stub so test runs never burst against the production renderer).
const CARD_API = process.env.CARD_API_URL || 'https://oathforsaken.cc/api/cards';

// Card calls share one keep-alive agent: the card service is a
// same-machine hop, and a fresh connection setup per card was pure
// overhead on every command. If undici is ever unavailable the
// fetch simply runs without a dispatcher, as it did before.
let _cardAgent = null;
try {
  const { Agent } = require('undici');
  _cardAgent = new Agent({ keepAliveTimeout: 30000, keepAliveMaxTimeout: 60000 });
} catch { _cardAgent = null; }
const _cardDispatcher = _cardAgent ? { dispatcher: _cardAgent } : {};

// The website renders the kc / clog / leaderboard cards in the same
// share-card style as the profile card. The bot POSTs the numbers it
// already computed and posts the PNG that comes back. Any failure
// returns null and the caller falls back to the in-bot renderers, so
// a card outage never kills a command.
// This fetch is the card family's ONE door: every card surface
// (activity and the quiet roster included) goes through fetchCard
// below, so the keep-alive connection and the retry shape live in
// exactly one place.
async function fetchCardOnce(path, body) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const res = await fetch(CARD_API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'OathForsaken-Bot/1.0 (https://oathforsaken.cc)' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
      ..._cardDispatcher,
    });
    clearTimeout(timer);
    if (res.ok) return { buf: Buffer.from(await res.arrayBuffer()) };
    return { status: res.status, retryAfter: res.headers.get('retry-after') };
  } catch {
    return { status: 0 };
  }
}

async function fetchCard(path, body) {
  // A burst of card commands can trip the renderer's rate limit
  // (HTTP 429). Retry those twice with backoff, honoring Retry-After,
  // before giving up; every other failure returns null at once.
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetchCardOnce(path, body);
    if (r.buf) return r.buf;
    if (r.status !== 429 || attempt === 2) return null;
    const retryAfter = Number(r.retryAfter);
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 10000)
      : 1000 * (attempt + 1);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return null;
}

// Card commands have one visual style: the card service. When it is
// down the command says so; there is no old-style fallback card.
const CARD_DOWN = { content: 'The card service is down right now. Try again in a bit.' };

// ---- Card style (Surface 15 of the card-style run) -------------------
// The member card family's answers stand in Discord's new card style:
// one house-red container carrying the Components V2 flag, no embeds,
// and never a content field beside the flag (Discord rejects that
// pairing live). A payload built here that can land as an edit carries
// embeds: [] so a classic post's standing embeds are cleared.
const HOUSE_RED = 0xA31621;
const CARD_DOWN_FOOTER = 'The card service is down right now, so this is the plain version.';

// Words as container text: an optional heading, the lines under it,
// and an optional small line at the foot. Returns the V2 payload
// fields (flag, container, cleared embeds/files) for the caller to
// spread into its reply, keeping any mirror fields it already sets.
function v2TextFields({ title = null, lines = [], footer = null } = {}) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  const body = [];
  if (title) body.push(`## ${String(title).slice(0, 256)}`);
  for (const l of lines) if (typeof l === 'string' && l.trim()) body.push(l);
  if (body.length) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body.join('\n').slice(0, 4000)));
  }
  if (footer) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${String(footer).slice(0, 1000)}`));
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    attachments: [],
    components: [container],
  };
}

// A picture (an attachment the caller already built) in the frame's
// gallery slot, an optional first text line above it, and optional
// button or menu rows inside the frame under a divider.
function v2PictureFields({ fileName, firstText = null, rows = [] } = {}) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (firstText) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(String(firstText).slice(0, 4000)));
  }
  container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`),
  ));
  if (rows && rows.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...rows);
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    attachments: [],
    components: [container],
  };
}

// Shared fallback for the /kc, /dry and /clog paths: when the card
// fetch fails, reply with the headline numbers the command already
// has in hand, as container text in the new style (the title as the
// heading, the lines under it, the card-down line small at the foot).
// Never throws; when there is nothing to show (or anything goes wrong
// building it) it returns CARD_DOWN, the message those paths gave
// before. fields: { title, lines: [str] }. The name stands: it is the
// shared card-down builder every caller and the comp hub's footer
// read already call.
function cardDownEmbed(fields) {
  try {
    const lines = ((fields && fields.lines) || []).filter((l) => typeof l === 'string' && l.trim());
    if (!fields || !fields.title || !lines.length) return CARD_DOWN;
    return v2TextFields({ title: fields.title, lines, footer: CARD_DOWN_FOOTER });
  } catch {
    return CARD_DOWN;
  }
}

// The card-down answers through the layout store. cardDownEmbed
// itself stays exactly as built: the comp hub reads its foot line
// back, so only this module's own callers take a stored layout.
function cardDownPlain() {
  return layouts.applyLayout(LAYOUT.cardDownPlain, CARD_DOWN);
}

function cardDownFrame(fields) {
  const built = cardDownEmbed(fields);
  if (built === CARD_DOWN) return cardDownPlain();
  const lines = fields.lines.filter((l) => typeof l === 'string' && l.trim());
  return layouts.applyLayout(LAYOUT.cardDown, built, {
    slots: { 'Card title': String(fields.title).slice(0, 256), 'Card lines': lines.join('\n') },
  });
}

// A drawn card's frame through the layout store: [Picture] is the
// attachment URL of the card the payload carries. Every frame here is
// edited in place by its own buttons (refresh, swaps, flips), so the
// stored layout must keep the built-in message style.
function pictureOf(payload) {
  const f = payload && payload.files && payload.files[0];
  const name = f && (f.name || (f.data && f.data.name));
  return name ? `attachment://${name}` : undefined;
}

function cardFrame(surface, payload, slots = {}) {
  if (!payload || !payload.files) return payload;
  const picture = pictureOf(payload);
  return layouts.applyLayout(surface, payload, {
    editsInPlace: true,
    slots: picture ? { Picture: picture, ...slots } : slots,
  });
}

// The website builds a share card for every tracked member, in house
// style, with clan standing. It is the one profile card: /profile posts
// it, and a name without one gets a line saying so (Dec 21, 2026; the
// old RuneProfile card is gone). Slug rule mirrors the site builder's
// slugify.
function siteSlug(rsn) {
  return String(rsn).toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

// The card payload, or null when the site has none for this name.
// Throws when the site cannot be asked, which is a different answer.
async function siteCardPayload(rsn) {
  const slug = siteSlug(rsn);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(`${SITE_BASE}/members/${slug}-card.png`, {
      headers: { 'User-Agent': 'OathForsaken-Bot/1.0 (https://oathforsaken.cc)' },
      signal: ctrl.signal,
    });
    if (res.status >= 500 || res.status === 429) throw new Error(`site card HTTP ${res.status}`);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    // The site can answer 200 with a web page for a card it has not
    // built, so the bytes must be a real picture.
    if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
    // Card style (Surface 15): the member page link stands as the
    // frame's first text and the card picture in its gallery slot.
    // The content and files mirrors stay on the payload: the profile
    // hub shell reads the picture out of files, and the existence
    // probes read this payload for truthiness, both unchanged.
    const link = `<${SITE_BASE}/members/${slug}.html>`;
    const files = [new AttachmentBuilder(buf, { name: 'profile.png' })];
    return {
      ...v2PictureFields({ fileName: 'profile.png', firstText: link }),
      content: link,
      files,
    };
  } finally {
    clearTimeout(timer);
  }
}

// The player's driest missing scored item across every synced
// collection log page, in the luck plugin's phrasing ("85%
// would have this by now"). Cache-only: pages the bot has never seen
// are skipped, never fetched. The headline pick is the Uniques
// view (legit drops only, no clues, no Barrows or Moons); a
// player with no qualifying legit drop falls back to their
// full-log pick rather than showing nothing. Null when
// nothing scores, or when the driest item
// sits under the 50% line the boss cards use.
// Between two missing entries, the drier one carries the
// larger would-have-it-by-now share; an even share goes to
// the lower score, the order the picks have always used.
function drierPick(candidate, current) {
  if (candidate.dryness !== current.dryness) {
    return candidate.dryness > current.dryness;
  }
  return candidate.score < current.score;
}

function driestItemUnit(rsn, st) {
  if (!st || st.notFound) return null;
  const counters = countersFor(st, rsn);
  const seen = new Set();
  let worstUniques = null;
  let worstFull = null;
  for (const pair of Object.values(CLOG_PAGES)) {
    const tab = pair[0];
    const title = pair[1];
    const key = `${tab}|${title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const page = getCachedClogPageItems(rsn, tab, title);
    if (!page || !page.items.length) continue;
    const rep = dryReport(counters, page.items);
    if (!rep || !rep.missing.length) continue;
    for (const m of rep.missing) {
      if (!worstFull || drierPick(m, worstFull)) worstFull = m;
      if (inDryView(m.cls, 'uniques')
        && (!worstUniques || drierPick(m, worstUniques))) worstUniques = m;
    }
  }
  // The pick reads the share each missing entry carries
  // (the share of players who would have it by now); the
  // driest is the largest share, with the lower score
  // breaking a tie. The share never comes back out of the
  // score: a part-owned set scores past the halfway mark,
  // where the old score inversion ran negative and the
  // printed figure died at zero.
  // The Uniques pick gets first claim; the full-log pick is
  // the fallback when no legit drop clears the 50% line.
  for (const worst of [worstUniques, worstFull]) {
    if (!worst) continue;
    const pct = Math.round(worst.dryness * 100);
    if (pct >= 50) {
      return { name: worst.name, id: worst.id, score: worst.score, dryness: pct };
    }
  }
  return null;
}

function driestItemText(rsn, st) {
  const u = driestItemUnit(rsn, st);
  return u ? `${u.name} (${u.dryness}% would have this by now)` : null;
}

// Cold start: the first time ANY card
// command touches a never-checked name, run one full sync -
// WOM track, RuneProfile profile bundle, and the whole
// collection log into the page cache - so that name's cards
// are complete from then on. Once per name per day; after
// that the caches carry it. A name whose pages already exist
// with a fresh total (plugin members, seeded names) is warm
// and costs no calls.
const SEED_TTL_MS = require('../utils').DAY_MS;
const seedInFlight = new Map();

function seedMarkers() {
  // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
  const parsed = require('../store').loadJsonPlain(path.join(__dirname, '..', '..', 'data', 'cold-seeds.json'), () => null);
  return parsed && typeof parsed === 'object' ? parsed : {};
}

function stampSeed(key) {
  const markers = seedMarkers();
  markers[key] = Date.now();
  try {
    require('../store').atomicWrite(path.join(__dirname, '..', '..', 'data', 'cold-seeds.json'), markers);
  } catch { /* the marker is an optimization; never fail a lookup over it */ }
}

function isCold(rsn) {
  const key = String(rsn || '').toLowerCase().trim();
  if (!key) return false;
  const marked = seedMarkers()[key];
  if (marked && Date.now() - marked < SEED_TTL_MS) return false;
  if (hasCachedClogPages(rsn)) {
    const total = getCachedClogTotal(rsn);
    if (total && total.fresh && !total.notFound) {
      stampSeed(key);
      return false;
    }
  }
  return true;
}

async function ensureSynced(rsn, waitMs = 20000) {
  const key = String(rsn || '').toLowerCase().trim();
  if (!key || !isCold(rsn)) return false;
  let p = seedInFlight.get(key);
  if (!p) {
    p = (async () => {
      let settled = false;
      try {
        await getStats(rsn).catch(() => null);
        const prof = await getProfile(rsn).catch(() => null);
        if (prof && prof.notFound) {
          settled = true; // no RuneProfile account: nothing to seed
        } else {
          const seed = await seedCollectionLog(rsn).catch(() => ({ pages: 0 }));
          settled = !!(seed && seed.pages > 0);
        }
      } catch { /* a failed seed is retried by the next command */ } finally {
        if (settled) stampSeed(key);
        seedInFlight.delete(key);
      }
    })();
    seedInFlight.set(key, p);
  }
  // Wait for the seed so the first card is complete, capped:
  // past the cap the reply goes out with what exists and the
  // seed finishes in the background.
  await Promise.race([p, new Promise((r) => setTimeout(r, waitMs))]);
  return true;
}

function loadingText(rsn) {
  return `First look at **${rsn}**. Pulling their stats and log, give it a few seconds.`;
}

// Message-command reply with cold-start feedback: a cold name
// gets the loading line first, edited into the result when it
// lands. Warm names reply exactly as before.
async function replyPayload(message, rsn, payloadPromise) {
  const names = (Array.isArray(rsn) ? rsn : [rsn]).filter(Boolean);
  const cold = names.find((n) => isCold(n));
  if (!cold) {
    const p = await payloadPromise;
    await message.reply(p && p.flags ? hubMsg(p) : p).catch(() => {});
    return;
  }
  const loading = await message.reply(loadingText(cold)).catch(() => null);
  const payload = await payloadPromise;
  if (loading) {
    // An edit keeps the old text unless it is replaced, so a card with
    // no line of its own clears the loading line. A new-style payload
    // (Surface 15) never takes a content field beside its flag.
    const edited = await loading.edit(payload && payload.flags ? hubMsg(payload) : { ...payload, content: payload.content || '' }).then(() => true).catch(() => false);
    if (edited) return;
  }
  await message.reply(payload && payload.flags ? hubMsg(payload) : payload).catch(() => {});
}

// The website share cards carry the same driest-item fact; the
// site builder reads it from this file in the bot data dir,
// beside the RuneProfile cache it already loads. Refreshed on
// a timer from index.js.
async function refreshProfileLuck() {
  const out = {};
  const units = {};
  for (const rsn of await rankedNames()) {
    const st = await getStats(rsn).catch(() => null);
    const u = driestItemUnit(rsn, st);
    if (u) {
      out[rsn.toLowerCase()] = `${u.name} (${u.dryness}% would have this by now)`;
      units[rsn.toLowerCase()] = u;
    }
  }
  require('../store').atomicWrite(path.join(__dirname, '..', '..', 'data', 'profile-luck.json'), out);
  // Structured twin for the share-card and card-service Overview
  // renders (driest luck tile: name, item id, percentile, dryness).
  require('../store').atomicWrite(path.join(__dirname, '..', '..', 'data', 'profile-luck-units.json'), units);
}

// The three "no picture" answers. The hub keeps its tabs on all of
// them (PROFILE_TEXTS), so Skills, PvM and the rest still open.
const PROFILE_NOT_READY = "That player's card isn't ready yet. Cards are built automatically, so try again in a bit.";
// PROFILE_NOT_TRACKED is retired as a live answer (Dec 23, 2026):
// an untracked name now gets the on-demand overview below. The text
// stays in PROFILE_TEXTS so hubs posted before the change keep
// their tabs when pressed.
const PROFILE_NOT_TRACKED = 'Profile cards are only made for clan members and friends of the clan. The other tabs work for any player.';
const PROFILE_SITE_DOWN = 'Could not reach the website for that profile card. Try again in a bit.';
const PROFILE_TEXTS = [PROFILE_NOT_READY, PROFILE_NOT_TRACKED, PROFILE_SITE_DOWN];

async function profilePayload(rsn, userId) {
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  if (userId) noteUse(userId, 'profile'); // a real lookup fires: start the cooldown
  await ensureSynced(rsn);
  let site;
  try {
    site = await siteCardPayload(rsn);
  } catch (e) {
    console.error('[profile] site card fetch failed:', e.message);
    return profileTextPayload(PROFILE_SITE_DOWN);
  }
  if (site) return bandedSitePayload(rsn, site);
  // No card. A misspelled name has none either: say that first.
  const st = await getStats(rsn).catch(() => null);
  if (st && st.notFound) return profileTextPayload(`Could not find the RuneScape name **${rsn}**. Check the spelling and try again.`);
  const trackedNames = await cardTrackedNames();
  // No readable population (null): the check holds no evidence
  // either way, so the honest answer is "not ready yet" - never
  // "not a member" on an unread list (Dec 23, 2026: a transient
  // store failure during a deploy emptied the lists for a moment
  // and the owner got the not-tracked answer about himself).
  if (!trackedNames) return profileTextPayload(PROFILE_NOT_READY);
  const tracked = trackedNames.some((n) => normName(n) === normName(rsn));
  if (tracked) return profileTextPayload(PROFILE_NOT_READY);
  // Not tracked: the website builds no card for this name and a
  // lookup must never put a stranger on the site, so the overview
  // is drawn here instead, from the same live sources the other
  // tabs already use for any player (Dec 23, 2026).
  return generalProfilePayload(rsn, st);
}

// The /api/cards/profile body for a player the website does not
// track: WOM totals and clue count, the RuneProfile bundle (quests,
// combat tasks, diaries), the collection log total and the pets
// page, and the driest-item luck unit - the same facts the website
// share card carries, assembled from the bot's own caches. A source
// with nothing for the player leaves its section off the card,
// never a zero. deps is the test seam.
async function generalProfileCardData(rsn, st, deps = {}) {
  const getProfileFn = deps.getProfile || getProfile;
  const getClogTotalFn = deps.getClogTotal || getClogTotal;
  const getClogPageFn = deps.getClogPageWithItems || getClogPageWithItems;
  const driestFn = deps.driestItemUnit || driestItemUnit;
  const loadIconsFn = deps.loadClogItems || loadClogItems;
  const skillsMap = (st && st.skills) || {};
  const dataKeys = { runecraft: 'runecrafting' };
  let totalLevel = 0;
  let totalXp = 0;
  let n99 = 0;
  for (const key of SKILL_ORDER) {
    const e = skillsMap[key] || skillsMap[dataKeys[key] || key];
    if (e && typeof e.level === 'number') {
      totalLevel += e.level;
      if (e.level >= 99) n99++;
    }
    if (e && typeof e.xp === 'number') totalXp += e.xp;
  }
  const overall = skillsMap.overall;
  if (overall && typeof overall.level === 'number') totalLevel = overall.level;
  if (overall && typeof overall.xp === 'number') totalXp = overall.xp;
  const badgeId = badgeForAccount(rsn, st ? st.accountType : null);
  const data = {
    rsn,
    badge: cardBadgeFor(rsn, st ? st.accountType : null),
    badgeWord: badgeId ? (BADGE_WORDS[badgeId] || null) : null,
    totalLevel,
    totalXp,
    combat: st && typeof st.combat === 'number' ? st.combat : null,
    cluesTotal: st && st.kc && typeof st.kc.clue_scrolls_all === 'number' ? st.kc.clue_scrolls_all : null,
    skillsTotal: SKILL_ORDER.length,
    n99,
  };
  const pair = (d) => (d && typeof d.done === 'number' && typeof d.total === 'number' && d.total > 0
    ? { done: d.done, total: d.total } : null);
  const prof = await getProfileFn(rsn).catch(() => null);
  if (prof && !prof.notFound) {
    const q = prof.account && prof.account.quests;
    if (q && typeof q.completed === 'number' && typeof q.total === 'number' && q.total > 0) {
      data.quests = { done: q.completed, total: q.total };
    }
    const ca = pair(prof.ca);
    if (ca) data.combatTasks = ca;
    const diaries = pair(prof.diaries);
    if (diaries) data.achievements = diaries;
  }
  const clog = await getClogTotalFn(rsn).catch(() => null);
  if (clog && !clog.notFound && typeof clog.obtained === 'number' && typeof clog.total === 'number' && clog.total > 0) {
    data.clog = { done: clog.obtained, total: clog.total };
  }
  const pets = await getClogPageFn(rsn, 'Other', 'All Pets').catch(() => null);
  if (pets && !pets.notFound && typeof pets.obtained === 'number' && typeof pets.total === 'number' && pets.total > 0) {
    data.pets = { done: pets.obtained, total: pets.total };
  }
  const unit = driestFn(rsn, st);
  if (unit) {
    const u = { name: unit.name, score: unit.score, dryness: unit.dryness };
    try {
      const drawn = await loadIconsFn({ items: [{ id: unit.id, name: unit.name, quantity: 0 }] });
      if (drawn && drawn[0] && drawn[0].iconB64) u.icon = drawn[0].iconB64;
    } catch { /* the icon is decoration; the tile draws without it */ }
    data.luckUnit = u;
  }
  return data;
}

// The on-demand overview for a name with no website card: rendered
// by the bot's card service and posted as the reply's picture.
// Nothing is written to the website - no roster row, no member
// page, no saved card file; the lookup ends with this reply.
async function generalProfilePayload(rsn, st) {
  if (!st) return profileTextPayload('Could not reach the stats service right now. Try again in a bit.');
  const data = await generalProfileCardData(rsn, st);
  const card = await fetchCard('/profile', data);
  if (card) {
    const files = [new AttachmentBuilder(card, { name: 'profile.png' })];
    // Card style (Surface 15): the overview picture in the frame's
    // gallery slot; the files mirror stays for the hub shell.
    return { ...v2PictureFields({ fileName: 'profile.png' }), files };
  }
  return layouts.applyLayout(LAYOUT.profileDown, profileTextPayload(CARD_DOWN.content), { editsInPlace: true });
}

// A /profile-family text answer in the new style (Surface 15): the
// same words as container text. The content mirror stays on the
// payload: the profile hub shell reads the PROFILE_TEXTS answers out
// of content, unchanged.
function profileTextPayload(text) {
  const payload = { ...v2TextFields({ lines: [text] }), content: text };
  // No files field: the hub shell reads a missing files field as
  // "no picture" and passes the answer through, exactly as it did
  // with the classic content-only answers.
  delete payload.files;
  return payload;
}

async function handleProfileCommand(message, args) {
  const cd = checkCooldown(message.author.id, 'profile');
  if (cd.wait) { if (cd.notify) await message.reply(cooldownText(cd.wait)).catch(() => {}); return; }
  const { rsn, error, payload } = resolveName(args, message.author.id);
  if (error) { await message.reply(error).catch(() => {}); return; }
  if (payload) { await message.reply(payload).catch(() => {}); return; }
  await replyPayload(message, rsn, hubPayload(rsn, message.author.id, {}));
}

// Leaderboard rows from cached clog totals (instant); missing profiles get a
// background refresh so the next call is fuller, never a slow first call.
// ---- Leaderboards ------------------------------------------------------
// One card, five boards (Overall / PvM / Skills / Clogs / Gains), wearing
// the compare card's menu: tab buttons plus a picker per tab, view
// controls open to everyone.
// Ranked set = the member claims (see rankedNames). Numbers come
// straight from the caches (WOM / RuneProfile); a member appears on a
// board only when they have a number for it (no invented zeros), and KC
// is whatever WOM returns, so WOM's own ranking cutoffs apply.

const LB_PAGE_SIZE = 25; // paging machinery exists from day one; the
// flips only render once a board outgrows one page.
const LB_VIEWS = ['overall', 'pvm', 'skills', 'clogs', 'gains', 'driest', 'roster'];

function lbDefaultState() {
  return { v: 'overall', k: null, p: 0, cat: null, cp: 0, ctab: null, cpg: 0, gk: 'xp', gd: 'week', var: null };
}
// Compact positional state: Discord caps custom ids at 100 chars, and a
// JSON blob overflows it. Fields join with '|' (never in a page title),
// '-' means null, the view is one letter.
const LB_VIEW_LETTER = { overall: 'o', pvm: 'p', skills: 's', clogs: 'c', gains: 'g', driest: 'd', roster: 'r' };
const LB_LETTER_VIEW = { o: 'overall', p: 'pvm', s: 'skills', c: 'clogs', g: 'gains', d: 'driest', r: 'roster' };
function lbEncode(st) {
  return [LB_VIEW_LETTER[st.v] || 'o', st.k || '-', st.p || 0, st.cat || '-',
    st.cp || 0, st.ctab || '-', st.cpg || 0, st.gk === 'kc' ? 'k' : 'x',
    ({ day: 'd', week: '7', month: '3', year: 'y' })[st.gd] || '7', st.var == null ? '-' : String(st.var)].join('|');
}
function lbDecode(s) {
  const parts = String(s || '').split('|');
  const st = lbDefaultState();
  if (LB_LETTER_VIEW[parts[0]]) st.v = LB_LETTER_VIEW[parts[0]];
  if (parts[1] && parts[1] !== '-') st.k = parts[1];
  st.p = parseInt(parts[2], 10) || 0;
  if (parts[3] && parts[3] !== '-') st.cat = parts[3];
  st.cp = parseInt(parts[4], 10) || 0;
  if (parts[5] && parts[5] !== '-') st.ctab = parts[5];
  st.cpg = parseInt(parts[6], 10) || 0;
  st.gk = parts[7] === 'k' ? 'kc' : 'xp';
  st.gd = ({ d: 'day', 7: 'week', 3: 'month', y: 'year' })[parts[8]] || 'week';
  if (parts[9] && parts[9] !== '-') st.var = parseInt(parts[9], 10) || 0;
  return st;
}

// Variant boards: a multi-variant boss ranks
// three ways, the total or one variant alone, through toggle
// buttons named for that boss. Labels are the buttons; titles name
// the board. Keyed by the entry's first metric, arrays aligned
// with its cols order. The Colosseum is absent on purpose: its
// second column is Glory, not kills.
const LB_VARIANT_INFO = {
  tombs_of_amascut: { labels: ['Normal', 'Expert'], titles: ['Tombs of Amascut Normal', 'Tombs of Amascut Expert'], totalTitle: 'Tombs of Amascut Total' },
  chambers_of_xeric: { labels: ['Normal', 'CM'], titles: ['Chambers of Xeric', 'Chambers of Xeric CM'] },
  theatre_of_blood: { labels: ['Regular', 'Hard Mode'], titles: ['Theatre of Blood', 'Hard Mode Theatre of Blood'] },
  the_gauntlet: { labels: ['Gauntlet', 'Corrupted Gauntlet'], titles: ['The Gauntlet', 'The Corrupted Gauntlet'] },
  dagannoth_rex: { labels: ['Rex', 'Prime', 'Supreme'], titles: ['Dagannoth Rex', 'Dagannoth Prime', 'Dagannoth Supreme'] },
  nightmare: { labels: ['Nightmare', "Phosani's"], titles: ['The Nightmare', "Phosani's Nightmare"] },
  artio: { labels: ['Artio', 'Callisto'], titles: ['Artio', 'Callisto'] },
  spindel: { labels: ['Spindel', 'Venenatis'], titles: ['Spindel', 'Venenatis'] },
  calvarion: { labels: ['Calvarion', "Vet'ion"], titles: ['Calvarion', "Vet'ion"] },
  bounty_hunter_hunter: { labels: ['Hunter', 'Rogue'], titles: ['Bounty Hunter (Hunter)', 'Bounty Hunter (Rogue)'] },
};
function lbVariantInfo(entry) {
  if (!entry || entry.cols.length < 2 || entry.name === 'Fortis Colosseum') return null;
  const info = LB_VARIANT_INFO[entry.cols[0].metric];
  return info && info.labels.length === entry.cols.length ? info : null;
}

// The extras reader: the hand-kept names in data/lb-extras.json
// (members and verified friends who are not in the group file),
// plus the derived leg, the RSNs linked to records with recorded
// standing. The extras live in the data folder, not in code, so
// the repo itself carries no account names. It deliberately does
// NOT read ladder-data.json: that file only holds players the
// cache has complete records for, which runs smaller than the
// roster. Which legs a population takes is the caller's rule:
// cardTrackedNames and rankedNames both read the derived member
// leg only (handFile off); see their own notes.
function lbExtras(dataDir, { handFile = true } = {}) {
  const out = { members: [], friends: [] };
  // Stage 5: through the store's snapshot read (STORE_BACKEND
  // aware; a caller-passed directory stays a plain file read).
  const rd = (f) => require('../store').loadJsonPlain(path.join(dataDir, f), () => null);
  const j = handFile ? rd('lb-extras.json') : null;
  if (j) {
    if (Array.isArray(j.members)) out.members.push(...j.members);
    if (Array.isArray(j.friends)) out.friends.push(...j.friends);
  }
  // Derived: RSNs linked to members with recorded standing (the same
  // sources wom-warm uses), so the hand file is only an extra.
  const { entryRsns } = require('../membership');
  // The link store is read through its door (src/rsn-links.js),
  // not by file name (Dec 23, 2026, fix-all round 2).
  const links = require('../rsn-links').loadLinksSafe();
  const recs = require('../store').getMembership(config.guildId);
  for (const [userId, rec] of Object.entries(recs)) {
    if (rec && rec.standing === 'member') out.members.push(...entryRsns(links[userId]));
  }
  return out;
}
// The ranked set (Dec 27, 2026: the owner's members-only ruling,
// "Friends unranked, members counted against members only"). The
// set is the member claims: the RSNs linked to a record with
// 'member' standing, read through lbExtras with the hand file
// off - the same sources cardTrackedNames reads. Every board the
// cards build counts over this set, so a member's rank counts
// members only, and a Friend stands outside it: their own card
// keeps their numbers and carries no rank from this pool, the
// same way it carries no seniority line. The legs that used to
// widen the set are out, each for a stated reason:
// - The friends file and the lb-extras friends: out by the
//   ruling itself.
// - The WOM group list: hand-kept on the WOM site, it holds
//   Friends and departed names alongside members, and a group
//   name with no member claim behind it has no standing in the
//   bot's records (the claim rule cardTrackedNames runs). A
//   member's name the group carries is already in through their
//   link, so the group leg added nothing but unclaimed names.
// - The lb-extras hand file's member names: a hand list, not a
//   live record; the card promise already treats it as no claim.
// Guests were never in this set and stay out.
async function rankedNames() {
  const names = [];
  const seen = new Set();
  const push = (rsn) => {
    const n = String(rsn || '').trim();
    const key = n.toLowerCase();
    if (n && !seen.has(key)) { seen.add(key); names.push(n); }
  };
  const dataDir = path.join(__dirname, '..', '..', 'data');
  const extras = lbExtras(dataDir, { handFile: false });
  for (const n of extras.members) push(n);
  return names;
}

// The population the website builds profile cards for, as the bot
// can know it (Dec 24, 2026: the tracked-set rule from leaver
// tracking design C, folded into design B). A name counts as
// tracked for the card promise only while a live claim holds it.
// The claims are the RSNs linked to a record with 'member'
// standing, and the RSNs in the friends file. Nothing else is a
// claim:
//
// - The WOM group list alone never makes a name tracked. The
//   group is a hand-kept list on the WOM site; it lags both ways
//   (a departed name sits in it for days, a new member's name
//   waits on a hand add), and the site builds no card from the
//   group list by itself. A group name with no live claim
//   surfaces as an unknown name on the WOM Sync panel, which is
//   where that gap is worked. This retires the first standing
//   fix's group leg and its departed subtraction: with the group
//   out of the claims, a departed name leaves the set the moment
//   its record reads 'left' and its link parks, with nothing to
//   subtract.
// - A guest record is not a claim. /profile answers a guest the
//   not-tracked way and the on-demand general card serves them,
//   whether or not the site exporter built the guest a card
//   through its own group leg; the card promise follows claims,
//   not the site's wider roster.
// - The lb-extras hand file is a leaderboard extra the site has
//   never read: a name whose only claim is that hand file gets
//   no card built, so /profile must not promise one with the
//   "isn't ready yet" answer. Since the Dec 27, 2026 members-only
//   ruling the ranked set reads the same claims this set does,
//   so the hand file is out of the boards too; the two sets now
//   differ only by the friends file, which is a claim here and
//   is out of the ranked set by that ruling.
//
// A returner lands at their new standing and the set follows on
// its own: back as a member, the member leg takes their names;
// as a Friend, the friends file does.
//
// Returns null when the group list cannot be read at all (the
// wom-group door's "no evidence" signal): the list is read only
// as this derivation's health signal now, and an unreadable list
// means the population is unknowable, so the caller must not turn
// it into a "not tracked" answer.
async function cardTrackedNames() {
  const names = [];
  const seen = new Set();
  const push = (rsn) => {
    const n = String(rsn || '').trim();
    const key = n.toLowerCase();
    if (n && !seen.has(key)) { seen.add(key); names.push(n); }
  };
  const dataDir = path.join(__dirname, '..', '..', 'data');
  const groupNames = require('../wom-group').loadGroupNames();
  if (!Array.isArray(groupNames)) return null;
  const extras = lbExtras(dataDir, { handFile: false });
  for (const n of extras.members) push(n);
  const friends = require('../website/friends').loadFriends();
  if (Array.isArray(friends)) for (const e of friends) push(e.rsn);
  return names;
}

// Account-type badge (same icon set the party board uses). WOM's record
// for the account decides; group types fold to their badge family.
function lbBadgeId(accountType) {
  const t = String(accountType || '').toLowerCase();
  if (!t) return null;
  if (t.includes('hardcore') && t.includes('group')) return 'hcgim';
  if (t.includes('group')) return 'gim';
  if (t.includes('hardcore')) return 'hc';
  if (t.includes('ultimate')) return 'ult';
  if (t.includes('ironman')) return 'ironman';
  if (t.includes('regular')) return 'main';
  return null;
}
const lbBadgeCache = new Map();
function lbBadgeIconById(id) {
  if (!id) return null;
  if (!lbBadgeCache.has(id)) {
    let b64 = null;
    try {
      b64 = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'party-board',
        'badge-icons', `${id}.png`)).toString('base64');
    } catch { /* icon missing: no badge */ }
    lbBadgeCache.set(id, b64);
  }
  return lbBadgeCache.get(id);
}
// The shared account badge for cards: stated mode first, then WOM's type.
function cardBadgeFor(rsn, accountType) {
  return lbBadgeIconById(badgeForAccount(rsn, accountType));
}
const lbBadgeFor = cardBadgeFor;
function lbBadgeIcon(accountType) {
  const id = lbBadgeId(accountType);
  if (!id) return null;
  if (!lbBadgeCache.has(id)) {
    let b64 = null;
    try {
      b64 = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'party-board',
        'badge-icons', `${id}.png`)).toString('base64');
    } catch { /* icon missing: the row just has no badge */ }
    lbBadgeCache.set(id, b64);
  }
  return lbBadgeCache.get(id);
}

// Cache-first data access; misses and stale entries warm in the
// background and join the board on the next render.
function lbStats(rsn) {
  const hit = getCachedStats(rsn);
  if (!hit) { getStats(rsn).catch(() => null); return null; }
  if (!hit.fresh) getStats(rsn).catch(() => null);
  return hit.stats && !hit.stats.notFound ? hit.stats : null;
}
function lbClogPage(rsn, tab, title) {
  const hit = getCachedClogPage(rsn, tab, title);
  if (!hit) { getClogPageWithItems(rsn, tab, title).catch(() => null); return null; }
  if (!hit.fresh) getClogPageWithItems(rsn, tab, title).catch(() => null);
  return hit.notFound ? null : hit;
}
function lbClogTotal(rsn) {
  const hit = getCachedClogTotal(rsn);
  if (!hit) { getClogTotal(rsn).catch(() => null); return null; }
  if (!hit.fresh) getClogTotal(rsn).catch(() => null);
  return hit.notFound ? null : hit;
}

const fmtNum = (n) => Math.round(n).toLocaleString('en-US');

function lbBuildBoard(st, names) {
  const rows = [];
  if (st.v === 'roster') {
    // The clan roster (Dec 14, 2026): every name on the ranked
    // list, alphabetical, with total XP where the cache has it.
    // This is where the /roster slash command's clan-list job
    // landed in the command restructure - a view on this card,
    // toggled with the Roster tab button.
    for (const rsn of names) {
      const s = lbStats(rsn);
      const xp = s && s.skills && s.skills.overall ? s.skills.overall.xp : null;
      rows.push({
        name: rsn, badge: lbBadgeFor(rsn, s ? s.accountType : null),
        value: typeof xp === 'number' ? xp : 0,
        valueText: typeof xp === 'number' ? `${fmtNum(xp)} XP` : '—',
      });
    }
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return { title: 'Clan Roster', unit: 'XP', rows };
  }
  if (st.v === 'overall') {
    for (const rsn of names) {
      const s = lbStats(rsn);
      const xp = s && s.skills && s.skills.overall ? s.skills.overall.xp : null;
      if (typeof xp !== 'number') continue;
      rows.push({ name: rsn, badge: lbBadgeFor(rsn, s.accountType), value: xp, valueText: fmtNum(xp) });
    }
    rows.sort((a, b) => b.value - a.value);
    return { title: 'Total XP', unit: 'XP', rows };
  }
  if (st.v === 'skills') {
    const key = st.k || 'attack';
    const dataKey = key === 'runecraft' ? 'runecrafting' : key;
    for (const rsn of names) {
      const s = lbStats(rsn);
      const sk = s && s.skills ? s.skills[dataKey] : null;
      if (!sk || typeof sk.xp !== 'number') continue;
      rows.push({
        name: rsn, badge: lbBadgeFor(rsn, s.accountType), level: sk.level,
        value: sk.xp, valueText: `${fmtNum(sk.xp)} XP`,
      });
    }
    rows.sort((a, b) => b.value - a.value);
    return { title: key.charAt(0).toUpperCase() + key.slice(1), unit: 'XP', rows };
  }
  if (st.v === 'pvm') {
    const key = st.k || 'zulrah';
    const entry = kcEntry(key);
    if (!entry) return { title: 'PvM', unit: 'KC', rows: [] };
    const page = clogPageForCommand(key);
    const vInfo = lbVariantInfo(entry);
    const vi = vInfo && st.var != null && entry.cols[st.var] ? st.var : null;
    for (const rsn of names) {
      const s = lbStats(rsn);
      if (!s) continue;
      const counters = countersFor(s, rsn);
      // WOM's snapshot carries an explicit 0 for bosses the hiscores do
      // not rank the player at, so a real rank always has kills.
      let value;
      if (vi != null) {
        const v = counters[entry.cols[vi].metric];
        if (typeof v !== 'number' || v <= 0) continue;
        value = v;
      } else {
        const present = entry.cols.map((c) => c.metric)
          .filter((m) => typeof counters[m] === 'number' && counters[m] > 0);
        if (!present.length) continue; // WOM does not rank them here
        value = present.reduce((sum, m) => sum + counters[m], 0);
      }
      let sub = null;
      if (page) {
        const c = lbClogPage(rsn, page[0], page[1]);
        sub = c ? `${c.obtained} / ${c.total} clog` : 'no clog';
      }
      rows.push({
        name: rsn, badge: lbBadgeFor(rsn, s.accountType), sub,
        value, valueText: `${fmtNum(value)} KC`,
      });
    }
    rows.sort((a, b) => b.value - a.value);
    const title = vi != null ? vInfo.titles[vi]
      : vInfo ? (vInfo.totalTitle || `${entry.name} Total`) : entry.name;
    return { title, unit: 'KC', rows };
  }
  if (st.v === 'clogs') {
    if (!st.k || st.k === 'total') {
      for (const rsn of names) {
        const s = lbStats(rsn);
        const c = lbClogTotal(rsn);
        if (!c) continue;
        rows.push({
          name: rsn, badge: lbBadgeFor(rsn, s ? s.accountType : null),
          value: c.obtained, valueText: `${fmtNum(c.obtained)} / ${fmtNum(c.total)}`,
          frac: c.total ? c.obtained / c.total : 0,
        });
      }
      rows.sort((a, b) => b.value - a.value);
      return { title: 'Collection Log', unit: 'items', rows };
    }
    const tab = (Object.values(CLOG_PAGES).find((p) => p[1] === st.k) || [])[0];
    if (!tab) return { title: st.k, unit: 'items', rows: [] };
    for (const rsn of names) {
      const s = lbStats(rsn);
      const c = lbClogPage(rsn, tab, st.k);
      if (!c) continue;
      rows.push({
        name: rsn, badge: lbBadgeFor(rsn, s ? s.accountType : null),
        value: c.obtained, valueText: `${fmtNum(c.obtained)} / ${fmtNum(c.total)}`,
        frac: c.total ? c.obtained / c.total : 0,
      });
    }
    rows.sort((a, b) => b.value - a.value);
    return { title: st.k, unit: 'items', rows };
  }
  if (st.v === 'driest') {
    // Each member's single driest drop, from the profile luck
    // sweep (data/profile-luck-units.json). Driest first: the
    // value is dryness, so the board sorts like the others.
    let units = {};
    // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
    const parsedUnits = require('../store').loadJsonPlain(
      path.join(__dirname, '..', '..', 'data', 'profile-luck-units.json'), () => null);
    if (parsedUnits && typeof parsedUnits === 'object') units = parsedUnits;
    const ord = (n) => {
      if (n % 100 >= 10 && n % 100 <= 20) return `${n}th`;
      return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'}`;
    };
    for (const rsn of names) {
      const u = units[String(rsn).toLowerCase()];
      if (!u || typeof u.score !== 'number') continue;
      const s = lbStats(rsn);
      rows.push({
        name: rsn, badge: lbBadgeFor(rsn, s ? s.accountType : null),
        value: 100 - u.score,
        valueText: `${u.name} · ${ord(u.score)}`,
        sub: `${u.dryness}% would have this by now`,
      });
    }
    rows.sort((a, b) => b.value - a.value);
    return {
      title: 'Driest', unit: 'points',
      note: "Each member's single driest drop", rows,
    };
  }
  // gains: Wise Old Man deltas, read from the file cache the
  // gains card and the daily sync keep warm. A player with no
  // cached totals sits this board out until the next sync.
  const period = GAINS_PERIODS.includes(st.gd) ? st.gd : 'week';
  for (const rsn of names) {
    const s = lbStats(rsn);
    const tot = getGainsTotals(rsn, period);
    if (!tot) continue;
    const gain = st.gk === 'kc' ? tot.kc : tot.xp;
    if (gain <= 0) continue;
    rows.push({
      name: rsn, badge: lbBadgeFor(rsn, s ? s.accountType : null), value: gain,
      valueText: st.gk === 'kc' ? `+${fmtNum(gain)} KC` : `+${fmtNum(gain)} XP`,
    });
  }
  rows.sort((a, b) => b.value - a.value);
  return {
    title: st.gk === 'kc' ? 'KC Gained' : 'XP Gained',
    note: { day: 'Last 24 hours', week: 'Last 7 days', month: 'Last 30 days', year: 'Last 365 days' }[period],
    unit: st.gk === 'kc' ? 'KC' : 'XP', rows,
  };
}

function lbVariantRow(st) {
  const entry = kcEntry(st.k || '');
  const info = entry && lbVariantInfo(entry);
  if (!info) return null;
  const enc = lbEncode(st);
  const mk = (sel, label) => {
    const active = sel === '-' ? st.var == null : st.var === parseInt(sel, 10);
    return new ButtonBuilder()
      .setCustomId(`lbvar:${sel}:${enc}`)
      .setLabel(label)
      .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .setDisabled(active);
  };
  return new ActionRowBuilder().addComponents(
    mk('-', 'Total'), ...info.labels.map((l, i) => mk(String(i), l)));
}

function lbComponents(st, pages, scoped = false) {
  // A board entered from a card is scoped to that card's boss:
  // its variant toggle and nothing else. The
  // caller's return row is appended on top of these.
  if (scoped) {
    if (st.v !== 'pvm') return [];
    const vr = lbVariantRow(st);
    return vr ? [vr] : [];
  }
  const enc = lbEncode(st);
  const tabBtn = (v, label) => new ButtonBuilder()
    .setCustomId(`lbtab:${v}:${enc}`)
    .setLabel(label)
    .setStyle(st.v === v ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(st.v === v);
  const rows = [new ActionRowBuilder().addComponents(
    tabBtn('overall', 'Overall'), tabBtn('pvm', 'PvM'), tabBtn('skills', 'Skills'),
    tabBtn('clogs', 'Clogs'), tabBtn('gains', 'Gains')),
    new ActionRowBuilder().addComponents(
      tabBtn('driest', 'Driest'), tabBtn('roster', 'Roster'),
      new ButtonBuilder().setCustomId(`lbprof:${enc}`).setLabel('Open profile').setStyle(ButtonStyle.Secondary))];
  if (st.v === 'pvm') {
    const vr = lbVariantRow(st);
    if (vr) rows.push(vr);
  }
  if (st.v === 'pvm') {
    const catalog = bossCatalog();
    if (!st.cat || !catalog.byCat[st.cat]) {
      const cats = CMP_CATEGORIES.filter((c) => catalog.byCat[c.id].length);
      if (cats.length) {
        rows.push(new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`lbpick:${enc}`)
            .setPlaceholder('Pick a category')
            .addOptions(cats.map((c) => ({ label: c.label, value: `cat:${c.id}` })))));
      }
    } else {
      const list = catalog.byCat[st.cat];
      const page = Math.max(0, Math.min(st.cp || 0, Math.ceil(list.length / CMP_PAGE_SIZE) - 1));
      const slice = list.slice(page * CMP_PAGE_SIZE, page * CMP_PAGE_SIZE + CMP_PAGE_SIZE);
      const options = [{ label: '← All categories', value: 'back' }];
      if (page > 0) options.push({ label: '← Previous bosses', value: `page:${page - 1}` });
      for (const o of slice) options.push({ label: String(o.name).slice(0, 100), value: o.key });
      if ((page + 1) * CMP_PAGE_SIZE < list.length) {
        options.push({ label: 'More bosses →', value: `page:${page + 1}` });
      }
      const catLabel = (CMP_CATEGORIES.find((c) => c.id === st.cat) || {}).label || 'Bosses';
      rows.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`lbpick:${enc}`)
          .setPlaceholder(`Pick a boss (${catLabel})`)
          .addOptions(options)));
    }
  } else if (st.v === 'skills') {
    const options = [...SKILL_ORDER].sort((a, b) => a.localeCompare(b)).map((key) => ({
      label: key.charAt(0).toUpperCase() + key.slice(1), value: key, default: key === st.k,
    }));
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`lbpick:${enc}`)
        .setPlaceholder('Pick a skill')
        .addOptions(options.slice(0, 25))));
  } else if (st.v === 'clogs') {
    if (!st.ctab) {
      const tabs = [...new Set(Object.values(CLOG_PAGES).map((p) => p[0]))].sort();
      rows.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`lbpick:${enc}`)
          .setPlaceholder('Pick a section, or the whole log')
          .addOptions([
            { label: 'Total (whole log)', value: 'total' },
            ...tabs.map((t) => ({ label: t, value: `tab:${t}` })),
          ])));
    } else {
      const titles = [...new Set(Object.values(CLOG_PAGES)
        .filter((p) => p[0] === st.ctab).map((p) => p[1]))].sort();
      const size = 22;
      const page = Math.max(0, Math.min(st.cpg || 0, Math.ceil(titles.length / size) - 1));
      const options = [{ label: '← All sections', value: 'tabs' }];
      if (page > 0) options.push({ label: '← Previous pages', value: `pg:${page - 1}` });
      for (const t of titles.slice(page * size, page * size + size)) {
        options.push({ label: t.slice(0, 100), value: `page:${t}` });
      }
      if ((page + 1) * size < titles.length) {
        options.push({ label: 'More pages →', value: `pg:${page + 1}` });
      }
      rows.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`lbpick:${enc}`)
          .setPlaceholder(`Pick a page (${st.ctab})`)
          .addOptions(options.slice(0, 25))));
    }
  } else if (st.v === 'gains') {
    const gBtn = (what, label, active) => new ButtonBuilder()
      .setCustomId(`lbg:${what}:${enc}`)
      .setLabel(label)
      .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .setDisabled(active);
    rows.push(new ActionRowBuilder().addComponents(
      gBtn('xp', 'XP', st.gk === 'xp'), gBtn('kc', 'KC', st.gk === 'kc')));
    rows.push(new ActionRowBuilder().addComponents(
      gBtn('pd', 'Day', st.gd === 'day'), gBtn('pw', 'Week', st.gd === 'week'),
      gBtn('pm', 'Month', st.gd === 'month'), gBtn('py', 'Year', st.gd === 'year')));
  }
  if (pages > 1) {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`lbpage:prev:${enc}`).setLabel('◀ Prev')
        .setStyle(ButtonStyle.Secondary).setDisabled(st.p <= 0),
      new ButtonBuilder().setCustomId(`lbpage:noop:${enc}`)
        .setLabel(`Page ${st.p + 1} of ${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId(`lbpage:next:${enc}`).setLabel('Next ▶')
        .setStyle(ButtonStyle.Secondary).setDisabled(st.p >= pages - 1)));
  }
  return rows;
}

async function lbView(st, userId, scoped = false) {
  const board = lbBuildBoard(st, await rankedNames());
  const components = lbComponents(st, 1, scoped);
  if (board.unavailable) return { content: board.unavailable, components };
  const rows = board.rows;
  if (!rows.length) {
    return { content: 'Nobody in the clan has numbers on this board yet. Pick another board.', components };
  }
  const top = rows[0].value;
  for (const r of rows) if (r.frac == null) r.frac = top > 0 ? r.value / top : 0;
  const viewer = userId ? getRsn(userId) : null;
  if (viewer) {
    const i = rows.findIndex((r) => r.name.toLowerCase() === viewer.toLowerCase());
    if (i >= 0) {
      rows[i].mine = true;
      if (st.v !== 'roster' && i > 0 && rows[i - 1].value > rows[i].value) {
        rows[i].gap = `${fmtNum(rows[i - 1].value - rows[i].value)} ${board.unit} behind ${rows[i - 1].name}`;
      }
    }
  }
  const pages = Math.max(1, Math.ceil(rows.length / LB_PAGE_SIZE));
  st.p = Math.min(st.p || 0, pages - 1);
  const slice = rows.slice(st.p * LB_PAGE_SIZE, st.p * LB_PAGE_SIZE + LB_PAGE_SIZE);
  const card = await fetchCard('/leaderboard', {
    title: board.title, note: board.note || null, rows: slice,
    page: st.p, pages, pageSize: LB_PAGE_SIZE,
  });
  if (!card) return cardDownPlain();
  const out = {
    files: [new AttachmentBuilder(card, { name: 'leaderboard.png' })],
    components: lbComponents(st, pages, scoped),
  };
  // The full board is the /leaderboard frame; a board scoped to the
  // card it swapped in from wears that card's controls instead.
  return scoped ? out : cardFrame(LAYOUT.leaderboard, out);
}

function lbStateForArg(arg) {
  const st = lbDefaultState();
  if (!arg) return st;
  const raw = String(arg).trim();
  const q = raw.toLowerCase();
  if (q.startsWith('boss:')) {
    if (!kcEntry(q.slice(5))) return { ...st, unknown: raw.slice(5) };
    st.v = 'pvm'; st.k = q.slice(5); return st;
  }
  if (q.startsWith('skill:')) {
    if (!SKILL_ORDER.includes(q.slice(6))) return { ...st, unknown: raw.slice(6) };
    st.v = 'skills'; st.k = q.slice(6); return st;
  }
  if (q.startsWith('clog:')) { st.v = 'clogs'; st.k = raw.slice(5); return st; }
  if (q === 'clogtotal') { st.v = 'clogs'; st.k = 'total'; return st; }
  if (q === 'overall' || q === 'total xp' || q === 'xp') return st;
  if (q === 'gains' || q === 'gained') { st.v = 'gains'; return st; }
  if (q === 'roster') { st.v = 'roster'; return st; }
  if (q === 'driest' || q === 'dry' || q === 'unluckiest') { st.v = 'driest'; return st; }
  if (q === 'clog' || q === 'clogs' || q === 'collection log' || q === 'total') {
    st.v = 'clogs'; st.k = 'total'; return st;
  }
  const key = q.replace(/['’]/g, '').replace(/\s+/g, '_');
  if (kcEntry(key)) { st.v = 'pvm'; st.k = key; return st; }
  if (SKILL_ORDER.includes(key)) { st.v = 'skills'; st.k = key; return st; }
  const page = clogPageForCommand(key);
  if (page) { st.v = 'clogs'; st.k = page[1]; return st; }
  const byTitle = Object.values(CLOG_PAGES).find((p) => p[1].toLowerCase() === q);
  if (byTitle) { st.v = 'clogs'; st.k = byTitle[1]; return st; }
  return { ...st, unknown: raw };
}

async function leaderboardPayload(userId, boardArg, scoped = false) {
  // Served from cache, but it fires background warming lookups, so it
  // counts as a use like the other commands.
  if (userId) noteUse(userId, 'leaderboard');
  if (!(await rankedNames()).length) {
    return { content: 'The clan member list has not loaded yet. Try again in a few minutes.' };
  }
  const st = lbStateForArg(boardArg);
  const view = await lbView(st, userId, scoped);
  if (!st.unknown || !view.files) return view;
  return withNote(view, `There is no board called **${echoed(st.unknown)}**, so this is Total XP. Type /leaderboard and pick one from the list.`);
}

// A board swapped in from a card carries that card's return
// button on the message; a board opened from the profile hub
// carries the hub's. Find either so flips can keep it.
function findBackRow(message) {
  for (const row of (message && message.components) || []) {
    for (const comp of row.components || []) {
      const cid = comp.customId || (comp.data && comp.data.custom_id);
      if (!cid) continue;
      if (cid.startsWith('lbback:')) return { kind: 'lb', id: cid };
      if (cid.startsWith('hubback:')) {
        return { kind: 'hub', id: cid, label: comp.label || (comp.data && comp.data.label) || '← Profile card' };
      }
    }
  }
  return null;
}

function backRowFor(found) {
  if (!found) return null;
  if (found.kind === 'lb') return lbBackRow(found.id.slice('lbback:'.length));
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(found.id).setLabel(found.label).setStyle(ButtonStyle.Secondary));
}

async function lbUpdate(interaction, st) {
  // The lb return row's presence marks the board as scoped:
  // flips keep the scoped components and the return button.
  // A hub return row keeps the board unscoped instead.
  const found = findBackRow(interaction.message);
  const scoped = !!(found && found.kind === 'lb');
  await pressSwap(interaction, async () => {
    const payload = await lbView(st, interaction.user.id, scoped);
    return { ...payload, components: attachBack(payload.components || [], backRowFor(found)) };
  });
}

async function handleLeaderboardButton(interaction) {
  const parts = interaction.customId.split(':');
  const kind = parts[0];
  const st = lbDecode(parts[parts.length - 1]);
  if (kind === 'lbtab') {
    const target = parts[1];
    st.p = 0;
    if (target !== st.v) {
      st.v = target;
      st.k = target === 'pvm' ? 'zulrah'
        : target === 'skills' ? 'attack'
        : target === 'clogs' ? 'total' : null;
      st.cat = null; st.cp = 0; st.ctab = null; st.cpg = 0; st.var = null;
    }
  } else if (kind === 'lbg') {
    if (parts[1] === 'xp') st.gk = 'xp';
    else if (parts[1] === 'kc') st.gk = 'kc';
    else if (parts[1] === 'pd') st.gd = 'day';
    else if (parts[1] === 'pw') st.gd = 'week';
    else if (parts[1] === 'pm') st.gd = 'month';
    else if (parts[1] === 'py') st.gd = 'year';
    st.p = 0;
  } else if (kind === 'lbvar') {
    st.var = parts[1] === '-' ? null : (parseInt(parts[1], 10) || 0);
    st.p = 0;
  } else if (kind === 'lbpage') {
    if (parts[1] === 'prev') st.p = Math.max(0, (st.p || 0) - 1);
    else if (parts[1] === 'next') st.p = (st.p || 0) + 1;
    else return staleCardNote(interaction);
  } else return staleCardNote(interaction);
  await lbUpdate(interaction, st);
}

async function handleLeaderboardSelect(interaction) {
  const st = lbDecode(interaction.customId.split(':')[1]);
  const value = interaction.values[0];
  if (st.v === 'pvm') {
    if (value.startsWith('cat:')) { st.cat = value.slice(4); st.cp = 0; }
    else if (value === 'back') st.cat = null;
    else if (value.startsWith('page:')) st.cp = parseInt(value.slice(5), 10) || 0;
    else { st.k = value; st.p = 0; st.var = null; }
  } else if (st.v === 'skills') {
    st.k = value; st.p = 0;
  } else if (st.v === 'clogs') {
    if (value === 'total') { st.k = 'total'; st.ctab = null; st.p = 0; }
    else if (value.startsWith('tab:')) { st.ctab = value.slice(4); st.cpg = 0; }
    else if (value === 'tabs') st.ctab = null;
    else if (value.startsWith('pg:')) st.cpg = parseInt(value.slice(3), 10) || 0;
    else if (value.startsWith('page:')) { st.k = value.slice(5); st.p = 0; }
  }
  await lbUpdate(interaction, st);
}

function lbAutocompleteChoices(focused) {
  const q = String(focused || '').toLowerCase();
  const all = [
    { name: 'Total XP', value: 'overall' },
    { name: 'Collection Log (total)', value: 'clogtotal' },
    { name: 'Gains', value: 'gains' },
    { name: 'Driest', value: 'driest' },
  ];
  const catalog = bossCatalog();
  for (const list of Object.values(catalog.byCat)) {
    for (const o of list) all.push({ name: o.name, value: `boss:${o.key}` });
  }
  for (const key of SKILL_ORDER) {
    all.push({ name: key.charAt(0).toUpperCase() + key.slice(1), value: `skill:${key}` });
  }
  const titles = [...new Set(Object.values(CLOG_PAGES).map((p) => p[1]))].sort();
  for (const t of titles) all.push({ name: `${t} (collection log)`, value: `clog:${t}` });
  return all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.value.includes(q)).slice(0, 25);
}

function normName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// /pb and !pb were retired Dec 16, 2026 (full audit finding 1): PBs
// only ever came from a clan plugin sync, there is no clan plugin,
// and the pluginLive flag file never existed - every call answered
// "Personal bests are not available yet." The command, the text
// twin, the profile-hub PBs tab and the /profile tab choice are all
// gone; if PBs ever get a real source, this is rebuilt then.

// Like takeActivity, but the activity is optional: only consumes the
// leading tokens when they actually name a known activity.
function takeOptionalActivity(args) {
  if (args.length >= 2) {
    const two = `${args[0]}_${args[1]}`.toLowerCase();
    if (KC_KEYS[two]) {
      args.splice(0, 2);
      return two;
    }
  }
  const one = (args[0] || '').toLowerCase();
  if (KC_KEYS[one]) {
    args.shift();
    return one;
  }
  return null;
}

// Skill grid order, mirroring the website profile pages.
const SKILL_ORDER = [
  'attack', 'defence', 'strength', 'hitpoints', 'ranged', 'prayer',
  'magic', 'cooking', 'woodcutting', 'fletching', 'fishing',
  'firemaking', 'crafting', 'smithing', 'mining', 'herblore',
  'agility', 'thieving', 'slayer', 'farming', 'runecraft', 'hunter',
  'construction', 'sailing',
];

// Card-building core shared by skillsPayload and skillsCardAttachment.
// No gate, no cooldown. Returns { fail } (a text payload) or { card, rank };
// card is null when the card service is down.
async function buildSkillsCard(rsn) {
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch (err) {
    return { fail: { content: 'Could not reach the stats service right now. Try again in a bit.' } };
  }
  if (!st) return { fail: { content: 'Could not reach the stats service right now. Try again in a bit.' } };
  if (st.notFound) return { fail: { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` } };
  const skillsMap = st.skills || {};
  // WOM names the skill runecrafting; the display order (and the
  // website) call it runecraft.
  const SKILL_DATA_KEYS = { runecraft: 'runecrafting' };
  const skills = SKILL_ORDER.map((key) => {
    const entry = skillsMap[key] || skillsMap[SKILL_DATA_KEYS[key]];
    return {
      key,
      name: key.charAt(0).toUpperCase() + key.slice(1),
      level: entry && typeof entry.level === 'number' ? entry.level : null,
      xp: entry && typeof entry.xp === 'number' ? entry.xp : null,
    };
  });
  const overall = skillsMap.overall;
  const totalLevel = overall && typeof overall.level === 'number'
    ? overall.level
    : skills.reduce((s, sk) => s + (sk.level || 0), 0);
  const totalXp = overall && typeof overall.xp === 'number'
    ? overall.xp
    : skills.reduce((s, sk) => s + (sk.xp || 0), 0);
  // Skilling boss counts ride along as a strip under the grid.
  const SKILLING_BOSSES = [
    ['wintertodt', 'Wintertodt'],
    ['tempoross', 'Tempoross'],
    ['guardians_of_the_rift', 'Guardians of the Rift'],
    ['zalcano', 'Zalcano'],
  ];
  const skillingBosses = SKILLING_BOSSES
    .map(([metric, name]) => ({ key: metric, name, kc: st.kc ? st.kc[metric] : null }))
    .filter((b) => typeof b.kc === 'number' && b.kc > 0);
  const rank = skillRank(rsn, 'overall');
  const card = await fetchCard('/skills', {
    rsn, badge: cardBadgeFor(rsn, st ? st.accountType : null), combat: st.combat, totalLevel, totalXp, skills, skillingBosses, rank,
  });
  return { card, rank };
}

// Gate-free skills card for the approval path: an AttachmentBuilder for
// the card PNG, or null on any failure. Never throws, never notes a use.
async function skillsCardAttachment(rsn) {
  try {
    if (!rsn) return null;
    const r = await buildSkillsCard(rsn);
    if (r.fail || !r.card) return null;
    return new AttachmentBuilder(r.card, { name: 'skills.png' });
  } catch {
    return null;
  }
}


// The six raid boxes on the PvM card, in the order the owner ruled
// (Nov 28, 2026): split by mode, never summed. The ToB box
// carries a +N HMT line only when the player has hard mode kills.
const PVM_RAIDS = [
  { metric: 'chambers_of_xeric', label: 'COX' },
  { metric: 'chambers_of_xeric_challenge_mode', label: 'COX CM' },
  { metric: 'theatre_of_blood', label: 'TOB', hmtMetric: 'theatre_of_blood_hard_mode' },
  { metric: 'tombs_of_amascut', label: 'TOA NORMAL' },
  { metric: 'tombs_of_amascut_expert', label: 'TOA EXPERT' },
  { metric: 'the_fractured_archive', label: 'TFA' },
];

// Pure data builder for the PvM card: the top 5 bosses from the
// compare catalog's boss universe (no raids, no minigame scores,
// folded pairs summed) plus the six raid boxes. Split out from
// the fetch so the tests can drive it without the network.
function pvmCardData(rsn, st) {
  const kc = (st && st.kc) || {};
  const byMetric = new Map();
  for (const key of Object.keys(KC_KEYS)) {
    if (CMP_RAID_MEMBER_KEYS.has(key)) continue;
    if (CMP_COMBINED_EXTRA_KEYS.has(key)) continue;
    const entry = kcEntry(key);
    if (!entry || !entry.cols || !entry.cols.length) continue;
    const variantKey = key === 'cg' || /(_expert|_cm|_hard)$/.test(key);
    const col = entry.cols.length > 1 && variantKey
      ? entry.cols[entry.cols.length - 1] : entry.cols[0];
    if (byMetric.has(col.metric)) continue;
    if (NON_KC_SCORES.has(col.metric)) continue;
    if (RAID_METRICS.includes(col.metric)) continue;
    const n = kc[col.metric];
    if (typeof n === 'number' && n > 0) {
      byMetric.set(col.metric, { key: col.metric, name: entry.name, kc: n });
    }
  }
  for (const r of CMP_COMBINED_EXTRA) {
    const entry = kcEntry(r.key);
    if (!entry || !entry.cols || !entry.cols.length) continue;
    let total = 0;
    for (const col of entry.cols) {
      const n = kc[col.metric];
      if (typeof n === 'number' && n > 0) total += n;
    }
    if (total > 0) {
      const base = CMP_COMBINED_BASE_METRIC[r.key] || entry.cols[0].metric;
      byMetric.set(base, { key: base, name: r.name, kc: total });
    }
  }
  const topBosses = [...byMetric.values()]
    .sort((a, b) => b.kc - a.kc || String(a.name).localeCompare(String(b.name)))
    .slice(0, 5);
  const raids = PVM_RAIDS.map((r) => {
    const n = kc[r.metric];
    const out = { key: r.metric, label: r.label, kc: typeof n === 'number' && n > 0 ? n : 0 };
    if (r.hmtMetric) {
      const h = kc[r.hmtMetric];
      if (typeof h === 'number' && h > 0) out.sub = `+${h.toLocaleString('en-US')} HMT`;
    }
    return out;
  });
  return { rsn, badge: cardBadgeFor(rsn, st ? st.accountType : null), topBosses, raids };
}

// Card-building core for the PvM card, same shape as
// buildSkillsCard: { fail } or { card }; card is null when the
// card service is down.
async function buildPvmCard(rsn) {
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch (err) {
    return { fail: { content: 'Could not reach the stats service right now. Try again in a bit.' } };
  }
  if (!st) return { fail: { content: 'Could not reach the stats service right now. Try again in a bit.' } };
  if (st.notFound) return { fail: { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` } };
  const card = await fetchCard('/pvm', pvmCardData(rsn, st));
  return { card };
}

// Gate-free PvM card for the application path: an
// AttachmentBuilder for the card PNG, or null on any failure.
// Never throws, never notes a use.
async function pvmCardAttachment(rsn) {
  try {
    if (!rsn) return null;
    const r = await buildPvmCard(rsn);
    if (r.fail || !r.card) return null;
    return new AttachmentBuilder(r.card, { name: 'pvm.png' });
  } catch {
    return null;
  }
}

// !skills: the full skill grid from Wise Old Man, same numbers the
// website profile pages show.
async function skillsPayload(rsn, userId) {
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  if (userId) noteUse(userId, 'skills'); // a real lookup fires: start the cooldown
  const { fail, card, rank } = await buildSkillsCard(rsn);
  if (fail) return fail;
  if (card) {
    return cardFrame(LAYOUT.skills, withProfileButton({
      files: [new AttachmentBuilder(card, { name: 'skills.png' })],
      components: rank ? [lbSwapRow('overall', `skills:${rsn.replace(/ /g, '_')}`)] : [],
    }, 'skills', '-', rsn), { RSN: encName(rsn) });
  }
  return cardDownPlain();
}

// !skills <skill> [name]: the solo single-skill card.
// Same sections the compare inspect shows, one
// player: level, XP and clan rank tiles, the skill's pet, and
// its collection log pages as tile strips, scored where the
// game gives a counter.
const SKILL_ALIASES = { rc: 'runecraft', runecrafting: 'runecraft', hp: 'hitpoints' };

function takeSkill(args) {
  if (!args || !args.length) return null;
  const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  const tries = [];
  if (args.length > 1) tries.push([fold(args[0] + args[1]), args.slice(2)]);
  tries.push([fold(args[0]), args.slice(1)]);
  for (const [cand, rest] of tries) {
    if (!cand) continue;
    const key = SKILL_ALIASES[cand] || (SKILL_ORDER.includes(cand) ? cand : null);
    if (key) return { skill: key, rest };
  }
  return null;
}

async function skillPayload(rsn, skillKey, userId) {
  const gate = await ownAccountGate(userId, rsn);
  if (gate) return gate;
  if (userId) noteUse(userId, 'skills');
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch (err) {
    return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  }
  if (!st) return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  if (st.notFound) return { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` };
  const dataKey = skillKey === 'runecraft' ? 'runecrafting' : skillKey;
  const sk = (st.skills || {})[dataKey] || {};
  const counters = countersFor(st, rsn);
  const pageList = SKILL_CLOG_PAGES[skillKey] || [];
  const sections = [];
  for (const [tab, title] of pageList) {
    let res = null;
    try { res = await getClogPageWithItems(rsn, tab, title); } catch { res = null; }
    if (!res || res.notFound) continue;
    const scores = itemLuckScores(counters, res.items || []);
    const items = await Promise.all((res.items || []).map(async (it) => ({
      name: it.name,
      has: (it.quantity || 0) > 0,
      qty: it.quantity || 0,
      score: scores[it.id] != null ? scores[it.id] : null,
      icon: await petIconB64(it.id, it.name),
    })));
    const lk = luckForPage(counters,
      (res.items || []).map((it) => ({ id: it.id, qty: it.quantity || 0 })));
    sections.push({
      title, got: res.obtained, total: res.total, items,
      luckLine: lk ? `Luck: ${lk.word}${lk.dry ? ` · Driest item: ${lk.dry}` : ''}` : null,
    });
  }
  // The skill has pages but none are synced, and the player has
  // no RuneProfile profile at all: explain syncing instead of
  // posting an empty card.
  if (pageList.length && !sections.length) {
    const total = await getClogTotal(rsn).catch(() => null);
    if (!total || total.notFound) return { content: noProfileText(rsn, userId) };
  }
  let pets = [];
  const petNames = SKILL_PETS[skillKey] || [];
  if (petNames.length) {
    const all = await allPetsItems(rsn);
    if (all) {
      pets = [];
      for (const nm of petNames) {
        const it = all.find((x) => x.name === nm);
        pets.push({
          name: nm,
          has: !!(it && (it.quantity || 0) > 0),
          qty: it ? (it.quantity || 0) : 0,
          icon: it ? await petIconB64(it.id, it.name) : null,
        });
      }
    }
  }
  const rank = skillRank(rsn, skillKey);
  const card = await fetchCard('/skill', {
    rsn,
    skillName: skillKey.charAt(0).toUpperCase() + skillKey.slice(1),
    skillKey,
    badge: cardBadgeFor(rsn, st ? st.accountType : null),
    level: typeof sk.level === 'number' ? sk.level : null,
    xp: typeof sk.xp === 'number' ? sk.xp : null,
    rank, pets, sections,
    noSections: !pageList.length,
  });
  if (card) {
    return withProfileButton({
      files: [new AttachmentBuilder(card, { name: 'skill.png' })],
      components: rank ? [lbSwapRow(`skill:${skillKey}`, `skill:${skillKey}:${rsn.replace(/ /g, '_')}`)] : [],
    }, 'skills', skillKey, rsn);
  }
  return cardDownPlain();
}

async function handleSkillsCommand(message, args) {
  const cd = checkCooldown(message.author.id, 'skills');
  if (cd.wait) { if (cd.notify) await message.reply(cooldownText(cd.wait)).catch(() => {}); return; }
  const sk = takeSkill(args);
  if (sk) {
    const { rsn, error, payload } = resolveName(sk.rest, message.author.id);
    if (error) { await message.reply(error).catch(() => {}); return; }
    if (payload) { await message.reply(payload).catch(() => {}); return; }
    await replyPayload(message, rsn, skillPayload(rsn, sk.skill, message.author.id));
    return;
  }
  const { rsn, error, payload } = resolveName(args, message.author.id);
  if (error) { await message.reply(error).catch(() => {}); return; }
  if (payload) { await message.reply(payload).catch(() => {}); return; }
  await replyPayload(message, rsn, skillsPayload(rsn, message.author.id));
}

// !total / /total (Nov 26, 2026): the game's own skills tab, drawn by
// the card service's baked panel renderer. Levels go in skills-tab
// row-major order (three columns, eight rows) using WOM skill keys.
// No account-type gate: the panel carries no badge.
const TOTAL_TAB_ORDER = [
  'attack', 'hitpoints', 'mining', 'strength', 'agility', 'smithing',
  'defence', 'herblore', 'fishing', 'ranged', 'thieving', 'cooking',
  'prayer', 'crafting', 'firemaking', 'magic', 'fletching', 'woodcutting',
  'runecrafting', 'slayer', 'farming', 'construction', 'hunter', 'sailing',
];

async function totalPayload(rsn, userId) {
  if (userId) noteUse(userId, 'total'); // a real lookup fires: start the cooldown
  await ensureSynced(rsn);
  let st;
  try {
    st = await getStats(rsn);
  } catch (err) {
    return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  }
  if (!st) return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  if (st.notFound) return { content: `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.` };
  const skillsMap = st.skills || {};
  const levels = TOTAL_TAB_ORDER.map((key) => {
    const entry = skillsMap[key];
    const lv = entry && typeof entry.level === 'number' ? Math.round(entry.level) : 1;
    return Math.min(99, Math.max(1, lv));
  });
  const overall = skillsMap.overall;
  const total = overall && typeof overall.level === 'number' && overall.level > 0
    ? overall.level
    : levels.reduce((s, lv) => s + lv, 0);
  const card = await fetchCard('/total', { levels, total });
  if (card) {
    return cardFrame(LAYOUT.total, withProfileButton({ files: [new AttachmentBuilder(card, { name: 'total.png' })] }, 'skills', '-', rsn),
      { RSN: encName(rsn) });
  }
  return cardDownPlain();
}

async function handleTotalCommand(message, args) {
  const cd = checkCooldown(message.author.id, 'total');
  if (cd.wait) { if (cd.notify) await message.reply(cooldownText(cd.wait)).catch(() => {}); return; }
  const { rsn, error, payload } = resolveName(args, message.author.id);
  if (error) { await message.reply(error).catch(() => {}); return; }
  if (payload) { await message.reply(payload).catch(() => {}); return; }
  await replyPayload(message, rsn, totalPayload(rsn, message.author.id));
}

// ---- Compare (added Oct 31, 2026) -----------------------------------
// !compare in three shapes: overall versus, skills diff, and boss
// head-to-head. Everything reads the same cached WOM + RuneProfile
// data as the other commands.
const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : '-');

// WOM activity scores that live in the kc map but are not kill
// counts (Colosseum Glory, PvP Arena, clue completions, the
// collection log count itself). Total KC sums real kills only.
const NON_KC_SCORES = new Set([
  'league_points', 'bounty_hunter_hunter', 'bounty_hunter_rogue',
  'bounty_hunter_hunter_hardcore', 'bounty_hunter_rogue_hardcore',
  'clue_scrolls_all', 'clue_scrolls_beginner', 'clue_scrolls_easy',
  'clue_scrolls_medium', 'clue_scrolls_hard', 'clue_scrolls_elite',
  'clue_scrolls_master', 'last_man_standing', 'pvp_arena',
  'soul_wars_zeal', 'colosseum_glory', 'collections_logged',
]);

// Why a pair cannot be compared, or null when it can: a name Wise Old
// Man does not know, or no answer from the stats service. Every view
// asks here, so a misspelled name reads the same in all of them.
function comparePairProblem(aName, bName, a, b) {
  for (const [name, st] of [[aName, a], [bName, b]]) {
    if (st && st.notFound) return { content: `Could not find the RuneScape name **${name}**. Check the spelling and try again.` };
  }
  if (!a || !b) return { content: 'Could not reach the stats service right now. Try again in a bit.' };
  return null;
}

async function compareSnapshot(rsn) {
  const st = await getStats(rsn);
  if (!st || st.notFound) return { st };
  const skillsMap = st.skills || {};
  const SKILL_DATA_KEYS = { runecraft: 'runecrafting' };
  const skills = SKILL_ORDER.map((key) => {
    const entry = skillsMap[key] || skillsMap[SKILL_DATA_KEYS[key]];
    return {
      key,
      name: key.charAt(0).toUpperCase() + key.slice(1),
      level: entry && typeof entry.level === 'number' ? entry.level : null,
      xp: entry && typeof entry.xp === 'number' ? entry.xp : null,
    };
  });
  const overall = skillsMap.overall;
  const totalLevel = overall && typeof overall.level === 'number'
    ? overall.level : skills.reduce((s, sk) => s + (sk.level || 0), 0);
  const totalXp = overall && typeof overall.xp === 'number'
    ? overall.xp : skills.reduce((s, sk) => s + (sk.xp || 0), 0);
  const totalKc = Object.entries(st.kc || {}).reduce(
    (s, [k, v]) => s + (typeof v === 'number' && !NON_KC_SCORES.has(k) ? v : 0), 0);
  const n99 = skills.filter((sk) => sk.level === 99).length;
  return { st, skills, totalLevel, totalXp, totalKc, combat: st.combat, n99 };
}

function skillsLed(aSkills, bSkills) {
  let a = 0, b = 0;
  const cells = aSkills.map((sk, i) => {
    const o = bSkills[i];
    let winner = 'tie';
    if (sk.level != null && o.level != null) {
      if (sk.level !== o.level) winner = sk.level > o.level ? 'a' : 'b';
      else if ((sk.xp || 0) !== (o.xp || 0)) winner = (sk.xp || 0) > (o.xp || 0) ? 'a' : 'b';
    }
    if (winner === 'a') a += 1;
    if (winner === 'b') b += 1;
    let gap = '';
    if (winner !== 'tie') {
      const lead = winner === 'a' ? sk : o;
      const trail = winner === 'a' ? o : sk;
      if (lead.level !== trail.level) gap = `+${Math.abs(lead.level - trail.level)} lvl`;
      else gap = `+${abbrXp(Math.abs((lead.xp || 0) - (trail.xp || 0)))} xp`;
    } else if (sk.level != null) gap = 'tied';
    return { key: sk.key, name: sk.name, aLevel: sk.level, bLevel: o.level, winner, gap };
  });
  return { a, b, cells };
}

function abbrXp(n) {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return `${n}`;
}

async function compareOverallPayload(aName, bName, userId, ownerId, ui = {}) {
  if (userId) noteUse(userId, 'compare');
  await Promise.all([ensureSynced(aName), ensureSynced(bName)]);
  const [sa, sb] = await Promise.all([aName, bName].map((n) => compareSnapshot(n).catch(() => ({ st: null }))));
  const problem = comparePairProblem(aName, bName, sa.st, sb.st);
  if (problem) return problem;
  const [clogA, clogB] = await Promise.all([
    getClogTotal(aName).catch(() => null), getClogTotal(bName).catch(() => null),
  ]);
  const led = skillsLed(sa.skills, sb.skills);
  const win = (x, y) => (x == null || y == null || x === y ? 'tie' : x > y ? 'a' : 'b');
  const rows = [
    { label: 'Total level', aText: fmt(sa.totalLevel), bText: fmt(sb.totalLevel), winner: win(sa.totalLevel, sb.totalLevel) },
    { label: 'Total XP', aText: fmt(sa.totalXp), bText: fmt(sb.totalXp), winner: win(sa.totalXp, sb.totalXp) },
    { label: 'Combat', aText: fmt(sa.combat), bText: fmt(sb.combat), winner: win(sa.combat, sb.combat) },
    { label: '99s', aText: fmt(sa.n99), bText: fmt(sb.n99), winner: win(sa.n99, sb.n99) },
    {
      label: 'Collection log',
      aText: clogA && !clogA.notFound ? `${fmt(clogA.obtained)} / ${fmt(clogA.total)}` : '-',
      bText: clogB && !clogB.notFound ? `${fmt(clogB.obtained)} / ${fmt(clogB.total)}` : '-',
      winner: win(clogA && !clogA.notFound ? clogA.obtained : null, clogB && !clogB.notFound ? clogB.obtained : null),
    },
    { label: 'Total KC', aText: fmt(sa.totalKc), bText: fmt(sb.totalKc), winner: win(sa.totalKc, sb.totalKc) },
    { label: 'Skills led', aText: `${led.a}`, bText: `${led.b}`, winner: win(led.a, led.b) },
  ];
  const wa = rows.filter((r) => r.winner === 'a').length;
  const wb = rows.filter((r) => r.winner === 'b').length;
  // The score always reads in card order (player A first, player B
  // second), whichever side leads.
  const tally = wa === wb ? `ALL SQUARE AT ${wa} - ${wb}`
    : `${(wa > wb ? aName : bName).toUpperCase()} LEADS ${wa} - ${wb}`;
  const card = await fetchCard('/compare', { a: { rsn: aName, badge: cardBadgeFor(aName, sa && sa.st ? sa.st.accountType : null) }, b: { rsn: bName, badge: cardBadgeFor(bName, sb && sb.st ? sb.st.accountType : null) }, rows, tally });
  const components = await compareComponents('overall', aName, bName, ui.bossKey || null, ownerId ?? userId, ui);
  if (card) {
    return cardFrame(LAYOUT.compare, { files: [new AttachmentBuilder(card, { name: 'compare.png' })], components },
      { Pair: encodePair(aName, bName, ownerId ?? userId), RSN: encName(aName), 'RSN B': encName(bName) });
  }
  const tallyLine = wa === wb ? `All square at ${wa} - ${wb}` : `${wa > wb ? aName : bName} leads ${wa} - ${wb}`;
  return { content: `**${aName}** vs **${bName}** - ${tallyLine}. The card service is down right now.`, components };
}

// Which collection log pages belong to a skill, for the single-
// skill inspect card (mapping set Oct 31, 2026): the skill's
// own pages plus its skilling boss. Pages are [tab, title] in
// RuneProfile terms. Scored pages (single KC counter) also get a
// luck line via SKILL_SECTION_METRIC.
const SKILL_CLOG_PAGES = {
  woodcutting: [['Other', 'Forestry'], ['Minigames', 'Temple Trekking']],
  fletching: [['Minigames', 'Vale Totems']],
  agility: [['Other', 'Rooftop Agility'], ['Minigames', 'Hallowed Sepulchre'], ['Other', 'Colossal Wyrm Agility'], ['Minigames', 'Brimhaven Agility Arena']],
  firemaking: [['Bosses', 'Wintertodt'], ['Minigames', "Shades of Mort'ton"]],
  fishing: [['Bosses', 'Tempoross'], ['Minigames', 'Fishing Trawler'], ['Other', 'Aerial Fishing']],
  runecraft: [['Minigames', 'Guardians of the Rift']],
  mining: [['Bosses', 'Zalcano'], ['Other', 'Motherlode Mine'], ['Minigames', 'Volcanic Mine'], ['Other', 'Shooting Stars']],
  slayer: [['Other', 'Slayer']],
  farming: [['Minigames', 'Tithe Farm'], ['Bosses', 'Hespori']],
  hunter: [['Other', 'Hunter Guild'], ['Other', 'Chompy Bird Hunting']],
  sailing: [['Minigames', 'Barracuda Trials'], ['Other', 'Ocean Encounters'], ['Other', 'Sea Treasures'], ['Other', 'Sailing Miscellaneous'], ['Other', 'Boat Paints']],
  magic: [['Minigames', 'Magic Training Arena']],
  cooking: [['Minigames', 'Gnome Restaurant']],
  thieving: [['Minigames', "Rogues' Den"]],
  herblore: [['Minigames', 'Mastering Mixology']],
  construction: [['Minigames', 'Mahogany Homes']],
  smithing: [['Minigames', "Giants' Foundry"]],
};
const SKILL_SECTION_METRIC = { Wintertodt: 'wintertodt', Tempoross: 'tempoross', Zalcano: 'zalcano' };

// Cache-only clog page read for the compare inspect build:
// serves whatever the cache holds, stale included, so the build
// never waits on the RuneProfile request queue. A page with no
// cache entry at all gets a background fetch (not awaited) so a
// later look can show it.
function cachedPage(rsn, tab, title) {
  const hit = getCachedClogPageItems(rsn, tab, title);
  if (hit) return hit;
  getClogPageWithItems(rsn, tab, title)
    .catch((e) => console.error('[showoff] clog background fetch failed:', e.message));
  return null;
}

// Draft 3 skill sections: paired
// per page, only the items the two players differ on, plus how
// many they share. Scored skilling-boss pages keep a compact
// luck-words line (the full luck % treatment lives on boss
// cards). Never throws.
async function skillDiffSections(aName, bName, skillKey, kcMapA, kcMapB) {
  const out = [];
  for (const [tab, title] of SKILL_CLOG_PAGES[skillKey] || []) {
    try {
      const ra = cachedPage(aName, tab, title);
      const rb = cachedPage(bName, tab, title);
      const okA = !!(ra && !ra.notFound);
      const okB = !!(rb && !rb.notFound);
      if (!okA && !okB) continue;
      const itemsA = new Map((okA ? ra.items || [] : []).map((it) => [it.id, it]));
      const itemsB = new Map((okB ? rb.items || [] : []).map((it) => [it.id, it]));
      const ids = [...new Set([...itemsA.keys(), ...itemsB.keys()])];
      const diffs = [];
      let shared = 0;
      for (const id of ids) {
        const ia = itemsA.get(id);
        const ib = itemsB.get(id);
        const ha = !!ia && (ia.quantity || 0) > 0;
        const hb = !!ib && (ib.quantity || 0) > 0;
        if (ha && hb) { shared++; continue; }
        if (ha === hb) continue;
        const ref = ia || ib;
        diffs.push({
          name: ref.name, aHas: ha, bHas: hb,
          icon: await petIconB64(ref.id, ref.name),
        });
      }
      diffs.sort((x, y) => String(x.name).localeCompare(String(y.name)));
      const metric = SKILL_SECTION_METRIC[title] || null;
      let luckLine = null;
      if (metric) {
        const parts = [];
        const pageItems = (res) => (res.items || []).map((it) => ({ id: it.id, qty: it.quantity || 0 }));
        const la = okA ? luckForPage({ ...(kcMapA || {}), ...pluginCountersFor(aName) }, pageItems(ra)) : null;
        const lb = okB ? luckForPage({ ...(kcMapB || {}), ...pluginCountersFor(bName) }, pageItems(rb)) : null;
        if (la) parts.push(`${aName} ${la.word}`);
        if (lb) parts.push(`${bName} ${lb.word}`);
        if (parts.length) luckLine = `Luck: ${parts.join(' · ')}`;
      }
      out.push({
        title,
        aGot: okA ? ra.obtained : 0,
        bGot: okB ? rb.obtained : 0,
        total: (okA ? ra.total : 0) || (okB ? rb.total : 0) || 0,
        diffs, shared, luckLine,
      });
    } catch { /* one missing page must not cost the card */ }
  }
  return out;
}

async function compareSkillsPayload(aName, bName, userId, ownerId, ui = {}) {
  if (userId) noteUse(userId, 'compare');
  await Promise.all([ensureSynced(aName), ensureSynced(bName)]);
  const [sa, sb] = await Promise.all([aName, bName].map((n) => compareSnapshot(n).catch(() => ({ st: null }))));
  const problem = comparePairProblem(aName, bName, sa.st, sb.st);
  if (problem) return problem;
  const picked = ui.skill && SKILL_ORDER.includes(ui.skill) ? ui.skill : null;
  if (picked) {
    // Single-skill inspect: the skill big, plus its clog sections.
    const ai = sa.skills.find((s) => s.key === picked);
    const bi = sb.skills.find((s) => s.key === picked);
    const sections = await skillDiffSections(
      aName, bName, picked, sa.st.kc, sb.st.kc);
    let leader = null;
    if (ai && bi && ai.level != null && bi.level != null) {
      if (ai.level !== bi.level) leader = ai.level > bi.level ? 'a' : 'b';
      else if ((ai.xp || 0) !== (bi.xp || 0)) leader = (ai.xp || 0) > (bi.xp || 0) ? 'a' : 'b';
    }
    const leadName = leader === 'a' ? aName : leader === 'b' ? bName : null;
    const note = !leadName ? 'Dead level.'
      : ai.level !== bi.level
        ? `${leadName} leads by ${Math.abs(ai.level - bi.level)} level${Math.abs(ai.level - bi.level) === 1 ? '' : 's'}`
        : `${leadName} leads on XP`;
    const noMap = !(picked in SKILL_CLOG_PAGES);
    let skillPets = null;
    const petNames = SKILL_PETS[picked] || [];
    if (petNames.length) {
      const petPageA = cachedPage(aName, 'Other', 'All Pets');
      const petPageB = cachedPage(bName, 'Other', 'All Pets');
      const petItemsA = petPageA ? petPageA.items : null;
      const petItemsB = petPageB ? petPageB.items : null;
      const list = [];
      for (const name of petNames) {
        const ia = (petItemsA || []).find((it) => it.name === name);
        const ib = (petItemsB || []).find((it) => it.name === name);
        if (!ia && !ib) continue;
        const ref = ia || ib;
        list.push({
          name,
          aHas: !!(ia && (ia.quantity || 0) > 0),
          bHas: !!(ib && (ib.quantity || 0) > 0),
          icon: await petIconB64(ref.id, ref.name),
        });
      }
      if (list.length) skillPets = list;
    }
    const card = await fetchCard('/compare-skill', {
      skillKey: picked, skillName: ai ? ai.name : picked,
      a: { rsn: aName, badge: cardBadgeFor(aName, sa && sa.st ? sa.st.accountType : null), level: ai ? ai.level : null, xp: ai ? ai.xp : null, rank: skillRank(aName, picked) },
      b: { rsn: bName, badge: cardBadgeFor(bName, sb && sb.st ? sb.st.accountType : null), level: bi ? bi.level : null, xp: bi ? bi.xp : null, rank: skillRank(bName, picked) },
      sections, noSections: noMap,
      noSync: !noMap && sections.length === 0,
      leader, note, pets: skillPets,
    });
    const components = withCompareBoard(
      await compareComponents('skills', aName, bName, ui.bossKey || null, ownerId ?? userId, ui),
      lbSwapRow(`skill:${picked}`, `cmpskill:${picked}:${encodePair(aName, bName, ownerId ?? userId)}`));
    if (card) return { files: [new AttachmentBuilder(card, { name: 'compare-skill.png' })], components };
    return { content: `**${ai ? ai.name : picked}** - ${aName}: ${ai ? ai.level ?? '-' : '-'} · ${bName}: ${bi ? bi.level ?? '-' : '-'}. The card service is down right now.`, components };
  }
  const led = skillsLed(sa.skills, sb.skills);
  const tied = 24 - led.a - led.b;
  const summary = `Skills led: ${aName} ${led.a} - ${led.b} ${bName}${tied ? ` · ${tied} tied` : ''}`;
  const card = await fetchCard('/compare-skills', {
    a: { rsn: aName, badge: cardBadgeFor(aName, sa && sa.st ? sa.st.accountType : null) }, b: { rsn: bName, badge: cardBadgeFor(bName, sb && sb.st ? sb.st.accountType : null) }, summary, cells: led.cells,
    highlight: null, focusLine: '',
  });
  const components = await compareComponents('skills', aName, bName, ui.bossKey || null, ownerId ?? userId, ui);
  if (card) return { files: [new AttachmentBuilder(card, { name: 'compare-skills.png' })], components };
  return { content: `${summary}. The card service is down right now.`, components };
}

// Combined raid compare (toa / cox / tob from the Raids menu):
// total KC up top, per-variant kills on each side, the difference
// per variant as the note, rank by combined total, and the raid's
// one collection log strip. Raids carry no luck score.
async function compareRaidCombinedPayload(key, entry, aName, bName, sa, sb, ownerId) {
  const raidDef = combinedDef(key);
  const bossName = raidDef ? raidDef.name : entry.name;
  const cols = entry.cols.map((c) => ({ label: raidColLabel(c), metric: c.metric }));
  // Paired bosses list the variant column first; put the base
  // boss first on the card.
  const baseMetric = CMP_COMBINED_BASE_METRIC[key];
  if (baseMetric) {
    cols.sort((x, y) => (x.metric === baseMetric ? 0 : 1)
      - (y.metric === baseMetric ? 0 : 1));
  }
  const kcOf = (stats, m) => (stats && stats.kc && typeof stats.kc[m] === 'number' ? stats.kc[m] : null);
  const totalOf = (stats) => {
    let sum = 0;
    let any = false;
    for (const c of cols) {
      const v = kcOf(stats, c.metric);
      if (v != null) { sum += v; any = true; }
    }
    return any ? sum : null;
  };
  const kcA = totalOf(sa);
  const kcB = totalOf(sb);
  const totals = new Map();
  for (const c of cols) {
    try {
      for (const row of kcStandings(c.metric)) {
        totals.set(row.name, (totals.get(row.name) || 0) + row.kc);
      }
    } catch { /* cache only */ }
  }
  const rankOf = (rsn) => {
    if (!totals.size) return null;
    const sorted = [...totals.entries()].sort((x, y) => y[1] - x[1]);
    const i = sorted.findIndex(([n]) => n === rsn.toLowerCase());
    return i >= 0 ? i + 1 : null;
  };
  const parts = [];
  for (const c of cols) {
    const va = kcOf(sa, c.metric);
    const vb = kcOf(sb, c.metric);
    if (va != null && vb != null && va !== vb) {
      parts.push(`${c.label}: ${va > vb ? aName : bName} +${fmt(Math.abs(va - vb))}`);
    } else if (va != null && vb != null) {
      parts.push(`${c.label}: tied`);
    }
  }
  const leader = kcA != null && kcB != null && kcA !== kcB ? (kcA > kcB ? 'a' : 'b') : null;
  const [ca, cb] = await Promise.all([
    bossClogLuck(aName, key, countersFor(sa, aName)),
    bossClogLuck(bName, key, countersFor(sb, bName)),
  ]);
  const sideCols = (stats) => cols.map((c) => ({ label: c.label, kc: kcOf(stats, c.metric) }));
  const card = await fetchCard('/compare-boss', {
    boss: bossName, metric: cols[0].metric,
    a: { rsn: aName, badge: cardBadgeFor(aName, sa && sa.st ? sa.st.accountType : null), kc: kcA, rank: rankOf(aName), cols: sideCols(sa), clog: ca.clog, luck: null, pets: null },
    b: { rsn: bName, badge: cardBadgeFor(bName, sb && sb.st ? sb.st.accountType : null), kc: kcB, rank: rankOf(bName), cols: sideCols(sb), clog: cb.clog, luck: null, pets: null },
    leader, note: parts.join(' · '),
  });
  let components = await compareComponents('boss', aName, bName, key, ownerId, { cat: raidDef && raidDef.cat ? raidDef.cat : 'raids', catPage: 0 });
  components = withCompareBoard(components, lbSwapRow(`boss:${key}`, `cmpboss:${key}:${encodePair(aName, bName, ownerId)}`));
  if (card) return { files: [new AttachmentBuilder(card, { name: 'compare-boss.png' })], components };
  return { content: `**${bossName}** - ${aName}: ${kcA == null ? '-' : fmt(kcA)} · ${bName}: ${kcB == null ? '-' : fmt(kcB)}${parts.length ? ` (${parts.join(' · ')})` : ''}. The card service is down right now.`, components };
}

async function compareBossPayload(key, aName, bName, userId, ownerId, ui = {}) {
  if (userId) noteUse(userId, 'compare');
  const entry = kcEntry(key);
  if (!entry) return { content: `I do not track a boss or activity called **${key}**.` };
  await Promise.all([ensureSynced(aName), ensureSynced(bName)]);
  const [sa, sb] = await Promise.all([
    getStats(aName).catch(() => null), getStats(bName).catch(() => null),
  ]);
  // Multi-column activities (raids, the Gauntlet) list the base
  // metric first and the variant second for BOTH keys, so pick the
  // column the requested key actually means: toa_expert is the
  // expert metric, cg is the corrupted column, and so on.
  const variantKey = key === 'cg' || /(_expert|_cm|_hard)$/.test(key);
  const col = entry.cols.length > 1 && variantKey
    ? entry.cols[entry.cols.length - 1] : entry.cols[0];
  const metric = col.metric;
  const bossName = key === 'cg' ? 'The Corrupted Gauntlet' : entry.name;
  let standings = null;
  try { standings = kcStandings(metric); } catch { standings = null; }
  const problem = comparePairProblem(aName, bName, sa, sb);
  if (problem) return problem;
  // Combined entries (raids from the Raids menu, plus the
  // folded Gauntlet and wilderness pairs): one card over every
  // variant column instead of a separate card per variant.
  if (combinedDef(key) && entry.cols.length > 1) {
    return compareRaidCombinedPayload(key, entry, aName, bName, sa, sb, ownerId ?? userId);
  }
  const rankOf = (rsn) => {
    if (!standings) return null;
    const i = standings.findIndex((r) => r.name === rsn.toLowerCase());
    return i >= 0 ? i + 1 : null;
  };
  const kcA = sa.kc && typeof sa.kc[metric] === 'number' ? sa.kc[metric] : null;
  const kcB = sb.kc && typeof sb.kc[metric] === 'number' ? sb.kc[metric] : null;
  const leader = kcA != null && kcB != null && kcA !== kcB ? (kcA > kcB ? 'a' : 'b') : null;
  const note = leader
    ? `${leader === 'a' ? aName : bName} leads by ${fmt(Math.abs(kcA - kcB))}`
    : kcA != null && kcA === kcB ? 'Dead level.' : '';
  const [ca, cb] = await Promise.all([
    bossClogLuck(aName, key, countersFor(sa, aName)), bossClogLuck(bName, key, countersFor(sb, bName)),
  ]);
  const card = await fetchCard('/compare-boss', {
    boss: bossName, metric,
    a: { rsn: aName, badge: cardBadgeFor(aName, sa && sa.st ? sa.st.accountType : null), kc: kcA, rank: rankOf(aName), clog: ca.clog, luck: ca.luck, pets: null },
    b: { rsn: bName, badge: cardBadgeFor(bName, sb && sb.st ? sb.st.accountType : null), kc: kcB, rank: rankOf(bName), clog: cb.clog, luck: cb.luck, pets: null },
    leader, note,
  });
  let components = await compareComponents('boss', aName, bName, key, ownerId ?? userId, { cat: ui.cat === undefined ? compareCategoryOf(key) : ui.cat, catPage: ui.catPage || 0 });
  components = withCompareBoard(components, lbSwapRow(`boss:${key}`, `cmpboss:${key}:${encodePair(aName, bName, ownerId ?? userId)}`));
  if (card) return { files: [new AttachmentBuilder(card, { name: 'compare-boss.png' })], components };
  return { content: `**${bossName}** - ${aName}: ${kcA == null ? '-' : fmt(kcA)} · ${bName}: ${kcB == null ? '-' : fmt(kcB)}${note ? ` (${note})` : ''}. The card service is down right now.`, components };
}

// ---- Boss base page: totals before a boss is picked ----
// Merged units match the website's boss pages: raid variants and
// the wilderness pairs count as one boss.
const BOSS_GROUPS = new Map([
  ['tombs_of_amascut', 'Tombs of Amascut'], ['tombs_of_amascut_expert', 'Tombs of Amascut'],
  ['chambers_of_xeric', 'Chambers of Xeric'], ['chambers_of_xeric_challenge_mode', 'Chambers of Xeric'],
  ['theatre_of_blood', 'Theatre of Blood'], ['theatre_of_blood_hard_mode', 'Theatre of Blood'],
  ['the_gauntlet', 'The Gauntlet'], ['the_corrupted_gauntlet', 'The Gauntlet'],
  ['callisto', 'Callisto and Artio'], ['artio', 'Callisto and Artio'],
  ['venenatis', 'Venenatis and Spindel'], ['spindel', 'Venenatis and Spindel'],
  ["vet'ion", "Vet'ion and Calvar'ion"], ["calvar'ion", "Vet'ion and Calvar'ion"],
]);
const RAID_METRICS = ['tombs_of_amascut', 'tombs_of_amascut_expert', 'chambers_of_xeric',
  'chambers_of_xeric_challenge_mode', 'theatre_of_blood', 'theatre_of_blood_hard_mode'];
const SKILLING_METRICS = ['wintertodt', 'tempoross', 'guardians_of_the_rift', 'zalcano'];

async function compareBossBasePayload(aName, bName, userId, ownerId, ui = {}) {
  if (userId) noteUse(userId, 'compare');
  const [sa, sb] = await Promise.all([aName, bName].map((n) => compareSnapshot(n).catch(() => ({ st: null }))));
  const problem = comparePairProblem(aName, bName, sa.st, sb.st);
  if (problem) return problem;
  const kcOf = (st, metric) => (st.kc && typeof st.kc[metric] === 'number' ? st.kc[metric] : 0);
  // One unit per boss page: dedupe metrics across activity keys,
  // then fold grouped metrics into their merged unit.
  const units = new Map();
  const seenMetrics = new Set();
  for (const key of Object.keys(KC_KEYS)) {
    const entry = kcEntry(key);
    if (!entry || !entry.cols || !entry.cols.length) continue;
    const variantKey = key === 'cg' || /(_expert|_cm|_hard)$/.test(key);
    const col = entry.cols.length > 1 && variantKey
      ? entry.cols[entry.cols.length - 1] : entry.cols[0];
    if (NON_KC_SCORES.has(col.metric)) continue;
    if (seenMetrics.has(col.metric)) continue; // alias keys share a metric
    seenMetrics.add(col.metric);
    const unit = BOSS_GROUPS.get(col.metric) || entry.name;
    if (!units.has(unit)) units.set(unit, { name: unit, a: 0, b: 0 });
    const u = units.get(unit);
    u.a += kcOf(sa.st, col.metric);
    u.b += kcOf(sb.st, col.metric);
  }
  const fought = [...units.values()].filter((u) => u.a + u.b > 0);
  const ledA = fought.filter((u) => u.a > u.b).length;
  const ledB = fought.filter((u) => u.b > u.a).length;
  const sum = (st, metrics) => metrics.reduce((s, m) => s + kcOf(st, m), 0);
  const raidA = sum(sa.st, RAID_METRICS);
  const raidB = sum(sb.st, RAID_METRICS);
  const skilA = sum(sa.st, SKILLING_METRICS);
  const skilB = sum(sb.st, SKILLING_METRICS);
  const win = (x, y) => (x === y ? 'tie' : x > y ? 'a' : 'b');
  const rows = [
    { label: 'Total KC', aText: fmt(sa.totalKc), bText: fmt(sb.totalKc), winner: win(sa.totalKc, sb.totalKc) },
    { label: 'Bosses led', aText: `${ledA}`, bText: `${ledB}`, winner: win(ledA, ledB) },
    { label: 'Raid KC', aText: fmt(raidA), bText: fmt(raidB), winner: win(raidA, raidB) },
    { label: 'Skilling boss KC', aText: fmt(skilA), bText: fmt(skilB), winner: win(skilA, skilB) },
  ];
  const top = fought
    .sort((x, y) => (y.a + y.b) - (x.a + x.b))
    .slice(0, 6)
    .map((u) => ({ name: u.name, aText: fmt(u.a), bText: fmt(u.b), winner: win(u.a, u.b) }));
  const components = await compareComponents('bossbase', aName, bName,
    ui.bossKey || null, ownerId ?? userId, ui);
  const card = await fetchCard('/compare-boss-base', {
    a: { rsn: aName }, b: { rsn: bName }, rows, top,
  });
  if (card) return { files: [new AttachmentBuilder(card, { name: 'compare-boss-base.png' })], components };
  return {
    content: `**Bosses** - ${aName}: ${fmt(sa.totalKc)} total KC · ${bName}: ${fmt(sb.totalKc)} total KC. The card service is down right now.`,
    components,
  };
}

// Splits the text-command tail into the two players. A name on its
// own means "that player vs my linked RSN"; two names need " vs ".
async function compareNames(rest, userId) {
  const parts = rest.split(/\s+vs\s+/i).map((s) => s.trim()).filter(Boolean);
  const first = resolveNameFor(userId, parts[0] || null);
  if (first.error || first.payload) return first;
  if (parts.length > 1) {
    const second = resolveNameFor(userId, parts[1]);
    if (second.error || second.payload) return second;
    const gate = await ownAccountGate(userId, first.rsn) || await ownAccountGate(userId, second.rsn);
    if (gate) return { payload: gate };
    return { a: first.rsn, b: second.rsn };
  }
  const linked = resolveNameFor(userId, null);
  if (linked.error || linked.payload) return linked;
  const gate = await ownAccountGate(userId, first.rsn) || await ownAccountGate(userId, linked.rsn);
  if (gate) return { payload: gate };
  return { a: first.rsn, b: linked.rsn };
}

async function handleCompareCommand(message, args) {
  const cd = checkCooldown(message.author.id, 'compare');
  if (cd.wait) { if (cd.notify) await message.reply(cooldownText(cd.wait)).catch(() => {}); return; }
  const joined = args.join(' ').trim();
  const usage = 'Usage: `!compare <name>` (vs your linked RSN), `!compare <name> vs <name>`, `!compare skills <name> vs <name>`, or `!compare <boss> <name> vs <name>`.';
  if (!joined) { await message.reply(usage).catch(() => {}); return; }
  const uid = message.author.id;
  if (/^skills\s+/i.test(joined)) {
    const names = await compareNames(joined.replace(/^skills\s+/i, ''), uid);
    if (names.error) { await message.reply(names.error).catch(() => {}); return; }
    if (names.payload) { await message.reply(names.payload).catch(() => {}); return; }
    if (normName(names.a) === normName(names.b)) { await message.reply('Pick two different players to compare.').catch(() => {}); return; }
    await replyPayload(message, [names.a, names.b], compareSkillsPayload(names.a, names.b, uid));
    return;
  }
  const tokens = joined.split(/\s+/);
  const actKey = takeOptionalActivity(tokens);
  if (actKey && tokens.length) {
    const names = await compareNames(tokens.join(' '), uid);
    if (names.error) { await message.reply(names.error).catch(() => {}); return; }
    if (names.payload) { await message.reply(names.payload).catch(() => {}); return; }
    if (normName(names.a) === normName(names.b)) { await message.reply('Pick two different players to compare.').catch(() => {}); return; }
    await replyPayload(message, [names.a, names.b], compareBossPayload(actKey, names.a, names.b, uid));
    return;
  }
  const names = await compareNames(joined, uid);
  if (names.error) { await message.reply(names.error).catch(() => {}); return; }
  if (names.payload) { await message.reply(names.payload).catch(() => {}); return; }
  if (normName(names.a) === normName(names.b)) { await message.reply('Pick two different players to compare.').catch(() => {}); return; }
  await replyPayload(message, [names.a, names.b], compareOverallPayload(names.a, names.b, uid));
}

async function handleLeaderboardCommand(message, args) {
  const cd = checkCooldown(message.author.id, 'leaderboard');
  if (cd.wait) { if (cd.notify) await message.reply(cooldownText(cd.wait)).catch(() => {}); return; }
  await message.reply(await leaderboardPayload(message.author.id, (args || []).join(' '))).catch(() => {});
}

// ---- slash commands (same payloads as the !-commands) --------------------
function resolveNameFor(userId, named) {
  if (named && String(named).trim()) {
    const name = String(named).trim().replace(/\s+/g, ' ');
    if (!RSN_RE.test(name)) return { error: 'That name has characters RuneScape does not allow. Try again.' };
    return { rsn: name };
  }
  const linked = getRsn(userId);
  if (!linked) return { payload: unlinkedPayload() };
  return { rsn: linked };
}

async function slashReply(interaction, payloadPromise, names = []) {
  const deferred = await interaction.deferReply().then(() => true).catch((e) => {
    console.error('[slashReply] defer failed:', e && e.message);
    return false;
  });
  // First look at a name: say so while the sync runs, the same line
  // the typed commands give. The card replaces it below.
  const cold = deferred ? names.find((n) => n && isCold(n)) : null;
  if (cold) await interaction.editReply({ content: loadingText(cold) }).catch(() => {});
  // A thunk defers the payload build itself until after the
  // defer lands, so a heavy build can never starve the
  // interaction's 3-second acknowledgement window.
  const buildStarted = Date.now();
  const payload = await (typeof payloadPromise === 'function'
    ? payloadPromise() : payloadPromise);
  const buildMs = Date.now() - buildStarted;
  if (buildMs > 2500) {
    console.error(`[slashReply] Slow build: /${interaction.commandName} took ${buildMs}ms`);
  }
  // Defer failed (usually an expired interaction): editReply would fail
  // too, so bail instead of answering into the void.
  if (!deferred) return;
  // A new-style payload (Surface 15) never takes a content field
  // beside its flag; the cold path's loading line is cleared by the
  // container edit itself. The /profile payloads carry a local
  // content mirror (read by the hub shell before posting), so the
  // mirror comes off at this door: the live API rejects the pairing.
  const out = payload && payload.flags ? hubMsg(payload) : payload;
  await interaction.editReply(cold && !(payload && payload.flags) ? { ...out, content: out.content || '' } : out).catch((e) => {
    console.error('[slashReply] edit failed:', e && e.message);
  });
}

// Returns true when the interaction was answered with a cooldown notice.
// Check only: the cooldown starts inside the payload builders, when the
// lookup actually fires.
async function slashCooldown(interaction, family) {
  const cd = checkCooldown(interaction.user.id, family);
  if (!cd.wait) return false;
  await interaction.reply({ content: cooldownText(cd.wait), ephemeral: true }).catch(() => {});
  return true;
}

// Slash activity options use autocomplete, not fixed choices: the full
// kc and clog lists are far past Discord's 25-choice cap. Choices are
// { name, value } pairs filtered by what the member has typed.
function kcAutocompleteChoices(focused) {
  const q = String(focused || '').toLowerCase();
  // One row per boss: variant singles (ToA Expert, CoX CM,
  // Hard Mode ToB) fold into the combined card's row, and alias
  // keys share a row under the boss's plain name.
  const seen = new Set();
  const all = [];
  for (const [value] of Object.entries(KC_KEYS)) {
    const entry = kcEntry(value);
    if (!entry) continue;
    const name = String(entry.name)
      .replace(/^Hard Mode /, '')
      .replace(/ (Normal|Expert|CM|Challenge Mode)$/, '');
    if (seen.has(name)) continue;
    seen.add(name);
    all.push({ name, value });
  }
  return all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.value.includes(q)).slice(0, 25);
}

function skillAutocompleteChoices(focused) {
  const q = String(focused || '').toLowerCase();
  return SKILL_ORDER
    .map((key) => ({ name: key.charAt(0).toUpperCase() + key.slice(1), value: key }))
    .filter((c) => !q || c.name.toLowerCase().includes(q) || c.value.includes(q))
    .slice(0, 25);
}

function clogAutocompleteChoices(focused) {
  const q = String(focused || '').toLowerCase();
  const seen = new Set();
  const all = [{ name: 'Total (whole log)', value: 'total' },
    { name: 'Clue Scrolls (all tiers)', value: 'clues' }];
  for (const [value, page] of Object.entries(CLOG_PAGES)) {
    if (seen.has(page[1])) continue; // aliases share one dropdown row
    seen.add(page[1]);
    all.push({ name: page[1], value });
  }
  return all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.value.includes(q)).slice(0, 25);
}

// Compare player autocomplete: the tapper's linked accounts
// first, then clan members and Friends of the Clan, then other
// names the bot already knows. An unmatched fragment (2+
// characters) gets one Wise Old Man player search through the
// existing limiter, cached, so a never-seen name can still be
// typed in full once and is then cached.
const cmpKnownNames = new Set();
const cmpSearchMemo = new Map();
// B22: both caches are capped (LRU, Map/Set insertion order = recency).
const CMP_CACHE_MAX = 500;
function lruTouch(coll, key, value) {
  if (coll instanceof Map) { coll.delete(key); coll.set(key, value); } else { coll.delete(key); coll.add(key); }
  while (coll.size > CMP_CACHE_MAX) coll.delete(coll instanceof Map ? coll.keys().next().value : coll.values().next().value);
}

// Shared name stack for every player box: the tapper's own linked
// accounts, ranked names, every linked RSN, plugin-synced players, then
// (card commands only) the clan's Wise Old Man group roster, then names
// seen before. The group roster is the published data/wom-group.json
// (membership.loadGroupNames, written by friends.syncWomGroup): a file
// read, never a network call. `other` drops one name from the list.
async function playerNameChoices(uid, focusedValue, other, withGroup) {
  const q = String(focusedValue || '').trim().toLowerCase();
  const ordered = [];
  const seen = new Set();
  const push = (n) => {
    const name = String(n || '').trim();
    const k = normName(name);
    if (name && !seen.has(k)) { seen.add(k); ordered.push(name); }
  };
  for (const n of savedRsnsFor(uid)) push(n);
  for (const n of await rankedNames()) push(n);
  for (const entry of Object.values(loadRsnLinks() || {})) {
    const e = entry && typeof entry === 'object' ? entry : {};
    if (Array.isArray(e.rsns)) for (const n of e.rsns) push(n);
    else if (e.rsn) push(e.rsn);
  }
  for (const n of Object.keys(mergedPlayers() || {})) push(n);
  if (withGroup) for (const n of loadGroupNames() || []) push(n);
  for (const n of cmpKnownNames) push(n);
  let matches = ordered.filter((n) => !q || n.toLowerCase().includes(q));
  if (other) matches = matches.filter((n) => normName(n) !== normName(other));
  if (!matches.length && q.length >= 2) {
    const memo = cmpSearchMemo.get(q);
    let found = memo && Date.now() - memo.at < 10 * 60 * 1000 ? memo.names : null;
    if (found) lruTouch(cmpSearchMemo, q, memo);
    if (!found) {
      let timer = null;
      try {
        found = await Promise.race([
          searchPlayers(String(focusedValue || '').trim()),
          new Promise((r) => { timer = setTimeout(() => r(null), 2500); }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (found) {
        lruTouch(cmpSearchMemo, q, { at: Date.now(), names: found });
        for (const n of found) lruTouch(cmpKnownNames, n);
      }
    }
    if (found) matches = found.filter((n) => !other || normName(n) !== normName(other));
  }
  return matches.slice(0, 25).map((n) => ({ name: n.slice(0, 100), value: n.slice(0, 100) }));
}

async function compareAutocompleteChoices(interaction) {
  const focused = interaction.options.getFocused(true);
  const otherName = focused.name === 'player_a' ? 'player_b' : 'player_a';
  return playerNameChoices(interaction.user.id, focused.value, interaction.options.getString(otherName), false);
}

async function handleAutocomplete(interaction) {
  if (interaction.commandName === 'compare') {
    await interaction.respond(await compareAutocompleteChoices(interaction)).catch(() => {});
    return;
  }
  const focusedOpt = interaction.options.getFocused(true);
  if (focusedOpt && focusedOpt.name === 'player') {
    await interaction.respond(await playerNameChoices(interaction.user.id, focusedOpt.value, null, true)).catch(() => {});
    return;
  }
  const focused = interaction.options.getFocused();
  const choices = interaction.commandName === 'dry'
    ? dryAutocompleteChoices(focused)
    : interaction.commandName === 'kc'
    ? kcAutocompleteChoices(focused)
    : interaction.commandName === 'clog'
      ? clogAutocompleteChoices(focused)
    : interaction.commandName === 'skills'
      ? skillAutocompleteChoices(focused)
      : interaction.commandName === 'leaderboard'
        ? lbAutocompleteChoices(focused)
        : interaction.commandName === 'bounty'
        ? bountyAutocompleteChoices(focused)
        : [];
  await interaction.respond(choices).catch(() => {});
}

// ---- Compare card components: view buttons + boss picker ----
// The pair travels inside the component ids (base64url of "a\nb"), so
// the buttons keep working without any server-side state.

function encodePair(a, b, ownerId) {
  return Buffer.from(`${a}\n${b}\n${ownerId || ''}`, 'utf8').toString('base64url');
}

function decodePair(enc) {
  try {
    const parts = Buffer.from(String(enc || ''), 'base64url').toString('utf8').split('\n');
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    return { a: parts[0], b: parts[1], owner: parts[2] || null };
  } catch {
    return null;
  }
}

async function compareClogsPayload(aName, bName, userId, ownerId, ui = {}) {
  if (userId) noteUse(userId, 'compare');
  await Promise.all([ensureSynced(aName), ensureSynced(bName)]);
  const owner = ownerId ?? userId;
  const [pa, pb] = await Promise.all([clogPagesOf(aName), clogPagesOf(bName)]);
  // The card's shared state slot carries the clog page title in
  // this view, so menu page flips and player swaps keep the
  // page the card is showing.
  const components = await compareComponents('clogs', aName, bName,
    ui.page || ui.bossKey || null, owner, ui);
  if (!pa || !pb) {
    // A misspelled name has no log either: say that first.
    const [na, nb] = await Promise.all([aName, bName].map((n) => getStats(n).catch(() => null)));
    if ((na && na.notFound) || (nb && nb.notFound)) return comparePairProblem(aName, bName, na, nb);
    const missing = !pa ? aName : bName;
    return {
      content: `The collection log is not synced for **${missing}** yet, so there is nothing to compare. ${syncSteps(missing, owner)}`,
      components,
    };
  }
  const pageTitle = ui.page && (pa[ui.page] || pb[ui.page]) ? ui.page
    : (ui.bossKey && (pa[ui.bossKey] || pb[ui.bossKey]) ? ui.bossKey : null);
  if (pageTitle) {
    const gap = pa[pageTitle] || { obtained: 0, total: 0, items: [] };
    const gbp = pb[pageTitle] || { obtained: 0, total: 0, items: [] };
    const byId = new Map();
    for (const it of gap.items || []) byId.set(it.id, { id: it.id, name: it.name, aHas: true, bHas: false });
    for (const it of gbp.items || []) {
      const held = byId.get(it.id);
      if (held) held.bHas = true;
      else byId.set(it.id, { id: it.id, name: it.name, aHas: false, bHas: true });
    }
    const all = [...byId.values()].sort((x, y) => String(x.name).localeCompare(String(y.name)));
    const shown = all.slice(0, 16);
    // Luck percentiles per player for this page's items, when
    // their counters are known (best effort: stats or plugin
    // counters missing just means no chips on the card).
    let aScores = {};
    let bScores = {};
    let fa = null;
    let fb = null;
    let sta = null;
    let stb = null;
    const tab0 = gap.tab || gbp.tab;
    if (tab0) {
      // Pages come from the cache only (stale is fine): a live
      // fetch here would put the whole build behind the
      // RuneProfile request queue. Stats still read live-first
      // through their own cache.
      fa = cachedPage(aName, tab0, pageTitle);
      fb = cachedPage(bName, tab0, pageTitle);
      [sta, stb] = await Promise.all([
        getStats(aName).catch(() => null),
        getStats(bName).catch(() => null),
      ]);
      if (fa && sta && !sta.notFound) aScores = itemLuckScores(countersFor(sta, aName), fa.items || []);
      if (fb && stb && !stb.notFound) bScores = itemLuckScores(countersFor(stb, bName), fb.items || []);
    }
    const items = await Promise.all(shown.map(async (it) => {
      let iconB64 = null;
      const p = await getItemIcon(it.id, it.name).catch(() => null);
      if (p) {
        try { iconB64 = fs.readFileSync(p).toString('base64'); } catch { iconB64 = null; }
      }
      return {
        ...it, iconB64,
        aScore: aScores[it.id] != null ? aScores[it.id] : null,
        bScore: bScores[it.id] != null ? bScores[it.id] : null,
      };
    }));
    // Pets living on this page attach to the page card:
    // covers the activity pets with no boss or
    // skill card of their own (Bloodhound, Pet Penance Queen,
    // Lil' Creator, Chompy chick) and boss pets alike.
    let pagePets = null;
    const pageTab = tab0;
    if (pageTab) {
      const full = cachedPage(aName, pageTab, pageTitle);
      if (full && Array.isArray(full.items)) {
        const ids = await petIdSet(aName, bName);
        const found = full.items.filter((it) => ids.has(it.id));
        if (found.length) {
          const aIds = new Set((gap.items || []).map((i) => i.id));
          const bIds = new Set((gbp.items || []).map((i) => i.id));
          pagePets = await Promise.all(found.map(async (it) => ({
            name: it.name,
            aHas: aIds.has(it.id),
            bHas: bIds.has(it.id),
            icon: await petIconB64(it.id, it.name),
          })));
        }
      }
    }
    // Game-style grids: the whole page
    // for each player, obtained in colour and missing dark,
    // the way the in-game log shows it. Built from the full
    // page fetches above; when those fail the card service
    // falls back to the item rows.
    let grids = null;
    if (fa && fb && Array.isArray(fa.items) && Array.isArray(fb.items)) {
      const gridFor = async (full, scores) => Promise.all(
        (full.items || []).map(async (it) => {
          let icon = null;
          const p = await getItemIcon(it.id, it.name).catch(() => null);
          if (p) {
            try { icon = fs.readFileSync(p).toString('base64'); } catch { icon = null; }
          }
          return {
            icon,
            qty: it.quantity || 0,
            has: (it.quantity || 0) > 0,
            score: scores[it.id] != null ? scores[it.id] : null,
          };
        }));
      grids = {
        a: await gridFor(fa, aScores),
        b: await gridFor(fb, bScores),
      };
    }
    // The page's counter line, worded the way the in-game
    // header shows it, where that wording is known: clue
    // completions, boss kills, raid completions.
    const counterLine = (st) => {
      if (!st || st.notFound || !st.kc) return null;
      const num = (n) => n.toLocaleString('en-US');
      if (pageTab === 'Clues') {
        const tier = pageTitle.split(' ')[0];
        const n = st.kc[`clue_scrolls_${tier.toLowerCase()}`];
        return typeof n === 'number'
          ? `${tier} clues completed: ${num(n)}` : null;
      }
      const key = Object.keys(CLOG_PAGES).find(
        (k) => CLOG_PAGES[k][1] === pageTitle);
      if (!key) return null;
      const ent = kcEntry(key);
      if (!ent || ent.cols.length !== 1) return null;
      const metric = ent.cols[0].metric;
      const n = st.kc[metric];
      if (typeof n !== 'number') return null;
      if (pageTab === 'Bosses' && metric !== 'wintertodt') {
        return `${pageTitle} kills: ${num(n)}`;
      }
      if (pageTab === 'Raids') {
        return `${pageTitle} completions: ${num(n)}`;
      }
      return null;
    };
    const card = await fetchCard('/compare-clog', {
      mode: 'page', page: pageTitle,
      a: { rsn: aName, badge: cardBadgeFor(aName, sta ? sta.accountType : null), got: gap.obtained || 0, total: gap.total || gbp.total || 0 },
      b: { rsn: bName, badge: cardBadgeFor(bName, stb ? stb.accountType : null), got: gbp.obtained || 0, total: gbp.total || gap.total || 0 },
      items, moreCount: Math.max(0, all.length - shown.length),
      pets: pagePets,
      grids,
      counterA: counterLine(sta),
      counterB: counterLine(stb),
    });
    if (card) return { files: [new AttachmentBuilder(card, { name: 'compare-clog.png' })], components };
    return { content: `${pageTitle}: ${aName} ${gap.obtained || 0} - ${gbp.obtained || 0} ${bName}. The card service is down right now.`, components };
  }
  const raidTitles = new Set();
  const bossTitles = new Set();
  for (const [cat, title] of Object.values(CLOG_PAGES)) {
    if (cat === 'Raids') raidTitles.add(title);
    if (cat === 'Bosses') bossTitles.add(title);
  }
  const sumGot = (pages, titles) => Object.entries(pages)
    .reduce((s, [t, p]) => s + (titles.has(t) ? (p.obtained || 0) : 0), 0);
  const totalOf = (pages) => Object.values(pages)
    .reduce((s, p) => ({ got: s.got + (p.obtained || 0), total: s.total + (p.total || 0) }), { got: 0, total: 0 });
  const ta = totalOf(pa);
  const tb = totalOf(pb);
  // Headline uses the official log totals:
  // page sums double-count pages that repeat items (All Pets,
  // Slayer), so they overstate the real total.
  const [sumA, sumB] = await Promise.all([
    getClogSummary(aName).catch(() => null),
    getClogSummary(bName).catch(() => null),
  ]);
  const headA = sumA && typeof sumA.obtained === 'number'
    ? { got: sumA.obtained, total: sumA.total } : ta;
  const headB = sumB && typeof sumB.obtained === 'number'
    ? { got: sumB.obtained, total: sumB.total } : tb;
  // The totals card carries the same account badges as the page
  // view. Its stats are fetched here: the page view's sta/stb are
  // scoped to that branch and do not reach this code.
  const [staT, stbT] = await Promise.all([
    getStats(aName).catch(() => null),
    getStats(bName).catch(() => null),
  ]);
  const bossA = sumGot(pa, bossTitles);
  const bossB = sumGot(pb, bossTitles);
  const raidA = sumGot(pa, raidTitles);
  const raidB = sumGot(pb, raidTitles);
  const num = (v) => v.toLocaleString('en-US');
  const row = (label, x, y) => ({
    label, aText: num(x), bText: num(y), winner: x === y ? 'tie' : (x > y ? 'a' : 'b'),
  });
  const petsA = pa['All Pets'] ? pa['All Pets'].obtained || 0 : 0;
  const petsB = pb['All Pets'] ? pb['All Pets'].obtained || 0 : 0;
  const rows = [
    {
      label: 'Collection Log',
      aText: `${num(headA.got)} / ${num(headA.total)}`,
      bText: `${num(headB.got)} / ${num(headB.total)}`,
      winner: headA.got === headB.got ? 'tie' : (headA.got > headB.got ? 'a' : 'b'),
    },
    row('Bosses', bossA, bossB),
    row('Raids', raidA, raidB),
    row('Pets', petsA, petsB),
    row('Everything Else', headA.got - bossA - raidA, headB.got - bossB - raidB),
  ];
  const diff = headA.got - headB.got;
  const tally = diff === 0
    ? 'TIED ON THE COLLECTION LOG'
    : `${(diff > 0 ? aName : bName).toUpperCase()} LEADS BY ${num(Math.abs(diff))} ITEMS`;
  const card = await fetchCard('/compare-clog', {
    mode: 'totals', a: { rsn: aName, badge: cardBadgeFor(aName, staT ? staT.accountType : null) }, b: { rsn: bName, badge: cardBadgeFor(bName, stbT ? stbT.accountType : null) }, rows, tally,
  });
  if (card) return { files: [new AttachmentBuilder(card, { name: 'compare-clog.png' })], components };
  const tallyLine = diff === 0 ? 'Tied on the collection log'
    : `${diff > 0 ? aName : bName} leads by ${num(Math.abs(diff))} items`;
  return { content: `${tallyLine}. The card service is down right now.`, components };
}

// Compare menus group bosses by type, alphabetical inside each type
// Category order (Nov 1, 2026): Raids first, then
// Bosses, Skilling bosses, Slayer bosses. The catalog is the
// canonical metric-deduped boss list, keeping only bosses the
// clan has KC on.
const CMP_CATEGORIES = [
  { id: 'raids', label: 'Raids' },
  { id: 'solo', label: 'Bosses' },
  { id: 'skilling', label: 'Skilling bosses' },
  { id: 'slayer', label: 'Slayer bosses' },
];
const CMP_RAID_KEYS = new Set(['toa', 'toa_expert', 'cox', 'cox_cm', 'tob', 'tob_hard', 'fractured_archive', 'tfa']);
const CMP_SLAYER_KEYS = new Set(['sire', 'hydra', 'cerberus', 'kraken', 'thermy', 'grotesque_guardians']);
const CMP_SKILLING_KEYS = new Set(['wintertodt', 'gotr', 'tempoross', 'zalcano']);
const CMP_PAGE_SIZE = 22;

// The Raids category lists four combined entries:
// variants fold into one entry each, and The Fractured
// Archive is listed even at zero clan KC. Picking a multi-variant
// entry opens a combined card (per-variant kills + differences).
const CMP_RAID_COMBINED = [
  { key: 'fractured_archive', name: 'The Fractured Archive' },
  { key: 'toa', name: 'Tombs of Amascut' },
  { key: 'cox', name: 'Chambers of Xeric' },
  { key: 'tob', name: 'Theatre of Blood' },
];
const CMP_RAID_MEMBER_KEYS = new Set(['toa', 'toa_expert', 'cox', 'cox_cm',
  'tob', 'tob_hard', 'fractured_archive', 'tfa']);

// Non-raid bosses folded into one picker entry the same way:
// the Gauntlet pair and the wilderness
// pairs. One entry opens a combined card over both columns
// instead of listing the halves separately (or, for ToA's
// alias keys, leaking a second entry into Solo).
const CMP_COMBINED_EXTRA = [
  { key: 'gauntlet', name: 'The Gauntlet', cat: 'solo' },
  { key: 'callisto', name: 'Callisto and Artio', cat: 'solo' },
  { key: 'venenatis', name: 'Venenatis and Spindel', cat: 'solo' },
  { key: 'vetion', name: "Vet'ion and Calvar'ion", cat: 'solo' },
];
const CMP_COMBINED_EXTRA_KEYS = new Set(['gauntlet', 'cg', 'callisto',
  'venenatis', 'vetion']);
const CMP_COMBINED_BASE_METRIC = { callisto: 'callisto',
  venenatis: 'venenatis', vetion: 'vetion' };

function combinedDef(key) {
  return CMP_RAID_COMBINED.find((r) => r.key === key)
    || CMP_COMBINED_EXTRA.find((r) => r.key === key) || null;
}

function raidColLabel(col) {
  if (col.label) return col.label;
  if (col.metric.endsWith('_expert')) return 'Expert';
  if (col.metric.endsWith('_challenge_mode')) return 'Challenge Mode';
  if (col.metric.endsWith('_hard_mode')) return 'Hard Mode';
  return 'Normal';
}

function compareCategoryOf(key) {
  if (CMP_RAID_KEYS.has(key)) return 'raids';
  if (CMP_SLAYER_KEYS.has(key)) return 'slayer';
  if (CMP_SKILLING_KEYS.has(key)) return 'skilling';
  return 'solo';
}

let bossCatalogCache = { at: 0, byCat: null, top: null };
function bossCatalog() {
  if (bossCatalogCache.byCat && Date.now() - bossCatalogCache.at < 10 * 60 * 1000) {
    return bossCatalogCache;
  }
  const byMetric = new Map();
  for (const key of Object.keys(KC_KEYS)) {
    if (CMP_RAID_MEMBER_KEYS.has(key)) continue; // raids built below
    if (CMP_COMBINED_EXTRA_KEYS.has(key)) continue; // folded below
    const entry = kcEntry(key);
    if (!entry || !entry.cols || !entry.cols.length) continue;
    const variantKey = key === 'cg' || /(_expert|_cm|_hard)$/.test(key);
    const col = entry.cols.length > 1 && variantKey
      ? entry.cols[entry.cols.length - 1] : entry.cols[0];
    if (byMetric.has(col.metric)) continue;
    if (NON_KC_SCORES.has(col.metric)) continue;
    // Raid alias keys (tombs, tombs_of_amascut) resolve to a
    // raid metric: the raid's combined entry already covers
    // them, so they must not leak into Solo as a second entry.
    if (RAID_METRICS.includes(col.metric)) continue;
    let total = 0;
    try { for (const row of kcStandings(col.metric)) total += row.kc; } catch { /* cache only */ }
    if (total > 0) byMetric.set(col.metric, { key, name: entry.name, total });
  }
  const byCat = { raids: [], slayer: [], solo: [], skilling: [] };
  let top = null;
  for (const item of byMetric.values()) {
    if (!top || item.total > top.total) top = item;
    byCat[compareCategoryOf(item.key)].push(item);
  }
  for (const r of CMP_RAID_COMBINED) {
    const entry = kcEntry(r.key);
    if (!entry || !entry.cols || !entry.cols.length) continue;
    let total = 0;
    for (const col of entry.cols) {
      try { for (const row of kcStandings(col.metric)) total += row.kc; } catch { /* cache only */ }
    }
    byCat.raids.push({ key: r.key, name: r.name, total });
  }
  for (const r of CMP_COMBINED_EXTRA) {
    const entry = kcEntry(r.key);
    if (!entry || !entry.cols || !entry.cols.length) continue;
    let total = 0;
    for (const col of entry.cols) {
      try { for (const row of kcStandings(col.metric)) total += row.kc; } catch { /* cache only */ }
    }
    byCat[r.cat].push({ key: r.key, name: r.name, total });
  }
  for (const list of Object.values(byCat)) {
    list.sort((x, y) => String(x.name).localeCompare(String(y.name)));
  }
  bossCatalogCache = { at: Date.now(), byCat, top: top ? top.key : null };
  return bossCatalogCache;
}

// getClogPages wraps its result ({ pages: { title: { obtained,
// total, items } } }); unwrap to the page map or null.
async function clogPagesOf(name) {
  const wrap = await getClogPages(name).catch(() => null);
  return wrap && wrap.pages ? wrap.pages : null;
}

// The compare clog picker mirrors the in-game collection log:
// pick a tab first, then a page inside
// it, A to Z like the game. Bosses and Raids are NOT listed:
// those pages live under the Boss view, whose cards carry
// their kills and log strips. Only pages either player has
// progress on are listed. Select menus cap at 25 options, so
// a long tab pages inside itself the same way the boss list
// does.
const CLOG_TABS = [
  { id: 'bosses', label: 'Bosses' },
  { id: 'raids', label: 'Raids' },
  { id: 'clues', label: 'Clues' },
  { id: 'minigames', label: 'Minigames' },
  { id: 'other', label: 'Other' },
];
const CMP_CLOG_PAGE_SIZE = 22;

async function clogPickerData(a, b) {
  const [pa, pb] = await Promise.all([clogPagesOf(a), clogPagesOf(b)]);
  if (!pa || !pb) return null;
  const got = new Map();
  for (const pages of [pa, pb]) {
    for (const [title, page] of Object.entries(pages)) {
      const cur = got.get(title) || { got: 0, tab: page.tab || 'Other' };
      cur.got += page.obtained || 0;
      got.set(title, cur);
    }
  }
  const byTab = new Map(CLOG_TABS.map((t) => [t.id, []]));
  for (const [title, info] of got) {
    if (info.got <= 0) continue;
    // Boss and raid pages live under the Boss view: the
    // Boss cards already carry their kills
    // and log strips, so the Clogs picker is non-boss pages
    // only: Clues, Minigames, Other.
    if (info.tab === 'Bosses' || info.tab === 'Raids') continue;
    const tabId = CLOG_TABS.some((t) => t.label === info.tab)
      ? info.tab.toLowerCase() : 'other';
    byTab.get(tabId).push(title);
  }
  for (const list of byTab.values()) {
    list.sort((x, y) => x.localeCompare(y));
  }
  // The game's Clues list is not A to Z:
  // tiers run Beginner to Master, then the (Rare) pages, then
  // the shared pages. Match that order in the menu.
  const clueOrder = [
    'Beginner Treasure Trails', 'Easy Treasure Trails',
    'Medium Treasure Trails', 'Hard Treasure Trails',
    'Elite Treasure Trails', 'Master Treasure Trails',
    'Hard Treasure Trails (Rare)', 'Elite Treasure Trails (Rare)',
    'Master Treasure Trails (Rare)', 'Shared Treasure Trail Rewards',
    'Scroll Cases',
  ];
  byTab.get('clues').sort((x, y) => {
    const ix = clueOrder.indexOf(x);
    const iy = clueOrder.indexOf(y);
    return (ix === -1 ? 99 : ix) - (iy === -1 ? 99 : iy)
      || x.localeCompare(y);
  });
  return byTab;
}

async function compareComponents(view, a, b, bossKey, ownerId, ui = {}) {
  const enc = encodePair(a, b, ownerId);
  const viewBtn = (v, label) => new ButtonBuilder()
    .setCustomId(`cmp:${v}:${bossKey || '-'}:${enc}`)
    .setLabel(label)
    .setStyle(view === v ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(view === v);
  const swapBtn = new ButtonBuilder()
    .setCustomId(`cmpswap:${view}:${bossKey || '-'}:${enc}`)
    .setLabel('Change players')
    .setStyle(ButtonStyle.Secondary);
  // The Boss button lands on the boss base page (totals first);
  // picking a boss from its menus drills into that boss.
  const bossBtn = new ButtonBuilder()
    .setCustomId(`cmp:bossbase:${bossKey || '-'}:${enc}`)
    .setLabel('PvM')
    // The PvM tab covers both PvM views, so it lights on a boss
    // card too. It stays clickable there: pressing it is how you
    // get back to the base page.
    .setStyle(view === 'bossbase' || view === 'boss' ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(view === 'bossbase');
  const rows = [new ActionRowBuilder().addComponents(
    viewBtn('overall', 'Overall'), bossBtn,
    viewBtn('skills', 'Skills'), viewBtn('clogs', 'Clogs'), swapBtn)];
  if (view === 'skills') {
    const options = [{ label: 'All skills', value: 'all' }];
    for (const key of [...SKILL_ORDER].sort((x, y) => x.localeCompare(y))) {
      options.push({ label: key.charAt(0).toUpperCase() + key.slice(1), value: key });
    }
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`cmpskill:${enc}`)
        .setPlaceholder('Pick a skill')
        .addOptions(options.slice(0, 25))));
  } else if (view === 'boss' || view === 'bossbase') {
    const catalog = bossCatalog();
    const cat = ui.cat && catalog.byCat[ui.cat] ? ui.cat : null;
    if (!cat) {
      const cats = CMP_CATEGORIES.filter((c) => catalog.byCat[c.id].length);
      if (cats.length) {
        rows.push(new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`cmpboss:menu:${enc}`)
            .setPlaceholder('Pick a category')
            .addOptions(cats.map((c) => ({ label: c.label, value: `cat:${c.id}` })))));
      }
    } else {
      const list = catalog.byCat[cat];
      const page = Math.max(0, Math.min(ui.catPage || 0,
        Math.ceil(list.length / CMP_PAGE_SIZE) - 1));
      const slice = list.slice(page * CMP_PAGE_SIZE, page * CMP_PAGE_SIZE + CMP_PAGE_SIZE);
      const options = [{ label: '← All categories', value: 'back' }];
      if (page > 0) options.push({ label: '← Previous bosses', value: `page:${page - 1}` });
      for (const o of slice) options.push({ label: String(o.name).slice(0, 100), value: o.key });
      if ((page + 1) * CMP_PAGE_SIZE < list.length) {
        options.push({ label: 'More bosses →', value: `page:${page + 1}` });
      }
      const catLabel = (CMP_CATEGORIES.find((c) => c.id === cat) || {}).label || 'Bosses';
      rows.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`cmpboss:list:${cat}:${page}:${enc}`)
          .setPlaceholder(`Pick a boss (${catLabel})`)
          .addOptions(options)));
    }
  } else if (view === 'clogs') {
    const byTab = await clogPickerData(a, b);
    if (byTab) {
      const tab = CLOG_TABS.find(
        (t) => t.id === ui.clogTab && byTab.get(t.id).length) || null;
      if (!tab) {
        const tabs = CLOG_TABS.filter((t) => byTab.get(t.id).length);
        if (tabs.length) {
          rows.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
              .setCustomId(`cmpclog:menu:${enc}`)
              .setPlaceholder('Pick a tab')
              .addOptions(tabs.map((t) => ({
                label: t.label,
                value: `tab:${t.id}`,
                description: `${byTab.get(t.id).length} pages`,
              })))));
        }
      } else {
        const list = byTab.get(tab.id);
        const page = Math.max(0, Math.min(ui.clogPage || 0,
          Math.ceil(list.length / CMP_CLOG_PAGE_SIZE) - 1));
        const slice = list.slice(page * CMP_CLOG_PAGE_SIZE,
          page * CMP_CLOG_PAGE_SIZE + CMP_CLOG_PAGE_SIZE);
        const options = [{ label: '← All tabs', value: 'back' }];
        if (page > 0) {
          options.push({ label: '← Previous pages', value: `page:${page - 1}` });
        }
        for (const title of slice) {
          options.push({
            label: String(title).slice(0, 100),
            value: String(title).slice(0, 100),
          });
        }
        if ((page + 1) * CMP_CLOG_PAGE_SIZE < list.length) {
          options.push({ label: 'More pages →', value: `page:${page + 1}` });
        }
        rows.push(new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`cmpclog:list:${tab.id}:${page}:${enc}`)
            .setPlaceholder(`Pick a page (${tab.label})`)
            .addOptions(options)));
      }
    }
  }
  // Quick picks: the owner's other saved RSNs (from /link), one tap to
  // swap their own side of the compare without typing.
  if (ownerId) {
    const saved = savedRsnsFor(ownerId);
    const inPair = new Set([normName(a), normName(b)]);
    const alts = saved.filter((r) => !inPair.has(normName(r))).slice(0, 5);
    if (alts.length) {
      rows.push(new ActionRowBuilder().addComponents(alts.map((alt) => new ButtonBuilder()
        .setCustomId(`cmpalt:${view}:${bossKey || '-'}:${saved.indexOf(alt)}:${enc}`)
        .setLabel(String(alt).slice(0, 80))
        .setStyle(ButtonStyle.Secondary))));
    }
  }
  rows.push(compareProfileRow(view, a, b, bossKey, ui));
  return rows;
}

// One Profile button per player, opening on the tab that matches the
// compare view, the way Profile works on every other card.
function compareProfileRow(view, a, b, bossKey, ui = {}) {
  let to = 'overview:-';
  if (view === 'skills') to = `skills:${ui.skill && SKILL_ORDER.includes(ui.skill) ? ui.skill : '-'}`;
  else if (view === 'boss' && bossKey) to = `pvm:${bossKey}`;
  else if (view === 'bossbase') to = 'pvm:-';
  else if (view === 'clogs') to = 'clogs:total';
  return new ActionRowBuilder().addComponents([a, b].map((n) => new ButtonBuilder()
    .setCustomId(`prof:${to}:${encName(n)}`)
    .setLabel(`${n}'s profile`.slice(0, 80))
    .setStyle(ButtonStyle.Secondary)));
}

// Leaderboard joins the profile buttons on the last row, so a compare
// opened from a profile still has a row left for its way back.
function withCompareBoard(rows, boardRow) {
  return [...rows.slice(0, -1), joinRows(boardRow, rows[rows.length - 1])];
}

function savedRsnsFor(userId) {
  const entry = loadRsnLinks()[userId];
  if (!entry || typeof entry !== 'object') return [];
  if (Array.isArray(entry.rsns)) return entry.rsns.filter((r) => typeof r === 'string' && r);
  return typeof entry.rsn === 'string' && entry.rsn ? [entry.rsn] : [];
}

async function compareViewRender(view, bossKey, a, b, owner) {
  if (view === 'skills') return compareSkillsPayload(a, b, null, owner, { bossKey });
  if (view === 'clogs') return compareClogsPayload(a, b, null, owner, { bossKey });
  if (view === 'bossbase') return compareBossBasePayload(a, b, null, owner, { bossKey });
  if (view === 'boss') {
    const key = bossKey && KC_KEYS[bossKey] ? bossKey : bossCatalog().top;
    if (key) return compareBossPayload(key, a, b, null, owner, { cat: compareCategoryOf(key) });
  }
  return compareOverallPayload(a, b, null, owner, { bossKey });
}

// The card's own state (current view + boss) lives on its Change
// players button; select handlers read it back so a menu pick keeps
// the boss the card was showing.
function compareStateOf(interaction) {
  const rows = (interaction.message && interaction.message.components) || [];
  for (const row of rows) {
    for (const comp of row.components || []) {
      const id = comp.customId || '';
      if (id.startsWith('cmpswap:')) {
        const [, view, bossKey] = id.split(':');
        return { view, bossKey: bossKey && bossKey !== '-' ? bossKey : null };
      }
    }
  }
  return { view: null, bossKey: null };
}

async function handleCompareSwapButton(interaction) {
  const [, view, bossKey, enc] = interaction.customId.split(':');
  const pair = decodePair(enc);
  if (!pair) {
    await interaction.reply({ content: 'That compare card has expired. Run the command again.', ephemeral: true }).catch(() => {});
    return;
  }
  if (!await compareOwnerGate(interaction, pair, { view, bossKey, enc })) return;
  const input = (id, label, value) => labelForTextInput(
    new TextInputBuilder().setCustomId(id).setLabel(label)
      .setStyle(TextInputStyle.Short).setRequired(true)
      .setMaxLength(12).setValue(value));
  const modal = new ModalBuilder()
    .setCustomId(`cmpmodal:${view}:${bossKey}:${enc}`)
    .setTitle('Change players')
    .addLabelComponents(
      input('player_a', 'First player', pair.a),
      input('player_b', 'Second player', pair.b));
  await interaction.showModal(modal).catch(() => {});
}

async function handleCompareSwapModal(interaction) {
  const [, view, bossKey, enc] = interaction.customId.split(':');
  const pair = decodePair(enc);
  if (!pair) {
    await interaction.reply({ content: 'That compare card has expired. Run the command again.', ephemeral: true }).catch(() => {});
    return;
  }
  if (!await compareOwnerGate(interaction, pair)) return;
  const na = interaction.fields.getTextInputValue('player_a').trim();
  const nb = interaction.fields.getTextInputValue('player_b').trim();
  if (!RSN_RE.test(na) || !RSN_RE.test(nb) || normName(na) === normName(nb)) {
    await interaction.reply({ content: 'Pick two different RuneScape names.', ephemeral: true }).catch(() => {});
    return;
  }
  await interaction.deferUpdate().catch(() => {});
  await editCompareMessage(interaction,
    compareViewRender(view, bossKey === '-' ? null : bossKey, na, nb, pair.owner));
}

async function handleCompareAltButton(interaction) {
  const [, view, bossKey, idxRaw, enc] = interaction.customId.split(':');
  const pair = decodePair(enc);
  if (!pair) {
    await interaction.reply({ content: 'That compare card has expired. Run the command again.', ephemeral: true }).catch(() => {});
    return;
  }
  if (!await compareOwnerGate(interaction, pair)) return;
  const saved = savedRsnsFor(interaction.user.id);
  const alt = saved[Number(idxRaw)];
  if (!alt) {
    await interaction.reply({ content: 'That saved name is not on your link anymore.', ephemeral: true }).catch(() => {});
    return;
  }
  const mine = new Set(saved.map((r) => normName(r)));
  let a = pair.a;
  let b = pair.b;
  if (mine.has(normName(a))) a = alt;
  else if (mine.has(normName(b))) b = alt;
  else a = alt;
  if (normName(a) === normName(b)) {
    await interaction.reply({ content: 'That account is already in this compare.', ephemeral: true }).catch(() => {});
    return;
  }
  await interaction.deferUpdate().catch(() => {});
  await editCompareMessage(interaction,
    compareViewRender(view, bossKey === '-' ? null : bossKey, a, b, pair.owner));
}

// Takes the payload or the promise of one, so a failed build is
// answered here instead of blanking the card.
async function editCompareMessage(interaction, built) {
  await pressSwap(interaction, async () => {
    const payload = await built;
    if (!payload || (!payload.files && !payload.content)) {
      return { content: 'That view is not available right now. Run the command again.' };
    }
    // A compare opened from the profile hub carries the hub's
    // return row; compare rebuilds its own rows on every press,
    // so carry the row over like the scoped-board back rows.
    const found = findBackRow(interaction.message);
    if (!found || found.kind !== 'hub') return payload;
    return { ...payload, components: attachBack(payload.components || [], backRowFor(found)) };
  });
}

// View controls on a compare card are open to everyone:
// the card is a shared surface in the channel. Only
// the controls that change who is being compared (Change players,
// alt-account buttons) stay with the member who ran the compare.
// Cards posted before owner ids existed carry no owner and stay open.
async function compareOwnerGate(interaction, pair, offer) {
  if (pair.owner && interaction.user.id !== pair.owner) {
    if (offer) {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`cmpmine:${offer.view}:${offer.bossKey || '-'}:${offer.enc}`)
          .setLabel('Make my own')
          .setStyle(ButtonStyle.Danger));
      await interaction.reply({
        content: "You can't change the players on someone else's card. Use the button below to make your own.",
        components: [row],
        ephemeral: true,
      }).catch(() => {});
    } else {
      await interaction.reply({ content: 'That is not your compare card. Run /compare to make your own.', ephemeral: true }).catch(() => {});
    }
    return false;
  }
  return true;
}

// The Make my own button on the not-your-card note: posts the same
// matchup in the channel as the presser's own compare card, opened
// on the view the original card was showing.
async function handleCompareMineButton(interaction) {
  const [, view, bossKey, enc] = interaction.customId.split(':');
  const pair = decodePair(enc);
  if (!pair) {
    await interaction.reply({ content: 'That compare card has expired. Run the command again.', ephemeral: true }).catch(() => {});
    return;
  }
  await pressAck(interaction);
  const payload = await compareViewRender(view, bossKey === '-' ? null : bossKey, pair.a, pair.b, interaction.user.id)
    .catch((e) => {
      console.error('[showoff] make my own compare failed:', e && e.message);
      return { content: CARD_FAILED_NOTE };
    });
  if (!payload || !payload.files) {
    await interaction.editReply({ content: (payload && payload.content) || 'Could not load those players.', components: [] }).catch(() => {});
    return;
  }
  const post = { files: payload.files, components: payload.components || [] };
  if (payload.content) post.content = payload.content;
  const sent = interaction.channel
    ? await interaction.channel.send(post).catch(() => null) : null;
  if (sent) {
    await interaction.editReply({ content: 'Your card is posted in the channel.', components: [] }).catch(() => {});
  } else {
    await interaction.editReply({ ...post, attachments: [] }).catch(() => {});
  }
}

async function handleCompareButton(interaction) {
  const parts = interaction.customId.split(':');
  const view = parts[1];
  const bossSeg = parts.length >= 4 ? parts[2] : '-';
  const pair = decodePair(parts[parts.length - 1]);
  if (!pair || !['overall', 'skills', 'boss', 'bossbase', 'clogs'].includes(view)) {
    await interaction.reply({ content: 'That compare card has expired. Run the command again.', ephemeral: true }).catch(() => {});
    return;
  }
  await interaction.deferUpdate().catch(() => {});
  const bossKey = bossSeg && bossSeg !== '-' && KC_KEYS[bossSeg] ? bossSeg : null;
  await editCompareMessage(interaction,
    compareViewRender(view, bossKey, pair.a, pair.b, pair.owner));
}

async function handleCompareBossSelect(interaction) {
  const parts = interaction.customId.split(':');
  const value = interaction.values && interaction.values[0];
  // Legacy cards: cmpboss:<enc>, and the value is a boss key.
  if (parts.length === 2) {
    const pair = decodePair(parts[1]);
    if (!pair) {
      await interaction.reply({ content: 'That compare card has expired. Run the command again.', ephemeral: true }).catch(() => {});
      return;
    }
    if (!value || !KC_KEYS[value]) return staleCardNote(interaction);
    await interaction.deferUpdate().catch(() => {});
    await editCompareMessage(interaction, compareBossPayload(
      value, pair.a, pair.b, null, pair.owner, { cat: compareCategoryOf(value) }));
    return;
  }
  const pair = decodePair(parts[parts.length - 1]);
  if (!pair) {
    await interaction.reply({ content: 'That compare card has expired. Run the command again.', ephemeral: true }).catch(() => {});
    return;
  }
  if (!value) return;
  const state = compareStateOf(interaction);
  const current = state.bossKey && KC_KEYS[state.bossKey] ? state.bossKey : bossCatalog().top;
  const onBase = state.view === 'bossbase';
  await interaction.deferUpdate().catch(() => {});
  if (parts[1] === 'menu') {
    const cat = value.startsWith('cat:') ? value.slice(4) : null;
    if (onBase) {
      await editCompareMessage(interaction, compareBossBasePayload(
        pair.a, pair.b, null, pair.owner,
        { cat: cat || null, catPage: 0, bossKey: state.bossKey }));
      return;
    }
    await editCompareMessage(interaction, compareBossPayload(
      current, pair.a, pair.b, null, pair.owner,
      { cat: cat || compareCategoryOf(current), catPage: 0 }));
    return;
  }
  // cmpboss:list:<cat>:<page>:<enc>
  const cat = parts[2];
  const page = parseInt(parts[3], 10) || 0;
  if (value === 'back') {
    if (onBase) {
      await editCompareMessage(interaction, compareBossBasePayload(
        pair.a, pair.b, null, pair.owner, { cat: null, bossKey: state.bossKey }));
    } else {
      await editCompareMessage(interaction, compareBossPayload(
        current, pair.a, pair.b, null, pair.owner, { cat: null }));
    }
  } else if (value.startsWith('page:')) {
    const nextPage = parseInt(value.slice(5), 10) || 0;
    if (onBase) {
      await editCompareMessage(interaction, compareBossBasePayload(
        pair.a, pair.b, null, pair.owner,
        { cat, catPage: nextPage, bossKey: state.bossKey }));
    } else {
      await editCompareMessage(interaction, compareBossPayload(
        current, pair.a, pair.b, null, pair.owner,
        { cat, catPage: nextPage }));
    }
  } else if (KC_KEYS[value]) {
    await editCompareMessage(interaction, compareBossPayload(
      value, pair.a, pair.b, null, pair.owner, { cat, catPage: page }));
  } else await staleCardNote(interaction);
}

async function handleCompareSkillSelect(interaction) {
  const pair = decodePair(interaction.customId.slice('cmpskill:'.length));
  if (!pair) {
    await interaction.reply({ content: 'That compare card has expired. Run the command again.', ephemeral: true }).catch(() => {});
    return;
  }
  const value = interaction.values && interaction.values[0];
  if (!value) return;
  const state = compareStateOf(interaction);
  await interaction.deferUpdate().catch(() => {});
  await editCompareMessage(interaction, compareSkillsPayload(
    pair.a, pair.b, null, pair.owner,
    { bossKey: state.bossKey, skill: value === 'all' ? null : value }));
}

async function handleCompareClogSelect(interaction) {
  const parts = interaction.customId.split(':');
  const kind = parts[1];
  // Legacy cards: cmpclog:<enc>. Current: cmpclog:menu:<enc>
  // and cmpclog:list:<tab>:<page>:<enc>.
  const pair = decodePair(kind === 'menu' || kind === 'list'
    ? parts[parts.length - 1] : parts.slice(1).join(':'));
  if (!pair) {
    await interaction.reply({ content: 'That compare card has expired. Run the command again.', ephemeral: true }).catch(() => {});
    return;
  }
  const value = interaction.values && interaction.values[0];
  if (!value) return;
  const state = compareStateOf(interaction);
  await interaction.deferUpdate().catch(() => {});
  if (kind === 'menu') {
    const tab = value.startsWith('tab:') ? value.slice(4) : null;
    await editCompareMessage(interaction, compareClogsPayload(
      pair.a, pair.b, null, pair.owner,
      { bossKey: state.bossKey, clogTab: tab, clogPage: 0 }));
    return;
  }
  if (kind === 'list') {
    const tab = parts[2];
    const menuPage = parseInt(parts[3], 10) || 0;
    if (value === 'back') {
      await editCompareMessage(interaction, compareClogsPayload(
        pair.a, pair.b, null, pair.owner,
        { bossKey: state.bossKey, clogTab: null, clogPage: 0 }));
    } else if (value.startsWith('page:')) {
      // Menu page flip inside the tab: same card, new slice.
      await editCompareMessage(interaction, compareClogsPayload(
        pair.a, pair.b, null, pair.owner,
        { bossKey: state.bossKey, clogTab: tab,
          clogPage: parseInt(value.slice(5), 10) || 0 }));
    } else {
      await editCompareMessage(interaction, compareClogsPayload(
        pair.a, pair.b, null, pair.owner,
        { bossKey: state.bossKey, page: value,
          clogTab: tab, clogPage: menuPage }));
    }
    return;
  }
  await editCompareMessage(interaction, compareClogsPayload(
    pair.a, pair.b, null, pair.owner, { bossKey: state.bossKey, page: value }));
}

// Shared name resolution for the compare commands: each name box is
// optional and defaults to the caller's linked RSN (one filled box
// compares that player against the caller). Returns { a, b } or null
// after replying with the problem.
async function resolveComparePair(interaction) {
  const uid = interaction.user.id;
  const aOpt = interaction.options.getString('player_a');
  const bOpt = interaction.options.getString('player_b');
  if (!aOpt && !bOpt) {
    await interaction.reply({ content: 'Type at least one name to compare. A box left empty uses your own RSN.', ephemeral: true }).catch(() => {});
    return null;
  }
  const aRes = resolveNameFor(uid, aOpt);
  if (aRes.error) { await interaction.reply({ content: aRes.error, ephemeral: true }).catch(() => {}); return null; }
  if (aRes.payload) { await interaction.reply({ ...aRes.payload, ephemeral: true }).catch(() => {}); return null; }
  const bRes = bOpt ? resolveNameFor(uid, bOpt) : (aOpt ? resolveNameFor(uid, null) : aRes);
  if (bRes.error) { await interaction.reply({ content: bRes.error, ephemeral: true }).catch(() => {}); return null; }
  if (bRes.payload) { await interaction.reply({ ...bRes.payload, ephemeral: true }).catch(() => {}); return null; }
  if (normName(aRes.rsn) === normName(bRes.rsn)) {
    await interaction.reply({ content: 'Pick two different players to compare.', ephemeral: true }).catch(() => {});
    return null;
  }
  const gate = await ownAccountGate(uid, aRes.rsn, 2000) || await ownAccountGate(uid, bRes.rsn, 2000);
  if (gate) { await interaction.reply({ ...gate, ephemeral: true }).catch(() => {}); return null; }
  return { a: aRes.rsn, b: bRes.rsn };
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('kc')
      .setDescription("Show a player's boss kill count card")
      .addStringOption((o) => o.setName('activity').setDescription('Which boss or activity').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('player').setDescription('RuneScape name (blank = you)').setAutocomplete(true)),
    run: async (interaction) => {
      const { rsn, error, payload } = resolveNameFor(interaction.user.id, interaction.options.getString('player'));
      if (error) { await interaction.reply({ content: error, ephemeral: true }).catch(() => {}); return; }
      if (payload) { await interaction.reply({ ...payload, ephemeral: true }).catch(() => {}); return; }
      if (await slashCooldown(interaction, 'kc')) return;
      await slashReply(interaction, () => kcPayload(interaction.options.getString('activity'), rsn, interaction.user.id), [rsn]);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('clog')
      .setDescription("Show a player's collection log card")
      .addStringOption((o) => o.setName('activity').setDescription('Which page, or the whole log').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('player').setDescription('RuneScape name (blank = you)').setAutocomplete(true)),
    run: async (interaction) => {
      const { rsn, error, payload } = resolveNameFor(interaction.user.id, interaction.options.getString('player'));
      if (error) { await interaction.reply({ content: error, ephemeral: true }).catch(() => {}); return; }
      if (payload) { await interaction.reply({ ...payload, ephemeral: true }).catch(() => {}); return; }
      if (await slashCooldown(interaction, 'clog')) return;
      await slashReply(interaction, () => clogPayload(interaction.options.getString('activity'), rsn, interaction.user.id), [rsn]);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('profile')
      .setDescription("Show a player's profile card")
      .addStringOption((o) => o.setName('player').setDescription('RuneScape name (blank = you)').setAutocomplete(true))
      .addStringOption((o) => o.setName('tab').setDescription('Open the profile on this tab')
        .addChoices(
          { name: 'Overview', value: 'overview' },
          { name: 'Skills', value: 'skills' },
          { name: 'PvM', value: 'pvm' },
          { name: 'Clogs', value: 'clogs' },
          { name: 'Dry', value: 'dry' },
          { name: 'Gains', value: 'gains' })),
    run: async (interaction) => {
      const { rsn, error, payload } = resolveNameFor(interaction.user.id, interaction.options.getString('player'));
      if (error) { await interaction.reply({ content: error, ephemeral: true }).catch(() => {}); return; }
      if (payload) { await interaction.reply({ ...payload, ephemeral: true }).catch(() => {}); return; }
      if (await slashCooldown(interaction, 'profile')) return;
      await slashReply(interaction, () => hubPayload(rsn, interaction.user.id,
        { tab: interaction.options.getString('tab') || 'overview' }), [rsn]);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('compare')
      .setDescription('Compare two players overall')
      .addStringOption((o) => o.setName('player_a').setDescription('First player (blank = you)').setAutocomplete(true))
      .addStringOption((o) => o.setName('player_b').setDescription('Second player (blank = you)').setAutocomplete(true)),
    run: async (interaction) => {
      const pair = await resolveComparePair(interaction);
      if (!pair) return;
      if (await slashCooldown(interaction, 'compare')) return;
      await slashReply(interaction, () => compareOverallPayload(pair.a, pair.b, interaction.user.id), [pair.a, pair.b]);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('skills')
      .setDescription("Show a player's skill levels card")
      .addStringOption((o) => o.setName('player').setDescription('RuneScape name (blank = you)').setAutocomplete(true))
      .addStringOption((o) => o.setName('skill').setDescription('One skill on its own card (blank = all skills)').setAutocomplete(true)),
    run: async (interaction) => {
      const { rsn, error, payload } = resolveNameFor(interaction.user.id, interaction.options.getString('player'));
      if (error) { await interaction.reply({ content: error, ephemeral: true }).catch(() => {}); return; }
      if (payload) { await interaction.reply({ ...payload, ephemeral: true }).catch(() => {}); return; }
      if (await slashCooldown(interaction, 'skills')) return;
      const skFold = String(interaction.options.getString('skill') || '').toLowerCase().replace(/[^a-z]/g, '');
      const skill = skFold ? (SKILL_ALIASES[skFold] || (SKILL_ORDER.includes(skFold) ? skFold : null)) : null;
      await slashReply(interaction, async () => {
        if (skill) return skillPayload(rsn, skill, interaction.user.id);
        const all = await skillsPayload(rsn, interaction.user.id);
        const asked = interaction.options.getString('skill');
        return asked && all.files ? withNote(all, `There is no skill called **${echoed(asked)}**, so this is every skill. To see one, type /skills and pick it from the list.`) : all;
      }, [rsn]);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('total')
      .setDescription("Show a player's in-game skills tab")
      .addStringOption((o) => o.setName('player').setDescription('RuneScape name (blank = you)').setAutocomplete(true)),
    run: async (interaction) => {
      const { rsn, error, payload } = resolveNameFor(interaction.user.id, interaction.options.getString('player'));
      if (error) { await interaction.reply({ content: error, ephemeral: true }).catch(() => {}); return; }
      if (payload) { await interaction.reply({ ...payload, ephemeral: true }).catch(() => {}); return; }
      if (await slashCooldown(interaction, 'total')) return;
      await slashReply(interaction, () => totalPayload(rsn, interaction.user.id), [rsn]);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('gains')
      .setDescription("Show a player's XP and KC gains")
      .addStringOption((o) => o.setName('player').setDescription('RuneScape name (blank = you)').setAutocomplete(true))
      .addStringOption((o) => o.setName('period').setDescription('How far back to compare')
        .addChoices(
          { name: 'Last day', value: 'day' },
          { name: 'Last week', value: 'week' },
          { name: 'Last month', value: 'month' },
          { name: 'Last year', value: 'year' })),
    run: async (interaction) => {
      const { rsn, error, payload } = resolveNameFor(interaction.user.id, interaction.options.getString('player'));
      if (error) { await interaction.reply({ content: error, ephemeral: true }).catch(() => {}); return; }
      if (payload) { await interaction.reply({ ...payload, ephemeral: true }).catch(() => {}); return; }
      if (await slashCooldown(interaction, 'gains')) return;
      await slashReply(interaction, () => gainsPayload(rsn, interaction.options.getString('period') || 'week', interaction.user.id), [rsn]);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('dry')
      .setDescription("Check a player's drop luck, or their driest drops overall")
      .addStringOption((o) => o.setName('activity').setDescription('Boss to check (blank = driest drops list)').setAutocomplete(true))
      .addStringOption((o) => o.setName('player').setDescription('RuneScape name (blank = you)').setAutocomplete(true)),
    run: async (interaction) => {
      const { rsn, error, payload } = resolveNameFor(interaction.user.id, interaction.options.getString('player'));
      if (error) { await interaction.reply({ content: error, ephemeral: true }).catch(() => {}); return; }
      if (payload) { await interaction.reply({ ...payload, ephemeral: true }).catch(() => {}); return; }
      if (await slashCooldown(interaction, 'dry')) return;
      const act = interaction.options.getString('activity');
      await slashReply(interaction, () => (act
        ? dryPayload(act, rsn, interaction.user.id)
        : dryListPayload(rsn, interaction.user.id)), [rsn]);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('leaderboard')
      .setDescription('Clan leaderboards: total XP, boss KC, skills, collection log, gains, driest')
      .addStringOption((o) => o.setName('board')
        .setDescription('Jump straight to a board: a boss, skill, or collection log page')
        .setAutocomplete(true)
        .setRequired(false)),
    run: async (interaction) => {
      if (await slashCooldown(interaction, 'leaderboard')) return;
      await slashReply(interaction, () => leaderboardPayload(interaction.user.id,
        interaction.options.getString('board')));
    },
  },
];

// ---- Profile hub ---------------------------
// One message that walks every card: tab rows (Overview, Skills,
// PvM, Clogs / Dry, Gains), a divider, and a branch row
// (Leaderboard, Compare, Change player). Every tab reuses the
// standalone card builders, so the numbers never drift from the
// commands. Discord caps a message at 5 component rows: the shell
// takes 3, leaving at most 2 rows for a tab's own controls.
// Hub state travels in custom ids, compare/leaderboard style:
// fields join with '|' (never in a name), '-' means empty, the
// RSN's spaces are '_'. Owner is the member who opened the hub;
// only they change its player.
const HUB_TABS = ['overview', 'skills', 'pvm', 'clogs', 'dry', 'gains'];
const HUB_TAB_LABEL = {
  overview: 'Overview', skills: 'Skills', pvm: 'PvM', clogs: 'Clogs',
  dry: 'Dry', gains: 'Gains',
};

function hubEncode(st) {
  const f = (v) => (v ? String(v).replace(/ /g, '_') : '-');
  return [st.tab || 'overview', f(st.rsn), f(st.sub), f(st.ui), st.owner || '-', st.mode || '-'].join('|');
}

function hubDecode(s) {
  const p = String(s || '').split('|');
  const st = { tab: 'overview', rsn: '', sub: '', ui: '', owner: '', mode: '' };
  if (HUB_TABS.includes(p[0])) st.tab = p[0];
  // Only the RSN is underscore-encoded (names never contain
  // one); sub keys do (toa_expert, phantom_muspah) and stay raw.
  st.rsn = p[1] && p[1] !== '-' ? String(p[1]).replace(/_/g, ' ') : '';
  st.sub = p[2] && p[2] !== '-' ? p[2] : '';
  st.ui = p[3] && p[3] !== '-' ? p[3] : '';
  if (p[4] && p[4] !== '-') st.owner = p[4];
  if (p[5] && p[5] !== '-') st.mode = p[5];
  return st;
}

function hubTabRows(st) {
  const btn = (tab) => new ButtonBuilder()
    .setCustomId(`hub:tab:${tab}:${hubEncode(st)}`)
    .setLabel(HUB_TAB_LABEL[tab])
    .setStyle(st.tab === tab ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(st.tab === tab);
  return [
    new ActionRowBuilder().addComponents(btn('overview'), btn('skills'), btn('pvm'), btn('clogs')),
    new ActionRowBuilder().addComponents(btn('dry'), btn('gains')),
  ];
}

function hubBranchRow(st, userId) {
  const enc = hubEncode(st);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`hub:lb:${enc}`).setLabel('Leaderboard').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`hub:cmp:${enc}`).setLabel('Compare').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`hub:chg:${enc}`).setLabel('Change player').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`refresh:hub:${enc}`).setLabel('Refresh').setStyle(ButtonStyle.Secondary));
  // Unlink my RSN (Dec 14, 2026): the /unlink slash command was
  // removed in the command restructure; its door is this button,
  // shown only when the player on the card is one of the viewer's
  // own linked RSNs. The press is re-checked in handleHubButton.
  if (userId && savedRsnsFor(userId).some((r) => normName(r) === normName(st.rsn))) {
    row.addComponents(new ButtonBuilder().setCustomId(`hub:unlink:${enc}`).setLabel('Unlink my RSN').setStyle(ButtonStyle.Danger));
  }
  return row;
}

// The return-button label names the card it returns to (Nov 2
// rule): a bare "Back" does not say where it goes.
function hubCardLabel(st) {
  switch (st.tab) {
    case 'skills': return st.sub
      ? `\u2190 ${st.sub.charAt(0).toUpperCase() + st.sub.slice(1)} card` : '\u2190 Skills card';
    case 'pvm': return '\u2190 KC card';
    case 'clogs': return '\u2190 Clogs card';
    case 'dry': return '\u2190 Dry card';
    case 'gains': return '\u2190 Gains card';
    default: return '\u2190 Profile card';
  }
}

function hubBackRow(st) {
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`hubback:${hubEncode(st)}`)
    .setLabel(hubCardLabel(st))
    .setStyle(ButtonStyle.Secondary));
}

function hubMineRow(st) {
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`hubmine:${hubEncode(st)}`)
    .setLabel('Make my own')
    .setStyle(ButtonStyle.Danger));
}

// Only the hub's owner changes its player (compare's rule, same
// note and offer). View controls stay open to everyone.
async function hubOwnerGate(interaction, st) {
  if (st.owner && interaction.user.id !== st.owner) {
    await interaction.reply({
      content: "You can't change the players on someone else's card. Use the button below to make your own.",
      components: [hubMineRow(st)],
      ephemeral: true,
    }).catch(() => {});
    return false;
  }
  return true;
}

// Variant toggles for the PvM tab: the multi-variant families
// where separate KC cards exist (raids, Nightmare). Index 0 is
// the combined card; the rest are the variant cards, in the same
// order as the leaderboard's labels. Families whose variants
// share one card already (Gauntlet, Dagannoth Kings, the
// wilderness pairs) get no toggles: the card shows every variant
// with its own rank.
const HUB_VARIANT_KEYS = {
  tombs_of_amascut: { keys: ['tombs', 'toa', 'toa_expert'], labels: ['Normal', 'Expert'] },
  chambers_of_xeric: { keys: ['cox', 'cox', 'cox_cm'], labels: ['Normal', 'CM'] },
  theatre_of_blood: { keys: ['tob', 'tob', 'tob_hard'], labels: ['Regular', 'Hard Mode'] },
  nightmare: { keys: ['nightmare', 'nightmare', 'phosani'], labels: ['Nightmare', "Phosani's"] },
  phosanis_nightmare: { keys: ['nightmare', 'nightmare', 'phosani'], labels: ['Nightmare', "Phosani's"] },
};

function hubVariantFamily(sub) {
  const entry = kcEntry(sub);
  if (!entry || !entry.cols.length) return null;
  for (const c of entry.cols) {
    const fam = HUB_VARIANT_KEYS[c.metric];
    if (fam) return fam;
  }
  return null;
}

function hubVariantButtons(st) {
  const fam = hubVariantFamily(st.sub);
  if (!fam) return [];
  const enc = hubEncode(st);
  const activeIdx = st.sub === fam.keys[0] ? -1 : fam.keys.indexOf(st.sub, 1);
  const mk = (sel, label, active) => new ButtonBuilder()
    .setCustomId(`hub:var:${sel}:${enc}`).setLabel(label)
    .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(active);
  return [mk('-', 'Total', activeIdx === -1),
    ...fam.labels.map((l, i) => mk(String(i), l, activeIdx === i + 1))];
}

function hubPvmControls(st) {
  const enc = hubEncode(st);
  const btns = [new ButtonBuilder().setCustomId(`hub:pickboss:${enc}`)
    .setLabel('Pick a boss').setStyle(ButtonStyle.Secondary)];
  const entry = kcEntry(st.sub);
  if (entry && dryScoredKeys().some((k) => kcEntry(k).name === entry.name)) {
    btns.push(new ButtonBuilder().setCustomId(`hub:todry:${enc}`)
      .setLabel('Dry card').setStyle(ButtonStyle.Danger));
  }
  btns.push(...hubVariantButtons(st));
  return new ActionRowBuilder().addComponents(btns.slice(0, 5));
}

// The PvM boss picker: category select, then the bosses in that
// category (22 per page, like compare's picker). The boss list is
// the same catalog the compare picker draws.
function hubBossPickerRows(st) {
  const enc = hubEncode(st);
  const catalog = bossCatalog();
  const parts = String(st.ui || '').split(':');
  let cat = parts[1] && catalog.byCat[parts[1]] ? parts[1] : null;
  if (!cat) cat = compareCategoryOf(st.sub);
  const cats = CMP_CATEGORIES.filter((c) => catalog.byCat[c.id] && catalog.byCat[c.id].length);
  const catRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`hub:bosscat:${enc}`)
    .setPlaceholder('Pick a category')
    .addOptions(cats.map((c) => ({ label: c.label, value: c.id, default: c.id === cat }))));
  const list = catalog.byCat[cat] || [];
  const pg = Math.max(0, Math.min(parseInt(parts[2], 10) || 0, Math.ceil(list.length / CMP_PAGE_SIZE) - 1 || 0));
  const options = [];
  if (pg > 0) options.push({ label: '← Previous bosses', value: `page:${pg - 1}` });
  for (const o of list.slice(pg * CMP_PAGE_SIZE, pg * CMP_PAGE_SIZE + CMP_PAGE_SIZE)) {
    options.push({ label: String(o.name).slice(0, 100), value: o.key });
  }
  if ((pg + 1) * CMP_PAGE_SIZE < list.length) {
    options.push({ label: 'More bosses →', value: `page:${pg + 1}` });
  }
  const catLabel = (CMP_CATEGORIES.find((c) => c.id === cat) || {}).label || 'Bosses';
  const bossRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`hub:bosspick:${enc}`)
    .setPlaceholder(`Pick a boss (${catLabel})`)
    .addOptions(options.length ? options : [{ label: catLabel, value: 'none' }]));
  return [catRow, bossRow];
}

// The Clogs page picker: five category buttons, then the pages in
// that category (22 per page). The Clues category opens with the
// Clue Scrolls summary page.
const HUB_CLOG_CATS = ['Bosses', 'Raids', 'Minigames', 'Clues', 'Other'];
function hubClogPickerRows(st) {
  const enc = hubEncode(st);
  const parts = String(st.ui || '').split(':');
  const cat = HUB_CLOG_CATS.includes(parts[1]) ? parts[1] : 'Bosses';
  const catRow = new ActionRowBuilder().addComponents(HUB_CLOG_CATS.map((c) => new ButtonBuilder()
    .setCustomId(`hub:clogcat:${c}:${enc}`).setLabel(c)
    .setStyle(c === cat ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(c === cat)));
  const seen = new Map();
  for (const [key, pair] of Object.entries(CLOG_PAGES)) {
    if (pair[0] === cat && !seen.has(pair[1])) seen.set(pair[1], key);
  }
  const titles = [...seen.keys()].sort((a, b) => a.localeCompare(b));
  const size = 22;
  const pg = Math.max(0, Math.min(parseInt(parts[2], 10) || 0, Math.ceil(titles.length / size) - 1 || 0));
  const options = [];
  if (cat === 'Clues' && pg === 0) options.push({ label: 'Clue Scrolls', value: 'clues' });
  if (pg > 0) options.push({ label: '← Previous pages', value: `pg:${pg - 1}` });
  for (const t of titles.slice(pg * size, pg * size + size)) {
    options.push({ label: t.slice(0, 100), value: seen.get(t) });
  }
  if ((pg + 1) * size < titles.length) {
    options.push({ label: 'More pages →', value: `pg:${pg + 1}` });
  }
  const selRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`hub:clogpage:${enc}`)
    .setPlaceholder(`Pick a page (${cat})`)
    .addOptions(options.slice(0, 25)));
  return [catRow, selRow];
}

function hubDryCatRow(st, cat, present) {
  const enc = hubEncode(st);
  const btn = (c, label) => new ButtonBuilder()
    .setCustomId(`hub:drycat:${c}:${enc}`).setLabel(label)
    .setStyle(c === cat ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(c === cat);
  const show = (c) => c === 'all' || c === cat || !present || present.has(c);
  const row = new ActionRowBuilder();
  if (show('all')) row.addComponents(btn('all', 'All'));
  if (show('Bosses')) row.addComponents(btn('Bosses', 'Bosses'));
  if (show('Clues')) row.addComponents(btn('Clues', 'Clues'));
  if (show('Minigames')) row.addComponents(btn('Minigames', 'Minigames'));
  if (show('Other')) row.addComponents(btn('Other', 'Other'));
  return row;
}

// Drill-in picker for the Dry tab: same page list as the
// standalone list card's picker, wearing hub ids.
function hubDryPickRow(st, cat, units) {
  const byPage = new Map();
  for (const u of units) {
    const target = dryDrillTarget(u);
    if (!target) continue;
    const cur = byPage.get(u.page);
    if (!cur || u.score < cur.score) byPage.set(u.page, { page: u.page, score: u.score, target });
  }
  const pages = [...byPage.values()].sort((a, b) => a.score - b.score).slice(0, 24);
  if (!pages.length) return null;
  const label = cat === 'Bosses' ? 'Pick a boss to open its page'
    : cat === 'Clues' || cat === 'clues' ? 'Pick a tier to open its page'
      : 'Pick a page to open';
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`hub:drypick:${hubEncode(st)}`)
    .setPlaceholder(label)
    .addOptions(pages.map((p) => ({ label: p.page.slice(0, 100), value: p.target }))));
}

// View switcher for the hub Dry tab: same three views as
// the standalone dry list card, wearing hub ids.
function hubDryViewRow(st, view) {
  const enc = hubEncode({ ...st, sub: 'list' });
  const btn = (v, label) => new ButtonBuilder()
    .setCustomId(`hub:dryview:${v}:${enc}`).setLabel(label)
    .setStyle(v === view ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(v === view);
  return new ActionRowBuilder().addComponents(
    btn('uniques', 'Uniques'), btn('clues', 'Clues'), btn('full', 'Full clog'));
}

// Return row on a dry page inside the hub: back to the list
// the presser came from (a view, or a Full clog category).
function hubDryReturnRow(st) {
  const { view, cat } = dryUiParse(st.ui);
  const row = new ActionRowBuilder();
  const mk = (targetUi, label) => new ButtonBuilder()
    .setCustomId(`hub:drylist:${hubEncode({ ...st, sub: 'list', ui: targetUi })}`)
    .setLabel(label).setStyle(ButtonStyle.Secondary);
  if (view !== 'full') {
    row.addComponents(mk(view, '\u2190 Driest list'));
    return row;
  }
  if (cat !== 'all') row.addComponents(mk(`full:${cat}`, `\u2190 ${cat} driest`));
  row.addComponents(mk('full:all', cat !== 'all' ? 'Driest list' : '\u2190 Driest list'));
  return row;
}

// The player's highest-KC boss: first key per boss name, totals
// summed across its variant counters. Kill counts only: scores
// that are not kills (Colosseum Glory above all) never count
// toward the top spot.
async function hubTopBoss(rsn) {
  const st = await getStats(rsn).catch(() => null);
  if (!st || st.notFound || !st.kc) return null;
  const seen = new Set();
  let best = null;
  let bestKc = 0;
  for (const key of Object.keys(KC_KEYS)) {
    const e = kcEntry(key);
    if (!e || !e.cols.length || seen.has(e.name)) continue;
    seen.add(e.name);
    let total = 0;
    for (const c of e.cols) {
      if (NON_KC_SCORES.has(c.metric)) continue;
      if (typeof st.kc[c.metric] === 'number') total += st.kc[c.metric];
    }
    if (total > bestKc) { bestKc = total; best = key; }
  }
  return best;
}

// One tab's card: { files, rows } for the hub to wrap, or
// { passthrough: true, payload } for content-only answers
// (gates, empty-state notes): those answer privately and leave
// the hub message alone, the way the standalone cards' notes
// already work. Content-only payloads are never wrapped: the
// shell only goes on file payloads, the bridge rule.
async function hubTabCard(st, userId) {
  const rsn = st.rsn;
  const pass = (payload) => ({ passthrough: true, payload });
  switch (st.tab) {
    case 'skills': {
      if (st.sub && SKILL_ORDER.includes(st.sub)) {
        const p = await skillPayload(rsn, st.sub, userId);
        if (!p.files) return pass(p);
        const back = new ActionRowBuilder().addComponents(new ButtonBuilder()
          .setCustomId(`hub:skillgrid:${hubEncode(st)}`).setLabel('\u2190 Skills card').setStyle(ButtonStyle.Secondary));
        return { files: p.files, rows: [back] };
      }
      const p = await skillsPayload(rsn, userId);
      if (!p.files) return pass(p);
      const sel = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`hub:skillpick:${hubEncode(st)}`)
        .setPlaceholder('Pick a skill')
        .addOptions([...SKILL_ORDER].sort((a, b) => a.localeCompare(b)).map((key) => ({
          label: key.charAt(0).toUpperCase() + key.slice(1), value: key,
        }))));
      return { files: p.files, rows: [sel] };
    }
    case 'pvm': {
      let sub = st.sub;
      if (!sub || !kcEntry(sub)) {
        sub = await hubTopBoss(rsn);
        if (!sub) {
          const stats = await getStats(rsn).catch(() => null);
          const content = !stats ? 'Could not reach the stats service right now. Try again in a bit.'
            : stats.notFound ? `Could not find the RuneScape name **${rsn}**. Check the spelling and try again.`
              : `**${rsn}** has no boss kills on the hiscores yet.`;
          return pass({ content });
        }
        st.sub = sub;
      }
      const p = await kcPayload(sub, rsn, userId);
      if (!p.files) return pass(p);
      if (st.ui && st.ui.startsWith('P')) return { files: p.files, rows: hubBossPickerRows(st) };
      return { files: p.files, rows: [hubPvmControls(st)] };
    }
    case 'clogs': {
      const sub = st.sub || 'total';
      if (sub === 'total') {
        const p = await clogPayload('total', rsn, userId);
        if (!p.files) return pass(p);
        if (st.ui && st.ui.startsWith('P')) return { files: p.files, rows: hubClogPickerRows(st) };
        const row = new ActionRowBuilder().addComponents(new ButtonBuilder()
          .setCustomId(`hub:clogpick:${hubEncode(st)}`).setLabel('Pick a page').setStyle(ButtonStyle.Secondary));
        return { files: p.files, rows: [row] };
      }
      const p = await clogPayload(sub, rsn, userId);
      if (!p.files) return pass(p);
      const row = new ActionRowBuilder();
      if (sub === 'clues' && st.ui && st.ui.startsWith('from:')) {
        row.addComponents(new ButtonBuilder().setCustomId(`hub:todrypage:${hubEncode(st)}`)
          .setLabel('Dry card').setStyle(ButtonStyle.Danger));
      }
      row.addComponents(new ButtonBuilder().setCustomId(`hub:clogtotal:${hubEncode(st)}`)
        .setLabel('\u2190 Clogs card').setStyle(ButtonStyle.Secondary));
      return { files: p.files, rows: [row] };
    }
    case 'dry': {
      const sub = st.sub || 'list';
      if (sub === 'list') {
        const { view, cat } = dryUiParse(st.ui);
        const p = await dryListPayload(rsn, userId, view, cat);
        if (!p.files) return pass(p);
        const stats = await getStats(rsn).catch(() => null);
        const rows = [hubDryViewRow(st, view)];
        if (stats && !stats.notFound) {
          const units = dryListUnitsMemo(rsn, stats);
          const viewUnits = units.filter((u) => inDryView(u.cls, view));
          const filtered = view === 'full' && cat !== 'all'
            ? viewUnits.filter((u) => u.tab === cat) : viewUnits;
          if (view === 'full') {
            rows.push(hubDryCatRow(st, cat, new Set(units.map((u) => u.tab))));
          }
          const pick = hubDryPickRow(st, view === 'full' ? cat : view, filtered);
          if (pick) rows.push(pick);
        }
        return { files: p.files, rows };
      }
      const p = await dryPayload(sub, rsn, userId);
      if (!p.files) return pass(p);
      const enc = hubEncode(st);
      const bridge = new ActionRowBuilder();
      if (sub.startsWith('clue:')) {
        bridge.addComponents(new ButtonBuilder().setCustomId(`hub:toclues:${enc}`)
          .setLabel('Clues card').setStyle(ButtonStyle.Danger));
      } else {
        bridge.addComponents(new ButtonBuilder().setCustomId(`hub:topvm:${enc}`)
          .setLabel('KC card').setStyle(ButtonStyle.Danger));
      }
      return { files: p.files, rows: [bridge, hubDryReturnRow(st)] };
    }
    case 'gains': {
      const period = gainsPeriod(st.ui || 'week');
      const p = await gainsPayload(rsn, period, userId);
      if (!p.files) return pass(p);
      const enc = hubEncode({ ...st, ui: period });
      const btn = (per) => new ButtonBuilder()
        .setCustomId(`hub:gain:${per}:${enc}`)
        .setLabel(GAINS_PERIOD_LABEL[per])
        .setStyle(per === period ? ButtonStyle.Danger : ButtonStyle.Secondary)
        .setDisabled(per === period);
      return { files: p.files, rows: [new ActionRowBuilder().addComponents(
        btn('day'), btn('week'), btn('month'), btn('year'))] };
    }
    case 'overview':
    default: {
      const p = await profilePayload(rsn, userId);
      if (PROFILE_TEXTS.includes(p.content)) return { content: p.content, rows: [] };
      if (!p.files) return pass(p);
      return { files: p.files, rows: [] };
    }
  }
}

// The switcher rows: the opener's linked accounts (minus the
// player on show), a clan-member picker, and Type a name. The
// tab's own control rows drop while the switcher is open so the
// message never exceeds the 5-row cap.
async function hubSwitcherRows(st, userId) {
  const enc = hubEncode({ ...st, mode: '' });
  const row = new ActionRowBuilder();
  const alts = savedRsnsFor(userId)
    .filter((r) => normName(r) !== normName(st.rsn)).slice(0, 3);
  alts.forEach((alt, i) => {
    row.addComponents(new ButtonBuilder()
      .setCustomId(`hub:alt:${i}:${enc}`)
      .setLabel(String(alt).slice(0, 80))
      .setStyle(ButtonStyle.Secondary));
  });
  row.addComponents(new ButtonBuilder().setCustomId(`hub:name:${enc}`)
    .setLabel('Type a name').setStyle(ButtonStyle.Secondary));
  row.addComponents(new ButtonBuilder().setCustomId(`hub:swx:${enc}`)
    .setLabel('Cancel').setStyle(ButtonStyle.Secondary));
  const rows = [row];
  const names = (await rankedNames())
    .filter((n) => normName(n) !== normName(st.rsn)).slice(0, 25);
  if (names.length) {
    rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`hub:clanpick:${enc}`)
      .setPlaceholder('Pick a clan member')
      .addOptions(names.map((n) => ({ label: n.slice(0, 100), value: n })))));
  }
  return rows;
}

// The compare-branch picker: the presser's other linked accounts
// or Type a name, filling the second side of the matchup.
function hubComparePickerRows(st, userId) {
  const enc = hubEncode({ ...st, mode: '' });
  const rows = [];
  const others = savedRsnsFor(userId)
    .filter((r) => normName(r) !== normName(st.rsn)).slice(0, 25);
  if (others.length) {
    rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`hub:cmppick:${enc}`)
      .setPlaceholder('Pick a player')
      .addOptions(others.map((n) => ({ label: n.slice(0, 100), value: n })))));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`hub:cmpname:${enc}`).setLabel('Type a name').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`hub:swx:${enc}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary)));
  return rows;
}

// ---- Rank progress on the profile (betterment scan item 5, Dec 19, 2026)
// Current rank, time banked, next rank, and the calendar date the
// member reaches it. First form (Dec 19, 2026): one line and one
// bar under the Overview card's text. Since Dec 26, 2026 the card
// carries it in the picture itself as the rank band (rankBandFacts
// below); the text helpers stay for the surfaces that still read
// them. The ladder is config.seniorityRanks (the one definition the
// seniority sync reads, src/ranks/seniority.js rankForMonths); banked time
// is the tenure ledger (src/ranks/tenure.js accruedMs), whose leave/rejoin
// freeze-resume keeps the date honest. A member with no tenure
// record gets no line at all. The bar uses one fill glyph only
// (the settled one-fill-colour rule); empty blocks are plain.
const { DAY_MS, MONTH_MS, rankShortName, labelForTextInput } = require('../utils');
const RANK_BAR_BLOCKS = 10;
const RANK_BAR_FILL = '█';
const RANK_BAR_EMPTY = '░';

// Pure: banked ms + ladder + now -> { current, next, bankedMs,
// neededMs, reachDate, fraction }. Rank pick matches the seniority
// sync (months = ms / MONTH_MS, highest rung with months >= minMonths).
// next is null at the top rank (neededMs 0, reachDate null, fraction 1).
// Null when the ladder is empty or has no rung at or below the time.
function rankProgress(bankedMs, ladder, nowMs) {
  const banked = Number.isFinite(bankedMs) && bankedMs > 0 ? bankedMs : 0;
  const rungs = (Array.isArray(ladder) ? ladder : [])
    .filter((r) => r && Number.isFinite(r.minMonths))
    .sort((a, b) => a.minMonths - b.minMonths);
  const months = banked / MONTH_MS;
  let i = -1;
  for (let k = 0; k < rungs.length; k++) if (months >= rungs[k].minMonths) i = k;
  if (i < 0) return null;
  const current = rungs[i];
  const next = rungs[i + 1] || null;
  if (!next) return { current, next: null, bankedMs: banked, neededMs: 0, reachDate: null, fraction: 1 };
  const fromMs = current.minMonths * MONTH_MS;
  const toMs = next.minMonths * MONTH_MS;
  const neededMs = Math.max(0, toMs - banked);
  const fraction = Math.min(1, Math.max(0, (banked - fromMs) / (toMs - fromMs)));
  return { current, next, bankedMs: banked, neededMs, reachDate: new Date(nowMs + neededMs), fraction };
}

function rankProgressBar(fraction) {
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  const filled = f >= 1 ? RANK_BAR_BLOCKS : Math.floor(f * RANK_BAR_BLOCKS);
  return RANK_BAR_FILL.repeat(filled) + RANK_BAR_EMPTY.repeat(RANK_BAR_BLOCKS - filled);
}

function rankPlural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// Time banked in plain words: days under a month, months under a
// year, then years and months (rounded down: never overstates).
function rankBankedWords(ms) {
  const months = Math.floor(ms / MONTH_MS);
  if (months < 1) {
    const days = Math.floor(ms / DAY_MS);
    return days < 1 ? 'less than a day' : rankPlural(days, 'day');
  }
  if (months < 12) return rankPlural(months, 'month');
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest ? `${rankPlural(years, 'year')} ${rankPlural(rest, 'month')}` : rankPlural(years, 'year');
}

// Time still needed in plain words (rounded up to whole days, so the
// words never promise the rank sooner than the date does).
function rankNeededWords(ms) {
  if (ms < MONTH_MS) return rankPlural(Math.max(1, Math.ceil(ms / DAY_MS)), 'day');
  const months = Math.floor(ms / MONTH_MS);
  const days = Math.min(30, Math.ceil((ms - months * MONTH_MS) / DAY_MS));
  return days ? `${rankPlural(months, 'month')} and ${rankPlural(days, 'day')}` : rankPlural(months, 'month');
}

function rankDateWords(date) {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

// The line plus the bar under it, from a rankProgress result.
function rankProgressText(p) {
  if (!p) return null;
  const cur = rankShortName(p.current.name);
  const banked = rankBankedWords(p.bankedMs);
  const line = p.next
    ? `Rank progress: ${cur}, ${banked} banked. Next rank ${rankShortName(p.next.name)} in ${rankNeededWords(p.neededMs)}, on ${rankDateWords(p.reachDate)}.`
    : `Rank progress: ${cur}, ${banked} banked. You hold the top rank.`;
  return `${line}\n${rankProgressBar(p.fraction)}`;
}

// The progress result for the person who owns an RSN, or null when
// no one owns it or they have no tenure record. deps are for tests.
function rankProgressResultForRsn(rsn, nowMs = Date.now(), deps = {}) {
  try {
    const membershipMod = require('../membership');
    const tenure = require('../ranks/tenure');
    const links = deps.links || membershipMod.loadLinks();
    const owner = membershipMod.computeOwnerMap(links).get(membershipMod.normName(rsn));
    if (!owner) return null;
    const rec = (deps.getRecord || tenure.getRecord)(owner);
    if (!rec) return null;
    const ladder = deps.ladder || config.seniorityRanks;
    return rankProgress(tenure.accruedMs(rec, nowMs), ladder, nowMs);
  } catch (e) {
    return null; // never break the card over the progress read
  }
}

// The progress text for the person who owns an RSN, or null when no
// one owns it or they have no tenure record. deps are for tests.
function rankProgressForRsn(rsn, nowMs = Date.now(), deps = {}) {
  return rankProgressText(rankProgressResultForRsn(rsn, nowMs, deps));
}

// ---- Rank band on the profile picture (Dec 26, 2026) ----------------
// The same progress, drawn into the card picture itself by the card
// service (route /profile-band): the count is rung-relative, days
// served inside the current rung over that rung's own length, in
// the owner's picked shape ("8 of 30 days to Acolyte"); the bar
// fills by the rung share; the line under it names the next rank
// and the date it lands. The top rank has no next: the count names
// the days at the top rank, the bar stands full, and there is no
// next line. Facts only here; the service draws.
function rankBandFacts(p) {
  if (!p) return null;
  const cur = rankShortName(p.current.name);
  if (!p.next) {
    const days = Math.max(0, Math.floor((p.bankedMs - p.current.minMonths * MONTH_MS) / DAY_MS));
    return { label: 'Rank progress', count: `${rankPlural(days, 'day')} at ${cur}`, fraction: 1, nextLine: null };
  }
  const fromMs = p.current.minMonths * MONTH_MS;
  const rungDays = Math.round(((p.next.minMonths - p.current.minMonths) * MONTH_MS) / DAY_MS);
  // Full days served inside the rung, capped one short of the rung
  // length: the count never reads as a finished rung before the
  // rank lands (the never-early rule rankNeededWords keeps).
  const intoDays = Math.min(
    Math.max(0, Math.floor((p.bankedMs - fromMs) / DAY_MS)),
    Math.max(0, rungDays - 1),
  );
  return {
    label: 'Rank progress',
    count: `${intoDays} of ${rankPlural(rungDays, 'day')} to ${rankShortName(p.next.name)}`,
    fraction: p.fraction,
    nextLine: `Next rank: ${rankShortName(p.next.name)} · ${rankDateWords(p.reachDate)}`,
  };
}

// The band facts for the person who owns an RSN: exactly the
// members rankProgressForRsn answers for, or null. deps for tests.
function rankBandForRsn(rsn, nowMs = Date.now(), deps = {}) {
  return rankBandFacts(rankProgressResultForRsn(rsn, nowMs, deps));
}

// Draw the rank band into the bot's own copy of the site card
// picture (the site file itself is never touched: it is also the
// website's share card). Any failure - no band facts, the service
// down, bad bytes back - posts the plain picture, the same
// never-break-the-card rule the text line followed. deps for tests.
async function bandedSitePayload(rsn, payload, deps = {}) {
  try {
    const facts = (deps.bandForRsn || rankBandForRsn)(rsn);
    if (!facts || !payload || !Array.isArray(payload.files) || !payload.files.length) return payload;
    const raw = payload.files[0] && payload.files[0].attachment;
    if (!Buffer.isBuffer(raw) || raw.length < 8 || !raw.subarray(0, 8).equals(PNG_SIGNATURE)) return payload;
    const card = await (deps.fetchCard || fetchCard)('/profile-band', {
      image: raw.toString('base64'),
      label: facts.label,
      count: facts.count,
      fraction: facts.fraction,
      nextLine: facts.nextLine,
    });
    if (!card || card.length < 8 || !card.subarray(0, 8).equals(PNG_SIGNATURE)) return payload;
    return { ...payload, files: [new AttachmentBuilder(card, { name: 'profile.png' })] };
  } catch (e) {
    return payload; // never break the card over the band
  }
}

// Appends the progress text to a rendered hub payload's content.
// Null text returns the payload untouched (same object).
function withRankProgress(out, text) {
  if (!text) return out;
  return { ...out, content: out.content ? `${out.content}\n${text}` : text };
}

async function hubRender(st, userId) {
  const card = await hubTabCard(st, userId);
  if (!card) return null;
  if (card.passthrough) return card.payload;
  let rows;
  if (st.mode === 'sw') {
    rows = [...hubTabRows(st), ...await hubSwitcherRows(st, userId)];
  } else if (st.mode === 'cmp') {
    rows = [...hubTabRows(st), ...hubComparePickerRows(st, userId)];
  } else {
    rows = [...(card.rows || []), ...hubTabRows(st), hubBranchRow(st, userId)];
    // The Full clog view is one row over the limit. Its three view
    // buttons sit beside Dry and Gains so the bottom row stays.
    if (rows.length > 5) {
      const views = rows.findIndex((r) => rowHas(r, 'hub:dryview:'));
      const tabs = rows.findIndex((r) => rowHas(r, 'hub:tab:dry:'));
      if (views >= 0 && tabs >= 0) {
        rows[tabs] = joinRows(rows[tabs], rows[views]);
        rows.splice(views, 1);
      }
    }
  }
  const out = { components: rows.slice(0, 5) };
  if (card.files) out.files = card.files;
  const overview = (st.tab || 'overview') === 'overview';
  if (card.content) out.content = card.content;
  else if (!overview) {
    const line = updatedLineFor(st.rsn);
    if (line) out.content = line;
  }
  // Overview carries no loose text over the picture: the Updated
  // line and the rank progress sentence that rode here moved into
  // the picture itself as the rank band (Dec 26, 2026). The other
  // tabs keep their Updated line; their pictures carry no band.
  const picture = pictureOf(out);
  return layouts.applyLayout(LAYOUT.hub, out, {
    editsInPlace: true,
    slots: { State: hubEncode(st), 'RSN slug': siteSlug(st.rsn), ...(picture ? { Picture: picture } : {}) },
  });
}

async function hubPayload(rsn, userId, init = {}) {
  const st = {
    tab: HUB_TABS.includes(init.tab) ? init.tab : 'overview',
    rsn,
    sub: init.sub || '',
    ui: init.ui || '',
    owner: userId || '',
    mode: '',
  };
  return hubRender(st, userId);
}

function hubMsg(payload) {
  // Card style (Surface 15): a new-style payload forwards whole,
  // minus its local content mirror (the live API rejects a content
  // field beside the new-style flag; the mirror is read locally by
  // the hub shell and the card probes, never posted).
  if (payload && payload.flags) {
    const out = { ...payload, attachments: [] };
    delete out.content;
    return out;
  }
  const msg = { content: payload.content || '', components: payload.components || [] };
  if (payload.files) { msg.files = payload.files; msg.attachments = []; }
  else { msg.files = []; msg.attachments = []; }
  return msg;
}

// Button press on a posted hub: swap the card in place. A
// content-only result answers privately and leaves the hub.
async function hubUpdate(interaction, st) {
  // Ack first (Dec 15, 2026, deep review B4): the render below can
  // fetch from the card service, and building it before acking
  // could pass Discord's 3-second window - the view changed but
  // the tapper saw "interaction failed".
  await pressSwap(interaction, () => hubRender(st, interaction.user.id));
}

// Select/modal flow on a posted hub: the interaction was already
// deferred, so the new view goes through editReply.
async function hubEditReply(interaction, st) {
  await pressSwap(interaction, () => hubRender(st, interaction.user.id));
}

// The board matching the hub's tab: Overview -> Overall,
// Skills -> Skills, Clogs -> Clogs, Dry -> Driest, Gains ->
// Gains, PvM -> the open boss's board (variant included).
function hubBoardStateFor(st) {
  const lb = lbDefaultState();
  if (st.tab === 'skills') {
    lb.v = 'skills';
    lb.k = st.sub && SKILL_ORDER.includes(st.sub) ? st.sub : 'attack';
  } else if (st.tab === 'pvm') {
    lb.v = 'pvm';
    const fam = hubVariantFamily(st.sub);
    if (fam) {
      lb.k = fam.keys[1];
      lb.var = st.sub === fam.keys[0] ? null : Math.max(0, fam.keys.indexOf(st.sub, 1) - 1);
    } else lb.k = st.sub || 'zulrah';
  } else if (st.tab === 'clogs') {
    lb.v = 'clogs';
    if (!st.sub || st.sub === 'total' || st.sub === 'clues') lb.k = 'total';
    else lb.k = (CLOG_PAGES[st.sub] || [])[1] || 'total';
  } else if (st.tab === 'dry') {
    lb.v = 'driest';
  } else if (st.tab === 'gains') {
    lb.v = 'gains';
    lb.gd = gainsPeriod(st.ui || 'week');
  }
  return lb;
}

async function hubLbBranch(interaction, st) {
  await pressSwap(interaction, async () => {
    const payload = await lbView(hubBoardStateFor(st), interaction.user.id, false);
    return { ...payload, components: attachBack(payload.components || [], hubBackRow(st)) };
  });
}

// A compare opened from the hub: the presser's main linked
// account fills the second side, unless they have no linked
// account or the profile on show is their own — then a picker
// (their other linked accounts or Type a name) fills it.
async function hubCmpBranch(interaction, st) {
  const uid = interaction.user.id;
  const linked = savedRsnsFor(uid);
  const main = getRsn(uid);
  const hubIsOwn = linked.some((r) => normName(r) === normName(st.rsn));
  if (!linked.length || hubIsOwn || !main || normName(main) === normName(st.rsn)) {
    await hubUpdate(interaction, { ...st, mode: 'cmp' });
    return;
  }
  await hubCmpRender(interaction, st, main);
}

async function hubCmpRender(interaction, st, other) {
  const uid = interaction.user.id;
  await pressSwap(interaction, async () => {
    if (normName(other) === normName(st.rsn)) return { content: 'Pick two different players to compare.' };
    const gate = await ownAccountGate(uid, st.rsn) || await ownAccountGate(uid, other);
    if (gate) return gate;
    const payload = await compareOverallPayload(st.rsn, other, uid, uid);
    return { ...payload, components: attachBack(payload.components || [], hubBackRow(st)) };
  });
}

async function handleHubButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const kind = parts[1];
  const uid = interaction.user.id;
  if (kind === 'tab') {
    const st = hubDecode(parts.slice(3).join(':'));
    const tab = parts[2];
    if (!st.rsn || !HUB_TABS.includes(tab)) return staleCardNote(interaction);
    await hubUpdate(interaction, { tab, rsn: st.rsn, sub: '', ui: '', owner: st.owner, mode: '' });
    return;
  }
  // Two-segment kinds carry an argument before the state.
  const argKinds = new Set(['alt', 'var', 'gain', 'clogcat', 'drycat', 'dryview']);
  const st = hubDecode((argKinds.has(kind) ? parts.slice(3) : parts.slice(2)).join(':'));
  if (!st.rsn) return staleCardNote(interaction);
  switch (kind) {
    case 'lb': await hubLbBranch(interaction, st); return;
    case 'cmp': await hubCmpBranch(interaction, st); return;
    case 'chg': {
      if (!await hubOwnerGate(interaction, st)) return;
      await hubUpdate(interaction, { ...st, mode: 'sw' });
      return;
    }
    case 'swx': await hubUpdate(interaction, { ...st, mode: '' }); return;
    case 'alt': {
      if (!await hubOwnerGate(interaction, st)) return;
      const idx = parseInt(parts[2], 10) || 0;
      const alts = savedRsnsFor(uid)
        .filter((r) => normName(r) !== normName(st.rsn)).slice(0, 3);
      const alt = alts[idx];
      if (!alt) return staleCardNote(interaction);
      await hubUpdate(interaction, { ...st, rsn: alt, mode: '' });
      return;
    }
    case 'name': {
      if (!await hubOwnerGate(interaction, st)) return;
      const modal = new ModalBuilder()
        .setCustomId(`hubmodal:sw:${hubEncode({ ...st, mode: '' })}`)
        .setTitle('Type a name')
        .addLabelComponents(labelForTextInput(
          new TextInputBuilder().setCustomId('name').setLabel('RuneScape name')
            .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12)));
      await interaction.showModal(modal).catch(() => {});
      return;
    }
    case 'cmpname': {
      const modal = new ModalBuilder()
        .setCustomId(`hubmodal:cmp:${hubEncode({ ...st, mode: '' })}`)
        .setTitle('Type a name')
        .addLabelComponents(labelForTextInput(
          new TextInputBuilder().setCustomId('name').setLabel('RuneScape name')
            .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12)));
      await interaction.showModal(modal).catch(() => {});
      return;
    }
    case 'pickboss': {
      await hubUpdate(interaction, { ...st, ui: `P:${compareCategoryOf(st.sub)}:0` });
      return;
    }
    case 'clogpick': await hubUpdate(interaction, { ...st, ui: 'P:Bosses:0' }); return;
    case 'clogcat': await hubUpdate(interaction, { ...st, ui: `P:${parts[2]}:0` }); return;
    case 'clogtotal': {
      await hubUpdate(interaction, { tab: 'clogs', rsn: st.rsn, sub: 'total', ui: '', owner: st.owner, mode: '' });
      return;
    }
    case 'todry': {
      await hubUpdate(interaction, { tab: 'dry', rsn: st.rsn, sub: st.sub, ui: '', owner: st.owner, mode: '' });
      return;
    }
    case 'topvm': {
      await hubUpdate(interaction, { tab: 'pvm', rsn: st.rsn, sub: st.sub, ui: '', owner: st.owner, mode: '' });
      return;
    }
    case 'toclues': {
      await hubUpdate(interaction, { tab: 'clogs', rsn: st.rsn, sub: 'clues', ui: `from:${st.sub}`, owner: st.owner, mode: '' });
      return;
    }
    case 'todrypage': {
      const from = st.ui && st.ui.startsWith('from:') ? st.ui.slice(5) : 'list';
      await hubUpdate(interaction, { tab: 'dry', rsn: st.rsn, sub: from, ui: '', owner: st.owner, mode: '' });
      return;
    }
    case 'skillgrid': {
      await hubUpdate(interaction, { tab: 'skills', rsn: st.rsn, sub: '', ui: '', owner: st.owner, mode: '' });
      return;
    }
    case 'drylist': await hubUpdate(interaction, { ...st, mode: '' }); return;
    case 'gain': await hubUpdate(interaction, { ...st, ui: gainsPeriod(parts[2]) }); return;
    case 'var': {
      const fam = hubVariantFamily(st.sub);
      if (!fam) return staleCardNote(interaction);
      const sub = parts[2] === '-' ? fam.keys[0] : fam.keys[parseInt(parts[2], 10) + 1];
      if (!sub) return staleCardNote(interaction);
      await hubUpdate(interaction, { ...st, sub });
      return;
    }
    case 'drycat': {
      await hubUpdate(interaction, { tab: 'dry', rsn: st.rsn, sub: 'list', ui: `full:${parts[2]}`, owner: st.owner, mode: '' });
      return;
    }
    case 'dryview': {
      const v = DRY_VIEWS.includes(parts[2]) ? parts[2] : 'uniques';
      await hubUpdate(interaction, { tab: 'dry', rsn: st.rsn, sub: 'list', ui: v, owner: st.owner, mode: '' });
      return;
    }
    case 'unlink': {
      // Only the owner of the RSN on show can unlink it (the
      // button only renders for them, and the press is checked
      // again here against the presser's own link list).
      if (!savedRsnsFor(uid).some((r) => normName(r) === normName(st.rsn))) {
        await interaction.reply({ content: 'That is not one of your linked RSNs.', ephemeral: true }).catch(() => {});
        return;
      }
      const enc = hubEncode({ ...st, mode: '' });
      await interaction.reply({
        content: `Unlink **${st.rsn}** from your link list?`,
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`hub:unlinkyes:${enc}`).setLabel('Unlink').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(`hub:unlinkno:${enc}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary))],
        ephemeral: true,
      }).catch(() => {});
      return;
    }
    // The answer replaces the question, so its buttons go with it.
    case 'unlinkyes': {
      await pressAck(interaction);
      const { unlinkOwnRsn, unlinkResultText } = require('../website/plugin-connect');
      const res = savedRsnsFor(uid).some((r) => normName(r) === normName(st.rsn))
        ? await unlinkOwnRsn(interaction.client, uid, st.rsn) : null;
      await interaction.editReply({
        content: res ? unlinkResultText(res) : `**${st.rsn}** is not one of your linked RSNs, so there is nothing to unlink.`,
        components: [],
      }).catch(() => {});
      return;
    }
    case 'unlinkno': {
      await pressAck(interaction);
      await interaction.editReply({ content: `Nothing changed. **${st.rsn}** is still linked.`, components: [] }).catch(() => {});
      return;
    }
    default: return staleCardNote(interaction);
  }
}

async function handleHubSelect(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const kind = parts[1];
  const value = String((interaction.values || [])[0] || '');
  const st = hubDecode(parts.slice(2).join(':'));
  if (!st.rsn || !value) return staleCardNote(interaction);
  await interaction.deferUpdate().catch(() => {});
  if (kind === 'skillpick') {
    if (!SKILL_ORDER.includes(value)) return staleCardNote(interaction);
    await hubEditReply(interaction, { ...st, sub: value, mode: '' });
  } else if (kind === 'bosscat') {
    await hubEditReply(interaction, { ...st, ui: `P:${value}:0` });
  } else if (kind === 'bosspick') {
    if (value.startsWith('page:')) {
      const cat = String(st.ui || '').split(':')[1] || compareCategoryOf(st.sub);
      await hubEditReply(interaction, { ...st, ui: `P:${cat}:${value.slice(5)}` });
    } else if (value !== 'none' && kcEntry(value)) {
      await hubEditReply(interaction, { ...st, sub: value, ui: '', mode: '' });
    } else await staleCardNote(interaction);
  } else if (kind === 'clogpage') {
    if (value.startsWith('pg:')) {
      const cat = String(st.ui || '').split(':')[1] || 'Bosses';
      await hubEditReply(interaction, { ...st, ui: `P:${cat}:${value.slice(3)}` });
    } else if (value === 'clues') {
      await hubEditReply(interaction, { ...st, sub: 'clues', ui: '', mode: '' });
    } else {
      await hubEditReply(interaction, { ...st, sub: value, ui: '', mode: '' });
    }
  } else if (kind === 'drypick') {
    if (value.startsWith('b:')) await hubEditReply(interaction, { ...st, sub: value.slice(2), mode: '' });
    else if (value.startsWith('c:')) await hubEditReply(interaction, { ...st, sub: `clue:${value.slice(2)}`, mode: '' });
    else await staleCardNote(interaction);
  } else if (kind === 'clanpick') {
    if (st.owner && interaction.user.id !== st.owner) {
      await interaction.followUp({
        content: "You can't change the players on someone else's card. Use the button below to make your own.",
        components: [hubMineRow(st)],
        ephemeral: true,
      }).catch(() => {});
      return;
    }
    await hubEditReply(interaction, { ...st, rsn: value, mode: '' });
  } else if (kind === 'cmppick') {
    await hubCmpRender(interaction, st, value);
  } else await staleCardNote(interaction);
}

async function handleHubModal(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const purpose = parts[1];
  const st = hubDecode(parts.slice(2).join(':'));
  if (!st.rsn) return staleCardNote(interaction);
  const name = String(interaction.fields.getTextInputValue('name') || '').trim().replace(/\s+/g, ' ');
  if (!RSN_RE.test(name)) {
    await interaction.reply({ content: 'That name has characters RuneScape does not allow. Try again.', ephemeral: true }).catch(() => {});
    return;
  }
  if (purpose === 'sw') {
    if (st.owner && interaction.user.id !== st.owner) {
      await interaction.reply({
        content: "You can't change the players on someone else's card. Use the button below to make your own.",
        components: [hubMineRow(st)],
        ephemeral: true,
      }).catch(() => {});
      return;
    }
    await interaction.deferUpdate().catch(() => {});
    await hubEditReply(interaction, { ...st, rsn: name, mode: '' });
    return;
  }
  if (purpose === 'cmp') {
    await interaction.deferUpdate().catch(() => {});
    await hubCmpRender(interaction, st, name);
  }
}

async function handleHubBackButton(interaction) {
  const st = hubDecode(String(interaction.customId || '').slice('hubback:'.length));
  if (!st.rsn) return staleCardNote(interaction);
  if (interaction.deferred || interaction.replied) {
    await hubEditReply(interaction, { ...st, mode: '' });
  } else {
    await hubUpdate(interaction, { ...st, mode: '' });
  }
}

// The Make my own button on the not-your-card note: posts the
// same hub in the channel as the presser's own card.
async function handleHubMineButton(interaction) {
  const st = hubDecode(String(interaction.customId || '').slice('hubmine:'.length));
  if (!st.rsn) return staleCardNote(interaction);
  await pressAck(interaction);
  const payload = await hubPayload(st.rsn, interaction.user.id, {
    tab: st.tab, sub: st.sub, ui: st.tab === 'gains' ? st.ui : '',
  }).catch((e) => {
    console.error('[showoff] make my own failed:', e && e.message);
    return { content: CARD_FAILED_NOTE };
  });
  if (!payload) return pressNote(interaction, null);
  const sent = interaction.channel && payload.files
    ? await interaction.channel.send(hubMsg(payload)).catch(() => null) : null;
  // The note being edited is the presser's own private one.
  if (sent) {
    await interaction.editReply({ content: 'Your card is posted in the channel.', components: [] }).catch(() => {});
  } else if (payload.files) {
    await interaction.editReply(hubMsg(payload)).catch(() => {});
  } else {
    await interaction.editReply({
      content: payload.content || '', embeds: payload.embeds || [], components: payload.components || [],
    }).catch(() => {});
  }
}

// The Profile button on a standalone card: swaps the message
// into the hub on the same player at the matching tab/sub-view.
async function handleProfileButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const tab = parts[1];
  const rsn = String(parts[parts.length - 1] || '').replace(/_/g, ' ');
  const sub = parts.slice(2, -1).join(':');
  if (!rsn || !HUB_TABS.includes(tab)) return staleCardNote(interaction);
  const init = { tab, sub: '', ui: '' };
  if (tab === 'skills') init.sub = sub !== '-' && SKILL_ORDER.includes(sub) ? sub : '';
  else if (tab === 'pvm') init.sub = sub !== '-' ? sub : '';
  else if (tab === 'clogs') init.sub = !sub || sub === '-' ? 'total' : sub;
  else if (tab === 'dry') init.sub = !sub || sub === '-' ? 'list' : sub;
  else if (tab === 'gains') init.ui = gainsPeriod(sub);
  await pressSwap(interaction, () => hubPayload(rsn, interaction.user.id, init), { keepRows: true });
}

// The Open profile button on a leaderboard: a picker listing the
// board's current page of players; picking one swaps into their
// hub on the matching tab.
async function handleLbProfileButton(interaction) {
  const st = lbDecode(String(interaction.customId || '').slice('lbprof:'.length));
  await pressSwap(interaction, async () => {
    const board = lbBuildBoard(st, await rankedNames());
    const payload = await lbView(st, interaction.user.id, false);
    if (!payload.files) return payload;
    const pages = Math.max(1, Math.ceil(board.rows.length / LB_PAGE_SIZE));
    const page = Math.min(st.p || 0, pages - 1);
    const slice = board.rows.slice(page * LB_PAGE_SIZE, page * LB_PAGE_SIZE + LB_PAGE_SIZE);
    let tab = 'overview';
    let sub = '-';
    if (st.v === 'skills') { tab = 'skills'; sub = st.k && SKILL_ORDER.includes(st.k) ? st.k : '-'; }
    else if (st.v === 'pvm') { tab = 'pvm'; sub = st.k || '-'; }
    else if (st.v === 'clogs') {
      tab = 'clogs';
      sub = !st.k || st.k === 'total' ? 'total'
        : (Object.keys(CLOG_PAGES).find((k) => CLOG_PAGES[k][1] === st.k) || 'total');
    } else if (st.v === 'gains') tab = 'gains';
    else if (st.v === 'driest') tab = 'dry';
    const sel = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`lbprofpick:${tab}:${sub}`)
      .setPlaceholder('Pick a player')
      .addOptions(slice.map((r) => ({ label: String(r.name).slice(0, 100), value: String(r.name) }))));
    // The player picker needs a whole row, so the board's own rows
    // get four. On the two full boards something has to give: Gains
    // puts XP / KC beside the page flips, and a boss board swaps its
    // boss menu for the player menu (any press brings it back).
    let rows = attachBack(payload.components || [], backRowFor(findBackRow(interaction.message)), 4);
    if (rows.length > 4 && st.v === 'gains') {
      const kind = rows.findIndex((r) => rowHas(r, 'lbg:xp:'));
      const flips = rows.findIndex((r) => rowHas(r, 'lbpage:'));
      if (kind >= 0 && flips >= 0) {
        rows[flips] = joinRows(rows[kind], rows[flips]);
        rows = rows.filter((_, i) => i !== kind);
      }
    }
    if (rows.length > 4) rows = rows.filter((r) => !rowHas(r, 'lbpick:'));
    return { ...payload, components: [...rows, sel] };
  });
}

async function handleLbProfileSelect(interaction) {
  const parts = String(interaction.customId || '').split(':');
  const tab = parts[1];
  const sub = parts.slice(2).join(':');
  const rsn = String((interaction.values || [])[0] || '');
  if (!rsn || !HUB_TABS.includes(tab)) return staleCardNote(interaction);
  const init = { tab, sub: '', ui: '' };
  if (tab === 'skills') init.sub = sub !== '-' ? sub : '';
  else if (tab === 'pvm') init.sub = sub !== '-' ? sub : '';
  else if (tab === 'clogs') init.sub = sub || 'total';
  else if (tab === 'dry') init.sub = 'list';
  await pressSwap(interaction, () => hubPayload(rsn, interaction.user.id, init), { keepRows: true });
}

// Daily Wise Old Man sync (Nov 2, 2026): ask WOM to refresh
// every ranked player's snapshot from the hiscores, then warm
// all four gains periods into the file cache. The refresh also
// seeds the stats cache, so every WOM-fed card gets fresher
// numbers. Failures are counted and logged, never swallowed;
// a player WOM rejects keeps their last snapshot and totals.
async function syncWomGains() {
  const names = await rankedNames();
  let updated = 0;
  let failed = 0;
  let warmed = 0;
  // One write per store for the whole run instead of one per
  // player/period (Dec 15, 2026, deep review E2): the batch holds
  // the cache, gains and vault writes and flushes each store once
  // at the end. Coverage is identical - same players, same periods.
  beginWriteBatch();
  try {
    for (const rsn of names) {
      if (await updatePlayer(rsn)) updated += 1; else failed += 1;
      for (const p of GAINS_PERIODS) {
        if (await getPlayerGains(rsn, p)) warmed += 1;
      }
    }
  } finally {
    endWriteBatch();
  }
  console.log(`WOM gains sync: ${updated}/${names.length} players updated, ${warmed} period totals warmed${failed ? `, ${failed} updates failed` : ''}.`);
}

module.exports = { fetchCard, cardDownEmbed, CARD_DOWN, v2TextFields, v2PictureFields, profileTextPayload, CARD_DOWN_FOOTER, HOUSE_RED, rankProgress, rankProgressBar, rankProgressText, rankProgressForRsn, skillStandings, skillRank, rankBandFacts, rankBandForRsn, bandedSitePayload, withRankProgress, RANK_BAR_FILL, RANK_BAR_EMPTY, RANK_BAR_BLOCKS, lbEncode, lbDecode, lbBuildBoard, hubBranchRow, lruTouch, cmpKnownNames, cmpSearchMemo, CMP_CACHE_MAX, hubMsg, handleKcCommand, handleClogCommand, handleProfileCommand, handleLeaderboardCommand, handleSkillsCommand, handleTotalCommand, handleCompareCommand, handleDryCommand, handleGainsCommand, handleGainsButton, handleBridgeButton, handleRefreshButton, updatedAgoText, handleDryCatButton, handleDryViewButton, handleDryPickSelect, dryListPayload, syncWomGains, commands, kcPayload, clogPayload, profilePayload, generalProfileCardData, generalProfilePayload, cardTrackedNames, leaderboardPayload, skillsPayload, skillsCardAttachment, pvmCardAttachment, pvmCardData, totalPayload, siteCardPayload, PROFILE_NOT_READY, PROFILE_NOT_TRACKED, PROFILE_SITE_DOWN, STALE_CARD_NOTE, slashReply, skillPayload, dryPayload, gainsPayload, compareOverallPayload, compareSkillsPayload, compareBossPayload, compareBossBasePayload, compareClogsPayload, rankedNames, handleCompareButton, handleCompareBossSelect, handleCompareSkillSelect, handleCompareClogSelect, handleCompareSwapButton, handleCompareSwapModal, handleCompareAltButton, handleCompareMineButton, handleLeaderboardButton, handleLeaderboardSelect, handleLbSwapButton, handleLbBackButton, handleHubButton, handleHubSelect, handleHubModal, handleHubBackButton, handleHubMineButton, handleProfileButton, handleLbProfileButton, handleLbProfileSelect, hubPayload, checkCooldown, noteUse, COOLDOWN_MS, takeActivity, progressBar, prettyMetric, clogPageForCommand, unlinkedPayload, refreshProfileLuck, ensureSynced, isCold, handleAutocomplete, kcAutocompleteChoices, clogAutocompleteChoices, dryAutocompleteChoices, dryScoredKeys, KC_KEYS, CLOG_PAGES, kcEntry, kcCardBody };
