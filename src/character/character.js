// /character — the member's character card and maker on the clan bot
// (moved here from the OSRS Fitness bot, the owner's ruling, Dec 13, 2026).
//
// The character record itself lives in the OSRS Fitness Worker (one shared
// record per player: outfit + design + pet). This module is a surface over
// the Worker's bot-authenticated routes: the bot sends BOT_API_SECRET and
// the Discord id comes from the interaction object here — never from
// anything a user typed. Portraits render on demand through the Worker's
// render queue; an unrendered look simply has no portrait yet.
//
// Pet rule (Ruling 3): a member can only equip a pet they OWN. Ownership is
// read from their collection log (RuneProfile "All Pets" page, quantity > 0)
// across their linked RSNs; the picker only offers owned pets, the owned
// sets are synced to the Worker, and the Worker checks ownership again at
// save time.
//
// Stats rule (Dec 13, 2026): the card's stats block is the member's
// real OSRS account — their active linked RSN read through the bot's Wise
// Old Man client, the same source as every other stats lookup here. The
// fitness record's own snapshot numbers (a fresh fitness account sits at
// the starter floor) never appear on this card; when there is no linked
// RSN or WOM has no data, the card carries no stats block at all.
const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
} = require('discord.js');
const path = require('node:path');
const store = require('../store');
const layouts = require('../layouts');
const { linkedRsns } = require('../staff/role-watch');
const { getRsnEntry } = require('../rsn-links');
const { getStats } = require('../cards/wom');
const runeprofile = require('../cards/runeprofile');

const API_URL = (process.env.CHARACTER_API_URL || 'https://osrsfitness.oathforsaken.cc').replace(/\/$/, '');
const BOT_SECRET = process.env.BOT_API_SECRET || '';
const LOOK_SLOTS = [0, 1, 2, 3, 4, 7, 9, 10];
const PAGE_SIZE = 24; // Discord select cap is 25 options; one slot is the "None" row on piece selects
const SESSION_TTL_MS = 15 * 60 * 1000;
// Display labels for the design colour groups (the catalogue carries ids
// and palettes, no names). DRAFT wording — flagged in the job report.
const COLOUR_GROUP_LABELS = { hair: 'Hair colour', skin: 'Skin tone', torso: 'Top colour', legs: 'Legs colour', feet: 'Feet colour' };

