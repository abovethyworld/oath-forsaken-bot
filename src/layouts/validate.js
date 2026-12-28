// Payload check for stored layouts: Discord's own message limits
// plus the bot's routing check. A stored layout that fails any rule
// is refused by the loader (src/layouts/index.js) and the built-in
// version posts instead, so a bad edit can never take a surface
// down. Every function here is pure: it reads plain API JSON and
// returns { ok: true } or { ok: false, reason }.

const V2_FLAG = 1 << 15;

// Component type numbers (Discord API).
const T = {
  ROW: 1, BUTTON: 2, STRING_SELECT: 3, TEXT_INPUT: 4, USER_SELECT: 5, ROLE_SELECT: 6,
  MENTIONABLE_SELECT: 7, CHANNEL_SELECT: 8, SECTION: 9, TEXT: 10, THUMBNAIL: 11,
  GALLERY: 12, FILE: 13, SEPARATOR: 14, CONTAINER: 17,
};
const SELECTS = new Set([T.STRING_SELECT, T.USER_SELECT, T.ROLE_SELECT, T.MENTIONABLE_SELECT, T.CHANNEL_SELECT]);
const V2_TOP = new Set([T.ROW, T.SECTION, T.TEXT, T.GALLERY, T.FILE, T.SEPARATOR, T.CONTAINER]);
const IN_CONTAINER = new Set([T.ROW, T.SECTION, T.TEXT, T.GALLERY, T.FILE, T.SEPARATOR]);

const LIMITS = {
  v2Components: 40,
  v2Text: 4000,
  classicRows: 5,
  content: 2000,
  embeds: 10,
  embedTotal: 6000,
  rowButtons: 5,
  label: 80,
  customId: 100,
  options: 25,
  optionText: 100,
  placeholder: 150,
  galleryItems: 10,
  sectionTexts: 3,
};

const fail = (reason) => ({ ok: false, reason });
const OK = { ok: true };

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

// A media or link URL a message can carry: http(s), or an
// attachment:// name the built-in payload actually attaches.
function urlOk(url, files) {
  if (typeof url !== 'string' || !url) return false;
  if (/^https?:\/\/[^\s[\]]+$/i.test(url)) return true;
  const m = /^attachment:\/\/([^\s/[\]]+)$/.exec(url);
  return Boolean(m && files.has(m[1]));
}

function linkUrlOk(url) {
  return typeof url === 'string' && /^(https?|discord):\/\/[^\s[\]]+$/i.test(url);
}

function emojiOk(emoji) {
  if (emoji === undefined || emoji === null) return true;
  if (!isObj(emoji)) return false;
  if (emoji.id !== undefined && emoji.id !== null && !/^\d{5,25}$/.test(String(emoji.id))) return false;
  // A server emoji is sent by id; a bare word name with no id is a
  // custom emoji Discord cannot resolve, and it rejects the send.
  // Only a real Unicode emoji may stand without an id.
  if (!emoji.id && (typeof emoji.name !== 'string' || /^[\w~-]+$/.test(emoji.name))) return false;
  return Boolean(emoji.id || emoji.name);
}

function checkButton(b, ctx) {
  if (!Number.isInteger(b.style) || b.style < 1 || b.style > 5) return fail(`button has an unknown style (${b.style})`);
  if (b.label !== undefined && (typeof b.label !== 'string' || b.label.length > LIMITS.label)) return fail('button label is over 80 characters');
  if (!b.label && !b.emoji) return fail('button has neither a label nor an emoji');
  if (!emojiOk(b.emoji)) return fail('button emoji is not a usable emoji');
  if (b.style === 5) {
    if (!linkUrlOk(b.url)) return fail(`link button "${b.label || ''}" has no usable URL`);
    if (b.custom_id) return fail('link button carries a custom id');
    return OK;
  }
  return checkCustomId(b.custom_id, ctx);
}

function checkCustomId(id, ctx) {
  if (typeof id !== 'string' || !id) return fail('a button or menu has no custom id');
  if (id.length > LIMITS.customId) return fail('a custom id is over 100 characters');
  if (ctx.ids.has(id)) return fail(`custom id "${id}" is used twice`);
  ctx.ids.add(id);
  return OK;
}

