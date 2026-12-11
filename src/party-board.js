// Shared PNG plumbing and icon assets for the card commands: a pure-JS
// PNG codec (zero native dependencies, keeps the Docker build portable),
// the bitmap font atlas, and the decoded icon sets under
// assets/party-board/. The find-a-team board image itself is drawn by
// the card service (see render_team_board in card_service.py); the bot
// ships it the row data plus these icons as base64.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ASSET_DIR = path.join(__dirname, '..', 'assets', 'party-board');

// Column order: combat, attack, strength, ranged, magic, defence, hitpoints, prayer.
const COLUMNS = ['combat', 'attack', 'strength', 'ranged', 'magic', 'defence', 'hitpoints', 'prayer'];

// Crop an icon to its ink bounding box (+pad) so thin shapes like weapons
// fill the box they're drawn in instead of floating in empty canvas.
function inkCrop(icon, pad = 2) {
  const { w, h, rgba } = icon;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return icon; // fully transparent: leave alone
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const out = Buffer.alloc(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    rgba.copy(out, y * cw * 4, ((y0 + y) * w + x0) * 4, ((y0 + y) * w + x0 + cw) * 4);
  }
  return { w: cw, h: ch, rgba: out };
}
const MAX_NAME_CHARS = 14;

// ─── CRC32 ──────────────────────────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

// ─── Minimal PNG encode (8-bit RGBA, filter 0) ──────────────────────
function encodePng(w, h, rgba) {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return png;
}

// ─── Minimal PNG decode (8-bit, RGBA or RGB, non-interlaced) ────────
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  let pos = 8;
  let w, h, colorType;
  const idat = [];
  let palette = null;
  let trns = null;
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      // The pixel buffer is allocated from these header values; cap them
      // so a malformed or oversized PNG cannot OOM the bot.
      if (w < 1 || h < 1 || w > 4096 || h > 4096 || w * h > 16_777_216) throw new Error(`PNG dimensions out of range: ${w}x${h}`);
      if (data[8] !== 8) throw new Error('Only 8-bit PNG supported');
      colorType = data[9];
      if (data[12] !== 0) throw new Error('Interlaced PNG not supported');
      if (colorType !== 6 && colorType !== 2 && colorType !== 3) throw new Error(`Unsupported color type ${colorType}`);
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      // Only palette alpha is handled; RGB tRNS is rare in our sources.
      if (colorType === 3) trns = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 3 ? 1 : 3;
  const stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(w * h * 4);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[p++];
    // prev(yy, xx): already-decoded byte at scanline yy, byte offset xx.
    const prev = (yy, xx) => (yy < 0 ? 0 : out[yy * stride + xx]);
    for (let x = 0; x < stride; x++) {
      const cur = raw[p++];
      const aV = x >= bpp ? prev(y, x - bpp) : 0;
      const bV = prev(y - 1, x);
      const cV = x >= bpp ? prev(y - 1, x - bpp) : 0;
      let v;
      if (filter === 0) v = cur;
      else if (filter === 1) v = cur + aV;
      else if (filter === 2) v = cur + bV;
      else if (filter === 3) v = cur + ((aV + bV) >> 1);
      else v = cur + paeth(aV, bV, cV);
      out[y * stride + x] = v & 0xff;
    }
  }
  // Expand RGB to RGBA.
  let rgba;
  if (bpp === 4) {
    rgba = out;
  } else if (colorType === 3) {
    // Palette: map each index through PLTE (+ tRNS alpha when present).
    if (!palette) throw new Error('Palette PNG without PLTE chunk');
    rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const idx = out[i] * 3;
      rgba[i * 4] = palette[idx] || 0;
      rgba[i * 4 + 1] = palette[idx + 1] || 0;
      rgba[i * 4 + 2] = palette[idx + 2] || 0;
      rgba[i * 4 + 3] = trns && out[i] < trns.length ? trns[out[i]] : 255;
    }
  } else {
    rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = out[i * 3];
      rgba[i * 4 + 1] = out[i * 3 + 1];
      rgba[i * 4 + 2] = out[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    }
  }
  return { w, h, rgba };
}

