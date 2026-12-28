// Layout store: the owner's own versions of the bot's menus.
//
// One JSON file per surface in data/layouts/ (the bot's data home,
// never committed; the store ships empty). A file holds what Menu
// Forge sends back: { name, payload } or a bare message payload.
// Every read and write of the store goes through this module.
//
//   getLayout(surfaceName)   the stored layout payload, or null
//   applyLayout(surfaceName, builtPayload, opts)
//                            what to post: the stored layout with the
//                            live parts filled in, or the built-in
//                            payload when there is no stored layout or
//                            the stored one fails the payload check
//   saveLayout / removeLayout / listLayouts   the write side (owner
//                            tooling, src/layouts/cli.js); a replaced
//                            or removed layout is archived, never
//                            deleted
//
// Safety: a stored layout that fails Discord's limits or the bot's
// routing check is refused, the built-in version posts, and the
// refusal is logged to Bot-Health with no ping. A slot the layout
// names that the builder does not fill is left as written and logged
// once. Nothing here throws into a post path.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { checkLimits, checkRouting, customIdsOf, V2_FLAG, T } = require('./validate');
const { fillSlots, slotMarkersIn } = require('./slots');

const DEFAULT_DIR = path.join(__dirname, '..', '..', 'data', 'layouts');
let storeDir = DEFAULT_DIR;

const TAG = '[layouts]';

// ---- names ---------------------------------------------------------------

// Menu Forge names a template "<Surface> (template)"; the surface is
// the same either way.
function surfaceKey(name) {
  return String(name || '').replace(/\s*\(template\)\s*$/i, '').trim();
}

// File name for a surface: lower-case words joined by dashes.
// "Modmail — Opening DM" -> "modmail-opening-dm.json".
function fileSlug(surfaceName) {
  const slug = surfaceKey(surfaceName).toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || null;
}

function fileFor(surfaceName) {
  const slug = fileSlug(surfaceName);
  return slug ? path.join(storeDir, `${slug}.json`) : null;
}

// ---- health log ----------------------------------------------------------

let healthClient = null;
let healthSink = null; // test seam
const logged = new Set();

// index.js arms the store once with the live client so refusals can
// reach Bot-Health. Before that (and in tests) they go to the journal.
function arm(client) { healthClient = client || null; }

function logOnce(key, text) {
  if (logged.has(key)) return;
  logged.add(key);
  console.error(`${TAG} ${text}`);
  if (healthSink) { healthSink(key, text); return; }
  if (!healthClient) return;
  try {
    // eslint-disable-next-line global-require
    const { alertHealth } = require('../bot-health');
    alertHealth(healthClient, key, text, { noPing: true }).catch((err) => console.error(`${TAG} health post failed:`, err.message));
  } catch (err) {
    console.error(`${TAG} health post failed:`, err.message);
  }
}

// ---- reading -------------------------------------------------------------

const cache = new Map(); // file -> { stamp, raw, version }

function readRaw(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const stamp = `${st.mtimeMs}:${st.size}`;
  const hit = cache.get(file);
  if (hit && hit.stamp === stamp) return hit;
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const version = crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
  let raw = null;
  let parseError = null;
  try { raw = JSON.parse(text); } catch (err) { parseError = err.message; }
  const entry = { stamp, raw, version, parseError };
  cache.set(file, entry);
  return entry;
}

const PAYLOAD_KEYS = ['flags', 'content', 'embeds', 'components'];

// Keeps only what a layout may set: the look. Read-only fields that
// ride along in a captured message (media sizes, proxy links,
// component ids, mention rules) are dropped, so the bot's own
// mention rules always win and a stored layout can never ping.
function sanitize(node) {
  if (Array.isArray(node)) return node.map(sanitize);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'id' && typeof node.type === 'number') continue;
    if (k === 'media' || k === 'file') {
      out[k] = v && typeof v === 'object' ? { url: v.url } : v;
      continue;
    }
    out[k] = sanitize(v);
  }
  return out;
}

