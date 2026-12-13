// /character — the clan-side character card + maker (Dec 13, 2026).
//
// The character record itself lives in the OSRS Fitness Worker (one shared
// record for the website designer, this bot, and the public portrait
// routes). This module is a client of that Worker:
//   GET  /api/public/catalogue            — what can be worn / designed
//   GET  /api/bot/character/<discordId>   — card data (bot-secret header)
//   POST /api/bot/character/save          — save the clicker's own look
//   POST /api/bot/renders/enqueue         — start a draft portrait cooking
//   POST /api/bot/pets/sync               — push collection-log pet ownership
//
// Trust rule: a save only ever names the Discord id taken from the verified
// interaction object in this file — never a typed field, never an option.
// The Edit flow edits the CLICKER's own character, whoever's card it is on.
//
// Pets: a member is only offered pets their collection log proves they own
// (RuneProfile "All Pets" page, quantity > 0, across their linked RSNs).
// Ownership is also enforced again by the Worker at save time.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const { ZAMORAK_RED } = require('./utils');
const { linkedRsns } = require('./role-watch');
const runeprofile = require('./runeprofile');

const API_BASE = (process.env.CHARACTER_API_URL || 'https://osrsfitness.oathforsaken.cc').replace(/\/$/, '');
const BOT_SECRET = process.env.BOT_API_SECRET || '';
const FETCH_TIMEOUT_MS = 9000;

const LOOK_SLOTS = [0, 1, 2, 3, 4, 7, 9, 10]; // canonical key order, mirrors the Worker's looks data