// ─── Asset loading (lazy, cached) ───────────────────────────────────
let atlas = null; // { img, glyphs }
let atlasSmall = null; // 22px variant for labels

const icons = {}; // name -> { w, h, rgba }
const specIcons = {}; // spec id -> { w, h, rgba }
const bossIcons = {}; // WOM metric -> { w, h, rgba }
const badgeIcons = {}; // badge id -> { w, h, rgba }
// Badge ids: iron, hc, ult, gim, hcgim, main, ironsworn.
const BADGE_IDS = ['ironman', 'hc', 'ult', 'gim', 'hcgim', 'main', 'ironsworn'];
const SPEC_IDS = ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'accursed', 'crystalhalberd', 'emberlight', 'eyeofayak', 'soulflame', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'webweaver', 'crimsonkisten', 'sgs', 'zgs', 'dinhs'];

function loadAssets() {
  if (atlas) return;
  try {
    const atlasImg = decodePng(fs.readFileSync(path.join(ASSET_DIR, 'font-atlas.png')));
    const glyphs = JSON.parse(fs.readFileSync(path.join(ASSET_DIR, 'font-atlas.json'), 'utf8')).glyphs;
    atlas = { img: atlasImg, glyphs };
  } catch (err) {
    throw new Error(`party-board: main font atlas failed to load: ${err.message}`);
  }
  try {
    const smallImg = decodePng(fs.readFileSync(path.join(ASSET_DIR, 'font-atlas-small.png')));
    const smallGlyphs = JSON.parse(fs.readFileSync(path.join(ASSET_DIR, 'font-atlas-small.json'), 'utf8')).glyphs;
    atlasSmall = { img: smallImg, glyphs: smallGlyphs };
  } catch {
    atlasSmall = null; // labels fall back to the main atlas
  }
  for (const name of COLUMNS) {
    icons[name] = decodePng(fs.readFileSync(path.join(ASSET_DIR, 'icons', `${name}.png`)));
  }
  // Skilling icons for the minigame board (single level column).
  for (const name of ['firemaking', 'runecraft', 'fishing', 'mining', 'agility']) {
    try {
      icons[name] = decodePng(fs.readFileSync(path.join(ASSET_DIR, 'icons', `${name}.png`)));
    } catch {
      // icon missing: that minigame board just won't draw
    }
  }
  for (const id of SPEC_IDS) {
    try {
      specIcons[id] = inkCrop(decodePng(fs.readFileSync(path.join(ASSET_DIR, 'spec-icons', `${id}.png`))));
    } catch {
      // icon missing: that spec just won't draw
    }
  }
  // Account badge icons (clan emojis) for the name column.
  for (const id of BADGE_IDS) {
    try {
      badgeIcons[id] = decodePng(fs.readFileSync(path.join(ASSET_DIR, 'badge-icons', `${id}.png`)));
    } catch {
      // badge missing: that badge just won't draw
    }
  }
  // WOM boss icons for the KC column header.
  try {
    for (const f of fs.readdirSync(path.join(ASSET_DIR, 'boss-icons'))) {
      if (!f.endsWith('.png')) continue;
      try {
        bossIcons[f.slice(0, -4)] = decodePng(fs.readFileSync(path.join(ASSET_DIR, 'boss-icons', f)));
      } catch {
        // icon missing: KC header falls back to text
      }
    }
  } catch {
    // no boss-icons dir: KC header falls back to text
  }
}

// WOM metric key -> boss icon key (strip raid mode suffixes).
function bossIconKey(metric) {
  // All boss icons now exist (including hard-mode variants), so the key
  // maps directly to the file name.
  return String(metric || '');
}