// The payload part of a stored file, or { error }.
function payloadOf(raw, surfaceName) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'the file is not a layout' };
  if (raw.name !== undefined && surfaceKey(raw.name) !== surfaceKey(surfaceName)) {
    return { error: `the file holds the layout for "${surfaceKey(raw.name)}"` };
  }
  const p = raw.payload && typeof raw.payload === 'object' ? raw.payload : raw;
  const out = {};
  for (const k of PAYLOAD_KEYS) if (p[k] !== undefined) out[k] = sanitize(p[k]);
  out.flags = Number(out.flags || 0) & V2_FLAG;
  if (!out.components && !out.content && !out.embeds) return { error: 'the file has no message in it' };
  return { payload: out };
}

function refusalKey(surfaceName, version) { return `layout-refused:${surfaceKey(surfaceName)}:${version}`; }

function refuse(surfaceName, version, reason) {
  logOnce(refusalKey(surfaceName, version),
    `Layout store: the stored layout for ${surfaceKey(surfaceName)} was refused (${reason}). The built-in version posted instead.`);
  return null;
}

// THE door: the stored layout for one surface, or null. Missing
// means null; a file that cannot be read as a layout is refused
// (logged to Bot-Health once per version) and also reads as null.
function getLayout(surfaceName) {
  const file = fileFor(surfaceName);
  if (!file) return null;
  const entry = readRaw(file);
  if (!entry) return null;
  if (entry.parseError) return refuse(surfaceName, entry.version, `the file is not valid JSON: ${entry.parseError}`);
  const { payload, error } = payloadOf(entry.raw, surfaceName);
  if (error) return refuse(surfaceName, entry.version, error);
  return JSON.parse(JSON.stringify(payload));
}

// The stored layout's version (a short content hash), or 'built-in'.
// Panels put it in their change signature, so a changed layout
// re-renders even when nothing the panel counts has moved.
function versionOf(surfaceName) {
  const file = fileFor(surfaceName);
  const entry = file ? readRaw(file) : null;
  return entry ? entry.version : 'built-in';
}

// For change signatures: nothing at all while the surface runs on
// its built-in version (so an empty store changes no signature and
// makes no edit), the layout's version once one is stored.
function sigPart(surfaceName) {
  const v = versionOf(surfaceName);
  return v === 'built-in' ? '' : `|layout:${v}`;
}
function sigField(surfaceName) {
  const v = versionOf(surfaceName);
  return v === 'built-in' ? {} : { layout: v };
}

// ---- applying ------------------------------------------------------------

function toJson(v) {
  if (Array.isArray(v)) return v.map(toJson);
  if (v && typeof v.toJSON === 'function') return v.toJSON();
  return v;
}

function fileNamesOf(built) {
  const names = new Set();
  for (const f of (built && built.files) || []) {
    const name = f && (f.name || (f.data && f.data.name));
    if (name) names.add(String(name));
  }
  return names;
}

const CDN_ATTACHMENT = /^https?:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\/(ephemeral-)?attachments\//i;

// Media URLs in order, by kind ('thumb' or 'gallery' or 'embed'),
// with a setter so the stored copy can be repointed.
function mediaSlots(payload) {
  const out = { thumb: [], gallery: [], embed: [] };
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (o.type === T.THUMBNAIL && o.media) out.thumb.push(o.media);
    if (o.type === T.GALLERY && Array.isArray(o.items)) for (const it of o.items) if (it && it.media) out.gallery.push(it.media);
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v);
  };
  walk(payload.components);
  for (const e of payload.embeds || []) {
    if (e && e.image) out.embed.push(e.image);
    if (e && e.thumbnail) out.embed.push(e.thumbnail);
  }
  return out;
}