async function api(path, { method = 'GET', body, auth = true } = {}) {
  try {
    const res = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        ...(auth ? { 'x-bot-secret': BOT_SECRET } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// ---------- catalogue ----------

let catalogueCache = { at: 0, data: null };
async function getCatalogue() {
  if (catalogueCache.data && Date.now() - catalogueCache.at < 60 * 60 * 1000) return catalogueCache.data;
  const raw = await api('/api/public/catalogue', { auth: false });
  const data = normalizeCatalogue(raw);
  if (data) catalogueCache = { at: Date.now(), data };
  return data || catalogueCache.data;
}

// The single seam between the Worker's catalogue shape and this module.
// Worker: { slots:[{slot,name}], items:[{id,name,slot,covers,hidden?}],
//   design:{ parts:[{part,label,variants:{m:[{id,name,hidden?}],f:[...]}}],
//            colourGroups:[{id,size}], palettes:{groupId:[{index,rgb,name}]} },
//   pets:[{id,name}] }
function normalizeCatalogue(raw) {
  if (!raw || !Array.isArray(raw.items) || !Array.isArray(raw.slots)) return null;
  const bySlot = new Map(raw.slots.map((s) => [s.slot, []]));
  for (const item of raw.items) {
    if (!bySlot.has(item.slot)) bySlot.set(item.slot, []);
    bySlot.get(item.slot).push({ id: item.id, name: item.name, ...(item.hidden ? { hidden: true } : {}) });
  }
  for (const list of bySlot.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  const slots = raw.slots.map((s) => ({ slot: s.slot, name: s.name, items: bySlot.get(s.slot) || [] }));
  return { slots, design: normalizeDesign(raw.design), pets: Array.isArray(raw.pets) ? raw.pets : [] };
}

function normalizeDesign(design) {
  const empty = { parts: [], colourGroups: [] };
  if (!design || !Array.isArray(design.parts)) return empty;
  const parts = [];
  for (const p of design.parts) {
    if (!p || !p.part || !p.variants) continue;
    const variants = {};
    for (const sex of ['m', 'f']) {
      const list = Array.isArray(p.variants[sex]) ? p.variants[sex] : [];
      variants[sex] = list
        .filter((v) => v && Number.isFinite(v.id))
        .map((v) => ({ id: v.id, name: String(v.name || `${p.label || p.part} ${v.id}`), ...(v.hidden ? { hidden: true } : {}) }));
    }
    if (variants.m.length || variants.f.length) parts.push({ part: p.part, label: p.label || p.part, variants });
  }
  const colourGroups = [];
  if (Array.isArray(design.colourGroups)) {
    for (const g of design.colourGroups) {
      const palette = (design.palettes && design.palettes[g.id]) || [];
      const colours = palette
        .filter((e) => e && Number.isFinite(e.index))
        .map((e) => ({ index: e.index, rgb: Array.isArray(e.rgb) ? e.rgb : null, name: typeof e.name === 'string' && e.name ? e.name : null }))
        .sort((a, b) => a.index - b.index);
      if (colours.length) colourGroups.push({ id: g.id, label: COLOUR_GROUP_LABELS[g.id] || g.id, colours });
    }
  }
  return { parts, colourGroups };
}

// ---------- design draft codec ----------
// Draft and API share the Worker's Design shape:
//   { sex:'m'|'f', kits:{part: kitId}, colours:{groupId: paletteIndex} }
// The default design (male, first kit of each part, colour 0 everywhere)
// is sent as null so default looks keep their legacy portrait keys.

function defaultDesign(catalogue, sex) {
  const kits = {};
  for (const part of catalogue.design.parts) {
    const list = part.variants[sex] || part.variants.m;
    kits[part.part] = list && list.length ? list[0].id : 0;
  }
  const colours = {};
  for (const g of catalogue.design.colourGroups) colours[g.id] = 0;
  return { sex, kits, colours };
}

function designFromApi(design, catalogue) {
  const sex = design && design.sex === 'f' ? 'f' : 'm';
  const out = defaultDesign(catalogue, sex);
  if (!design) return out;
  for (const part of catalogue.design.parts) {
    const want = design.kits ? design.kits[part.part] : undefined;
    const list = part.variants[sex] || [];
    if (list.some((v) => v.id === want)) out.kits[part.part] = want;
  }
  for (const g of catalogue.design.colourGroups) {
    const want = design.colours ? design.colours[g.id] : undefined;
    if (Number.isFinite(want) && g.colours.some((c) => c.index === want)) out.colours[g.id] = want;
  }
  return out;
}

function designToApi(design, catalogue) {
  if (!design) return null;
  const male = defaultDesign(catalogue, 'm');
  const isDefault = design.sex === 'm'
    && catalogue.design.parts.every((p) => design.kits[p.part] === male.kits[p.part])
    && catalogue.design.colourGroups.every((g) => (design.colours[g.id] || 0) === 0);
  return isDefault ? null : { sex: design.sex, kits: { ...design.kits }, colours: { ...design.colours } };
}

// Switching body type maps each part by style NAME: the other body's style with the same name, or, when it has none
// (the two lists are not the same set), that part's default for the new body. Colours are kept. (Audit F6: mapping by
// list position kept the name for 1 of 71 hairstyles.) Hidden entries (hat variants) are matched too: a saved design may wear one.
function switchSex(design, sex, catalogue) {
  if (design.sex === sex) return design;
  const fallback = defaultDesign(catalogue, sex);
  const kits = {};
  for (const part of catalogue.design.parts) {
    const from = part.variants[design.sex] || [];
    const to = part.variants[sex] || [];
    const cur = from.find((v) => v.id === design.kits[part.part]);
    const same = cur ? to.find((v) => v.name === cur.name) : null;
    kits[part.part] = same ? same.id : fallback.kits[part.part];
  }
  return { sex, kits, colours: { ...design.colours } };
}

// What a picker offers: hidden entries (hat variants of a hairstyle, carried objects, unnamed cache entries) are left
// out unless the draft already wears one, so the current choice stays visible and changeable.
function offered(list, currentId) {
  return list.filter((v) => !v.hidden || v.id === currentId);
}

// ---------- pet ownership ----------

// Pets this member's collection log proves they own, as catalogue pet ids.
function ownedPets(userId) {
  const byId = new Map();
  for (const rsn of linkedRsns(userId)) {
    const page = runeprofile.getCachedClogPageItems(rsn, 'Other', 'All Pets');
    if (!page || !Array.isArray(page.items)) continue;
    for (const item of page.items) {
      if (item && item.quantity > 0 && Number.isFinite(item.id)) byId.set(item.id, item.name || String(item.id));
    }
  }
  return [...byId.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

// Refresh the member's pet pages, then push the owned set to the Worker so
// its save-time check agrees with what the picker offered.
async function syncPetsFor(userId) {
  for (const rsn of linkedRsns(userId)) {
    await runeprofile.getClogPageWithItems(rsn, 'Other', 'All Pets').catch(() => null);
  }
  const pets = ownedPets(userId).map((p) => p.id);
  await api('/api/bot/pets/sync', { method: 'POST', body: { entries: [{ discordId: userId, pets }] } });
  return pets;
}

// Daily job: keep every linked member's synced pet set fresh from cache.
// Dec 16, 2026 (full audit finding 2): this read used to go through
// require('./io') - a helper from the fitness-side codebase this
// module was ported from (commit cae0f94) that was never created in
// this repo. The require threw, the catch read it as "no links", the
// sync pushed nothing, returned 0, and the daily job recorded OK.
// The read now goes through the store loader (a corrupt links file
// is quarantined and Bot Health told, per the B-6 policy), and a
// failed read or a failed Worker push THROWS, so the job records
// the failure instead of another false OK.
async function syncAllPets() {
  // Through the link store's door (src/rsn-links.js): its strict
  // reader carries the B20 policy and returns null when the file
  // is absent or could not be read, which still throws here, so
  // the job records the failure instead of a false OK.
  const links = require('../rsn-links').loadLinksOrNull();
  if (!links) throw new Error('pet sync: the rsn link store could not be read');
  const entries = [];
  for (const [userId, entry] of Object.entries(links)) {
    if (!entry || typeof entry !== 'object') continue;
    entries.push({ discordId: userId, pets: ownedPets(userId).map((p) => p.id) });
  }
  for (let i = 0; i < entries.length; i += 50) {
    const res = await api('/api/bot/pets/sync', { method: 'POST', body: { entries: entries.slice(i, i + 50) } });
    if (res === null) throw new Error('pet sync: a pets/sync push to the Worker failed');
  }
  console.log(`[character] Pet sync: pushed pet sets for ${entries.length} linked member(s).`);
  return entries.length;
}

// ---------- real OSRS stats (Wise Old Man) ----------

// The member's active RSN: the link entry's active name when it is one
// of the linked names, else the first linked name — the same rule
// cc-checklist's activeRsnOf applies to the raw links file.
function activeRsnFor(userId) {
  const rsns = linkedRsns(userId);
  if (!rsns.length) return null;
  let active = null;
  try { active = getRsnEntry(userId).active; } catch { active = null; }
  return active && rsns.includes(active) ? active : rsns[0];
}

// { totalLevel, combat, totalXp } from a WOM stats object (src/cards/wom.js
// parseStats output), or null when it carries no usable numbers. Totals
// come from the snapshot's overall entry, falling back to the per-skill
// sums — the same derivation the skills card in showoff.js makes.
function totalsFromWom(st) {
  if (!st || st.notFound) return null;
  const skills = st.skills || {};
  const overall = skills.overall;
  let totalLevel = overall && typeof overall.level === 'number' ? overall.level : null;
  let totalXp = overall && typeof overall.xp === 'number' ? overall.xp : null;
  if (totalLevel == null || totalXp == null) {
    let lv = 0;
    let xp = 0;
    let seen = false;
    for (const [key, entry] of Object.entries(skills)) {
      if (key === 'overall' || !entry) continue;
      if (typeof entry.level === 'number') { lv += entry.level; seen = true; }
      if (typeof entry.xp === 'number') xp += entry.xp;
    }
    if (!seen) return null;
    if (totalLevel == null) totalLevel = lv;
    if (totalXp == null) totalXp = xp;
  }
  if (typeof st.combat !== 'number') return null;
  return { totalLevel, combat: st.combat, totalXp };
}

// The stats block for a member's card: their active RSN's WOM totals,
// or null (no linked RSN, WOM has never seen the name, or the lookup
// failed) — null means the card shows no stats block at all.
async function womStatsFor(userId) {
  const rsn = activeRsnFor(userId);
  if (!rsn) return null;
  const st = await getStats(rsn).catch(() => null);
  const totals = totalsFromWom(st);
  return totals ? { rsn, ...totals } : null;
}

// ---------- the card ----------

function portraitUrlFor(data) {
  if (!data) return null;
  if (data.portraitUrl) return data.portraitUrl;
  if (data.look) return `${API_URL}/api/public/portrait/look/${data.look}.png`;
  return null;
}

// Card style (Surface 15 of the card-style run): the character card
// and the editor stand in Discord's new card style — one house-red
// container carrying the Components V2 flag, no embeds, and never a
// content field beside the flag. The card's name stands as the first
// line under the heading, the stats as labelled lines, the portrait
// in the gallery slot, the pet line small at the foot, and the Edit
// character button inside the frame under a divider.
const HOUSE_RED = 0xA31621;

function v2Frame() {
  return new ContainerBuilder().setAccentColor(HOUSE_RED);
}

function textPayload(text) {
  const container = v2Frame();
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
  };
}

function cardPayload(data, { self = true, stats = null } = {}) {
  const container = v2Frame();
  const lines = ['## Character'];
  let portrait = null;
  let petLine = false;
  if (data && data.exists) {
    lines.push(`**${data.name || 'Oath member'}**`);
    // Stats come only from the WOM read (the stats argument) — the
    // record's own snapshot fields are deliberately never read here.
    if (stats) {
      lines.push(`**Total level:** ${String(stats.totalLevel)}`);
      lines.push(`**Combat:** ${String(stats.combat)}`);
      lines.push(`**Total XP:** ${Number(stats.totalXp).toLocaleString('en-US')}`);
    }
    portrait = portraitUrlFor(data);
    if (data.pet) petLine = true;
  } else {
    lines.push('No character yet — the default look. Tap Edit character to design yours.');
    portrait = `${API_URL}/api/public/portrait/default.png`;
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));
  if (portrait) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(portrait),
    ));
  }
  if (petLine) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# Pet equipped'));
  }
  const payload = {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
  };
  if (self) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('char:edit').setLabel('Edit character').setStyle(ButtonStyle.Primary),
    ));
  }
  // Layout store. The template names each of the card's three
  // numbers on its own ([Total level], [Combat], [Total XP]); each
  // fills with the same value, in the same form, as the built line.
  const slots = {};
  if (data && data.exists) slots['Member name'] = data.name || 'Oath member';
  if (stats) {
    slots['Total level'] = stats.totalLevel;
    slots.Combat = stats.combat;
    slots['Total XP'] = Number(stats.totalXp).toLocaleString('en-US');
  }
  if (portrait) slots.Picture = portrait;
  return layouts.applyLayout('Character Card', payload, { slots });
}