// ─── Drawing ────────────────────────────────────────────────────────
function newCanvas(w, h, r, g, b) {
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = r; buf[i * 4 + 1] = g; buf[i * 4 + 2] = b; buf[i * 4 + 3] = 255;
  }
  return { w, h, buf };
}

function blit(dst, src, dx, dy, tint) {
  for (let y = 0; y < src.h; y++) {
    const ty = dy + y;
    if (ty < 0 || ty >= dst.h) continue;
    for (let x = 0; x < src.w; x++) {
      const tx = dx + x;
      if (tx < 0 || tx >= dst.w) continue;
      const si = (y * src.w + x) * 4;
      const sa = src.rgba[si + 3] / 255;
      if (sa === 0) continue;
      const di = (ty * dst.w + tx) * 4;
      const tr = tint ? tint[0] : 255;
      const tg = tint ? tint[1] : 255;
      const tb = tint ? tint[2] : 255;
      dst.buf[di] = Math.round((src.rgba[si] / 255 * tr) * sa + dst.buf[di] * (1 - sa));
      dst.buf[di + 1] = Math.round((src.rgba[si + 1] / 255 * tg) * sa + dst.buf[di + 1] * (1 - sa));
      dst.buf[di + 2] = Math.round((src.rgba[si + 2] / 255 * tb) * sa + dst.buf[di + 2] * (1 - sa));
    }
  }
}

// Draw an icon centered at (cx, cy), nearest-neighbor scaled so its
// largest side is `size` px.
function drawIcon(dst, icon, cx, cy, size) {
  if (!icon) return;
  const scale = size / Math.max(icon.w, icon.h);
  const dw = Math.max(1, Math.round(icon.w * scale));
  const dh = Math.max(1, Math.round(icon.h * scale));
  const scaled = { w: dw, h: dh, rgba: Buffer.alloc(dw * dh * 4) };
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const si = ((y / scale | 0) * icon.w + (x / scale | 0)) * 4;
      const di = (y * dw + x) * 4;
      scaled.rgba[di] = icon.rgba[si];
      scaled.rgba[di + 1] = icon.rgba[si + 1];
      scaled.rgba[di + 2] = icon.rgba[si + 2];
      scaled.rgba[di + 3] = icon.rgba[si + 3];
    }
  }
  blit(dst, scaled, Math.round(cx - dw / 2), Math.round(cy - dh / 2));
}

function drawText(dst, x, y, str, tint, a) {
  // y = top of the text line. Returns advance width.
  loadAssets();
  const at = a || atlas;
  let cx = x;
  for (const ch of str) {
    const g = at.glyphs[ch] || at.glyphs['?'];
    if (!g) { cx += 20; continue; }
    if (ch !== ' ') {
      const glyph = {
        w: g.w, h: g.h,
        rgba: Buffer.alloc(g.w * g.h * 4),
      };
      for (let gy = 0; gy < g.h; gy++) {
        for (let gx = 0; gx < g.w; gx++) {
          const si = ((g.y + gy) * at.img.w + (g.x + gx)) * 4;
          const di = (gy * g.w + gx) * 4;
          glyph.rgba[di] = at.img.rgba[si];
          glyph.rgba[di + 1] = at.img.rgba[si + 1];
          glyph.rgba[di + 2] = at.img.rgba[si + 2];
          glyph.rgba[di + 3] = at.img.rgba[si + 3];
        }
      }
      blit(dst, glyph, cx, y + (g.dy || 0), tint);
    }
    cx += g.adv;
  }
  return cx - x;
}

function textWidth(str, a) {
  loadAssets();
  const at = a || atlas;
  let w = 0;
  for (const ch of str) {
    const g = at.glyphs[ch] || at.glyphs['?'];
    w += g ? g.adv : 20;
  }
  return w;
}

function drawCentered(dst, cx, y, str, tint) {
  drawText(dst, Math.round(cx - textWidth(str) / 2), y, str, tint);
}