function checkSelect(s, ctx) {
  const r = checkCustomId(s.custom_id, ctx);
  if (!r.ok) return r;
  if (s.placeholder !== undefined && String(s.placeholder).length > LIMITS.placeholder) return fail('menu placeholder is over 150 characters');
  if (s.type === T.STRING_SELECT) {
    const opts = s.options;
    if (!Array.isArray(opts) || opts.length < 1 || opts.length > LIMITS.options) return fail('menu needs 1 to 25 options');
    const values = new Set();
    for (const o of opts) {
      if (!isObj(o) || typeof o.label !== 'string' || !o.label || o.label.length > LIMITS.optionText) return fail('menu option label is missing or over 100 characters');
      if (typeof o.value !== 'string' || !o.value || o.value.length > LIMITS.optionText) return fail('menu option value is missing or over 100 characters');
      if (o.description !== undefined && String(o.description).length > LIMITS.optionText) return fail('menu option description is over 100 characters');
      if (!emojiOk(o.emoji)) return fail('menu option emoji is not a usable emoji');
      if (values.has(o.value)) return fail(`menu option value "${o.value}" is used twice`);
      values.add(o.value);
    }
  }
  return OK;
}

function checkRow(row, ctx) {
  const kids = row.components;
  if (!Array.isArray(kids) || kids.length < 1) return fail('a button row is empty');
  const selects = kids.filter((c) => SELECTS.has(c && c.type));
  if (selects.length && kids.length !== 1) return fail('a menu must sit alone in its row');
  if (!selects.length && kids.length > LIMITS.rowButtons) return fail('a button row holds more than 5 buttons');
  for (const c of kids) {
    ctx.count += 1;
    if (!isObj(c)) return fail('a row holds something that is not a component');
    const r = c.type === T.BUTTON ? checkButton(c, ctx)
      : SELECTS.has(c.type) ? checkSelect(c, ctx)
        : fail(`a row holds component type ${c.type}`);
    if (!r.ok) return r;
  }
  return OK;
}

function checkMedia(media, ctx, what) {
  if (!isObj(media) || !urlOk(media.url, ctx.files)) return fail(`${what} has no usable picture URL`);
  return OK;
}

function checkV2Component(c, ctx, allowed) {
  if (!isObj(c)) return fail('a component is not an object');
  if (!allowed.has(c.type)) return fail(`component type ${c.type} is not allowed here`);
  ctx.count += 1;
  switch (c.type) {
    case T.ROW: return checkRow(c, ctx);
    case T.TEXT:
      if (typeof c.content !== 'string' || !c.content.trim()) return fail('a text block is empty');
      ctx.text += c.content.length;
      return OK;
    case T.SECTION: {
      const kids = c.components;
      if (!Array.isArray(kids) || kids.length < 1 || kids.length > LIMITS.sectionTexts) return fail('a section needs 1 to 3 text blocks');
      for (const k of kids) {
        const r = checkV2Component(k, ctx, new Set([T.TEXT]));
        if (!r.ok) return r;
      }
      const acc = c.accessory;
      if (!isObj(acc)) return fail('a section has no accessory');
      ctx.count += 1;
      if (acc.type === T.BUTTON) return checkButton(acc, ctx);
      if (acc.type === T.THUMBNAIL) return checkMedia(acc.media, ctx, 'a thumbnail');
      return fail('a section accessory must be a button or a thumbnail');
    }
    case T.THUMBNAIL: return checkMedia(c.media, ctx, 'a thumbnail');
    case T.GALLERY: {
      const items = c.items;
      if (!Array.isArray(items) || items.length < 1 || items.length > LIMITS.galleryItems) return fail('a picture gallery needs 1 to 10 pictures');
      for (const it of items) {
        const r = checkMedia(it && it.media, ctx, 'a gallery picture');
        if (!r.ok) return r;
      }
      return OK;
    }
    case T.FILE:
      if (!isObj(c.file) || !/^attachment:\/\/[^\s/[\]]+$/.test(String(c.file.url)) || !urlOk(c.file.url, ctx.files)) {
        return fail('a file block does not name a file this message attaches');
      }
      return OK;
    case T.SEPARATOR:
      if (c.spacing !== undefined && c.spacing !== 1 && c.spacing !== 2) return fail('a separator has an unknown spacing');
      return OK;
    case T.CONTAINER: {
      const kids = c.components;
      if (!Array.isArray(kids) || kids.length < 1) return fail('a container is empty');
      if (c.accent_color !== undefined && c.accent_color !== null
        && (!Number.isInteger(c.accent_color) || c.accent_color < 0 || c.accent_color > 0xFFFFFF)) {
        return fail('a container colour is not a colour');
      }
      for (const k of kids) {
        const r = checkV2Component(k, ctx, IN_CONTAINER);
        if (!r.ok) return r;
      }
      return OK;
    }
    default: return fail(`component type ${c.type} is unknown`);
  }
}

function embedLength(e) {
  let n = 0;
  n += String(e.title || '').length + String(e.description || '').length;
  if (e.footer) n += String(e.footer.text || '').length;
  if (e.author) n += String(e.author.name || '').length;
  for (const f of e.fields || []) n += String(f.name || '').length + String(f.value || '').length;
  return n;
}