async function runCharacterCommand(interaction) {
  const target = interaction.options.getUser('user') || interaction.user;
  const self = target.id === interaction.user.id;
  // Defer first: both reads below can take a slow network fetch (the
  // character service, then the paced WOM read on a cold cache), and
  // an un-acked command dies at Discord's 3-second window. The same
  // pattern as the skills card.
  const deferred = await interaction.deferReply().then(() => true).catch(() => false);
  const data = await api(`/api/bot/character/${target.id}`);
  if (!data) {
    const body = { content: 'The character service is not answering right now. Try again in a bit.' };
    return deferred ? interaction.editReply(body) : interaction.reply({ ...body, ephemeral: true });
  }
  if (self) syncPetsFor(interaction.user.id).catch(() => {});
  const stats = await womStatsFor(target.id).catch(() => null);
  const payload = cardPayload(data, { self, stats });
  return deferred ? interaction.editReply(payload) : interaction.reply(payload);
}

// ---------- the editor (ephemeral, owner-only) ----------

const sessions = new Map();
function newSession(ownerId, seed, catalogue) {
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
  const s = {
    token,
    ownerId,
    outfit: Array.isArray(seed.outfit) && seed.outfit.length === 8 ? [...seed.outfit] : [0, 0, 0, 0, 0, 0, 0, 0],
    design: designFromApi(seed.design, catalogue),
    pet: seed.pet || null,
    section: 'gear',
    slot: 0,
    page: 0,
    stylePart: catalogue.design.parts.length ? catalogue.design.parts[0].part : null,
    stylePage: 0,
    colourGroup: catalogue.design.colourGroups.length ? catalogue.design.colourGroups[0].id : null,
    colourPage: 0,
    portrait: seed.portrait || null,
    expires: Date.now() + SESSION_TTL_MS,
  };
  sessions.set(token, s);
  return s;
}
function getSession(token, userId) {
  const s = sessions.get(token);
  if (!s) return null;
  if (Date.now() > s.expires) {
    sessions.delete(token);
    return null;
  }
  if (s.ownerId !== userId) return null; // someone else's editor: refuse, but leave it alive for its owner
  return s;
}