function hline(dst, y, x0, x1, r, g, b, thickness) {
  for (let t = 0; t < thickness; t++) {
    for (let x = x0; x < x1; x++) {
      const i = ((y + t) * dst.w + x) * 4;
      dst.buf[i] = r; dst.buf[i + 1] = g; dst.buf[i + 2] = b;
    }
  }
}

function shortDisplayName(name) {
  const s = String(name || 'member');
  return s.length > MAX_NAME_CHARS ? `${s.slice(0, MAX_NAME_CHARS - 1)}…` : s;
}

// ─── Game-panel cards (profile / leaderboard / clog) ───────────────
// Styled after the in-game RuneProfile panel: dark stone, orange labels,
// green values, matching the in-game panel look.
const TINT_WHITE = [236, 236, 236];
const TINT_ORANGE = [255, 160, 60];
const TINT_GREEN = [110, 255, 130];
const TINT_DIM = [150, 150, 150];
const PANEL_BG = [26, 22, 19];
const TILE_BG = [36, 31, 27];

function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

// Dark stone texture, deterministic per pixel so renders are stable.
function stoneCanvas(w, h) {
  const cv = newCanvas(w, h, PANEL_BG[0], PANEL_BG[1], PANEL_BG[2]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const hash = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      const v = (hash % 13) - 6;
      cv.buf[i] = Math.max(0, PANEL_BG[0] + v);
      cv.buf[i + 1] = Math.max(0, PANEL_BG[1] + v);
      cv.buf[i + 2] = Math.max(0, PANEL_BG[2] + v);
    }
  }
  hline(cv, 0, 0, w, 150, 24, 24, 6);
  hline(cv, h - 6, 0, w, 150, 24, 24, 6);
  return cv;
}

function fillRect(cv, x, y, w, h, rgb) {
  for (let yy = Math.max(0, y); yy < Math.min(cv.h, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(cv.w, x + w); xx++) {
      const i = (yy * cv.w + xx) * 4;
      cv.buf[i] = rgb[0]; cv.buf[i + 1] = rgb[1]; cv.buf[i + 2] = rgb[2]; cv.buf[i + 3] = 255;
    }
  }
}

function progressBarDraw(cv, x, y, w, frac) {
  fillRect(cv, x, y, w, 10, [70, 62, 55]);
  fillRect(cv, x, y, Math.round(w * Math.max(0, Math.min(1, frac))), 10, [150, 24, 24]);
}

// data = { name, accountLabel, combat, totalLevel, totalXp, clan,
//          quests:{done,total}, achievements:{done,total},
//          combatTasks:{done,total}, clog:{done,total} }
function renderProfileCard(data) {
  loadAssets();
  const W = 780;
  const tiles = [
    ['Combat Level', String(data.combat != null ? data.combat : '-')],
    ['Total Level', fmtNum(data.totalLevel)],
    ['Total XP', fmtNum(data.totalXp)],
    ['Quests Completed', `${data.quests.done}/${data.quests.total}`],
    ['Achievements Completed', `${data.achievements.done}/${data.achievements.total}`],
    ['Combat Tasks Completed', `${data.combatTasks.done}/${data.combatTasks.total}`],
    ['Collections Logged', `${fmtNum(data.clog.done)}/${fmtNum(data.clog.total)}`],
    ['Clan', data.clan || '-'],
  ];
  const TILE_W = 360, TILE_H = 108, GAP = 24;
  const rows = Math.ceil(tiles.length / 2);
  const H = 150 + rows * (TILE_H + GAP) + 8;
  const cv = stoneCanvas(W, H);
  drawCentered(cv, W / 2, 28, fitTitle(data.name, W - 48), TINT_WHITE);
  if (data.accountLabel) {
    // small-font centered label under the name
    const w = textWidth(data.accountLabel, atlasSmall || atlas);
    drawText(cv, Math.round(W / 2 - w / 2), 92, data.accountLabel, TINT_ORANGE, atlasSmall || atlas);
  }
  let ty = 150;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < 2; c++) {
      const t = tiles[r * 2 + c];
      if (!t) break;
      const tx = 24 + c * (TILE_W + GAP);
      fillRect(cv, tx, ty, TILE_W, TILE_H, TILE_BG);
      const lw = textWidth(t[0], atlasSmall || atlas);
      drawText(cv, Math.round(tx + TILE_W / 2 - lw / 2), ty + 12, t[0], TINT_ORANGE, atlasSmall || atlas);
      drawCentered(cv, tx + TILE_W / 2, ty + 50, t[1], TINT_GREEN);
    }
    ty += TILE_H + GAP;
  }
  return encodePng(W, H, cv.buf);
}

