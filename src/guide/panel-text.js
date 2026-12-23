// Editable wording for panels and the guide. Officers change text from
// Discord (Owner Controls -> Panel text); nothing here touches code
// or config.json.
//   data/panel-text.json    flat map: dotted path -> text. Panel keys are
//                           config paths; guide keys are guide.<slug> and
//                           hold that page's replacement short text.
// The bundled src/guide/guide-content.json is the guide's single source of
// truth: guide edits live as sparse per-page overrides in the flat map
// above, never as a full copy of the guide. A data/guide-content.json
// file is a legacy shadow from the old whole-copy mechanism — nothing
// reads it, and the boot check flags it when it diverges (shadowReport).
// This file must not require ./config (config.js loads it).
const fs = require('node:fs');
const path = require('node:path');

const MAX_LEN = 4000;
const ROOT = path.join(__dirname, '..', '..');
const PANEL_ROOTS = ['rules', 'rankInfo'];
// The flat ticket/welcome keys were removed Dec 15, 2026 (deep
// review §4): the Contact Staff panel has been hardcoded in
// tickets.js since the Dec 9 rebuild and config has no welcome
// section at all, so those keys saved staff edits that nothing
// ever rendered. The picker registry derives from this list, so
// they leave the Owner Controls Panel text picker too.
const PANEL_FLAT = [];

function readJson(file) {
  // Stage 5: through the store's snapshot read — data stores
  // follow STORE_BACKEND; bundled files stay plain file reads.
  return require('../store').loadJsonPlain(file, () => null);
}

const atomicWrite = (file, data) => require('../store').atomicWrite(file, data);

// The /panel-text modal hands over one string per guide page; the page's
// short lines are that string split on newlines, trailing blanks cut —
// the exact transform the old whole-copy writer applied.
function splitGuideLines(value) {
  return String(value).split('\n').map((l) => l.replace(/\s+$/, ''));
}

// Bundled guide + sparse guide.<slug> overrides -> the effective guide.
// Pure and shared: guide.js merges the same way when it serves /help.
function mergeGuideOverrides(bundled, overrides) {
  const doc = JSON.parse(JSON.stringify(bundled || { pages: [] }));
  for (const page of doc.pages || []) {
    const key = `guide.${page.slug}`;
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)
      && typeof overrides[key] === 'string') {
      page.short = splitGuideLines(overrides[key]);
    }
  }
  return doc;
}

// Key-order-insensitive JSON, for comparing guide documents.
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

// Dotted-path helpers. Numeric parts index arrays.
function getPath(obj, dotted) {
  let cur = obj;
  for (const k of dotted.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[k];
  }
  return cur;
}
function setPath(obj, dotted, value) {
  const parts = dotted.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] == null || typeof cur[parts[i]] !== 'object') return false;
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
  return true;
}