// The Worker's outfit contract (packages/game/data/looks normaliseOutfit):
// an ARRAY of the worn item ids, nothing else. A {slot: id} object, or the
// 8-slot draft padded with 0s, is not an array of known ids and the Worker
// answers bad_outfit — every save (and every preview enqueue, which shares
// this shape) failed until the draft was sent as the id list.
function draftOutfit(s) {
  return s.outfit.filter((n) => n);
}

// The other direction: the Worker's character read returns the outfit as
// its canonical key string ('25322-0-0-0-0-0-0-0'), or null when no look
// is stored. Parse it back into the 8-slot draft; anything else seeds
// nothing, so a saved look reopens in the editor as it was saved.
function outfitFromApi(value) {
  if (Array.isArray(value)) return value.length === 8 ? [...value] : undefined;
  if (typeof value !== 'string') return undefined;
  const ids = value.split('-').map(Number);
  return ids.length === 8 && ids.every((n) => Number.isInteger(n) && n >= 0) ? ids : undefined;
}

async function refreshPortrait(s, catalogue) {
  const out = await api('/api/bot/renders/enqueue', {
    method: 'POST',
    body: { discordId: s.ownerId, outfit: draftOutfit(s), design: designToApi(s.design, catalogue), pet: s.pet },
  });
  if (out && out.key) {
    s.portrait = out.ready
      ? (out.portrait ? `${API_URL}${out.portrait}` : `${API_URL}/api/public/portrait/look/${out.key}.png`)
      : null;
    s.portraitKey = out.key;
  }
  return s.portrait;
}