// rows = [{ name, obtained, total }] pre-sorted, top first.
function renderClogLeaderboard(rows) {
  loadAssets();
  const W = 780;
  const shown = rows.slice(0, 10);
  const ROW_H = 76;
  // Floor at one row of height: the empty state draws 'No profiles yet' at
  // y=130 and main-atlas glyphs reach 51px below their top, so a 0-row canvas
  // (134px tall) would push the text entirely off the bottom edge.
  const H = 110 + Math.max(shown.length, 1) * ROW_H + 24;
  const cv = stoneCanvas(W, H);
  drawCentered(cv, W / 2, 26, 'Clan Clog Leaderboard', TINT_WHITE);
  let y = 110;
  shown.forEach((r, i) => {
    drawText(cv, 28, y + 4, `${i + 1}.`, TINT_ORANGE);
    const count = `${fmtNum(r.obtained)}/${fmtNum(r.total)}`;
    const cw = textWidth(count);
    drawText(cv, W - 28 - cw, y + 4, count, TINT_GREEN);
    // Truncate the name so it never runs into the count.
    let name = r.name;
    const maxW = W - 28 - cw - 24 - 100;
    if (textWidth(name) > maxW) {
      while (name.length > 1 && textWidth(name + '...') > maxW) name = name.slice(0, -1);
      name += '...';
    }
    drawText(cv, 100, y + 4, name, TINT_WHITE);
    progressBarDraw(cv, 100, y + 52, W - 100 - 28, r.total > 0 ? r.obtained / r.total : 0);
    y += ROW_H;
  });
  if (!shown.length) drawCentered(cv, W / 2, 130, 'No profiles yet', TINT_DIM);
  return encodePng(W, H, cv.buf);
}

// data = { title, obtained, total, items: [{ icon (decoded img or null), qty }] }
function renderClogCard(data) {
  loadAssets();
  const W = 780;
  const items = data.items || [];
  const CELL = 104, PER_ROW = 7;
  const rows = Math.max(1, Math.ceil(items.length / PER_ROW));
  const H = 150 + rows * CELL + 24;
  const cv = stoneCanvas(W, H);
  drawCentered(cv, W / 2, 26, fitTitle(data.title, W - 48), TINT_WHITE);
  const sub = `${fmtNum(data.obtained)}/${fmtNum(data.total)} logged`;
  const sw = textWidth(sub, atlasSmall || atlas);
  drawText(cv, Math.round(W / 2 - sw / 2), 84, sub, TINT_DIM, atlasSmall || atlas);
  progressBarDraw(cv, 60, 122, W - 120, data.total > 0 ? data.obtained / data.total : 0);
  items.forEach((it, idx) => {
    const col = idx % PER_ROW;
    const row = Math.floor(idx / PER_ROW);
    const cx = 60 + col * CELL + CELL / 2;
    const cy = 150 + row * CELL + 40;
    if (it.icon) drawIcon(cv, it.icon, cx, cy, 72);
    else {
      fillRect(cv, cx - 34, cy - 34, 68, 68, TILE_BG);
      drawCentered(cv, cx, cy - 12, '?', TINT_DIM);
    }
    if (it.qty > 1) {
      const label = `x${it.qty}`;
      const lw = textWidth(label, atlasSmall || atlas);
      drawText(cv, Math.round(cx - lw / 2), cy + 42, label, TINT_WHITE, atlasSmall || atlas);
    }
  });
  return encodePng(W, H, cv.buf);
}