function createPanelText(opts = {}) {
  const dataDir = opts.dataDir || path.join(ROOT, 'data');
  const configFile = opts.configFile || path.join(ROOT, 'config.json');
  const bundledGuideFile = opts.bundledGuideFile || path.join(__dirname, 'guide-content.json');
  const overridesFile = path.join(dataDir, 'panel-text.json');
  const shadowFile = path.join(dataDir, 'guide-content.json');
  const write = opts.atomicWrite || atomicWrite;

  const baked = readJson(configFile) || {};
  const bundledGuide = readJson(bundledGuideFile) || { pages: [] };

  // ---- registry ----
  const panelKeys = [];
  const addIf = (p) => { if (typeof getPath(baked, p) === 'string') panelKeys.push(p); };
  for (const root of PANEL_ROOTS) {
    addIf(`${root}.title`); addIf(`${root}.intro`); addIf(`${root}.footer`);
    for (const list of ['sections', 'levels']) {
      (getPath(baked, `${root}.${list}`) || []).forEach((_, i) => {
        addIf(`${root}.${list}.${i}.heading`); addIf(`${root}.${list}.${i}.body`);
      });
    }
  }
  PANEL_FLAT.forEach(addIf);
  const guideKeys = (bundledGuide.pages || []).filter((p) => p.slug).map((p) => `guide.${p.slug}`);
  const bakedValues = new Map(panelKeys.map((k) => [k, getPath(baked, k)]));

  const isPanel = (k) => bakedValues.has(k);
  const isGuide = (k) => guideKeys.includes(k);
  const registry = () => ({ panels: [...panelKeys], guide: [...guideKeys] });

  function validate(key, value) {
    if (typeof key !== 'string' || !(isPanel(key) || isGuide(key))) {
      return 'That is not a text you can change. Use list to see the options.';
    }
    if (typeof value !== 'string' || !value.trim()) return 'The text cannot be empty.';
    if (value.length > MAX_LEN) return `That text is too long. The limit is ${MAX_LEN} characters.`;
    return null;
  }

  // ---- overrides file (flat map) ----
  let warned = false;
  function loadOverrides() {
    if (!fs.existsSync(overridesFile)) return {};
    // B20 policy (Dec 16, 2026, security hunt B-6): a corrupt
    // overrides file is quarantined by the store loader and Bot
    // Health told, instead of reading as empty here and letting
    // the next set() save over every other override.
    const j = require('../store').loadJsonSafe(overridesFile, () => null, (v) => v && typeof v === 'object' && !Array.isArray(v));
    if (!j) {
      if (!warned) { warned = true; console.error('[panel-text] panel-text.json is missing or invalid; using the built-in wording.'); }
      return {};
    }
    return j;
  }

  // Reset registry paths to baked wording, then apply valid overrides.
  function applyTo(cfg) {
    const o = loadOverrides();
    for (const [k, v] of bakedValues) setPath(cfg, k, v);
    for (const [k, v] of Object.entries(o)) {
      if (isPanel(k) && validate(k, v) === null) setPath(cfg, k, v);
    }
  }
  let lastMtime = -1;
  function refresh(cfg) {
    let m = 0;
    try { m = fs.statSync(overridesFile).mtimeMs; } catch { m = 0; }
    if (m === lastMtime) return false;
    lastMtime = m;
    applyTo(cfg);
    return true;
  }

  // ---- guide ----
  // Effective guide = the bundled file with the sparse guide.<slug>
  // overrides from the flat map applied. Nothing reads a data-dir copy
  // of the guide any more.
  const guideDoc = () => mergeGuideOverrides(bundledGuide, loadOverrides());
  const pageOf = (doc, key) => (doc.pages || []).find((p) => `guide.${p.slug}` === key);
  const guideOverrideKeys = () => Object.keys(loadOverrides()).filter((k) => isGuide(k));

  // A leftover data/guide-content.json from the old whole-copy writer.
  // Nothing serves from it; the boot check reports it when its wording
  // no longer matches the effective guide, so the drift cannot sit
  // silent the way it did before Dec 11, 2026.
  function shadowReport() {
    if (!fs.existsSync(shadowFile)) return { exists: false, divergentPages: [] };
    const shadow = readJson(shadowFile);
    if (!shadow || !Array.isArray(shadow.pages)) return { exists: true, divergentPages: ['(unreadable)'] };
    const eff = guideDoc();
    const divergentPages = [];
    const topOf = (d) => ({ intro: d.intro, siteUrl: d.siteUrl, groups: d.groups });
    if (canonical(topOf(shadow)) !== canonical(topOf(eff))) divergentPages.push('(top level)');
    const effBySlug = new Map((eff.pages || []).map((p) => [p.slug, p]));
    const seen = new Set();
    for (const p of shadow.pages) {
      seen.add(p.slug);
      const e = effBySlug.get(p.slug);
      if (!e || canonical(p) !== canonical(e)) divergentPages.push(p.slug || '(no slug)');
    }
    for (const slug of effBySlug.keys()) if (!seen.has(slug)) divergentPages.push(slug);
    return { exists: true, divergentPages };
  }

  // ---- public API ----
  function get(key, cfg) {
    if (isGuide(key)) return (pageOf(guideDoc(), key).short || []).join('\n');
    if (isPanel(key)) return String(getPath(cfg || baked, key) ?? '');
    return null;
  }
  function isOverridden(key) {
    return Object.prototype.hasOwnProperty.call(loadOverrides(), key);
  }
  function set(key, value, cfg) {
    const bad = validate(key, value);
    if (bad) return { ok: false, message: bad };
    try {
      const o = loadOverrides();
      o[key] = value;
      write(overridesFile, o);
      if (cfg && isPanel(key)) { lastMtime = -1; refresh(cfg); }
    } catch (e) {
      console.error('[panel-text] save failed:', e.message);
      return { ok: false, message: 'Could not save that. Try again.' };
    }
    return { ok: true };
  }
  function clear(key, cfg) {
    if (!(isPanel(key) || isGuide(key))) return { ok: false, message: validate(key, 'x') };
    try {
      const o = loadOverrides();
      delete o[key];
      write(overridesFile, o);
      if (cfg && isPanel(key)) { lastMtime = -1; refresh(cfg); }
    } catch (e) {
      console.error('[panel-text] clear failed:', e.message);
      return { ok: false, message: 'Could not clear that. Try again.' };
    }
    return { ok: true };
  }

  return { MAX_LEN, registry, validate, get, set, clear, isOverridden, applyTo, refresh, guideContent: guideDoc, guideOverrideKeys, shadowReport };
}

module.exports = { createPanelText, getPath, setPath, MAX_LEN, splitGuideLines, mergeGuideOverrides };