function pageSlice(list, page, size = PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const p = Math.min(Math.max(page, 0), pages - 1);
  return { slice: list.slice(p * size, p * size + size), page: p, pages };
}

function editorPayload(s, catalogue, note) {
  // The section words the embed carried, kept as one description
  // string the container below carries as its text.
  let description = '';
  let slotName = null;
  const embed = { setDescription(t) { description = t; } };
  const rows = [];
  rows.push(new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`char:sec:${s.token}`)
      .setPlaceholder('Section')
      .addOptions(
        { label: 'Gear equipped', value: 'gear', default: s.section === 'gear' },
        { label: 'Design — style', value: 'style', default: s.section === 'style' },
        { label: 'Design — colours', value: 'colours', default: s.section === 'colours' },
        { label: 'Pet', value: 'pet', default: s.section === 'pet' },
      ),
  ));

  // One action row everywhere: paging buttons (when the section pages)
  // plus Save / Cancel / Refresh preview — five buttons at most, so the
  // style section's six rows still fit Discord's five-row limit.
  const actionRow = (pageBtn) => {
    const row = new ActionRowBuilder();
    if (pageBtn) {
      row.addComponents(
        new ButtonBuilder().setCustomId(`char:${pageBtn.kind}:${s.token}:prev`).setLabel(pageBtn.prevLabel).setStyle(ButtonStyle.Secondary).setDisabled(pageBtn.page <= 0),
        new ButtonBuilder().setCustomId(`char:${pageBtn.kind}:${s.token}:next`).setLabel(pageBtn.nextLabel).setStyle(ButtonStyle.Secondary).setDisabled(pageBtn.page >= pageBtn.pages - 1),
      );
    }
    row.addComponents(
      new ButtonBuilder().setCustomId(`char:save:${s.token}`).setLabel('Save').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`char:cancel:${s.token}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`char:refresh:${s.token}`).setLabel('Refresh preview').setStyle(ButtonStyle.Secondary),
    );
    return row;
  };

  if (s.section === 'gear') {
    const slotDef = catalogue.slots.find((x) => x.slot === s.slot) || catalogue.slots[0];
    const worn = slotDef ? s.outfit[LOOK_SLOTS.indexOf(slotDef.slot)] : 0;
    const items = slotDef ? offered(slotDef.items, worn) : [];
    const { slice, page, pages } = pageSlice(items, s.page);
    s.page = page;
    if (slotDef) slotName = slotDef.name;
    embed.setDescription(`**${slotDef ? slotDef.name : ''}** — page ${page + 1} of ${pages}. Pick a slot, then a piece.`);
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`char:slot:${s.token}`)
        .setPlaceholder('Choose a slot')
        .addOptions(catalogue.slots.map((x) => ({ label: x.name, value: String(x.slot), default: x.slot === s.slot }))),
    ));
    const pieceOptions = [{ label: 'Nothing worn', value: '0', default: !s.outfit[LOOK_SLOTS.indexOf(s.slot)] }];
    for (const item of slice) {
      pieceOptions.push({ label: item.name.slice(0, 100), value: String(item.id), default: s.outfit[LOOK_SLOTS.indexOf(s.slot)] === item.id });
    }
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`char:piece:${s.token}`)
        .setPlaceholder('Choose a piece')
        .addOptions(pieceOptions),
    ));
    rows.push(actionRow({ kind: 'page', prevLabel: '◀ Pieces', nextLabel: 'Pieces ▶', page, pages }));
  } else if (s.section === 'style') {
    const part = catalogue.design.parts.find((p) => p.part === s.stylePart) || catalogue.design.parts[0];
    const variants = part ? offered(part.variants[s.design.sex] || [], s.design.kits[part.part]) : [];
    const { slice, page, pages } = pageSlice(variants, s.stylePage);
    s.stylePage = page;
    embed.setDescription(`**${part ? part.label : ''}** — page ${page + 1} of ${pages}.`);
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`char:dsex:${s.token}`)
        .setPlaceholder('Body')
        .addOptions(
          { label: 'Male', value: 'm', default: s.design.sex === 'm' },
          { label: 'Female', value: 'f', default: s.design.sex === 'f' },
        ),
    ));
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`char:dpart:${s.token}`)
        .setPlaceholder('Choose a part')
        .addOptions(catalogue.design.parts.map((p) => ({ label: p.label, value: p.part, default: part && p.part === part.part }))),
    ));
    if (part) {
      rows.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`char:dstyle:${s.token}`)
          .setPlaceholder(`Choose ${part.label.toLowerCase()}`)
          .addOptions(slice.map((v) => ({ label: v.name.slice(0, 100), value: String(v.id), default: s.design.kits[part.part] === v.id }))),
      ));
    }
    rows.push(actionRow({ kind: 'spage', prevLabel: '◀ Styles', nextLabel: 'Styles ▶', page, pages }));
  } else if (s.section === 'colours') {
    const group = catalogue.design.colourGroups.find((g) => g.id === s.colourGroup) || catalogue.design.colourGroups[0];
    const colours = group ? group.colours : [];
    const { slice, page, pages } = pageSlice(colours, s.colourPage);
    s.colourPage = page;
    embed.setDescription(`**${group ? group.label : ''}** — page ${page + 1} of ${pages}. The preview shows the result.`);
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`char:dgroup:${s.token}`)
        .setPlaceholder('Choose what to colour')
        .addOptions(catalogue.design.colourGroups.map((g) => ({ label: g.label, value: g.id, default: group && g.id === group.id }))),
    ));
    if (group) {
      rows.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`char:dcolour:${s.token}`)
          .setPlaceholder(`Choose a ${group.label.toLowerCase()}`)
          .addOptions(slice.map((c) => ({ label: (c.name || `Colour ${c.index + 1}`).slice(0, 100), value: String(c.index), default: s.design.colours[group.id] === c.index }))),
      ));
    }
    rows.push(actionRow({ kind: 'cpage', prevLabel: '◀ Colours', nextLabel: 'Colours ▶', page, pages }));
  } else {
    const owned = ownedPets(s.ownerId);
    const ownedIds = new Set(owned.map((p) => p.id));
    const offer = catalogue.pets.filter((p) => ownedIds.has(p.id));
    embed.setDescription(offer.length
      ? 'Only pets your collection log shows you own can be equipped.'
      : 'No pets on your collection log yet — pets you own will show up here.');
    const options = [{ label: 'No pet', value: '0', default: !s.pet }];
    for (const p of offer.slice(0, 24)) options.push({ label: p.name.slice(0, 100), value: String(p.id), default: s.pet === p.id });
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`char:pet:${s.token}`)
        .setPlaceholder('Choose a pet')
        .addOptions(options),
    ));
    rows.push(actionRow(null));
  }
  const container = v2Frame();
  const head = ['## Edit character'];
  if (description) head.push(description);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(head.join('\n')));
  if (s.portrait) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(s.portrait),
    ));
  }
  if (note) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${note}`));
  }
  const kept = rows.slice(0, 5);
  if (kept.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...kept);
  }
  // Layout store: every editor press updates this message in place.
  // [Page] and [Pages] fill from the description's own page line
  // (the sections that page carry one; the pet section does not).
  // The menu option slots take the live options.
  const slots = { Session: s.token };
  if (slotName) slots['Slot name'] = slotName;
  const pageLine = /page (\d+) of (\d+)/.exec(description || '');
  if (pageLine) {
    slots.Page = Number(pageLine[1]);
    slots.Pages = Number(pageLine[2]);
  }
  if (s.portrait) slots.Picture = s.portrait;
  return layouts.applyLayout('Character Maker — Editor', {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
  }, { editsInPlace: true, slots });
}