// Simple summary card for !clog total: headline unique total, percent on
// the bar, one box per log tab. No Latest strip: the API carries no
// recency data, so nothing there would be real. Footer points at the
// existing per-page command, never at a viewer that does not exist.
// data = { name, obtained, total, tabs: [{ name, obtained, total }] }
function renderClogSummaryCard(data) {
  loadAssets();
  const W = 780;
  const M = 24, GAP = 24, BOX_W = 228, BOX_H = 108, PER_ROW = 3;
  const tabs = data.tabs || [];
  const rows = Math.max(1, Math.ceil(tabs.length / PER_ROW));
  const barY = 178, boxTop = 256;
  const footerY = boxTop + rows * BOX_H + (rows - 1) * GAP + 24;
  const H = footerY + 44;
  const cv = stoneCanvas(W, H);
  drawCentered(cv, W / 2, 26, fitTitle(data.name, W - 48), TINT_WHITE);
  const sub = 'COLLECTIONS LOGGED';
  const sw = textWidth(sub, atlasSmall || atlas);
  drawText(cv, Math.round(W / 2 - sw / 2), 84, sub, TINT_ORANGE, atlasSmall || atlas);
  drawCentered(cv, W / 2, 118, `${fmtNum(data.obtained)} / ${fmtNum(data.total)}`, TINT_GREEN);
  const frac = data.total > 0 ? data.obtained / data.total : 0;
  const barX = 60, barW = W - 120;
  fillRect(cv, barX, barY, barW, 24, [70, 62, 55]);
  fillRect(cv, barX, barY, Math.round(barW * Math.max(0, Math.min(1, frac))), 24, [150, 24, 24]);
  const pct = `${(frac * 100).toFixed(1)}%`;
  const pw = textWidth(pct, atlasSmall || atlas);
  drawText(cv, barX + barW - pw - 10, barY + 2, pct, TINT_WHITE, atlasSmall || atlas);
  const catLabel = 'BY CATEGORY';
  drawText(cv, M, 226, catLabel, TINT_ORANGE, atlasSmall || atlas);
  tabs.forEach((t, idx) => {
    const row = Math.floor(idx / PER_ROW);
    const inRow = Math.min(PER_ROW, tabs.length - row * PER_ROW);
    const rowW = inRow * BOX_W + (inRow - 1) * GAP;
    const col = idx % PER_ROW;
    const bx = Math.round((W - rowW) / 2) + col * (BOX_W + GAP);
    const by = boxTop + row * (BOX_H + GAP);
    fillRect(cv, bx, by, BOX_W, BOX_H, TILE_BG);
    const lw = textWidth(t.name, atlasSmall || atlas);
    drawText(cv, Math.round(bx + BOX_W / 2 - lw / 2), by + 12, t.name, TINT_ORANGE, atlasSmall || atlas);
    drawCentered(cv, bx + BOX_W / 2, by + 50, `${fmtNum(t.obtained)}/${fmtNum(t.total)}`, TINT_GREEN);
  });
  const foot = 'Type !clog yama for a single boss page.';
  const fw = textWidth(foot, atlasSmall || atlas);
  drawText(cv, Math.round(W / 2 - fw / 2), footerY, foot, TINT_DIM, atlasSmall || atlas);
  return encodePng(W, H, cv.buf);
}

// Decoded WOM boss/activity icon by metric key (null when we don't have it).
function getBossIcon(key) {
  loadAssets();
  return (key && bossIcons[bossIconKey(key)]) || null;
}