async function api(path, { method = 'GET', body, bot = false } = {}) {
  if (bot && !BOT_SECRET) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      signal: ctl.signal,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(bot ? { 'x-bot-secret': BOT_SECRET } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- catalogue (cached; the editors read it constantly) ----------

let catalogueCache = null;
let catalogueAt = 0;
const CATALOGUE_TTL_MS = 60 * 60 * 1000;

function normalizeCatalogue(raw) {
  if (!raw || !Array.isArray(raw.items) || !Array.isArray(raw.slots)) return null;
  const items = raw.items.filter((i) => i && typeof i.id === 'number' && LOOK_SLOTS.includes(i.slot));
  const bySlot = new Map(LOOK_SLOTS.map((s) => [s, []]));
  for (const it of items) bySlot.get(it.slot).push(it);
  for (const list of bySlot.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  const design = normalizeDesign(raw.design);
  const pets = Array.isArray(raw.pets) ? raw.pets.filter((p) => p && typeof p.id === 'number' && typeof p.name === 'string') : [];
  return { slots: raw.slots, items, bySlot, design, pets };
}

// The design half of the catalogue, normalised to one internal shape:
// parts: [{ id, name, variants: [{ id, name }] }], colourGroups:
// [{ id, name, colours: [cssHex, ...] }]. Whatever the Worker serves, this
// is the single seam that translates it.
function normalizeDesign(d) {
  const empty = { parts: [], colourGroups: [] };
  if (!d || typeof d !== 'object') return empty;
  const parts = (Array.isArray(d.parts) ? d.parts : []).map((p) => ({
    id: p.id,
    name: String(p.name || p.id),
    variants: (Array.isArray(p.variants) ? p.variants : []).map((v) => ({ id: v.id, name: String(v.name || v.id) })),
  })).filter((p) => p.variants.length > 1);
  const colourGroups = (Array.isArray(d.colourGroups) ? d.colourGroups : []).map((g) => ({
    id: g.id,
    name: String(g.name || g.id),
    colours: Array.isArray(g.colours) ? g.colours : [],
  })).filter((g) => g.colours.length > 1);
  return { parts, colourGroups };
}

async function getCatalogue(force = false) {
  const now = Date.now();
  if (!force && catalogueCache && now - catalogueAt < CATALOGUE_TTL_MS) return catalogueCache;
  const raw = await api('/api/public/catalogue');
  const norm = normalizeCatalogue(raw);
  if (norm) {
    catalogueCache = norm;
    catalogueAt = now;
    return norm;
  }
  return catalogueCache; // stale beats nothing; null only if never fetched
}

// ---------- design draft <-> API object ----------
// Draft design is held as indices into the normalised catalogue:
// { v: { partIdx: variantIdx }, c: { groupIdx: colourIdx } }.

function designToApi(draft, catalogue) {
  if (!catalogue || !draft) return undefined;
  const parts = {};
  for (const [pi, vi] of Object.entries(draft.v || {})) {
    const part = catalogue.design.parts[Number(pi)];
    const variant = part && part.variants[Number(vi)];
    if (part && variant) parts[part.id] = variant.id;
  }
  const colours = {};
  for ( const [gi, ci] of Object.entries(draft.c || {})) {
    const group = catalogue.design.colourGroups[Number(gi)];
    if (group && group.colours[Number(ci)] !== undefined) colours[group.id] = Number(ci);
  }
  if (!Object.keys(parts).length && !Object.keys(colours).length) return undefined;
  return { parts, colours };
}

function designFromApi(obj, catalogue) {
  const draft = { v: {}, c: {} };
  if (!obj || !catalogue) return draft;
  const parts = obj.parts || {};
  catalogue.design.parts.forEach((part, pi) => {
    if (parts[part.id] === undefined) return;
    const vi = part.variants.findIndex((v) => v.id === parts[part.id]);
    if (vi > 0) draft.v[pi] = vi; // 0 is the default variant; the draft only carries changes
  });
  const colours = obj.colours || {};
  catalogue.design.colourGroups.forEach((group, gi) => {
    if (colours[group.id] !== undefined && Number(colours[group.id]) !== 0) draft.c[gi] = Number(colours[group.id]);
  });
  return draft;
}

// ---------- pets ----------

// The pets a member's collection log proves they own: { id, name } list,
// unioned across their linked RSNs, from the cached RuneProfile pages.
function ownedPets(userId) {
  const byId = new Map();
  for (const rsn of linkedRsns(userId)) {
    const page = runeprofile.getCachedClogPageItems(rsn, 'Other', 'All Pets');
    if (!page || !Array.isArray(page.items)) continue;
    for (const it of page.items) {
      if (it && typeof it.id === 'number' && (it.quantity || 0) > 0 && !byId.has(it.id)) {
        byId.set(it.id, { id: it.id, name: String(it.name || it.id) });
      }
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Refresh a member's All Pets pages from RuneProfile, then push their
// ownership to the Worker. Used when they open the editor, so a pet earned
// recently is offered without waiting for the daily sync.
async function syncPetsFor(userId) {
  for (const rsn of linkedRsns(userId)) {
    await runeprofile.getClogPageWithItems(rsn, 'Other', 'All Pets').catch(() => null);
  }
  const pets = ownedPets(userId).map((p) => p.id);
  await api('/api/bot/pets/sync', { method: 'POST', bot: true, body: { entries: [{ discordId: userId, pets }] } });
  return pets;
}

// Daily job: push ownership for every linked member the bot knows about.
// Cache-only (no RuneProfile fetches): the cache warms through normal use.
async function syncAllPets() {
  const fs = require('fs');
  const path = require('path');
  let links = {};
  try {
    links = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'rsn-links.json'), 'utf8'));
  } catch {
    return;
  }
  const userIds = Object.keys(links || {}).filter((id) => /^\d{15,25}$/.test(id));
  for (let i = 0; i < userIds.length; i += 50) {
    const entries = userIds.slice(i, i + 50).map((discordId) => ({
      discordId,
      pets: ownedPets(discordId).map((p) => p.id),
    }));
    await api('/api/bot/pets/sync', { method: 'POST', bot: true, body: { entries } });
  }
}

// ---------- the card ----------

function fmt(n) {
  return typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US') : '—';
}

function cardPayload(data, targetUser) {
  const embed = new EmbedBuilder().setColor(ZAMORAK_RED);
  const name = (data && data.exists && data.name) || (targetUser && (targetUser.globalName || targetUser.username)) || 'Character';
  embed.setTitle(`${name} — Character`);
  if (data && data.exists) {
    embed.addFields(
      { name: 'Total level', value: fmt(data.totalLevel), inline: true },
      { name: 'Combat', value: fmt(data.combat), inline: true },
      { name: 'Total XP', value: fmt(data.totalXp), inline: true },
    );
  } else {
    embed.setDescription('Default character — nothing saved yet.');
  }
  const portrait = (data && data.portraitUrl) || `${API_BASE}/api/public/portrait/default.png`;
  embed.setImage(portrait.startsWith('http') ? portrait : `${API_BASE}${portrait}`);
  const edit = new ButtonBuilder().setCustomId('char:edit').setLabel('Edit character').setStyle(ButtonStyle.Primary);
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(edit)] };
}

async function characterCommand(interaction) {
  const target = interaction.options.getUser('user') || interaction.user;
  const data = await api(`/api/bot/character/${target.id}`, { bot: true });
  if (data === null && !BOT_SECRET) {
    return interaction.reply({ content: 'The character maker is not switched on yet.', ephemeral: true });
  }
  if (data === null) {
    return interaction.reply({ content: 'The character service is not answering right now. Try again in a bit.', ephemeral: true });
  }
  return interaction.reply(cardPayload(data, target));
}

// ---------- the editor (ephemeral, owner-only, session in memory) ----------

const sessions = new Map(); // token -> session
const SESSION_TTL_MS = 15 * 60 * 1000;
let tokenCounter = 0;

function newSession(ownerId, seed, catalogue) {
  const token = `${Date.now().toString(36)}${(tokenCounter += 1).toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const s = {
    token,
    ownerId,
    outfit: Array.isArray(seed.outfitIds) && seed.outfitIds.length === 8 ? [...seed.outfitIds] : [0, 0, 0, 0, 0, 0, 0, 0],
    design: seed.design || { v: {}, c: {} },
    pet: typeof seed.pet === 'number' ? seed.pet : null,
    section: 'gear',
    slot: 0,
    page: 0,
    designPage: 0,
    portraitUrl: null,
    portraitReady: false,
    touchedAt: Date.now(),
  };
  sessions.set(token, s);
  return s;
}

function getSession(token, userId) {
  const s = sessions.get(token);
  if (!s) return null;
  if (Date.now() - s.touchedAt > SESSION_TTL_MS || s.ownerId !== userId) return null;
  s.touchedAt = Date.now();
  return s;
}

function outfitIdsOf(s) {
  return s.outfit.filter((id) => id !== 0);
}

async function refreshPortrait(s, catalogue) {
  const out = await api('/api/bot/renders/enqueue', {
    method: 'POST',
    bot: true,
    body: { discordId: s.ownerId, outfit: outfitIdsOf(s), design: designToApi(s.design, catalogue), pet: s.pet },
  });
  if (out && out.key) {
    s.portraitReady = !!out.ready;
    s.portraitUrl = out.ready ? `${API_BASE}/api/public/portrait/look/${out.key}.png` : null;
    s.key = out.key;
  }
  return out;
}

function wornLines(s, catalogue) {
  const lines = [];
  LOOK_SLOTS.forEach((slot, i) => {
    const id = s.outfit[i];
    const item = id ? catalogue.items.find((x) => x.id === id) : null;
    const slotName = (catalogue.slots.find((x) => x.slot === slot) || {}).name || `Slot ${slot}`;
    lines.push(`**${slotName}:** ${item ? item.name : '—'}`);
  });
  return lines;
}

function editorPayload(s, catalogue, note) {
  const embed = new EmbedBuilder().setColor(ZAMORAK_RED).setTitle('Character editor');
  const parts = [];
  if (s.section === 'gear' || s.section === 'pet') parts.push(wornLines(s, catalogue).join('\n'));
  if (s.section === 'design' || s.section === 'designcol') {
    const d = [];
    catalogue.design.parts.forEach((p, pi) => {
      const v = p.variants[s.design.v[pi] || 0];
      d.push(`**${p.name}:** ${v ? v.name : '—'}`);
    });
    catalogue.design.colourGroups.forEach((g, gi) => {
      d.push(`**${g.name}:** colour ${(s.design.c[gi] || 0) + 1} of ${g.colours.length}`);
    });
    parts.push(d.join('\n') || 'No design choices are available yet.');
  }
  if (s.section === 'pet') {
    const pet = s.pet ? (catalogue.pets.find((p) => p.id === s.pet) || { name: `#${s.pet}` }) : null;
    parts.push(`**Pet:** ${pet ? pet.name : 'None'}`);
  }
  if (s.portraitUrl) embed.setImage(s.portraitUrl);
  else parts.push(s.portraitReady === false && s.key ? '*Portrait is rendering — tap Refresh preview.*' : '');
  if (note) parts.push(`\n${note}`);
  embed.setDescription(parts.filter(Boolean).join('\n\n') || 'Your character.');

  const rows = [];
  const sectionSelect = new StringSelectMenuBuilder()
    .setCustomId(`char:sec:${s.token}`)
    .setPlaceholder('Choose a section')
    .addOptions([
      { label: 'Gear equipped', value: 'gear', default: s.section === 'gear' },
      ...(catalogue.design.parts.length ? [{ label: 'Design — style', value: 'design', default: s.section === 'design' }] : []),
      ...(catalogue.design.colourGroups.length ? [{ label: 'Design — colours', value: 'designcol', default: s.section === 'designcol' }] : []),
      { label: 'Pet', value: 'pet', default: s.section === 'pet' },
    ]);
  rows.push(new ActionRowBuilder().addComponents(sectionSelect));

  if (s.section === 'gear') {
    const slotSelect = new StringSelectMenuBuilder()
      .setCustomId(`char:slot:${s.token}`)
      .setPlaceholder('Choose a slot')
      .addOptions(LOOK_SLOTS.map((slot, i) => ({
        label: (catalogue.slots.find((x) => x.slot === slot) || {}).name || `Slot ${slot}`,
        value: String(i),
        default: s.slot === i,
      })));
    rows.push(new ActionRowBuilder().addComponents(slotSelect));
    const items = catalogue.bySlot.get(LOOK_SLOTS[s.slot]) || [];
    const pageCount = Math.max(1, Math.ceil(items.length / 24));
    const page = Math.min(s.page, pageCount - 1);
    const pageItems = items.slice(page * 24, page * 24 + 24);
    const pieceSelect = new StringSelectMenuBuilder()
      .setCustomId(`char:piece:${s.token}`)
      .setPlaceholder(`Choose a piece (page ${page + 1} of ${pageCount})`)
      .addOptions([
        { label: 'Nothing', value: '0', default: s.outfit[s.slot] === 0 },
        ...pageItems.map((it) => ({ label: it.name.slice(0, 100), value: String(it.id), default: s.outfit[s.slot] === it.id })),
      ]);
    rows.push(new ActionRowBuilder().addComponents(pieceSelect));
    if (pageCount > 1) {
      rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`char:page:${s.token}:prev`).setLabel('◀ Pieces').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
        new ButtonBuilder().setCustomId(`char:page:${s.token}:next`).setLabel('Pieces ▶').setStyle(ButtonStyle.Secondary).setDisabled(page >= pageCount - 1),
      ));
    }
  } else if (s.section === 'design' || s.section === 'designcol') {
    const isStyle = s.section === 'design';
    const list = isStyle ? catalogue.design.parts : catalogue.design.colourGroups;
    const perPage = 3;
    const pageCount = Math.max(1, Math.ceil(list.length / perPage));
    const page = Math.min(s.designPage, pageCount - 1);
    list.slice(page * perPage, page * perPage + perPage).forEach((entry, off) => {
      const idx = page * perPage + off;
      const sel = new StringSelectMenuBuilder()
        .setCustomId(`char:${isStyle ? 'dvar' : 'dcol'}:${s.token}:${idx}`)
        .setPlaceholder(entry.name);
      if (isStyle) {
        sel.addOptions(entry.variants.slice(0, 25).map((v, vi) => ({ label: v.name.slice(0, 100), value: String(vi), default: (s.design.v[idx] || 0) === vi })));
      } else {
        sel.addOptions(entry.colours.slice(0, 25).map((c, ci) => ({ label: `Colour ${ci + 1}`, value: String(ci), default: (s.design.c[idx] || 0) === ci })));
      }
      rows.push(new ActionRowBuilder().addComponents(sel));
    });
    if (pageCount > 1) {
      rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`char:dpage:${s.token}:prev`).setLabel('◀ More').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
        new ButtonBuilder().setCustomId(`char:dpage:${s.token}:next`).setLabel('More ▶').setStyle(ButtonStyle.Secondary).setDisabled(page >= pageCount - 1),
      ));
    }
  } else if (s.section === 'pet') {
    const owned = ownedPets(s.ownerId).filter((p) => catalogue.pets.some((cp) => cp.id === p.id));
    if (owned.length) {
      const sel = new StringSelectMenuBuilder()
        .setCustomId(`char:pet:${s.token}`)
        .setPlaceholder('Choose a pet (only pets you own)')
        .addOptions([
          { label: 'No pet', value: '0', default: !s.pet },
          ...owned.slice(0, 24).map((p) => ({ label: p.name.slice(0, 100), value: String(p.id), default: s.pet === p.id })),
        ]);
      rows.push(new ActionRowBuilder().addComponents(sel));
    }
  }

  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`char:save:${s.token}`).setLabel('Save').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`char:refresh:${s.token}`).setLabel('Refresh preview').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`char:cancel:${s.token}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
  ));
  return { embeds: [embed], components: rows.slice(0, 5) };
}

async function openEditor(interaction) {
  const catalogue = await getCatalogue();
  if (!catalogue) {
    return interaction.reply({ content: 'The character catalogue is not answering right now. Try again in a bit.', ephemeral: true });
  }
  // Seed the draft from the clicker's saved look.
  const data = await api(`/api/bot/character/${interaction.user.id}`, { bot: true });
  const seed = { outfitIds: [0, 0, 0, 0, 0, 0, 0, 0], design: { v: {}, c: {} }, pet: null };
  if (data && data.exists) {
    if (Array.isArray(data.outfitIds) && data.outfitIds.length === 8) seed.outfitIds = data.outfitIds;
    seed.design = designFromApi(data.design, catalogue);
    if (typeof data.pet === 'number') seed.pet = data.pet;
  }
  const s = newSession(interaction.user.id, seed, catalogue);
  await syncPetsFor(interaction.user.id).catch(() => {});
  await refreshPortrait(s, catalogue).catch(() => {});
  let note = '';
  if (s.section === 'gear' && !ownedPets(interaction.user.id).length) note = '';
  const payload = editorPayload(s, catalogue, note);
  return interaction.reply({ ...payload, ephemeral: true });
}

async function updateEditor(interaction, s, catalogue, note) {
  await refreshPortrait(s, catalogue).catch(() => {});
  return interaction.update(editorPayload(s, catalogue, note));
}

async function handleCharacterButton(interaction) {
  const [, action, token, arg] = interaction.customId.split(':');
  if (action === 'edit') return openEditor(interaction);
  const s = getSession(token, interaction.user.id);
  if (!s) return interaction.reply({ content: 'That editor has expired. Run /character and tap Edit character again.', ephemeral: true });
  const catalogue = await getCatalogue();
  if (!catalogue) return interaction.reply({ content: 'The character catalogue is not answering right now.', ephemeral: true });
  if (action === 'cancel') {
    sessions.delete(token);
    return interaction.update({ content: 'No changes saved.', embeds: [], components: [] });
  }
  if (action === 'page' || action === 'dpage') {
    const delta = arg === 'next' ? 1 : -1;
    if (action === 'page') s.page = Math.max(0, s.page + delta);
    else s.designPage = Math.max(0, s.designPage + delta);
    return interaction.update(editorPayload(s, catalogue));
  }
  if (action === 'refresh') return updateEditor(interaction, s, catalogue);
  if (action === 'save') {
    const out = await api('/api/bot/character/save', {
      method: 'POST',
      bot: true,
      body: { discordId: interaction.user.id, outfit: outfitIdsOf(s), design: designToApi(s.design, catalogue), pet: s.pet },
    });
    if (!out || !out.ok) {
      return interaction.reply({ content: 'That save did not go through — a pet in the look may no longer be on your collection log, or the service is down. Nothing was changed.', ephemeral: true });
    }
    sessions.delete(token);
    return interaction.update({ content: 'Saved. Run /character to see your card.', embeds: [], components: [] });
  }
  return undefined;
}

async function handleCharacterSelect(interaction) {
  const [, kind, token, arg] = interaction.customId.split(':');
  const s = getSession(token, interaction.user.id);
  if (!s) return interaction.reply({ content: 'That editor has expired. Run /character and tap Edit character again.', ephemeral: true });
  const catalogue = await getCatalogue();
  if (!catalogue) return interaction.reply({ content: 'The character catalogue is not answering right now.', ephemeral: true });
  const value = interaction.values && interaction.values[0];
  if (kind === 'sec') {
    s.section = value;
    s.page = 0;
    s.designPage = 0;
  } else if (kind === 'slot') {
    s.slot = Number(value) || 0;
    s.page = 0;
    return interaction.update(editorPayload(s, catalogue));
  } else if (kind === 'piece') {
    s.outfit[s.slot] = Number(value) || 0;
  } else if (kind === 'dvar') {
    const pi = Number(arg);
    const vi = Number(value) || 0;
    if (vi === 0) delete s.design.v[pi]; else s.design.v[pi] = vi;
  } else if (kind === 'dcol') {
    const gi = Number(arg);
    const ci = Number(value) || 0;
    if (ci === 0) delete s.design.c[gi]; else s.design.c[gi] = ci;
  } else if (kind === 'pet') {
    s.pet = Number(value) || null;
  } else {
    return undefined;
  }
  return updateEditor(interaction, s, catalogue);
}

// ---------- wiring ----------

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('character')
      .setDescription('Your character card — and the character maker')
      .addUserOption((o) => o.setName('user').setDescription('Whose character to show (default: yours)').setRequired(false)),
    run: characterCommand,
  },
];

module.exports = {
  commands,
  handleCharacterButton,
  handleCharacterSelect,
  // For tests.
  normalizeCatalogue,
  normalizeDesign,
  designToApi,
  designFromApi,
  ownedPets,
  syncAllPets,
  syncPetsFor,
  cardPayload,
  editorPayload,
  newSession,
  getSession,
  LOOK_SLOTS,
};