async function openEditor(interaction) {
  const catalogue = await getCatalogue();
  if (!catalogue) {
    return interaction.reply({ content: 'The character catalogue is not answering right now. Try again in a bit.', ephemeral: true });
  }
  await syncPetsFor(interaction.user.id).catch(() => {});
  const data = await api(`/api/bot/character/${interaction.user.id}`);
  const seed = {
    outfit: data ? outfitFromApi(data.outfit) : undefined,
    design: data ? data.design : null,
    pet: data ? data.pet : null,
    portrait: portraitUrlFor(data),
  };
  const s = newSession(interaction.user.id, seed, catalogue);
  await refreshPortrait(s, catalogue).catch(() => {});
  return interaction.reply({ ...editorPayload(s, catalogue), ephemeral: true });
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
    return interaction.update(textPayload('No changes saved.'));
  }
  if (action === 'page' || action === 'spage' || action === 'cpage') {
    const delta = arg === 'next' ? 1 : -1;
    if (action === 'page') s.page = Math.max(0, s.page + delta);
    else if (action === 'spage') s.stylePage = Math.max(0, s.stylePage + delta);
    else s.colourPage = Math.max(0, s.colourPage + delta);
    return interaction.update(editorPayload(s, catalogue));
  }
  if (action === 'refresh') return updateEditor(interaction, s, catalogue);
  if (action === 'save') {
    const name = ((interaction.member && interaction.member.displayName) || interaction.user.username || '').slice(0, 32);
    const out = await api('/api/bot/character/save', {
      method: 'POST',
      body: {
        discordId: interaction.user.id,
        name,
        outfit: draftOutfit(s),
        design: designToApi(s.design, catalogue),
        pet: s.pet,
      },
    });
    if (!out || !out.ok) {
      return interaction.reply({ content: 'That could not be saved. If you picked a pet, it may no longer be on your collection log.', ephemeral: true });
    }
    sessions.delete(token);
    return interaction.update(textPayload('Saved. Run /character to see your card.'));
  }
  return interaction.reply({ content: 'Unknown character action.', ephemeral: true });
}