// Trim a title so it fits maxW in the main font (centered titles used to
// spill off the canvas on long names).
function fitTitle(str, maxW) {
  loadAssets();
  if (textWidth(str) <= maxW) return str;
  let s = String(str);
  while (s.length > 1 && textWidth(s + '...') > maxW) s = s.slice(0, -1);
  return s + '...';
}

// !kc card: title + one row per KC column (WOM icon, label, value).
// data = { title, entries: [{ icon, label, value }] }
function renderKcCard(data) {
  loadAssets();
  const W = 780;
  const ROW_H = 116;
  const entries = data.entries || [];
  const H = 110 + entries.length * ROW_H + 20;
  const cv = stoneCanvas(W, H);
  drawCentered(cv, W / 2, 26, fitTitle(data.title, W - 48), TINT_WHITE);
  let y = 110;
  for (const e of entries) {
    if (e.icon) drawIcon(cv, e.icon, 110, y + ROW_H / 2 - 10, 84);
    const lw = textWidth(e.label, atlasSmall || atlas);
    drawText(cv, 180, y + 6, e.label, TINT_ORANGE, atlasSmall || atlas);
    drawText(cv, 180, y + 40, e.value, TINT_GREEN);
    y += ROW_H;
  }
  return encodePng(W, H, cv.buf);
}

// ─── Member activity card (/activity) ───────────────────────────────
// Our own version of the Statbot /me card, in house style: header with
// avatar and account dates, message/voice ranks, 1d/7d/28d counts, top
// channels, and a messages/voice line chart. All numbers arrive
// precomputed from src/activity.js; this only draws.
// data = { name, createdLabel, joinedLabel, avatarImg|null,
//          msgRank, voiceRank,               ('#4' or 'No data')
//          msgRows: [[label, value] x3], voiceRows: [[label, value] x3],
//          topText: { label, value }|null, topVoice: { label, value }|null,
//          series: [{ m, v }], metric: 'both'|'messages'|'voice',
//          periodLabel }
const TINT_PINK = [255, 110, 180];
const TINT_AXIS = [90, 82, 74];

function setPx(cv, x, y, rgb) {
  if (x < 0 || y < 0 || x >= cv.w || y >= cv.h) return;
  const i = (y * cv.w + x) * 4;
  cv.buf[i] = rgb[0]; cv.buf[i + 1] = rgb[1]; cv.buf[i + 2] = rgb[2]; cv.buf[i + 3] = 255;
}

// Straight line by parametric steps, 2px thick (each plotted point
// also stamps its right and below neighbours).
function drawLine(cv, x0, y0, x1, y1, rgb) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps);
    const y = Math.round(y0 + ((y1 - y0) * i) / steps);
    setPx(cv, x, y, rgb); setPx(cv, x + 1, y, rgb); setPx(cv, x, y + 1, rgb);
  }
}

function statTile(cv, x, y, w, h, label, rows) {
  fillRect(cv, x, y, w, h, TILE_BG);
  const small = atlasSmall || atlas;
  const lw = textWidth(label, small);
  drawText(cv, Math.round(x + w / 2 - lw / 2), y + 12, label, TINT_ORANGE, small);
  let ry = y + 52;
  for (const [k, v] of rows) {
    drawText(cv, x + 22, ry, k, TINT_DIM, small);
    const vw = textWidth(v, small);
    drawText(cv, x + w - 22 - vw, ry, v, TINT_GREEN, small);
    ry += 36;
  }
}