// A captured layout carries Discord CDN links to yesterday's
// pictures. Those links expire, and a drawn panel's picture is a
// live slot (the bot redraws it), so each one is repointed at the
// built-in payload's picture in the same place (same kind, same
// order). A frozen link with no live picture to take its place is
// cleared, so the payload check refuses the layout rather than post
// a link that will die.
function refreshPictures(stored, built) {
  const want = mediaSlots(built);
  const have = mediaSlots(stored);
  for (const kind of Object.keys(have)) {
    have[kind].forEach((media, i) => {
      if (!CDN_ATTACHMENT.test(String(media.url || ''))) return;
      const live = want[kind][i] || want[kind][want[kind].length - 1];
      media.url = live ? live.url : null;
    });
  }
}

function remainingSlots(payload) {
  const names = new Set();
  const walk = (o) => {
    if (typeof o === 'string') { for (const n of slotMarkersIn(o)) names.add(n); return; }
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (o && typeof o === 'object') Object.values(o).forEach(walk);
  };
  walk(payload);
  return [...names];
}

function idsIn(component) { return customIdsOf({ components: [component] }); }

function isLiveRow(row, prefixes) {
  if (!row || row.type !== T.ROW) return false;
  const ids = idsIn(row);
  return ids.length > 0 && ids.every((id) => prefixes.some((p) => id.startsWith(p)));
}

// Rows the panel computes per pass (per-person buttons, paging) are
// live slots: whatever the stored layout froze in their place is
// dropped, and the built-in payload's rows go where the first frozen
// row stood (or at the end of the first container).
function swapLiveRows(stored, built, prefixes) {
  if (!prefixes || !prefixes.length) return;
  const liveRows = [];
  const collect = (list) => {
    for (const c of list || []) {
      if (isLiveRow(c, prefixes)) liveRows.push(c);
      else if (c && c.type === T.CONTAINER) collect(c.components);
    }
  };
  collect(built.components);
  let placed = false;
  const strip = (list) => {
    const out = [];
    for (const c of list) {
      if (isLiveRow(c, prefixes)) {
        if (!placed) { out.push(...liveRows); placed = true; }
        continue;
      }
      if (c && c.type === T.CONTAINER) out.push({ ...c, components: strip(c.components || []) });
      else out.push(c);
    }
    return out;
  };
  stored.components = strip(stored.components || []);
  if (!placed && liveRows.length) {
    const box = stored.components.find((c) => c && c.type === T.CONTAINER);
    if (box) box.components.push(...liveRows);
    else stored.components.push(...liveRows);
  }
}

// Menus keep the built-in option list: options are live data (the
// people, notes or pages of this moment). The layout may still set
// the placeholder.
function liveSelectOptions(stored, built) {
  const builtSelects = new Map();
  const find = (o, fn) => {
    if (Array.isArray(o)) { o.forEach((x) => find(x, fn)); return; }
    if (!o || typeof o !== 'object') return;
    if ([T.STRING_SELECT, T.USER_SELECT, T.ROLE_SELECT, T.MENTIONABLE_SELECT, T.CHANNEL_SELECT].includes(o.type)) fn(o);
    for (const v of Object.values(o)) if (v && typeof v === 'object') find(v, fn);
  };
  find(built.components, (s) => builtSelects.set(s.custom_id, s));
  find(stored.components, (s) => {
    const live = builtSelects.get(s.custom_id);
    if (!live) return;
    for (const k of ['options', 'min_values', 'max_values', 'default_values', 'channel_types', 'disabled']) {
      if (live[k] !== undefined) s[k] = JSON.parse(JSON.stringify(live[k]));
      else delete s[k];
    }
    if (typeof s.placeholder === 'string' && slotMarkersIn(s.placeholder).length && live.placeholder) s.placeholder = live.placeholder;
  });
}