async function handleCharacterSelect(interaction) {
  const [, action, token] = interaction.customId.split(':');
  const s = getSession(token, interaction.user.id);
  if (!s) return interaction.reply({ content: 'That editor has expired. Run /character and tap Edit character again.', ephemeral: true });
  const catalogue = await getCatalogue();
  if (!catalogue) return interaction.reply({ content: 'The character catalogue is not answering right now.', ephemeral: true });
  const value = interaction.values && interaction.values[0];
  if (action === 'sec') {
    s.section = value;
    return interaction.update(editorPayload(s, catalogue));
  }
  if (action === 'slot') {
    s.slot = Number(value);
    s.page = 0;
    return interaction.update(editorPayload(s, catalogue));
  }
  if (action === 'piece') {
    const idx = LOOK_SLOTS.indexOf(s.slot);
    if (idx >= 0) s.outfit[idx] = Number(value) || 0;
    return updateEditor(interaction, s, catalogue);
  }
  if (action === 'dsex') {
    s.design = switchSex(s.design, value === 'f' ? 'f' : 'm', catalogue);
    s.stylePage = 0;
    return updateEditor(interaction, s, catalogue);
  }
  if (action === 'dpart') {
    s.stylePart = value;
    s.stylePage = 0;
    return interaction.update(editorPayload(s, catalogue));
  }
  if (action === 'dstyle') {
    if (s.stylePart) s.design.kits[s.stylePart] = Number(value);
    return updateEditor(interaction, s, catalogue);
  }
  if (action === 'dgroup') {
    s.colourGroup = value;
    s.colourPage = 0;
    return interaction.update(editorPayload(s, catalogue));
  }
  if (action === 'dcolour') {
    if (s.colourGroup) s.design.colours[s.colourGroup] = Number(value);
    return updateEditor(interaction, s, catalogue);
  }
  if (action === 'pet') {
    s.pet = Number(value) || null;
    return updateEditor(interaction, s, catalogue);
  }
  return interaction.reply({ content: 'Unknown character action.', ephemeral: true });
}

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('character')
      .setDescription("Show a member's character card, or edit your own")
      .addUserOption((o) => o.setName('user').setDescription('Whose character to show (default: you)').setRequired(false)),
    run: runCharacterCommand,
  },
];

module.exports = {
  commands,
  handleCharacterButton,
  handleCharacterSelect,
  syncAllPets,
  // exported for tests
  draftOutfit,
  outfitFromApi,
  normalizeCatalogue,
  normalizeDesign,
  designFromApi,
  designToApi,
  defaultDesign,
  switchSex,
  offered,
  ownedPets,
  activeRsnFor,
  totalsFromWom,
  womStatsFor,
  cardPayload,
  editorPayload,
  textPayload,
  newSession,
  getSession,
};