function renderActivityCard(data) {
  loadAssets();
  const small = atlasSmall || atlas;
  const W = 780;
  const TILE_W = 360, GAP = 24, X0 = 24, X1 = X0 + TILE_W + GAP;
  const H = 806;
  const cv = stoneCanvas(W, H);

  // Header: avatar left, name + dates right of it.
  if (data.avatarImg) drawIcon(cv, data.avatarImg, 78, 76, 92);
  drawText(cv, 146, 30, fitTitle(data.name, W - 146 - 24), TINT_WHITE);
  drawText(cv, 148, 92, `Created ${data.createdLabel}`, TINT_DIM, small);
  drawText(cv, 148, 122, `Joined ${data.joinedLabel}`, TINT_DIM, small);

  // Ranks row.
  const rankRows = (label, rank) => [[label, rank]];
  statTile(cv, X0, 158, TILE_W, 96, 'Server Ranks', rankRows('Messages', data.msgRank));
  statTile(cv, X1, 158, TILE_W, 96, 'Server Ranks', rankRows('Voice', data.voiceRank));

  // Counts row.
  statTile(cv, X0, 274, TILE_W, 164, 'Messages', data.msgRows);
  statTile(cv, X1, 274, TILE_W, 164, 'Voice Activity', data.voiceRows);

  // Top channels, one wide tile.
  fillRect(cv, X0, 458, TILE_W * 2 + GAP, 118, TILE_BG);
  const tcLabel = 'Top Channels';
  const tlw = textWidth(tcLabel, small);
  drawText(cv, Math.round(W / 2 - tlw / 2), 470, tcLabel, TINT_ORANGE, small);
  if (data.topText || data.topVoice) {
    if (data.topText) drawText(cv, X0 + 22, 512, `${data.topText.label}  -  ${data.topText.value}`, TINT_GREEN, small);
    if (data.topVoice) drawText(cv, X0 + 22, 542, `${data.topVoice.label}  -  ${data.topVoice.value}`, TINT_PINK, small);
  } else {
    const nd = 'No data yet';
    drawText(cv, Math.round(W / 2 - textWidth(nd, small) / 2), 520, nd, TINT_DIM, small);
  }

  // Chart: one polyline per visible metric, each scaled to its own max
  // (Statbot's card does the same; the two units never share an axis).
  const cx0 = 44, cx1 = W - 32, cy0 = 636, cy1 = 748;
  const showM = data.metric !== 'voice';
  const showV = data.metric !== 'messages';
  let lx = cx0;
  if (showM) { fillRect(cv, lx, 602, 14, 14, TINT_GREEN); drawText(cv, lx + 22, 600, 'Messages', TINT_DIM, small); lx += 22 + textWidth('Messages', small) + 36; }
  if (showV) { fillRect(cv, lx, 602, 14, 14, TINT_PINK); drawText(cv, lx + 22, 600, 'Voice', TINT_DIM, small); }
  for (let x = cx0; x <= cx1; x++) setPx(cv, x, cy1, TINT_AXIS);
  const series = data.series || [];
  const plot = (key, rgb) => {
    if (series.length < 2) return;
    const max = Math.max(...series.map((p) => p[key]), 0);
    if (max <= 0) return;
    let prev = null;
    series.forEach((p, i) => {
      const x = Math.round(cx0 + (i * (cx1 - cx0)) / (series.length - 1));
      const y = Math.round(cy1 - (p[key] / max) * (cy1 - cy0));
      if (prev) drawLine(cv, prev[0], prev[1], x, y, rgb);
      prev = [x, y];
    });
  };
  const anyData = series.some((p) => (showM && p.m > 0) || (showV && p.v > 0));
  if (anyData) {
    if (showM) plot('m', TINT_GREEN);
    if (showV) plot('v', TINT_PINK);
  } else {
    const nd = 'No data yet';
    drawText(cv, Math.round(W / 2 - textWidth(nd, small) / 2), 676, nd, TINT_DIM, small);
  }
  const foot = `${data.periodLabel}  -  Times in UTC`;
  drawText(cv, Math.round(W / 2 - textWidth(foot, small) / 2), 766, foot, TINT_DIM, small);

  return encodePng(W, H, cv.buf);
}

module.exports = { shortDisplayName, bossIconKey, COLUMNS, encodePng, decodePng, renderProfileCard, renderClogLeaderboard, renderClogCard, renderClogSummaryCard, renderKcCard, renderActivityCard, getBossIcon, fitTitle, stoneCanvas, fmtNum };