// What to post for one surface.
//   built  the built-in payload, exactly as the builder made it
//   opts.slots     { 'Slot name': value } live values the builder knows.
//                  A string or number fills "[Slot name]" in any text,
//                  label, URL or custom id; an array of components
//                  replaces a text block that reads exactly
//                  "[Slot name]".
//   opts.required  slot names the layout must carry, for panels whose
//                  words are computed (a layout that froze them is
//                  refused rather than posting stale numbers)
//   opts.liveRows  custom-id prefixes of rows the builder computes per
//                  pass (see swapLiveRows)
//   opts.editsInPlace  the surface is edited, not re-sent: the layout
//                  must keep the built-in message style, because
//                  Discord cannot change it on an edit (standing
//                  panels always set this)
// Returns { payload, source: 'stored' | 'built-in' }.
function resolveLayout(surfaceName, built, opts = {}) {
  const asBuilt = { payload: built, source: 'built-in' };
  try {
    const stored = getLayout(surfaceName);
    if (!stored) return asBuilt;
    const version = versionOf(surfaceName);
    const builtJson = {
      flags: Number((built && built.flags) || 0),
      content: built && built.content,
      embeds: toJson((built && built.embeds) || []),
      components: toJson((built && built.components) || []),
    };
    const files = fileNamesOf(built);
    const slots = opts.slots || {};

    const storedText = JSON.stringify(stored);
    for (const name of opts.required || []) {
      if (!storedText.includes(`[${name}]`)) {
        refuse(surfaceName, version, `it has no [${name}] slot, so the live ${name.toLowerCase()} would freeze`);
        return asBuilt;
      }
    }

    refreshPictures(stored, builtJson);
    swapLiveRows(stored, builtJson, opts.liveRows);
    const { value: filled } = fillSlots(stored, slots);
    liveSelectOptions(filled, builtJson);
    // A slot still standing after the fill (and after the menus took
    // their live options) is one the builder does not know.
    for (const name of remainingSlots(filled)) {
      logOnce(`layout-slot:${surfaceKey(surfaceName)}:${name}`,
        `Layout store: the stored layout for ${surfaceKey(surfaceName)} names a slot the bot does not fill, [${name}]. It was left as written.`);
    }

    const v2 = Boolean(filled.flags & V2_FLAG);
    if (opts.editsInPlace && v2 !== Boolean(builtJson.flags & V2_FLAG)) {
      refuse(surfaceName, version, 'it changes the message style, which Discord cannot do on an edit');
      return asBuilt;
    }

    const out = {};
    // Every non-look key comes from the built-in payload: files,
    // mention rules, reply options. The flags keep the built-in
    // bits (ephemeral and the like) and take the style from the
    // stored layout.
    for (const [k, v] of Object.entries(built || {})) {
      if (!PAYLOAD_KEYS.includes(k)) out[k] = v;
    }
    out.flags = (builtJson.flags & ~V2_FLAG) | (filled.flags & V2_FLAG);
    out.components = filled.components || [];
    if (v2) {
      if (built && built.content !== undefined) out.content = null;
      if (built && built.embeds !== undefined) out.embeds = [];
    } else {
      out.content = filled.content !== undefined ? filled.content : (built && built.content !== undefined ? '' : undefined);
      if (out.content === undefined) delete out.content;
      out.embeds = filled.embeds || [];
    }
    if (!out.allowedMentions) out.allowedMentions = { parse: [] };

    const limits = checkLimits({ ...out, content: out.content || undefined }, files);
    if (!limits.ok) { refuse(surfaceName, version, limits.reason); return asBuilt; }
    const routing = checkRouting(customIdsOf(out), customIdsOf(builtJson));
    if (!routing.ok) { refuse(surfaceName, version, routing.reason); return asBuilt; }
    return { payload: out, source: 'stored' };
  } catch (err) {
    // A fault in the store never reaches a post path.
    logOnce(`layout-error:${surfaceKey(surfaceName)}:${err.message}`,
      `Layout store: ${surfaceKey(surfaceName)} fell back to its built-in version after an error (${err.message}).`);
    return asBuilt;
  }
}

function applyLayout(surfaceName, built, opts) {
  return resolveLayout(surfaceName, built, opts).payload;
}

// Standing panels: the same, with the edit-in-place rule always on.
function applyPanelLayout(surfaceName, built, opts = {}) {
  return applyLayout(surfaceName, built, { ...opts, editsInPlace: true });
}

// ---- writing (owner tooling) ---------------------------------------------

function archiveDir() { return path.join(storeDir, 'archive'); }