function checkEmbed(e, ctx) {
  if (!isObj(e)) return fail('an embed is not an object');
  if (e.title && String(e.title).length > 256) return fail('an embed title is over 256 characters');
  if (e.description && String(e.description).length > 4096) return fail('an embed description is over 4096 characters');
  if (e.fields && (!Array.isArray(e.fields) || e.fields.length > 25)) return fail('an embed has more than 25 fields');
  for (const f of e.fields || []) {
    if (!isObj(f) || !f.name || !f.value) return fail('an embed field is missing its name or value');
    if (String(f.name).length > 256 || String(f.value).length > 1024) return fail('an embed field is too long');
  }
  if (e.footer && String(e.footer.text || '').length > 2048) return fail('an embed footer is over 2048 characters');
  for (const key of ['image', 'thumbnail']) {
    if (e[key] && !urlOk(e[key].url, ctx.files)) return fail(`an embed ${key} has no usable URL`);
  }
  if (e.color !== undefined && e.color !== null && (!Number.isInteger(e.color) || e.color < 0 || e.color > 0xFFFFFF)) {
    return fail('an embed colour is not a colour');
  }
  ctx.embedChars += embedLength(e);
  return OK;
}

// Discord's limits for one message payload (plain API JSON).
// files: the attachment names the message will carry.
// Returns { ok, reason, customIds } (customIds only when ok).
function checkLimits(payload, files = new Set()) {
  if (!isObj(payload)) return fail('the layout is not a message');
  const ctx = { ids: new Set(), count: 0, text: 0, embedChars: 0, files };
  const flags = Number(payload.flags || 0);
  const comps = payload.components === undefined ? [] : payload.components;
  if (!Array.isArray(comps)) return fail('components is not a list');
  if (flags & V2_FLAG) {
    if (payload.content) return fail('a new-style layout cannot also carry message text');
    if (payload.embeds && payload.embeds.length) return fail('a new-style layout cannot also carry embeds');
    if (!comps.length) return fail('the layout has no components');
    for (const c of comps) {
      const r = checkV2Component(c, ctx, V2_TOP);
      if (!r.ok) return r;
    }
    if (ctx.count > LIMITS.v2Components) return fail(`the layout has ${ctx.count} components (Discord allows 40)`);
    if (ctx.text > LIMITS.v2Text) return fail(`the layout's text is ${ctx.text} characters (Discord allows 4000)`);
  } else {
    if (payload.content !== undefined && payload.content !== null && typeof payload.content !== 'string') return fail('message text is not text');
    if (payload.content && payload.content.length > LIMITS.content) return fail('message text is over 2000 characters');
    const embeds = payload.embeds || [];
    if (!Array.isArray(embeds) || embeds.length > LIMITS.embeds) return fail('the layout has more than 10 embeds');
    for (const e of embeds) {
      const r = checkEmbed(e, ctx);
      if (!r.ok) return r;
    }
    if (ctx.embedChars > LIMITS.embedTotal) return fail('the embeds total more than 6000 characters');
    if (comps.length > LIMITS.classicRows) return fail('the layout has more than 5 button rows');
    for (const c of comps) {
      if (!isObj(c) || c.type !== T.ROW) return fail('an old-style layout can only hold button rows');
      const r = checkRow(c, ctx);
      if (!r.ok) return r;
    }
    if (!payload.content && !embeds.length && !comps.length) return fail('the layout is empty');
  }
  return { ok: true, customIds: ctx.ids };
}

// Every custom id in a payload (plain API JSON), in order.
function customIdsOf(payload) {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!isObj(o)) return;
    if (typeof o.custom_id === 'string' && o.type !== T.TEXT_INPUT) out.push(o.custom_id);
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v);
  };
  walk(payload && payload.components);
  return out;
}

// The bot's own check: a stored layout routes to exactly the
// handlers the built-in version routes to. It may move, relabel,
// restyle or re-colour every button and menu, but it may not add a
// custom id the bot does not answer, nor drop one the flow needs.
function checkRouting(storedIds, builtIds) {
  const want = new Set(builtIds);
  const have = new Set(storedIds);
  const extra = [...have].filter((id) => !want.has(id));
  const missing = [...want].filter((id) => !have.has(id));
  if (extra.length) return fail(`it has a button or menu the bot does not answer (${extra.slice(0, 3).join(', ')})`);
  if (missing.length) return fail(`it drops a button or menu the bot needs (${missing.slice(0, 3).join(', ')})`);
  return OK;
}

module.exports = { checkLimits, checkRouting, customIdsOf, V2_FLAG, T, LIMITS };