function archive(file) {
  if (!fs.existsSync(file)) return null;
  fs.mkdirSync(archiveDir(), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.join(archiveDir(), `${path.basename(file, '.json')}.${stamp}`);
  let dest = `${base}.json`;
  for (let n = 2; fs.existsSync(dest); n += 1) dest = `${base}-${n}.json`;
  fs.renameSync(file, dest);
  return dest;
}

// Store a layout for one surface (the previous one is archived).
// Only the shape is checked here; the full payload check runs on
// every post, against the live built-in payload.
function saveLayout(surfaceName, layout) {
  const file = fileFor(surfaceName);
  if (!file) return { ok: false, reason: 'no surface name' };
  const { error } = payloadOf(layout, surfaceName);
  if (error) return { ok: false, reason: error };
  fs.mkdirSync(storeDir, { recursive: true });
  const archived = archive(file);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(layout, null, 2)}\n`);
  fs.renameSync(tmp, file);
  cache.delete(file);
  return { ok: true, file, archived };
}

// Remove a surface's stored layout: the file moves to the archive
// and the surface goes back to its built-in version.
function removeLayout(surfaceName) {
  const file = fileFor(surfaceName);
  if (!file || !fs.existsSync(file)) return { ok: false, reason: 'no stored layout' };
  const archived = archive(file);
  cache.delete(file);
  return { ok: true, archived };
}

function listLayouts() {
  let names = [];
  try { names = fs.readdirSync(storeDir).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => {
    const entry = readRaw(path.join(storeDir, n));
    const name = entry && entry.raw && entry.raw.name ? surfaceKey(entry.raw.name) : null;
    return { file: n, name, version: entry ? entry.version : null };
  });
}

// ---- re-post on change ---------------------------------------------------

// Standing panels register their existing refresh here; when a
// stored layout changes (stored, replaced or removed), the watcher
// calls that same refresh, which re-renders through applyLayout and
// edits the standing post the way the panel always refreshes.
const refreshers = new Map(); // surfaceKey -> fn
let watchTimer = null;
const seenVersions = new Map();

function onLayoutChange(surfaceName, refreshFn) {
  refreshers.set(surfaceKey(surfaceName), refreshFn);
  seenVersions.set(surfaceKey(surfaceName), versionOf(surfaceName));
}

async function checkForChanges() {
  const fired = [];
  for (const [name, fn] of refreshers) {
    const now = versionOf(name);
    if (seenVersions.get(name) === now) continue;
    seenVersions.set(name, now);
    console.log(`${TAG} ${name}: layout ${now === 'built-in' ? 'removed, built-in back' : `stored (${now})`}; refreshing the panel`);
    fired.push(name);
    try { await fn(); } catch (err) { console.error(`${TAG} ${name} refresh after a layout change failed:`, err.message); }
  }
  return fired;
}

function startWatch(intervalMs = 20000) {
  if (watchTimer) return;
  watchTimer = setInterval(() => { checkForChanges().catch((err) => console.error(`${TAG} watch failed:`, err.message)); }, intervalMs);
  if (watchTimer.unref) watchTimer.unref();
}

function stopWatch() { if (watchTimer) clearInterval(watchTimer); watchTimer = null; }

// ---- test seams ----------------------------------------------------------

function _setStoreDirForTest(dir) { storeDir = dir || DEFAULT_DIR; cache.clear(); }
function _setHealthSinkForTest(fn) { healthSink = fn || null; logged.clear(); }
function _resetForTest() { refreshers.clear(); seenVersions.clear(); logged.clear(); cache.clear(); stopWatch(); }

module.exports = {
  getLayout,
  applyLayout,
  applyPanelLayout,
  resolveLayout,
  versionOf,
  sigPart,
  sigField,
  saveLayout,
  removeLayout,
  listLayouts,
  onLayoutChange,
  checkForChanges,
  startWatch,
  stopWatch,
  arm,
  surfaceKey,
  fileSlug,
  _setStoreDirForTest,
  _setHealthSinkForTest,
  _resetForTest,
};
