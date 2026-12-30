#!/usr/bin/env python3
"""Oath Forsaken command card service.

Renders the Discord command cards (/kc, /clog, /leaderboard) in the
website share-card style. The bot computes every number from its own
caches and POSTs the display data as JSON; this service is a pure
renderer with no data access of its own, so there is one card look
across the site and the bot.

Stdlib + Pillow. Binds 127.0.0.1:8902; nginx proxies /api/cards/ to it.

  POST /api/cards/kc          {rsn, boss, metric, entries: [{label, value}],
                               kcValue, rank, rankOf, clanTotal, members}
  POST /api/cards/clog-total  {rsn, obtained, total,
                               tabs: [{name, obtained, total}]}
  POST /api/cards/clog-page   {rsn, page, obtained, total,
                               items: [{qty, icon: base64 PNG or null}]}
  POST /api/cards/leaderboard {rows: [{name, obtained, total}]}
  POST /api/cards/pb          {mode: single, rsn, boss, time, killCount, at}
                              {mode: list, rsn, rows: [{boss, time}]}
  POST /api/cards/skills      {rsn, combat, totalLevel, totalXp,
                               skills: [{name, level, xp}]} (site order)
  POST /api/cards/compare     {a, b, rows: [{label, aText, bText,
                               winner}], tally}
  POST /api/cards/compare-boss {boss, a, b, leader, note} (a/b may
                               carry clog {obtained, total, items}
                               and luck {word, dry})
  POST /api/cards/compare-boss-base {a, b, rows, top: [{name,
                               aText, bText, winner}]}
  POST /api/cards/compare-skill {skillName, skillKey, a, b, leader,
                               note} (a/b carry level, xp, sections:
                               [{title, got, total, items, luck}])
  POST /api/cards/compare-skills {a, b, summary, cells: [{name,
                               aLevel, bLevel, winner, gap}]}
  POST /api/cards/bounty      {target, location, tier, lane,
                               rewardTitle, daysLeft, proofText,
                               hunters, variant, statusText,
                               image: base64 PNG or null} (poster)
  POST /api/cards/lore        {title, text} (quote card; height
                               fits the text)}
  POST /api/cards/activity    {view: mine, guildName, name,
                               username, avatar, createdLabel,
                               joinedLabel, msgRank, voiceRank,
                               messages: {d1, d7, d14}, voice: {d1, d7,
                               d14} (seconds), cc: {d1, d7, d14}
                               (relayed clan-chat lines) or null,
                               ccSince, lastActiveLabel,
                               topText: [{name, value}],
                               topVoice: {name, value} or null,
                               emojis: [{name, count, icon, glyph}],
                               hours: {m: [...], v: [...]}, dayLabels,
                               metric, periodDays, periodLabel}
                              {view: top, guildName, membersMsg,
                               channelsMsg, membersVoice,
                               channelsVoice, periodDays, periodLabel}
                              {view: server, guildName, createdLabel,
                               messages, voice, contributors (each
                               {d1, d7, d14}), cc, ccSpeakers (each
                               {d1, d7, d14}), ccSince, topMembers,
                               topVoiceMember, topChannels,
                               topVoiceChannel, emojis, hours,
                               contribDays, dayLabels, periodDays,
                               periodLabel}
                              (no view: the legacy single-card body)
  POST /api/cards/quiet-roster {guildName, sectionLabel, windowLabel,
                               page, pages, total, pageSize,
                               rows: [{name, messages, cc,
                               voiceSeconds, lastActive, never, zero}],
                               messagesSince, voiceSince, ccSince}
                               (Owner Controls quiet roster; the bot
                               computes standing and totals, this
                               only draws)
  POST /api/cards/needs-attention {title, intro, footer,
                               refreshedText,
                               rows: [{name, status}]}
                               (staff Needs Attention panel; the bot
                               computes the counts, this only draws)
  POST /api/cards/profile-band {image: base64 PNG, label, count,
                               fraction, nextLine or null}
                               (the rank band drawn into a finished
                               profile card picture; the bot computes
                               the band facts, this only draws)
  POST /api/cards/member-360  {name, fields: [{label, value}]}
                               (the Member 360 staff card; the bot
                               assembles the seven fields from its
                               stores, this only draws)
  POST /api/cards/poll        {question, byline, stateLine,
                               stateTone, rows: [{label, countText,
                               pct, winner, tag}], footLine}
                               (the /poll card: open, staff review
                               and closed results share the face;
                               the bot computes the counts, this
                               only draws)

Every response is a PNG. Bad input gets a 400 JSON error.
"""

import base64
import io
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ASSETS = os.environ.get("CARD_ASSETS", "/var/www/oathforsaken/assets")
HOST, PORT = "127.0.0.1", 8902
MAX_BODY = 10 * 1024 * 1024

W, H = 1200, 630
BG = (11, 14, 26)
PANEL = (20, 26, 46)
LINE = (42, 51, 80)
BONE = (232, 228, 218)
DIM = (154, 160, 181)
FAINT = (108, 114, 136)
RED = (200, 16, 46)  # chrome red = #C8102E, same as RED_HI (one red family)
RED_HI = (200, 16, 46)
LUCK_GREEN = (126, 200, 120)
PLATE = (150, 129, 95)
PLATE_EDGE = (99, 84, 58)
# Owned vs not-owned treatment (variant E, picked 2026-11-01):
# unowned items sit on a dark plate, owned items keep the tan
# plate with a bright outline. Counts show on stacks of 2+
# only (the singles number from the first E pass came back
# off the same night, the owner's call).
DARK_PLATE = (24, 30, 50)
DARK_EDGE = (24, 21, 18)
OWNED_EDGE = (245, 238, 214)


def _ordinal(n):
    tens, pct = n % 10, n % 100
    if tens == 1 and pct != 11:
        return "st"
    if tens == 2 and pct != 12:
        return "nd"
    if tens == 3 and pct != 13:
        return "rd"
    return "th"


def _score_rgb(score, text=False):
    """Plugin-style luck color: hue runs red (0) through gold (50)
    to green (100); the middle is brightened so the bands separate
    on the dark card."""
    import colorsys as _cs
    s = max(0.0, min(1.0, score / 100.0))
    mid = 1 - abs(s - 0.5) * 2
    if text:
        v = 0.9 + 0.1 * max(0.0, mid)
        r, g, b = _cs.hsv_to_rgb(s / 3.0, 1.0, v)
        return (min(255, int(r * 255) + 45),
                min(255, int(g * 255) + 45),
                min(255, int(b * 255) + 45))
    v = 0.58 + 0.34 * max(0.0, mid) ** 1.2
    r, g, b = _cs.hsv_to_rgb(s / 3.0, 1.0, v)
    return (int(r * 255), int(g * 255), int(b * 255))
BAR_TRACK = (30, 38, 62)
# One-level bar fill (ruling, Nov 8 2026): the cards are
# fixed-palette PNGs with no theme to ride, so every bar takes
# the base theme's crimson, and the completion gold at 100.
BAR_ACCENT = (200, 16, 46)   # #C8102E, the Blood Moon --crimson
BAR_GOLD = (230, 204, 128)   # #E6CC80


def rarity_color(pct):
    if pct >= 100:
        return BAR_GOLD
    return BAR_ACCENT
MARGIN = 64
CONTENT_W = 836  # 1200 - 260 mascot panel - margins (panel narrowed 2026-11-21)

FEATURED_ICONS = {
    "doom_of_mokhaiotl": "doom-icon.png",
    "commander_zilyana": "zilyana-icon.png",
    "vorkath": "vorkath-icon.png",
    "zulrah": "zulrah-icon.png",
    "chambers_of_xeric": "cox-icon.png",
    "theatre_of_blood": "tob-icon.png",
}

FONT_DIRS = [
    "/usr/share/fonts/truetype/liberation",
    "/usr/share/fonts/truetype/dejavu",
]


# Font loading is the renderer's hottest repeated cost: a busy card
# asks for hundreds of text draws, and parsing the TTF from disk for
# each one dwarfed the drawing itself. Fonts are immutable once
# loaded, so every (path, size) pair is parsed once and shared.
_font_cache = {}


def _load_font(path, size):
    key = (path, size)
    f = _font_cache.get(key)
    if f is None:
        from PIL import ImageFont
        f = ImageFont.truetype(path, size)
        _font_cache[key] = f
    return f


def _font(candidates, size):
    for path in candidates:
        if os.path.exists(path):
            return _load_font(path, size)
    f = _font_cache.get("<default>")
    if f is None:
        from PIL import ImageFont
        f = ImageFont.load_default()
        _font_cache["<default>"] = f
    return f


def _serif(size, bold=False):
    names = ["LiberationSerif-Bold.ttf"] if bold else ["LiberationSerif-Regular.ttf"]
    names += ["DejaVuSerif-Bold.ttf"] if bold else ["DejaVuSerif.ttf"]
    return _font([os.path.join(d, n) for d in FONT_DIRS for n in names], size * _ss())


def _sans(size, bold=False):
    names = ["LiberationSans-Bold.ttf"] if bold else ["LiberationSans-Regular.ttf"]
    names += ["DejaVuSans-Bold.ttf"] if bold else ["DejaVuSans.ttf"]
    return _font([os.path.join(d, n) for d in FONT_DIRS for n in names], size * _ss())


def _display(size):
    path = os.path.join(ASSETS, "PirataOne.ttf")
    if os.path.exists(path):
        return _load_font(path, size * _ss())
    return _serif(size, bold=True)


# --- Staff panel density (Dec 22, 2026) ------------------------------
# Every card in this service is created at W=1200 px wide. The staff
# panels (the staff hub card behind /staff-panel and /staff-hub, needs
# attention, quiet roster) are the tall, dense cards: a normal
# reminders queue renders over 2000 px tall with 19-22 px body type,
# and phone clients downscale tall attachments for the in-chat
# preview, which reads as fuzz next to the short member cards. These
# renderers therefore draw through the scaling layer below at
# STAFF_SS x and are served at STAFF_SS times the pixels: identical
# layout and identical displayed size in Discord, double the pixel
# density. (The activity chart's plot layer already supersamples at
# 3x for the same reason.) Everything outside the opted-in renders
# runs at scale 1 and is untouched.
STAFF_SS = 2
import threading
_render_ctx = threading.local()


def _ss():
    return getattr(_render_ctx, "scale", 1)


def _staff_density(fn):
    def run(data):
        prev = getattr(_render_ctx, "scale", 1)
        _render_ctx.scale = STAFF_SS
        try:
            return fn(data)
        finally:
            _render_ctx.scale = prev
    return run


class _ScaledDraw:
    """An ImageDraw stand-in that takes virtual (1x) coordinates and
    paints on the supersampled canvas: positions, line widths and
    radii are multiplied by the scale, measured lengths are divided
    back, so layout code keeps working in 1x units while the pixels
    land at scale. Fonts arrive already scaled from the factories."""

    def __init__(self, draw, s):
        self._d = draw
        self._s = s

    def _n(self, v):
        return v * self._s if isinstance(v, (int, float)) else v

    def _xy(self, xy):
        if isinstance(xy, (list, tuple)) and xy and isinstance(xy[0], (list, tuple)):
            return [tuple(self._n(c) for c in p) for p in xy]
        return [self._n(c) for c in xy]

    def _kw(self, kw):
        out = dict(kw)
        if "width" in out:
            out["width"] = max(1, int(round(out["width"] * self._s)))
        if "radius" in out:
            out["radius"] = out["radius"] * self._s
        return out

    def text(self, xy, s, **kw):
        self._d.text(tuple(self._n(c) for c in xy), s, **self._kw(kw))

    def textlength(self, s, **kw):
        return self._d.textlength(s, **kw) / self._s

    def textbbox(self, xy, s, **kw):
        b = self._d.textbbox(tuple(self._n(c) for c in xy), s, **kw)
        return tuple(v / self._s for v in b)

    def rectangle(self, xy, **kw):
        self._d.rectangle(self._xy(xy), **self._kw(kw))

    def rounded_rectangle(self, xy, **kw):
        self._d.rounded_rectangle(self._xy(xy), **self._kw(kw))

    def line(self, xy, **kw):
        self._d.line(self._xy(xy), **self._kw(kw))

    def ellipse(self, xy, **kw):
        self._d.ellipse(self._xy(xy), **self._kw(kw))

    def polygon(self, xy, **kw):
        self._d.polygon(self._xy(xy), **self._kw(kw))

    def arc(self, xy, a0, a1, **kw):
        self._d.arc(self._xy(xy), a0, a1, **self._kw(kw))

    def pieslice(self, xy, a0, a1, **kw):
        self._d.pieslice(self._xy(xy), a0, a1, **self._kw(kw))

    def point(self, xy, **kw):
        self._d.point(self._xy(xy), **kw)

    def __getattr__(self, name):
        return getattr(self._d, name)


def _wrap_draw(draw):
    s = _ss()
    return _ScaledDraw(draw, s) if s != 1 else draw


# The mascot poster went through open/convert/resize/crop/brighten
# on every single render. The processed result depends only on the
# card height, so it is built once per height and pasted from the
# cache (paste never mutates its source). Bounded: card heights are
# a small set in practice.
_poster_cache = {}


def _poster_for(height, pw=260):
    poster = _poster_cache.get((height, pw))
    if poster is None:
        from PIL import Image, ImageEnhance
        poster = Image.open(
            os.path.join(ASSETS, "mascot-poster.jpg")).convert("RGB")
        scale = max(pw / poster.width, height / poster.height)
        poster = poster.resize(
            (round(poster.width * scale), round(poster.height * scale)))
        left = (poster.width - pw) // 2
        poster = poster.crop((left, 0, left + pw, height))
        poster = ImageEnhance.Brightness(poster).enhance(0.8)
        poster = Image.blend(poster, Image.new("RGB", poster.size, PANEL), 0.35)
        if len(_poster_cache) >= 16:
            _poster_cache.clear()
        _poster_cache[(height, pw)] = poster
    return poster


def base_canvas(height=H, panel=True):
    """Brand canvas: dark bg, mascot panel right (optional), red base bar."""
    from PIL import Image, ImageDraw
    s = _ss()
    img = Image.new("RGB", (W * s, height * s), BG)
    if panel:
        poster_path = os.path.join(ASSETS, "mascot-poster.jpg")
        if os.path.exists(poster_path):
            img.paste(_poster_for(height * s, 260 * s), ((W - 260) * s, 0))
    draw = ImageDraw.Draw(img)
    if panel:
        draw.rectangle([(W - 263) * s, 0, (W - 260) * s, height * s], fill=RED)
    brand = _display(46)
    draw.text((MARGIN * s, 44 * s), "OATH ", font=brand, fill=BONE)
    draw.text((MARGIN * s + draw.textlength("OATH ", font=brand), 44 * s),
              "FORSAKEN", font=brand, fill=RED_HI)
    draw.rectangle([0, (height - 8) * s, W * s, height * s], fill=RED)
    return img, _wrap_draw(draw)


def _badge_img(raw):
    """A game-mode badge icon sent as base64, or None."""
    if not raw:
        return None
    try:
        from PIL import Image
        return Image.open(io.BytesIO(base64.b64decode(raw))).convert("RGBA")
    except Exception:
        return None


def _paste_badge(img, badge, x, y, height=76):
    """Paste a badge icon scaled to height; returns its drawn width."""
    if badge is None:
        return 0
    from PIL import Image
    s = height / badge.height
    w = max(1, round(badge.width * s))
    b = badge.resize((w, height), Image.NEAREST)
    img.paste(b, (int(x), int(y)), b)
    return w


def big_name(img, draw, text, y=104, badge=None, word=None):
    extra = 0
    if badge is not None:
        extra = round(badge.width * (76 / badge.height)) + 16
        if word:
            extra += round(draw.textlength(word, font=_serif(38))) + 14
    size = 96
    while size > 40 and draw.textlength(text, font=_display(size)) > CONTENT_W - extra:
        size -= 6
    draw.text((MARGIN, y), text, font=_display(size), fill=BONE)
    if badge is not None:
        x = MARGIN + draw.textlength(text, font=_display(size)) + 16
        w = _paste_badge(img, badge, x, y + 12, 76)
        if word:
            draw.text((x + w + 14, y + 30), word, font=_serif(38), fill=BONE)


def subject(draw, text, y=228, size=54):
    while size > 30 and draw.textlength(text, font=_display(size)) > CONTENT_W:
        size -= 4
    draw.text((MARGIN, y), text, font=_display(size), fill=RED_HI)


def tile(draw, x, y, w, h, value, label, sub=None):
    draw.rectangle([x, y, x + w, y + h], fill=PANEL, outline=LINE)
    draw.rectangle([x, y, x + w, y + 4], fill=RED)
    vs = 38 if sub else 44
    while vs > 20 and draw.textlength(value, font=_serif(vs, True)) > w - 14:
        vs -= 3
    vf = _serif(vs, True)
    draw.text((x + (w - draw.textlength(value, font=vf)) / 2,
               y + (8 if sub else 16)),
              value, font=vf, fill=BONE)
    lf = _sans(16)
    lab = label.upper()
    while draw.textlength(lab, font=lf) > w - 10 and lf.size > 11:
        lf = _sans(lf.size - 1)
    draw.text((x + (w - draw.textlength(lab, font=lf)) / 2,
               y + h - (54 if sub else 34)),
              lab, font=lf, fill=DIM)
    if sub:
        sa, sb = sub
        fa, fb = _sans(15), _sans(15, True)
        sw = draw.textlength(sa, font=fa) + draw.textlength(sb, font=fb)
        sx = x + (w - sw) / 2
        draw.text((sx, y + h - 30), sa, font=fa, fill=DIM)
        draw.text((sx + draw.textlength(sa, font=fa), y + h - 30),
                  sb, font=fb, fill=BONE)


def bar(draw, x, y, w, frac, h=22, color=RED_HI):
    draw.rectangle([x, y, x + w, y + h], fill=BAR_TRACK)
    frac = max(0.0, min(1.0, frac))
    draw.rectangle([x, y, x + round(w * frac), y + h], fill=color)


def to_png(img):
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def _paste_item_icon(img, draw, cx, cy, size, raw_b64):
    from PIL import Image
    icon = None
    if raw_b64:
        try:
            icon = Image.open(io.BytesIO(base64.b64decode(raw_b64))).convert("RGBA")
        except Exception:
            icon = None
    if icon is not None:
        icon.thumbnail((size, size))
        img.paste(icon, (cx - icon.width // 2, cy - icon.height // 2), icon)
    else:
        half = size // 2
        draw.rectangle([cx - half, cy - half, cx + half, cy + half],
                       fill=PANEL, outline=LINE)
        q = "?"
        draw.text((cx - draw.textlength(q, font=_serif(30, True)) / 2, cy - 18),
                  q, font=_serif(30, True), fill=DIM)


_skill_icon_cache = {}


def skill_icon(key, size):
    """The in-game skill icon from assets/skills/<key>.png (wiki art,
    self-hosted). Pixel icons, so upscale with NEAREST."""
    if not key:
        return None
    cache_key = (key, size)
    if cache_key in _skill_icon_cache:
        return _skill_icon_cache[cache_key]
    im = None
    path = os.path.join(ASSETS, "skills", "{}.png".format(key))
    if os.path.exists(path):
        try:
            raw = _PILImage.open(path).convert("RGBA")
            im = raw.resize((size, size), _PILImage.NEAREST)
        except Exception:
            im = None
    _skill_icon_cache[cache_key] = im
    return im


def boss_icon(key, size):
    """Boss/activity icon from assets/bosses/<key>.png (wiki art,
    self-hosted), same loader shape as skill_icon."""
    if not key:
        return None
    cache_key = ("boss", key, size)
    if cache_key in _skill_icon_cache:
        return _skill_icon_cache[cache_key]
    im = None
    path = os.path.join(ASSETS, "bosses", "{}.png".format(key))
    if os.path.exists(path):
        try:
            raw = _PILImage.open(path).convert("RGBA")
            im = raw.resize((size, size), _PILImage.NEAREST)
        except Exception:
            im = None
    _skill_icon_cache[cache_key] = im
    return im


# The featured-boss icon on the kc card: six possible files, opened
# and thumbnailed on every render. Decoded once, pasted from cache.
_featured_icon_cache = {}


def _featured_icon(path):
    im = _featured_icon_cache.get(path)
    if im is None:
        from PIL import Image
        im = Image.open(path).convert("RGBA")
        im.thumbnail((110, 110))
        _featured_icon_cache[path] = im
    return im


def _e1_meas():
    from PIL import Image
    return _ID.Draw(Image.new("RGB", (4, 4)))


def _e1_fit(text, font, width):
    """Text cut with an ellipsis to fit width; never shrinks the font."""
    d = _e1_meas()
    if d.textlength(text, font=font) <= width:
        return text
    while len(text) > 1 and d.textlength(text + "…", font=font) > width:
        text = text[:-1]
    return text.rstrip() + "…"


def _e1_wrap(text, font, width, max_lines=2):
    d = _e1_meas()
    words, lines, cur = str(text).split(), [], ""
    for wd in words:
        t = (cur + " " + wd).strip()
        if cur and d.textlength(t, font=font) > width:
            lines.append(cur)
            cur = wd
        else:
            cur = t
    if cur:
        lines.append(cur)
    if len(lines) > max_lines:
        lines = lines[:max_lines - 1] + [" ".join(lines[max_lines - 1:])]
    return [_e1_fit(ln, font, width) for ln in lines]


def _e1_qty(qty, room):
    """Stack count text and game colour; short form (100K, 12M)
    when the full number will not fit in room px."""
    qty = int(qty)
    col = ((255, 255, 0) if qty < 100000
           else (255, 255, 255) if qty < 10000000 else (0, 255, 128))
    full = "{:,}".format(qty)
    f = _sans(25, True)
    if _e1_meas().textlength(full, font=f) <= room and qty < 100000:
        return full, col
    if qty >= 10000000:
        return "{}M".format(qty // 1000000), col
    return "{}K".format(qty // 1000), col


def _e1_tile_plan(tiles, tw):
    """Stacked stat tiles: value, label (up to two lines at 25px),
    optional clan-rank line. Returns (laid-out tiles, common height)."""
    lf = _sans(25)
    laid = []
    for value, label, sub in tiles:
        lines = _e1_wrap(label, lf, tw - 16)
        laid.append((value, lines, sub))
    most = max(len(t[1]) for t in laid)
    has_sub = any(t[2] for t in laid)
    return laid, 66 + most * 30 + (32 if has_sub else 0) + 12


def _e1_tiles_draw(draw, x, y, tw, gap, laid, h):
    lf, d = _sans(25), _e1_meas()
    for i, (value, lines, sub) in enumerate(laid):
        tx = x + i * (tw + gap)
        draw.rectangle([tx, y, tx + tw, y + h], fill=PANEL, outline=LINE)
        draw.rectangle([tx, y, tx + tw, y + 4], fill=RED)
        vs = 48
        while vs > 30 and d.textlength(value, font=_serif(vs, True)) > tw - 16:
            vs -= 3
        vf = _serif(vs, True)
        draw.text((tx + (tw - d.textlength(value, font=vf)) / 2, y + 10),
                  value, font=vf, fill=BONE)
        ly = y + 66
        for ln in lines:
            draw.text((tx + (tw - d.textlength(ln, font=lf)) / 2, ly), ln,
                      font=lf, fill=DIM)
            ly += 30
        if sub:
            sa, sb = sub[0].capitalize(), sub[1]
            fa, fb = _sans(25), _sans(25, True)
            if d.textlength(sa, font=fa) + d.textlength(sb, font=fb) > tw - 12:
                sa = "Rank "
            sw = d.textlength(sa, font=fa) + d.textlength(sb, font=fb)
            sx = tx + (tw - sw) / 2
            sy = y + h - 12 - 28
            draw.text((sx, sy), sa, font=fa, fill=DIM)
            draw.text((sx + d.textlength(sa, font=fa), sy), sb, font=fb,
                      fill=BONE)


def _e1_strip(img, draw, x, y, items):
    """Collection-log strip for the kill-count card: ten to a row,
    every label and stack count at 25px. Returns the y below it."""
    per_row = 10
    cell = CONTENT_W / per_row
    odraw = _ID.Draw(img, "RGBA")
    labelled = any(it.get("score") is not None or it.get("pct") is not None
                   for it in items)
    pitch = 114 if labelled else 76
    d = _e1_meas()
    yy = y
    for start in range(0, len(items), per_row):
        for i, item in enumerate(items[start:start + per_row]):
            cx = x + cell * i + cell / 2
            has = bool(item.get("has"))
            score = item.get("score")
            pw, ph = 66, 56
            px, py = int(cx - pw / 2), yy + 12
            if score is not None:
                fill = _score_rgb(score)
                x0, x1 = int(cx - cell / 2 + 2), int(cx + cell / 2 - 2)
                odraw.rounded_rectangle([x0, yy + 2, x1, yy + pitch - 6],
                                        radius=9, fill=fill + (165,),
                                        outline=fill + (255,), width=3)
            if has:
                odraw.rounded_rectangle([px, py, px + pw, py + ph], radius=6,
                                        fill=PLATE + (255,),
                                        outline=OWNED_EDGE + (255,), width=2)
                _paste_item_icon(img, draw, int(cx), py + ph // 2, 44,
                                 item.get("icon"))
            else:
                odraw.rounded_rectangle([px, py, px + pw, py + ph], radius=6,
                                        fill=DARK_PLATE + (255,),
                                        outline=DARK_EDGE + (255,), width=1)
                dim = _dim_icon(item.get("icon"), 44)
                if dim is not None:
                    img.paste(dim, (int(cx - 22), py + ph // 2 - 22), dim)
            qty = item.get("qty") or 0
            if has and int(qty) > 1:
                q, qc = _e1_qty(qty, pw - 6)
                draw.text((px + 5, py - 1), q, font=_sans(25, True),
                          fill=(0, 0, 0))
                draw.text((px + 4, py - 2), q, font=_sans(25, True), fill=qc)
            txt = col = None
            if score is not None:
                n = int(score)
                txt, col = ("{}{}".format(n, _ordinal(n)),
                            _score_rgb(score, text=True))
            elif item.get("pct") is not None:
                pct = item["pct"]
                col = (LUCK_GREEN if has and pct < 50
                       else RED_HI if not has and pct >= 75
                       else BONE if has else DIM)
                txt = "{}%".format(int(pct))
            if txt:
                lf = _sans(25, True)
                draw.text((int(cx - d.textlength(txt, font=lf) / 2),
                           yy + 12 + ph + 4), txt, font=lf, fill=col)
        yy += pitch
    return yy


def render_kc(data):
    from PIL import Image
    clog = data.get("clog") or None
    luck = data.get("luck") or None
    pets = data.get("pets") or []
    items = (clog or {}).get("items") or []
    # Full-strip items carry a "has" flag (Draft 4 shape); the
    # older obtained-only shape keeps the compact strip.
    full = bool(items) and "has" in items[0]
    entries = [e for e in data.get("entries") or [] if e.get("label")][:3]
    tiles = [(str(e["value"]), str(e["label"]),
              ("CLAN RANK ", "#{:,}".format(int(e["rank"])))
              if e.get("rank") else None)
             for e in entries]
    rank = data.get("rank")
    if rank:
        total_value = data.get("totalValue")
        if total_value is not None:
            # Multi-variant cards: the last tile is the player's own
            # total KC, with the combined rank under it. A rank never
            # stands on a tile without the number it ranks.
            tiles.append(("{:,}".format(int(total_value)),
                          str(data.get("totalLabel") or "Total"),
                          ("CLAN RANK ", "#{:,}".format(int(rank)))))
        else:
            tiles.append(("#{:,}".format(int(rank)),
                          str(data.get("rankLabel") or "Clan rank"), None))
    kc_value, clan_total = data.get("kcValue"), data.get("clanTotal")
    if len(entries) == 1 and kc_value and clan_total:
        tiles.append(("{}%".format(round(100 * kc_value / clan_total)),
                      "Of clan total", None))
    tiles = tiles[:4]
    tile_y, gap = 322, 14
    laid, th, tw = [], 0, 0
    if tiles:
        tw = (CONTENT_W - (len(tiles) - 1) * gap) // len(tiles)
        laid, th = _e1_tile_plan(tiles, tw)
    y = tile_y + th + 22
    total_y = y
    if clan_total:
        y += 44
    # Collection log block: header, strip, luck, pets, legend.
    head_y = strip_y = 0
    pct_legend = False
    if clog:
        head_y = y + 4
        strip_y = head_y + 40
        if full:
            labelled = any(it.get("score") is not None
                           or it.get("pct") is not None for it in items)
            rows = (len(items) + 9) // 10
            y = strip_y + rows * (114 if labelled else 76) + 4
            if luck:
                y += 38
            y += 38 * len(pets)
            pct_legend = (any(it.get("pct") is not None for it in items)
                          and not any(it.get("score") is not None
                                      for it in items))
            if pct_legend:
                y += 38
        else:
            y = strip_y + 100
    height = max(y + 30, 420) if (clog or tiles) else H
    img, draw = base_canvas(height=height)
    big_name(img, draw, str(data["rsn"]), badge=_badge_img(data.get("badge")))
    subject(draw, str(data["boss"]))
    icon_file = FEATURED_ICONS.get(str(data.get("metric") or ""))
    if icon_file:
        path = os.path.join(ASSETS, icon_file)
        if os.path.exists(path):
            icon = _featured_icon(path)
            img.paste(icon, (600, 96), icon)
    if laid:
        _e1_tiles_draw(draw, MARGIN, tile_y, tw, gap, laid, th)
    if clan_total:
        member_count = int(data.get("members") or 0)
        draw.text((MARGIN, total_y),
                  "Clan total  {:,} KC across {} member{}".format(
                      int(clan_total), member_count,
                      "" if member_count == 1 else "s"),
                  font=_serif(27), fill=DIM)
    if clog:
        # The boss's collection log strip: what this player has from it.
        label = "COLLECTION LOG  {:,} / {:,}".format(
            int(clog.get("obtained") or 0), int(clog.get("total") or 0))
        draw.text((MARGIN, head_y), label, font=_sans(25, True), fill=DIM)
        items = clog.get("items") or []
        if full:
            yy = _e1_strip(img, draw, MARGIN, strip_y, items)
            if luck:
                wf, tf = _sans(25, True), _sans(25)
                head = "Luck: {}".format(luck.get("word") or "")
                draw.text((MARGIN, yy), head, font=wf, fill=BONE)
                if luck.get("dry"):
                    hx = MARGIN + draw.textlength(head, font=wf)
                    tail = _e1_fit("  ·  Driest item: {}".format(luck["dry"]),
                                   tf, CONTENT_W - (hx - MARGIN))
                    draw.text((hx, yy), tail, font=tf, fill=DIM)
                yy += 38
            for pet in pets:
                draw.text((MARGIN, yy), "PET", font=_sans(25, True), fill=DIM)
                if pet.get("icon"):
                    _paste_item_icon(img, draw, MARGIN + 100, yy + 15, 32,
                                     pet["icon"])
                draw.text((MARGIN + 128, yy), _e1_fit(
                    str(pet.get("name") or ""), _sans(25),
                    CONTENT_W - 128), font=_sans(25), fill=BONE)
                yy += 38
            if pct_legend:
                draw.text((MARGIN, yy), _e1_fit(
                    "% of players with it by this KC · green early, red dry",
                    _sans(25), CONTENT_W), font=_sans(25), fill=DIM)
            return to_png(img)
        shown = items[:9]
        x = MARGIN
        for item in shown:
            _paste_item_icon(img, draw, x + 30, strip_y + 30, 52,
                             item.get("icon"))
            qty = item.get("qty") or 1
            if qty and int(qty) > 1:
                text, qc = _e1_qty(qty, 66)
                lf = _sans(25, True)
                draw.text((x + 30 - draw.textlength(text, font=lf) / 2,
                           strip_y + 62), text, font=lf, fill=BONE)
            x += 78
        if len(items) > len(shown):
            draw.text((x + 4, strip_y + 16),
                      "+{} more".format(len(items) - len(shown)),
                      font=_sans(25), fill=DIM)
    return to_png(img)


def _e1_prog_row(draw, y, label, val, pct, col, show_pct=True):
    """One completion row: label left, value and percent right at the
    row size, the bar directly under. Returns the next row's y."""
    lf, vf, pf = _serif(25), _serif(25, True), _sans(25, True)
    draw.text((MARGIN, y), label, font=lf, fill=DIM)
    right = MARGIN + CONTENT_W
    if show_pct:
        ptxt = "{}%".format(pct)
        right -= draw.textlength(ptxt, font=pf)
        draw.text((right, y + 2), ptxt, font=pf, fill=col)
        right -= 18
    draw.text((right - draw.textlength(val, font=vf), y), val, font=vf,
              fill=BONE)
    track = (30, 38, 62)
    draw.rectangle([MARGIN, y + 38, MARGIN + CONTENT_W, y + 50], fill=track)
    if pct:
        draw.rectangle([MARGIN, y + 38,
                        MARGIN + int(CONTENT_W * pct / 100), y + 50],
                       fill=col)
    return y + 70


def render_clog_total(data):
    obtained, total = int(data["obtained"]), int(data["total"])
    frac = obtained / total if total else 0
    tabs = (data.get("tabs") or [])[:5]
    one_away = (data.get("oneAway") or [])[:8]
    bars_y = 504
    away_y = bars_y + len(tabs) * 70 + 8
    away_rows = (len(one_away) + 1) // 2
    if one_away:
        height = away_y + 40 + away_rows * 56 + 30
    else:
        height = bars_y + len(tabs) * 70 + 20
    img, draw = base_canvas(height=height)
    big_name(img, draw, str(data["rsn"]), badge=_badge_img(data.get("badge")))
    subject(draw, "Collection log")
    draw.text((MARGIN, 316), "{:,} / {:,}".format(obtained, total),
              font=_serif(64, True), fill=BONE)
    if data.get("rank"):
        laid, th = _e1_tile_plan([("#{:,}".format(int(data["rank"])),
                                   "Clan rank", None)], 190)
        _e1_tiles_draw(draw, MARGIN + CONTENT_W - 190, 298, 190, 0, laid, th)
    bar(draw, MARGIN, 424, CONTENT_W, frac, color=rarity_color(frac * 100))
    draw.text((MARGIN, 456), "{:.1f}% complete".format(frac * 100),
              font=_sans(25), fill=DIM)
    y = bars_y
    for t in tabs:
        o, tt = int(t["obtained"]), int(t["total"])
        pct = int(round(100 * o / tt)) if tt else 0
        y = _e1_prog_row(draw, y, str(t["name"]), "{:,} / {:,}".format(o, tt),
                         pct, rarity_color(pct))
    if one_away:
        odraw = _ID.Draw(img, "RGBA")
        draw.text((MARGIN, away_y), "ONE ITEM AWAY", font=_sans(25, True),
                  fill=DIM)
        chip_w = (CONTENT_W - 12) // 2
        nf, ff = _serif(25), _serif(25)
        for i, p in enumerate(one_away):
            cx = MARGIN + (i % 2) * (chip_w + 12)
            cy = away_y + 40 + (i // 2) * 56
            odraw.rounded_rectangle([cx, cy, cx + chip_w, cy + 46], radius=8,
                                    fill=PANEL + (255,), outline=LINE + (255,),
                                    width=1)
            ftxt = "{:,}/{:,}".format(int(p["obtained"]), int(p["total"]))
            fw = draw.textlength(ftxt, font=ff)
            name = _e1_fit(str(p["name"]), nf, chip_w - 36 - fw)
            draw.text((cx + 12, cy + 8), name, font=nf, fill=BONE)
            draw.text((cx + chip_w - 12 - fw, cy + 8), ftxt, font=ff,
                      fill=DIM)
    return to_png(img)


def render_clog_page(data):
    from PIL import Image, ImageDraw
    items = (data.get("items") or [])[:250]
    per_row = 7
    scored = any(it.get("score") is not None for it in items)
    cell_w, cell_h = 148, (164 if scored else 120)
    grid_w = per_row * cell_w
    rows = max(1, (len(items) + per_row - 1) // per_row)
    height = 348 + rows * cell_h + 30
    img, draw = base_canvas(height=height, panel=False)
    big_name(img, draw, str(data["rsn"]), badge=_badge_img(data.get("badge")))
    subject(draw, str(data["page"]), y=210)
    obtained, total = int(data["obtained"]), int(data["total"])
    logged_txt = "{:,} / {:,} logged".format(obtained, total)
    draw.text((MARGIN, 282), logged_txt, font=_serif(30), fill=DIM)
    if data.get("completed") is not None:
        cx = MARGIN + draw.textlength(logged_txt, font=_serif(30))
        draw.text((cx, 282), "  ·  ", font=_serif(30), fill=DIM)
        cx += draw.textlength("  ·  ", font=_serif(30))
        num = "{:,}".format(int(data["completed"]))
        draw.text((cx, 282), num, font=_serif(30), fill=BONE)
        cx += draw.textlength(num, font=_serif(30))
        draw.text((cx, 282), " completed", font=_serif(30), fill=DIM)
    grid_x = (W - grid_w) // 2
    odraw = _ID.Draw(img, "RGBA")
    for idx, item in enumerate(items):
        col, row = idx % per_row, idx // per_row
        cx = grid_x + col * cell_w + cell_w // 2
        cy = 348 + row * cell_h + 54
        raw = item.get("icon")
        qty = int(item.get("qty") or 0)
        score = item.get("score")
        if score is not None:
            fill = _score_rgb(int(score))
            odraw.rounded_rectangle([cx - 57, cy - 64, cx + 57, cy + 88],
                                    radius=10, fill=fill + (165,),
                                    outline=fill + (255,), width=3)
        if qty > 0:
            odraw.rounded_rectangle([cx - 50, cy - 50, cx + 50, cy + 50],
                                    radius=8, fill=PLATE + (255,),
                                    outline=OWNED_EDGE + (255,), width=3)
        else:
            odraw.rounded_rectangle([cx - 50, cy - 50, cx + 50, cy + 50],
                                    radius=8, fill=DARK_PLATE + (255,),
                                    outline=DARK_EDGE + (255,), width=1)
        icon = None
        if raw:
            try:
                icon = Image.open(io.BytesIO(base64.b64decode(raw))).convert("RGBA")
            except Exception:
                icon = None
        if icon is not None:
            # Item sprites arrive at all different native sizes.
            # Scale every one to the same box (up or down, aspect
            # kept) so the grid reads evenly instead of some items
            # filling the plate and others rendering tiny.
            if qty <= 0:
                from PIL import ImageEnhance as _IE
                icon = _IE.Brightness(icon).enhance(0.16)
                alpha = icon.getchannel("A").point(
                    lambda v: int(v * 0.95))
                icon.putalpha(alpha)
            w, h = icon.size
            s = min(80 / w, 80 / h)
            icon = icon.resize((max(1, round(w * s)),
                                max(1, round(h * s))),
                               Image.NEAREST)
            img.paste(icon, (cx - icon.width // 2, cy - icon.height // 2),
                      icon)
        elif raw:
            q = "?"
            draw.text((cx - draw.textlength(q, font=_serif(36, True)) / 2,
                       cy - 22), q, font=_serif(36, True), fill=DIM)
        if qty > 1:
            label, qcol = _e1_qty(qty, 92)
            lf = _sans(25, True)
            draw.text((cx - 45, cy - 49), label, font=lf, fill=(0, 0, 0))
            draw.text((cx - 46, cy - 50), label, font=lf, fill=qcol)
        if score is not None:
            n = int(score)
            txt = "{}{}".format(n, _ordinal(n))
            lf = _sans(25, True)
            draw.text((cx - draw.textlength(txt, font=lf) / 2, cy + 54),
                      txt, font=lf, fill=_score_rgb(n, text=True))
    return to_png(img)


_MEDALS = {1: (216, 178, 62), 2: (198, 198, 205), 3: (186, 124, 74)}


def render_leaderboard(data):
    # Generalized board: the bot decides the title, the rows and every
    # value string; this draws ranks (medals for the top three), account
    # badges, bars scaled to the board leader, the viewer's marked row
    # and its gap line. Rows arrive pre-sliced to one page; page/pages
    # only drive the footer.
    from PIL import Image
    rows = data.get("rows") or []
    page = int(data.get("page") or 0)
    pages = int(data.get("pages") or 1)
    page_size = int(data.get("pageSize") or max(1, len(rows)))
    gap_rows = sum(1 for r in rows if r.get("gap"))
    height = 286 + len(rows) * 72 + gap_rows * 32 + (38 if pages > 1 else 0) + 26
    img, draw = base_canvas(height=height, panel=False)
    draw.text((MARGIN, 96), "Leaderboard", font=_display(66), fill=BONE)
    title = str(data.get("title") or "")
    draw.text((MARGIN, 172), title, font=_display(52), fill=RED_HI)
    if data.get("note"):
        draw.text((MARGIN, 238), str(data["note"]), font=_serif(26), fill=DIM)
    odraw = _ID.Draw(img, "RGBA")
    y = 286
    for i, r in enumerate(rows):
        rank = page * page_size + i + 1
        mine = bool(r.get("mine"))
        ncol = OWNED_EDGE if mine else BONE
        if rank in _MEDALS:
            cx, cy, rad = MARGIN + 17, y + 19, 18
            odraw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad],
                          fill=_MEDALS[rank] + (255,),
                          outline=(70, 58, 30, 255), width=2)
            num = str(rank)
            draw.text((cx - draw.textlength(num, font=_serif(26, True)) / 2, cy - 16),
                      num, font=_serif(26, True), fill=(30, 24, 16))
        else:
            draw.text((MARGIN, y), "{}.".format(rank), font=_serif(32, True), fill=RED_HI)
        nx = 150
        raw = r.get("badge")
        if raw:
            try:
                icon = Image.open(io.BytesIO(base64.b64decode(raw))).convert("RGBA")
            except Exception:
                icon = None
            if icon is not None:
                s = 30 / icon.height
                icon = icon.resize((max(1, round(icon.width * s)), 30), Image.NEAREST)
                img.paste(icon, (nx, y + 3), icon)
                nx += icon.width + 10
        name = str(r.get("name") or "")
        draw.text((nx, y - 2), name, font=_serif(37), fill=ncol)
        if mine:
            tx = nx + draw.textlength(name, font=_serif(37)) + 16
            draw.text((tx, y + 6), "you", font=_serif(26), fill=DIM)
        val = str(r.get("valueText") or "")
        vx = W - MARGIN - draw.textlength(val, font=_serif(32, True))
        draw.text((vx, y), val, font=_serif(32, True), fill=ncol)
        if r.get("sub"):
            sub = str(r["sub"])
            draw.text((vx - 30 - draw.textlength(sub, font=_serif(28)), y + 3),
                      sub, font=_serif(28), fill=DIM)
        if r.get("level") is not None:
            lv = str(int(r["level"]))
            draw.text((vx - 26 - draw.textlength(lv, font=_serif(32, True)), y),
                      lv, font=_serif(32, True), fill=RED_HI)
        _frac = float(r.get("frac") or 0)
        bar(draw, 150, y + 48, W - MARGIN - 150, _frac, h=10,
            color=rarity_color(_frac * 100))
        y += 72
        if r.get("gap"):
            draw.text((150, y - 8), str(r["gap"]), font=_serif(25), fill=DIM)
            y += 32
    if pages > 1:
        foot = "Page {} of {}".format(page + 1, pages)
        draw.text(((W - draw.textlength(foot, font=_serif(25))) / 2, height - 40),
                  foot, font=_serif(25), fill=DIM)
    return to_png(img)


def render_pb_notice(data):
    img, draw = base_canvas(height=430, panel=False)
    big_name(img, draw, str(data["rsn"]), badge=_badge_img(data.get("badge")))
    subject(draw, "Personal bests", y=210)
    draw.text((MARGIN, 306), "This feature works when our clan plugin is live.",
              font=_serif(30), fill=BONE)
    return to_png(img)


def _lore_wrap(words, font, first_w, w, draw):
    """Greedy word wrap: returns the lines of a paragraph, the
    first capped at first_w and the rest at w (speaker labels
    narrow the first line)."""
    out = []
    cur = ""
    cap = first_w
    for word in words:
        trial = word if not cur else cur + " " + word
        if cur and draw.textlength(trial, font=font) > cap:
            out.append(cur)
            cur = word
            cap = w
        else:
            cur = trial
    if cur or not out:
        out.append(cur)
    return out


def _lore_mark(draw, cx, cy, r, color):
    """The ⛧ title ornament, drawn as vector art: no font on
    the card machines carries U+26E7 (Pirata One, Liberation,
    DejaVu, all checked), so the mark is an inverted pentagram
    in a ring, drawn with lines the way _star draws the bounty
    seal."""
    import math
    wdt = max(2, round(r / 8))
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=color,
                 width=wdt)
    pts = []
    for i in range(5):
        ang = math.pi / 2 + i * 2 * math.pi / 5
        pts.append((cx + (r - wdt) * math.cos(ang),
                    cy + (r - wdt) * math.sin(ang)))
    path = [pts[0], pts[2], pts[4], pts[1], pts[3], pts[0]]
    draw.line(path, fill=color, width=wdt, joint="curve")


def render_lore(data):
    """Lore quote card: a ⛧-framed title over wrapped story
    text, full width, height fitted to the text so a two-line
    drop is not a tall empty card and the long drop fits whole.
    Paragraphs split on blank lines; a paragraph opening with
    the speaker label "Zamorak:" draws the label bold in the
    bright red and the rest in the regular face. Any ** markers
    are stripped, never printed."""
    import re
    from PIL import Image, ImageDraw
    title = str(data.get("title") or "Lore")
    raw = str(data.get("text") or "")
    raw = raw.replace("\\n", "\n").replace("**", "")
    paras = []
    for chunk in re.split(r"\n\s*\n", raw):
        chunk = " ".join(chunk.split())
        if chunk:
            paras.append(chunk)

    body_font = _serif(30)
    label_font = _serif(30, True)
    label_text = "Zamorak:"
    wrap_w = W - 2 * MARGIN
    line_h = 42
    para_gap = 22
    scratch = ImageDraw.Draw(Image.new("RGB", (8, 8)))

    # Title size: shrink until title + ornaments fit the width.
    tsize = 62
    while tsize > 30:
        tf = _display(tsize)
        total = (2 * round(tsize * 0.86) + 2 * 26
                 + scratch.textlength(title, font=tf))
        if total <= wrap_w:
            break
        tsize -= 4

    # Wrap every paragraph into draw-ready lines of segments:
    # (text, font, fill). A speaker paragraph's first line opens
    # with the label segment.
    lines = []
    for para in paras:
        speaker = para.startswith(label_text)
        words = (para[len(label_text):] if speaker else para).split()
        first_cap = wrap_w
        if speaker:
            first_cap -= scratch.textlength(label_text + " ",
                                            font=label_font)
        wrapped = _lore_wrap(words, body_font, first_cap, wrap_w,
                             scratch)
        for i, wl in enumerate(wrapped):
            segs = []
            if speaker and i == 0:
                segs.append((label_text, label_font, RED_HI))
            segs.append((wl, body_font, BONE))
            lines.append(segs)
        lines.append(None)  # paragraph gap marker

    title_y = 140
    divider_y = title_y + tsize + 30
    body_y = divider_y + 36
    body_h = 0
    for ln in lines:
        body_h += para_gap if ln is None else line_h
    if lines and lines[-1] is None:
        body_h -= para_gap
    height = max(380, body_y + body_h + 58)

    img, draw = base_canvas(height=height, panel=False)
    # Centred title: drawn ⛧ marks in the bright red, name in
    # bone (no font carries the glyph; see _lore_mark).
    tf = _display(tsize)
    mark_d = round(tsize * 0.86)
    title_w = draw.textlength(title, font=tf)
    x = (W - (2 * mark_d + 2 * 26 + title_w)) / 2
    mark_cy = title_y + round(tsize * 0.40)
    _lore_mark(draw, x + mark_d / 2, mark_cy, mark_d / 2, RED_HI)
    draw.text((x + mark_d + 26, title_y), title, font=tf, fill=BONE)
    _lore_mark(draw, x + mark_d + 26 + title_w + 26 + mark_d / 2,
               mark_cy, mark_d / 2, RED_HI)
    # Divider: hairline across, bright red at the centre.
    draw.line([(MARGIN, divider_y), (W - MARGIN, divider_y)],
              fill=LINE, width=2)
    draw.line([(W / 2 - 70, divider_y), (W / 2 + 70, divider_y)],
              fill=RED, width=4)
    # Body.
    y = body_y
    for ln in lines:
        if ln is None:
            y += para_gap
            continue
        lx = MARGIN
        for ti, (seg, sfont, sfill) in enumerate(ln):
            if ti:
                lx += draw.textlength(" ", font=body_font)
            draw.text((lx, y), seg, font=sfont, fill=sfill)
            lx += draw.textlength(seg, font=sfont)
        y += line_h
    return to_png(img)


MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
          "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def fmt_date(iso):
    if not iso:
        return None
    try:
        y, m, d = str(iso)[:10].split("-")
        return "{} {}, {}".format(MONTHS[int(m) - 1], int(d), y)
    except (ValueError, IndexError):
        return None


def _e2_tile(draw, x, y, w, h, value, label, sub=None):
    """Stat tile at the card floor: value large, label and the
    optional sub line (a (text, bold-text) pair) at 25px."""
    draw.rectangle([x, y, x + w, y + h], fill=PANEL, outline=LINE)
    draw.rectangle([x, y, x + w, y + 4], fill=RED)
    vs = 44
    while vs > 24 and draw.textlength(value, font=_serif(vs, True)) > w - 16:
        vs -= 2
    vf = _serif(vs, True)
    off = 0 if sub else max(0, (h - 112) // 2)
    draw.text((x + (w - draw.textlength(value, font=vf)) / 2, y + 12 + off),
              value, font=vf, fill=BONE)
    lf = _sans(25)
    lab = label.upper()
    ly = y + 12 + 54 + off
    draw.text((x + (w - draw.textlength(lab, font=lf)) / 2, ly),
              lab, font=lf, fill=DIM)
    if sub:
        sa, sb = sub
        fa, fb = _sans(25), _sans(25, True)
        sw = draw.textlength(sa, font=fa) + draw.textlength(sb, font=fb)
        sx = x + (w - sw) / 2
        draw.text((sx, ly + 32), sa, font=fa, fill=DIM)
        draw.text((sx + draw.textlength(sa, font=fa), ly + 32), sb,
                  font=fb, fill=BONE)


def render_pb(data):
    rows_all = data.get("rows") or []
    single = data.get("mode") == "single"
    n_rows = 0 if single else len(rows_all[:8])
    extra = 0 if single else len(rows_all) - n_rows
    if single:
        height = 664
    else:
        height = max(H, 306 + n_rows * 46 + (40 if extra > 0 else 0) + 52)
    img, draw = base_canvas(height=height)
    big_name(img, draw, str(data["rsn"]), badge=_badge_img(data.get("badge")))
    if single:
        subject(draw, str(data.get("boss") or "Personal best"))
        draw.text((MARGIN, 316), str(data.get("time") or "-"),
                  font=_serif(84, True), fill=BONE)
        tiles = []
        if data.get("killCount"):
            tiles.append(("{:,}".format(int(data["killCount"])), "Kill count"))
        when = fmt_date(data.get("at"))
        if when:
            tiles.append((when, "Set on"))
        if tiles:
            tw = (CONTENT_W - (len(tiles) - 1) * 14) // len(tiles)
            for i, (value, label) in enumerate(tiles):
                _e2_tile(draw, MARGIN + i * (tw + 14), 448, tw, 112, value,
                         label)
        draw.text((MARGIN, 596), "Member-reported, synced by the clan plugin.",
                  font=_sans(25), fill=DIM)
    else:
        subject(draw, "Personal bests")
        rows = rows_all[:8]
        y = 306
        for idx, r in enumerate(rows):
            name = str(r.get("boss") or "")
            val = str(r.get("time") or "-")
            vf = _serif(32, True)
            nf = _serif(32)
            lim = CONTENT_W - draw.textlength(val, font=vf) - 24
            while draw.textlength(name, font=nf) > lim and len(name) > 4:
                name = name[:-1]
            draw.text((MARGIN, y), name, font=nf, fill=BONE)
            draw.text((MARGIN + CONTENT_W - draw.textlength(val, font=vf), y),
                      val, font=vf, fill=BONE)
            if idx < len(rows) - 1:
                draw.line([MARGIN, y + 43, MARGIN + CONTENT_W, y + 43],
                          fill=(42, 51, 80), width=1)
            y += 46
        if extra > 0:
            draw.text((MARGIN, y + 2), "+{} more".format(extra),
                      font=_sans(25), fill=DIM)
            y += 40
        draw.text((MARGIN, y + 8), "Member-reported, synced by the clan plugin.",
                  font=_sans(25), fill=DIM)
    return to_png(img)


GOLD = (201, 168, 106)


def render_skills(data):
    """Full-width card (no mascot panel). Header carries the totals;
    the 24 skills run as a 4-column grid of wide cells, each with
    the icon, name and level on one line and the XP under it, all at
    the 25px floor. 99s are picked out in gold. Skilling boss KC
    runs below the grid in two columns."""
    bosses = [b for b in (data.get("skillingBosses") or [])
              if isinstance(b.get("kc"), (int, float)) and b["kc"] > 0]
    skills = (data.get("skills") or [])[:24]
    cols, gap = 4, 10
    cell_w = (W - 2 * MARGIN - (cols - 1) * gap) // cols
    cell_h = 86
    grid_y = 256
    rows_n = (len(skills) + cols - 1) // cols
    grid_end = grid_y + rows_n * (cell_h + gap) - gap
    bcols = 2
    brow_h = 60
    b_rows = (len(bosses) + bcols - 1) // bcols
    height = grid_end + 24
    if bosses:
        height += 40 + b_rows * (brow_h + gap) - gap + 24
    else:
        height += 8
    img, draw = base_canvas(height=max(height, 400), panel=False)
    name = str(data["rsn"])
    size = 72
    while size > 36 and draw.textlength(name, font=_display(size)) > 520:
        size -= 4
    draw.text((MARGIN, 92), name, font=_display(size), fill=BONE)
    _skb = _badge_img(data.get("badge"))
    if _skb is not None:
        _skx = MARGIN + draw.textlength(name, font=_display(size)) + 14
        if _skx + 40 < W - MARGIN - (3 * 218 + 2 * 12):
            _paste_badge(img, _skb, _skx, 98, 64)
    draw.text((MARGIN, 178), "Skills", font=_display(40), fill=RED_HI)
    summary = [
        ("{:,}".format(int(data.get("totalLevel") or 0)), "Total level"),
        ("{:,}".format(int(data.get("totalXp") or 0)), "Total XP"),
        ("{:,}".format(int(data.get("combat") or 0)), "Combat"),
    ]
    tw = 218
    total_w = 3 * tw + 2 * 12
    sx = W - MARGIN - total_w
    for i, (value, label) in enumerate(summary):
        sub = None
        if i == 1 and data.get("rank"):
            sub = ("CLAN RANK ", "#{:,}".format(int(data["rank"])))
        _e2_tile(draw, sx + i * (tw + 12), 80, tw, 148 if data.get("rank") else 112,
                 value, label, sub)
    for idx, sk in enumerate(skills):
        col, row = idx % cols, idx // cols
        x = MARGIN + col * (cell_w + gap)
        y = grid_y + row * (cell_h + gap)
        draw.rectangle([x, y, x + cell_w, y + cell_h], fill=PANEL, outline=LINE)
        level = sk.get("level")
        val = "{:,}".format(int(level)) if isinstance(level, (int, float)) else "-"
        vf = _serif(40, True)
        vw = draw.textlength(val, font=vf)
        draw.text((x + cell_w - 14 - vw, y + 8), val, font=vf,
                  fill=GOLD if level == 99 else BONE)
        icon = skill_icon(sk.get("key"), 30)
        if icon is not None:
            img.paste(icon, (x + 12, y + 14), icon)
        label = str(sk.get("name") or "").title()
        lf = _sans(25)
        lim = cell_w - 14 - vw - 58 - 8
        while draw.textlength(label, font=lf) > lim and lf.size > 25:
            lf = _sans(lf.size - 1)
        draw.text((x + 52, y + 12), label, font=lf, fill=DIM)
        xp = sk.get("xp")
        if isinstance(xp, (int, float)):
            draw.text((x + 14, y + cell_h - 34), "{:,} xp".format(int(xp)),
                      font=_sans(25), fill=DIM)
    if bosses:
        by = grid_end + 24
        draw.text((MARGIN, by), "SKILLING BOSSES", font=_sans(25, True),
                  fill=DIM)
        by += 40
        bw = (W - 2 * MARGIN - (bcols - 1) * gap) // bcols
        for i, b in enumerate(bosses):
            x = MARGIN + (i % bcols) * (bw + gap)
            y = by + (i // bcols) * (brow_h + gap)
            draw.rectangle([x, y, x + bw, y + brow_h], fill=PANEL, outline=LINE)
            icon = boss_icon(b.get("key"), 30)
            label_x = x + 14
            if icon is not None:
                img.paste(icon, (x + 12, y + 15), icon)
                label_x = x + 52
            val = "{:,}".format(int(b["kc"]))
            vf = _serif(34, True)
            vw = draw.textlength(val, font=vf)
            draw.text((x + bw - 14 - vw, y + 10), val, font=vf, fill=BONE)
            label = str(b.get("name") or "")
            lf = _sans(25)
            while (draw.textlength(label, font=lf)
                   > bw - (label_x - x) - vw - 28 and len(label) > 4):
                label = label[:-1]
            draw.text((label_x, y + 16), label, font=lf, fill=DIM)
    return to_png(img)


from PIL import Image as _PILImage
from PIL import ImageDraw as _ID
_draw_probe = _ID.Draw(_PILImage.new("RGB", (8, 8)))


def _shrink(text, font_fn, start, max_w, floor=20):
    size = start
    f = font_fn(size)
    while size > floor and _draw_probe.textlength(str(text), font=f) > max_w:
        size -= 2
        f = font_fn(size)
    return f



def _cmp_name_badges(img, draw, a_name, fa, b_name, fb, data, y):
    """Game-mode badges beside the two names on versus cards."""
    ab = _badge_img((data.get("a") or {}).get("badge"))
    if ab is not None:
        _paste_badge(img, ab, MARGIN + draw.textlength(a_name, font=fa) + 12, y + 2, 44)
    bb = _badge_img((data.get("b") or {}).get("badge"))
    if bb is not None:
        bw = draw.textlength(b_name, font=fb)
        wpx = round(bb.width * (44 / bb.height))
        _paste_badge(img, bb, W - MARGIN - bw - wpx - 12, y + 2, 44)


def _win_triangle(draw, x, cy, pointing, s=1.0):
    """Gold triangle hugging a winning compare value: it sits
    beside the value and points at it. pointing="right" places
    the triangle's left edge at x and points right; "left" is
    the mirror, with the right edge at x."""
    h, w = 9 * s, 11 * s
    if pointing == "right":
        draw.polygon([(x, cy - h), (x, cy + h), (x + w, cy)], fill=GOLD)
    else:
        draw.polygon([(x, cy - h), (x, cy + h), (x - w, cy)], fill=GOLD)


def _E3_names(img, draw, data, y, size=66):
    """Versus header shared by the compare cards: both person names
    in the display face, the biggest and brightest thing on the card,
    game-mode badges beside them, a red VS between."""
    a_name = str(data["a"]["rsn"])
    b_name = str(data["b"]["rsn"])
    fa = _shrink(a_name, _display, size, 420)
    fb = _shrink(b_name, _display, size, 420)
    draw.text((MARGIN, y), a_name, font=fa, fill=BONE)
    bw = draw.textlength(b_name, font=fb)
    draw.text((W - MARGIN - bw, y), b_name, font=fb, fill=BONE)
    bh = int(size * 0.8)
    by = y + int(size * 0.2)
    ab = _badge_img((data.get("a") or {}).get("badge"))
    if ab is not None:
        _paste_badge(img, ab, MARGIN + draw.textlength(a_name, font=fa) + 14, by, bh)
    bb = _badge_img((data.get("b") or {}).get("badge"))
    if bb is not None:
        wpx = round(bb.width * (bh / bb.height))
        _paste_badge(img, bb, W - MARGIN - bw - wpx - 14, by, bh)
    vf = _sans(34, True)
    draw.text(((W - draw.textlength("VS", font=vf)) / 2, y + int(size * 0.3)),
              "VS", font=vf, fill=RED_HI)
    return y + int(size * 1.2)


def _E3_strip_geom(items, width):
    n = len(items)
    per = min(10, max(n, 1))
    scored = any(it.get("score") is not None or it.get("pct") is not None
                 for it in items)
    cell = min(120.0 if scored else 92.0, width / per)
    pitch = 112 if scored else 78
    return per, cell, pitch


def _E3_strip(img, draw, x, y, items, width=W - 2 * MARGIN):
    """Icon strip for the compare cards: owned items on a log plate,
    missing ones as dark silhouettes, the luck score (or percent) under
    each at the 25px floor in a tinted box. Rows fill the card width.
    Returns the y below the strip."""
    per, cell, pitch = _E3_strip_geom(items, width)
    odraw = _ID.Draw(img, "RGBA")
    yy = y
    for start in range(0, len(items), per):
        for i, item in enumerate(items[start:start + per]):
            cx = x + cell * i + cell / 2
            has = bool(item.get("has"))
            score = item.get("score")
            pw, ph = 80, 58
            px, py = int(cx - pw / 2), yy + 8
            if score is not None:
                fill = _score_rgb(score)
                x0, x1 = int(cx - cell / 2 + 3), int(cx + cell / 2 - 3)
                odraw.rounded_rectangle([x0, yy + 2, x1, yy + pitch - 8],
                                        radius=9, fill=fill + (165,))
                odraw.rounded_rectangle([x0, yy + 2, x1, yy + pitch - 8],
                                        radius=9, outline=fill + (255,), width=3)
            if has:
                odraw.rounded_rectangle([px, py, px + pw, py + ph], radius=6,
                                        fill=PLATE + (255,),
                                        outline=OWNED_EDGE + (255,), width=2)
                _paste_item_icon(img, draw, int(cx), py + ph // 2, 44,
                                 item.get("icon"))
            else:
                odraw.rounded_rectangle([px, py, px + pw, py + ph], radius=6,
                                        fill=DARK_PLATE + (255,),
                                        outline=DARK_EDGE + (255,), width=1)
                dim = _dim_icon(item.get("icon"), 44)
                if dim is not None:
                    img.paste(dim, (int(cx - 22), py + ph // 2 - 22), dim)
            qty = item.get("qty") or 0
            if has and int(qty) > 1:
                q = "{:,}".format(int(qty))
                qf = _sans(25, True)
                col = ((255, 255, 0) if int(qty) < 100000
                       else (255, 255, 255) if int(qty) < 10000000
                       else (0, 255, 128))
                draw.text((px + 7, py + 1), q, font=qf, fill=(0, 0, 0))
                draw.text((px + 5, py - 1), q, font=qf, fill=col)
            label = None
            if score is not None:
                n = int(score)
                label, lcol = "{}{}".format(n, _ordinal(n)), _score_rgb(score, text=True)
            elif item.get("pct") is not None:
                pct = item["pct"]
                label = "{}%".format(int(pct))
                lcol = (LUCK_GREEN if has and pct < 50
                        else RED_HI if (not has and pct >= 75)
                        else BONE if has else DIM)
            if label:
                lf = _sans(25, True)
                draw.text((int(cx - draw.textlength(label, font=lf) / 2), yy + 68),
                          label, font=lf, fill=lcol)
        yy += pitch
    return yy


def _E3_luck(draw, x, y, luck, width):
    """'Luck: word · Driest item: ...' at row size; the tail drops to
    its own line when it will not fit beside the word. Returns the
    y below."""
    word = str(luck.get("word") or "")
    wcol = (LUCK_GREEN if word == "lucky"
            else RED_HI if word in ("dry", "unlucky") else BONE)
    hf, wf, tf = _sans(25), _sans(25, True), _sans(25)
    draw.text((x, y), "Luck: ", font=hf, fill=DIM)
    wx = x + draw.textlength("Luck: ", font=hf)
    draw.text((wx, y), word, font=wf, fill=wcol)
    y2 = y + 34
    dry = luck.get("dry")
    if dry:
        sep = "   ·   "
        tail = "Driest item: {}".format(dry)
        ex = wx + draw.textlength(word, font=wf)
        if ex + draw.textlength(sep + tail, font=tf) - x <= width:
            draw.text((ex, y), sep, font=tf, fill=DIM)
            draw.text((ex + draw.textlength(sep, font=tf), y), tail, font=tf, fill=DIM)
        else:
            draw.text((x, y + 34), tail, font=tf, fill=DIM)
            y2 += 34
    return y2


def _E3_pets(img, draw, x, y, pets, width):
    """PET row: label, then each pet's icon and name (gold when owned),
    wrapping at the card width. Returns the y below."""
    lf, pf = _sans(25, True), _sans(25)
    draw.text((x, y), "PET", font=lf, fill=DIM)
    cx = x + draw.textlength("PET", font=lf) + 22
    for pet in pets:
        nm = str(pet.get("name") or "")
        need = (36 if pet.get("icon") else 0) + draw.textlength(nm, font=pf)
        if cx + need > x + width and cx > x + 100:
            y += 40
            cx = x
        if pet.get("icon"):
            _paste_item_icon(img, draw, int(cx + 15), y + 16, 32, pet["icon"])
            cx += 36
        draw.text((cx, y), nm, font=pf, fill=GOLD if pet.get("has") else DIM)
        cx += draw.textlength(nm, font=pf) + 30
    return y + 40


def render_compare(data):
    """Versus card: two names, metric rows, the winner of each
    row in gold with a triangle beside it and the losing value
    dimmed, and a tally line. Rows arrive pre-formatted from
    the bot: [{label, aText, bText, winner: a|b|tie}]."""
    rows = data.get("rows") or []
    tally = str(data.get("tally") or "")
    pitch = 68
    y0 = 214
    height = y0 + len(rows) * pitch + (68 if tally else 16) + 14
    img, draw = base_canvas(height=height, panel=False)
    _E3_names(img, draw, data, 100)
    ca, cb = 470, 730
    y = y0
    for row in rows:
        label = str(row.get("label") or "").upper()
        lf = _sans(25, True)
        if draw.textlength(label, font=lf) > cb - ca - 16:
            lf = _sans(25)
        draw.text(((W - draw.textlength(label, font=lf)) / 2, y + 9),
                  label, font=lf, fill=DIM)
        winner = row.get("winner")
        vf2 = _serif(36, True)
        a_text, b_text = str(row.get("aText") or "-"), str(row.get("bText") or "-")
        a_fill = GOLD if winner == "a" else (FAINT if winner == "b" else BONE)
        b_fill = GOLD if winner == "b" else (FAINT if winner == "a" else BONE)
        a_w = draw.textlength(a_text, font=vf2)
        draw.text((ca - a_w, y), a_text, font=vf2, fill=a_fill)
        draw.text((cb, y), b_text, font=vf2, fill=b_fill)
        if winner == "a":
            _win_triangle(draw, ca - a_w - 28, y + 22, "right", 1.1)
        elif winner == "b":
            _win_triangle(draw, cb + draw.textlength(b_text, font=vf2) + 28,
                          y + 22, "left", 1.1)
        y += pitch
        if row is not rows[-1]:
            draw.line([MARGIN, y - 14, W - MARGIN, y - 14], fill=LINE)
    if tally:
        tf = _sans(30, True)
        draw.text(((W - draw.textlength(tally, font=tf)) / 2, y + 6),
                  tally, font=tf, fill=BONE)
    return to_png(img)


def _clog_strip(img, draw, x, y, items):
    """One collection-log icon strip (the !kc strip): up to 9 item
    icons, quantities under dupes, +N more. items: [{qty, icon}].
    Returns the y below the strip."""
    shown = items[:9]
    for i, item in enumerate(shown):
        cx = x + i * 72 + 26
        _paste_item_icon(img, draw, cx, y + 26, 52, item.get("icon"))
        qty = item.get("qty") or 1
        if qty and int(qty) > 1:
            text = "x{:,}".format(int(qty))
            lf = _sans(15)
            draw.text((cx - draw.textlength(text, font=lf) / 2, y + 56),
                      text, font=lf, fill=BONE)
    if len(items) > len(shown):
        draw.text((x + len(shown) * 72 + 4, y + 14),
                  "+{} more".format(len(items) - len(shown)),
                  font=_sans(19), fill=DIM)
    return y + 84


def _dim_icon(b64, size):
    """Unobtained items as dark silhouettes, the way the game log
    itself shows them: the sprite shape at a fraction of its
    brightness, so has vs missing reads at a glance."""
    if not b64:
        return None
    try:
        raw = base64.b64decode(b64)
        im = _PILImage.open(io.BytesIO(raw)).convert("RGBA")
    except Exception:
        return None
    from PIL import ImageEnhance as _IE
    im = _IE.Brightness(im).enhance(0.16)
    alpha = im.getchannel("A").point(lambda v: int(v * 0.95))
    im.putalpha(alpha)
    return im.resize((size, size), _PILImage.NEAREST)


def _full_strip(img, draw, x, y, items):
    """Strip: every item on the page. Scored items (carrying a
    "score", the plugin-style luck percentile 0-100) get a tinted
    box in the score color, the icon on a brown log plate, and the
    score with its ordinal under it. Legacy "pct" items keep the
    Draft 4 look. Rows of 10. Returns the y below the strip."""
    per_row = 10
    cell = CONTENT_W / per_row
    odraw = _ID.Draw(img, "RGBA")
    yy = y

    def qty_corner(px, py, qty):
        """Stack count in the plate's top-left corner, game style:
        yellow under 100k, white under 10m, green above, with a
        black shadow so it reads on any sprite."""
        if not qty or int(qty) <= 1:
            return
        q = "{:,}".format(int(qty))
        qf = _sans(13, True)
        col = ((255, 255, 0) if int(qty) < 100000
               else (255, 255, 255) if int(qty) < 10000000
               else (0, 255, 128))
        draw.text((px + 7, py + 2), q, font=qf, fill=(0, 0, 0))
        draw.text((px + 6, py + 1), q, font=qf, fill=col)

    for start in range(0, len(items), per_row):
        for i, item in enumerate(items[start:start + per_row]):
            cx = x + cell * i + cell / 2
            has = bool(item.get("has"))
            score = item.get("score")
            pw, ph = 64, 52
            px, py = int(cx - pw / 2), yy + 13
            if score is not None:
                fill = _score_rgb(score)
                x0, x1 = int(cx - cell / 2 + 3), int(cx + cell / 2 - 3)
                odraw.rounded_rectangle([x0, yy + 2, x1, yy + 90],
                                        radius=9, fill=fill + (165,))
                odraw.rounded_rectangle([x0, yy + 2, x1, yy + 90],
                                        radius=9, outline=fill + (255,),
                                        width=3)
            if has:
                odraw.rounded_rectangle([px, py, px + pw, py + ph],
                                        radius=6, fill=PLATE + (255,),
                                        outline=OWNED_EDGE + (255,),
                                        width=2)
            else:
                odraw.rounded_rectangle([px, py, px + pw, py + ph],
                                        radius=6, fill=DARK_PLATE + (255,),
                                        outline=DARK_EDGE + (255,),
                                        width=1)
            if has:
                _paste_item_icon(img, draw, int(cx), yy + 39, 44,
                                 item.get("icon"))
            else:
                dim = _dim_icon(item.get("icon"), 44)
                if dim is not None:
                    img.paste(dim, (int(cx - 22), int(yy + 17)), dim)
            qty_corner(px, py, item.get("qty") or 0)
            if score is not None:
                n = int(score)
                txt = "{}{}".format(n, _ordinal(n))
                lf = _sans(17, True)
                draw.text((int(cx - draw.textlength(txt, font=lf) / 2),
                           yy + 68), txt, font=lf,
                          fill=_score_rgb(score, text=True))
                continue
            pct = item.get("pct")
            if pct is not None:
                if has and pct < 50:
                    col = LUCK_GREEN
                elif not has and pct >= 75:
                    col = RED_HI
                else:
                    col = BONE if has else DIM
                txt = "{}%".format(int(pct))
                lf = _sans(14, True)
                draw.text((int(cx - draw.textlength(txt, font=lf) / 2),
                           yy + 68), txt, font=lf, fill=col)
        yy += 92
    return yy


def _mark(draw, cx, cy, has):
    """Ownership mark drawn as lines: the sans font carries no
    check glyph, so a text checkmark renders as a box. Gold check
    for owned, dim dash for missing."""
    if has:
        draw.line([cx - 7, cy, cx - 2, cy + 5], fill=GOLD, width=3)
        draw.line([cx - 2, cy + 5, cx + 7, cy - 6], fill=GOLD, width=3)
    else:
        draw.line([cx - 6, cy, cx + 6, cy], fill=DIM, width=3)


def _luck_line(draw, x, y, luck):
    """'Luck: on pace · Dry on ...' line. word arrives lowercase."""
    word = str(luck.get("word") or "")
    wf = _sans(16, True)
    head = "Luck: {}".format(word)
    draw.text((x, y), head, font=wf, fill=BONE)
    dry = luck.get("dry")
    if dry:
        tail = "  ·  Driest item: {}".format(dry)
        tf = _sans(16)
        if draw.textlength(head, font=wf) + draw.textlength(tail, font=tf) > CONTENT_W:
            tf = _sans(13)
        draw.text((x + draw.textlength(head, font=wf), y), tail,
                  font=tf, fill=DIM)


def render_compare_boss(data):
    """Head-to-head on one boss: both KCs with clan rank, leader in
    gold, and the gap as the fact line. Each side may carry a clog
    strip ({obtained, total, items}) and a luck line ({word, dry});
    the card grows to fit them."""
    CW = W - 2 * MARGIN

    def build(height):
        img, draw = base_canvas(height=height, panel=False)
        icon = boss_icon(data.get("metric"), 96)
        if icon is not None:
            img.paste(icon, (W - MARGIN - 96, 108), icon)
        draw.text((MARGIN, 114), "HEAD TO HEAD", font=_sans(25, True), fill=DIM)
        boss = str(data["boss"])
        size = 60
        while size > 30 and draw.textlength(boss, font=_display(size)) > CW - 130:
            size -= 2
        draw.text((MARGIN, 146), boss, font=_display(size), fill=RED_HI)
        y = 244
        for n, side in enumerate(("a", "b")):
            p = data[side]
            name = str(p["rsn"])
            nf = _shrink(name, _display, 56, 620)
            leader = data.get("leader") == side
            draw.text((MARGIN, y), name, font=nf, fill=BONE)
            _bb = _badge_img(p.get("badge"))
            if _bb is not None:
                _paste_badge(img, _bb, MARGIN + draw.textlength(name, font=nf) + 14,
                             y + 12, 44)
            kc = p.get("kc")
            val = "{:,}".format(int(kc)) if isinstance(kc, (int, float)) else "-"
            vf = _serif(46, True)
            vw = draw.textlength(val, font=vf)
            draw.text((W - MARGIN - vw, y + 8), val, font=vf,
                      fill=GOLD if leader else BONE)
            if leader:
                _win_triangle(draw, W - MARGIN - vw - 28, y + 34, "right", 1.3)
            y += 76
            rank = p.get("rank")
            cols = p.get("cols")
            if isinstance(rank, int):
                draw.text((MARGIN, y), "Clan rank #{}".format(rank),
                          font=_sans(25), fill=DIM)
            if cols:
                parts = []
                for c in cols:
                    v = c.get("kc")
                    cv = "{:,}".format(int(v)) if isinstance(v, (int, float)) else "-"
                    parts.append("{} {}".format(str(c.get("label") or "").upper(), cv))
                ct = "  ·  ".join(parts)
                cf = _sans(25, True)
                draw.text((W - MARGIN - draw.textlength(ct, font=cf), y), ct,
                          font=cf, fill=DIM)
            if isinstance(rank, int) or cols:
                y += 42
            clog = p.get("clog")
            if clog:
                draw.text((MARGIN, y), "COLLECTION LOG {:,} / {:,}".format(
                    int(clog.get("obtained") or 0), int(clog.get("total") or 0)),
                    font=_sans(25, True), fill=DIM)
                y += 38
                y = _E3_strip(img, draw, MARGIN, y, clog.get("items") or [], CW)
                y += 4
            if p.get("luck"):
                y = _E3_luck(draw, MARGIN, y, p["luck"], CW)
                y += 4
            if p.get("pets"):
                y = _E3_pets(img, draw, MARGIN, y, p["pets"], CW)
            if n == 0:
                y += 6
                draw.line([MARGIN, y, W - MARGIN, y], fill=LINE)
                y += 26
        items_all = [it for s in ("a", "b")
                     for it in ((data[s].get("clog") or {}).get("items") or [])]
        if (any(it.get("pct") is not None for it in items_all)
                and not any(it.get("score") is not None for it in items_all)):
            y += 6
            lg = ["% = share of players who have the item by this KC.",
                  "Green: dropped early.  Red: dry."]
            for ln in lg:
                draw.text((MARGIN, y), ln, font=_sans(25), fill=DIM)
                y += 34
        note = str(data.get("note") or "")
        if note:
            y += 14
            draw.text((MARGIN, y), note, font=_sans(30, True), fill=BONE)
            y += 40
        return to_png(img), y

    _, end = build(3000)
    png, _ = build(end + 24)
    return png


def render_compare_boss_base(data):
    """Boss base page: the totals before a boss is picked. Summary
    rows (Total KC, Bosses led, Raid KC, Skilling boss KC) over the
    pair's top bosses by combined KC."""
    rows = data.get("rows") or []
    top = data.get("top") or []
    CW = W - 2 * MARGIN
    height = 318 + len(rows) * 54 + 52 + (46 if top else 0) + len(top) * 58 + 36
    img, draw = base_canvas(height=height, panel=False)
    draw.text((MARGIN, 114), "HEAD TO HEAD", font=_sans(25, True), fill=DIM)
    draw.text((MARGIN, 144), "Bosses", font=_display(60), fill=RED_HI)
    a_col = W - MARGIN - 330
    b_col = W - MARGIN
    for rsn, right in ((str(data["a"]["rsn"]), a_col),
                       (str(data["b"]["rsn"]), b_col)):
        f = _shrink(rsn, _display, 44, 310)
        draw.text((right - draw.textlength(rsn, font=f), 228), rsn,
                  font=f, fill=BONE)
    y = 304
    lf = _sans(28)
    vf = _serif(36, True)

    def vals(row, y):
        winner = row.get("winner")
        for text, right, side in ((str(row.get("aText") or "-"), a_col, "a"),
                                  (str(row.get("bText") or "-"), b_col, "b")):
            tw = draw.textlength(text, font=vf)
            fill = GOLD if winner == side else (FAINT if winner in ("a", "b") else BONE)
            draw.text((right - tw, y), text, font=vf, fill=fill)
            if winner == side:
                _win_triangle(draw, right - tw - 26, y + 22, "right", 1.1)

    for row in rows:
        draw.text((MARGIN, y + 7), str(row.get("label") or ""), font=lf, fill=BONE)
        vals(row, y)
        y += 54
    y += 10
    draw.line([MARGIN, y, W - MARGIN, y], fill=LINE)
    y += 22
    if top:
        draw.text((MARGIN, y), "TOP BOSSES", font=_sans(25, True), fill=DIM)
        y += 46
    for row in top:
        draw.text((MARGIN, y + 7), str(row.get("name") or ""), font=lf, fill=BONE)
        vals(row, y)
        y += 58
    return to_png(img)


def render_compare_skill(data):
    """Single-skill inspect: the picked skill big in the middle,
    then each player's collection log sections for that skill
    (mapped pages, e.g. Forestry for Woodcutting), each with an
    optional luck line for scored pages."""
    CW = W - 2 * MARGIN
    a_name = str(data["a"]["rsn"])
    b_name = str(data["b"]["rsn"])
    secs = data.get("sections") or []
    pets = data.get("pets") or []
    tf_sec, cf = _sans(28, True), _sans(25)

    def counts(s):
        return "{} {:,} / {:,}  ·  {} {:,} / {:,}".format(
            a_name, int(s.get("aGot") or 0), int(s.get("total") or 0),
            b_name, int(s.get("bGot") or 0), int(s.get("total") or 0))

    def build(height):
        img, draw = base_canvas(height=height, panel=False)
        _E3_names(img, draw, data, 100)
        title = str(data.get("skillName") or "").upper()
        tf = _display(46)
        icon = skill_icon(data.get("skillKey"), 54)
        tw = draw.textlength(title, font=tf)
        gx = (W - (tw + (64 if icon is not None else 0))) / 2
        if icon is not None:
            img.paste(icon, (int(gx), 196), icon)
            gx += 64
        draw.text((gx, 200), title, font=tf, fill=RED_HI)
        big = _serif(72, True)
        mid = W / 2
        for p, is_a in ((data["a"], True), (data["b"], False)):
            lvl = p.get("level")
            txt = "{:,}".format(int(lvl)) if isinstance(lvl, (int, float)) else "-"
            lead = data.get("leader") == ("a" if is_a else "b")
            other_lead = data.get("leader") in ("a", "b") and not lead
            fill = GOLD if lead else (FAINT if other_lead else BONE)
            tw = draw.textlength(txt, font=big)
            edge = mid - 170 if is_a else mid + 170
            lx = edge - tw if is_a else edge
            draw.text((lx, 268), txt, font=big, fill=fill)
            if lead:
                if is_a:
                    _win_triangle(draw, edge - tw - 36, 308, "right", 1.6)
                else:
                    _win_triangle(draw, edge + tw + 36, 308, "left", 1.6)
            xp = p.get("xp")
            xtxt = "{:,} xp".format(int(xp)) if isinstance(xp, (int, float)) else ""
            xf = _sans(26)
            draw.text((edge - draw.textlength(xtxt, font=xf) if is_a else edge, 356),
                      xtxt, font=xf, fill=DIM)
            rk = p.get("rank")
            if rk:
                ra, rb = "CLAN RANK ", "#{:,}".format(int(rk))
                rfa, rfb = _sans(26), _sans(26, True)
                rw = draw.textlength(ra, font=rfa) + draw.textlength(rb, font=rfb)
                sx = edge - rw if is_a else edge
                draw.text((sx, 392), ra, font=rfa, fill=DIM)
                draw.text((sx + draw.textlength(ra, font=rfa), 392), rb,
                          font=rfb, fill=BONE)
        y = 434
        note = str(data.get("note") or "")
        if note:
            nf2 = _sans(28, True)
            draw.text(((W - draw.textlength(note, font=nf2)) / 2, y), note,
                      font=nf2, fill=BONE)
            y += 46
        below = bool(pets) or not data.get("noSections")
        if not below:
            return to_png(img), y
        draw.line([MARGIN, y, W - MARGIN, y], fill=LINE)
        y += 20
        pf2 = _sans(25, True)
        for pet in pets:
            if pet.get("icon"):
                _paste_item_icon(img, draw, MARGIN + 15, y + 16, 32, pet["icon"])
            tx = MARGIN + 40
            t1 = "{}: ".format(str(pet.get("name") or "Pet"))
            draw.text((tx, y), t1, font=pf2, fill=DIM)
            tx += draw.textlength(t1, font=pf2)
            owners = []
            if pet.get("aHas"):
                owners.append(a_name)
            if pet.get("bHas"):
                owners.append(b_name)
            draw.text((tx, y), " and ".join(owners) if owners else "Neither",
                      font=pf2, fill=BONE)
            y += 38
        if data.get("noSections"):
            return to_png(img), y
        if not secs:
            draw.text((MARGIN, y), "No collection log synced",
                      font=_sans(25, True), fill=DIM)
            return to_png(img), y + 38
        for s in secs:
            draw.text((MARGIN, y), str(s.get("title") or ""), font=tf_sec, fill=BONE)
            ct = counts(s)
            cw_ = draw.textlength(ct, font=cf)
            if MARGIN + draw.textlength(str(s.get("title") or ""), font=tf_sec) + 30 + cw_ <= W - MARGIN:
                draw.text((W - MARGIN - cw_, y + 3), ct, font=cf, fill=DIM)
                y += 44
            else:
                y += 40
                draw.text((MARGIN, y), ct, font=cf, fill=DIM)
                y += 38
            diffs = s.get("diffs") or []
            for key, who in (("aHas", a_name), ("bHas", b_name)):
                own = [d for d in diffs if d.get(key)]
                if not own:
                    continue
                draw.text((MARGIN, y), "Only {}".format(who),
                          font=_sans(25, True), fill=DIM)
                y += 36
                tiles = [{"icon": d.get("icon"), "has": True} for d in own]
                y = _E3_strip(img, draw, MARGIN, y, tiles, CW)
            if s.get("shared") and diffs:
                draw.text((MARGIN, y), "{:,} items both have".format(int(s["shared"])),
                          font=_sans(25), fill=DIM)
                y += 36
            if s.get("luckLine"):
                draw.text((MARGIN, y), str(s["luckLine"]), font=_sans(25, True),
                          fill=DIM)
                y += 36
            y += 14
        return to_png(img), y

    _, end = build(3000)
    png, _ = build(end + 22)
    return png


def _abbr_xp(n):
    n = abs(int(n))
    if n >= 1000000:
        return "{:.1f}M".format(n / 1000000.0).replace(".0M", "M")
    if n >= 1000:
        return "{}k".format(int(round(n / 1000.0)))
    return str(n)


def render_compare_skills(data):
    """Skills diff grid: each cell shows both levels, the leader's in
    gold, and the gap (levels, or XP when levels tie)."""
    cells = (data.get("cells") or [])[:24]
    summary = str(data.get("summary") or "")
    focus = str(data.get("focusLine") or "")
    cols, gap = 4, 10
    cell_w = (W - 2 * MARGIN - (cols - 1) * gap) // cols
    cell_h = 90
    grid_y = 196 + (36 if summary else 0) + (36 if focus else 0) + 6
    nrows = (len(cells) + cols - 1) // cols
    height = grid_y + nrows * (cell_h + gap) - gap + 30
    img, draw = base_canvas(height=height, panel=False)
    _E3_names(img, draw, data, 100)
    yy = 196
    if summary:
        sf = _sans(27, True)
        draw.text(((W - draw.textlength(summary, font=sf)) / 2, yy), summary,
                  font=sf, fill=DIM)
        yy += 36
    if focus:
        ff = _sans(27, True)
        draw.text(((W - draw.textlength(focus, font=ff)) / 2, yy), focus,
                  font=ff, fill=BONE)
    for idx, cell in enumerate(cells):
        col, row = idx % cols, idx // cols
        x = MARGIN + col * (cell_w + gap)
        y = grid_y + row * (cell_h + gap)
        if data.get("highlight") and cell.get("key") == data["highlight"]:
            draw.rectangle([x, y, x + cell_w, y + cell_h], fill=PANEL,
                           outline=RED_HI, width=3)
        else:
            draw.rectangle([x, y, x + cell_w, y + cell_h], fill=PANEL, outline=LINE)
        label = str(cell.get("name") or "").upper()
        lf = _sans(25)
        icon = skill_icon(cell.get("key"), 26)
        lx = x + 12
        if icon is not None:
            img.paste(icon, (lx, y + 8), icon)
            lx += 34
        draw.text((lx, y + 7), label, font=lf, fill=DIM)
        a_lvl, b_lvl = cell.get("aLevel"), cell.get("bLevel")
        a_txt = "{:,}".format(int(a_lvl)) if isinstance(a_lvl, (int, float)) else "-"
        b_txt = "{:,}".format(int(b_lvl)) if isinstance(b_lvl, (int, float)) else "-"
        vf2 = _serif(34, True)
        sep = " / "
        sx = x + 12
        vy = y + 42
        a_win = cell.get("winner") == "a"
        b_win = cell.get("winner") == "b"
        draw.text((sx, vy), a_txt, font=vf2,
                  fill=GOLD if a_win else (FAINT if b_win else BONE))
        sx += draw.textlength(a_txt, font=vf2)
        draw.text((sx, vy), sep, font=vf2, fill=DIM)
        sx += draw.textlength(sep, font=vf2)
        draw.text((sx, vy), b_txt, font=vf2,
                  fill=GOLD if b_win else (FAINT if a_win else BONE))
        gap_txt = str(cell.get("gap") or "")
        if gap_txt:
            gf = _sans(25)
            draw.text((x + cell_w - 12 - draw.textlength(gap_txt, font=gf), vy + 6),
                      gap_txt, font=gf, fill=DIM)
    return to_png(img)


def render_compare_clog(data):
    """Collection log head-to-head. Totals mode reuses the versus
    rows layout; page mode lists one log page's items with a has /
    has-not mark per player."""
    if data.get("mode") != "page":
        return render_compare(data)
    CW = W - 2 * MARGIN
    page = str(data.get("page") or "Collection Log")
    a, b = data["a"], data["b"]
    grids = data.get("grids") or None

    def head(draw):
        draw.text((MARGIN, 114), "COLLECTION LOG", font=_sans(25, True), fill=DIM)
        pf = _shrink(page, _display, 56, CW)
        draw.text((MARGIN, 144), page, font=pf, fill=RED_HI)

    def name_at(img, draw, side, y, size):
        name = str(side["rsn"])
        nf = _shrink(name, _display, size, 560)
        draw.text((MARGIN, y), name, font=nf, fill=BONE)
        _cb = _badge_img(side.get("badge"))
        if _cb is not None:
            _paste_badge(img, _cb, MARGIN + draw.textlength(name, font=nf) + 14,
                         y + int(size * 0.2), int(size * 0.8))

    if grids:
        # Game-style page: each player's whole page as an icon grid
        # under their name, obtained count and the page's counter line.
        counters = {"a": data.get("counterA"), "b": data.get("counterB")}

        def build(height):
            img, draw = base_canvas(height=height, panel=False)
            head(draw)
            y = 236
            for side, other, gkey in ((a, b, "a"), (b, a, "b")):
                leader = (side.get("got") or 0) > (other.get("got") or 0)
                name_at(img, draw, side, y, 48)
                val = "Obtained: {:,} / {:,}".format(
                    int(side.get("got") or 0), int(side.get("total") or 0))
                vf = _sans(30, True)
                draw.text((W - MARGIN - draw.textlength(val, font=vf), y + 12),
                          val, font=vf, fill=GOLD if leader else BONE)
                y += 64
                if counters.get(gkey):
                    draw.text((MARGIN, y), str(counters[gkey]), font=_sans(25), fill=DIM)
                    y += 36
                y = _E3_strip(img, draw, MARGIN, y, grids.get(gkey) or [], CW)
                y += 20
            return to_png(img), y

        _, end = build(3000)
        return build(end + 8)[0]
    items = data.get("items") or []
    more = int(data.get("moreCount") or 0)
    pets = data.get("pets") or []
    # When the attached pet list IS the page (All Pets) each player's
    # full list is an icon strip; small pet lists keep the text list.
    grid_mode = len(pets) > 12

    def build(height):
        img, draw = base_canvas(height=height, panel=False)
        head(draw)
        y = 236
        for side, other in ((a, b), (b, a)):
            leader = (side.get("got") or 0) > (other.get("got") or 0)
            name_at(img, draw, side, y, 48)
            val = "{:,} / {:,}".format(int(side.get("got") or 0),
                                       int(side.get("total") or 0))
            vf = _serif(44, True)
            draw.text((W - MARGIN - draw.textlength(val, font=vf), y + 8), val,
                      font=vf, fill=GOLD if leader else BONE)
            y += 66
        if grid_mode:
            a_scores = {it.get("name"): it.get("aScore") for it in items}
            b_scores = {it.get("name"): it.get("bScore") for it in items}
            for side_key, side in (("a", a), ("b", b)):
                name_at(img, draw, side, y + 4, 40)
                y += 58
                scores = a_scores if side_key == "a" else b_scores
                strip = [{
                    "icon": p.get("icon"),
                    "has": bool(p.get("aHas" if side_key == "a" else "bHas")),
                    "score": scores.get(p.get("name")),
                    "qty": 0,
                } for p in pets]
                y = _E3_strip(img, draw, MARGIN, y, strip, CW)
                y += 16
            return to_png(img), y
        pf2 = _sans(25, True)
        for pet in pets:
            if pet.get("icon"):
                _paste_item_icon(img, draw, MARGIN + 15, y + 16, 32, pet["icon"])
            tx = MARGIN + 40
            t1 = "{}: ".format(str(pet.get("name") or "Pet"))
            draw.text((tx, y), t1, font=pf2, fill=DIM)
            tx += draw.textlength(t1, font=pf2)
            owners = []
            if pet.get("aHas"):
                owners.append(str(a["rsn"]))
            if pet.get("bHas"):
                owners.append(str(b["rsn"]))
            draw.text((tx, y), " and ".join(owners) if owners else "Neither",
                      font=pf2, fill=BONE)
            y += 38
        if pets:
            draw.line([MARGIN, y + 2, W - MARGIN, y + 2], fill=LINE)
            y += 22
        for side_key, side in (("a", a), ("b", b)):
            name_at(img, draw, side, y, 40)
            y += 58
            strip = [{
                "icon": it.get("iconB64"),
                "has": bool(it.get("aHas" if side_key == "a" else "bHas")),
                "score": it.get("aScore" if side_key == "a" else "bScore"),
                "qty": 0,
            } for it in items]
            y = _E3_strip(img, draw, MARGIN, y, strip, CW)
            y += 16
        if more:
            draw.text((MARGIN, y), "+{:,} more items".format(more),
                      font=_sans(25), fill=DIM)
            y += 36
        return to_png(img), y

    _, end = build(3000)
    return build(end + 8)[0]


def render_dry(data):
    """!dry card: one player's luck on one boss. Missing drops
    with their luck percentile (driest first), luckiest
    obtained drops below. Percentile mirrors the Collection
    Log Luck plugin: 100 spooned, 50 average, 0 driest."""
    missing = data.get("missing") or []
    obtained = data.get("obtained") or []
    miss_show = missing[:6]
    obt_show = obtained[:4]
    any_score = any(e.get("score") is not None
                    for e in list(missing) + list(obtained))
    ROW = 50
    h = 380 + 24
    if miss_show:
        h += 18 + 40 + len(miss_show) * ROW
        if len(missing) > len(miss_show):
            h += 40
    else:
        h += 18 + 50
    if obt_show:
        h += 18 + 40 + len(obt_show) * ROW
    if not any_score:
        h += 44
    img, draw = base_canvas(height=max(H, h))
    big_name(img, draw, str(data.get("rsn") or ""),
             badge=_badge_img(data.get("badge")))
    icon = boss_icon(data.get("metric"), 96)
    boss = str(data.get("boss") or "")
    icon_w = 110 if icon is not None else 0
    size = 54
    while size > 30 and draw.textlength(boss, font=_display(size)) > CONTENT_W - icon_w:
        size -= 2
    draw.text((MARGIN, 228), boss, font=_display(size), fill=RED_HI)
    if icon is not None:
        img.paste(icon, (MARGIN + CONTENT_W - 96, 214), icon)
    kc = data.get("kc")
    val = "{:,} KC".format(int(kc)) if isinstance(kc, (int, float)) else ""
    vf = _serif(38, True)
    draw.text((MARGIN, 316), val, font=vf, fill=BONE)
    word = str(data.get("word") or "on pace")
    wcol = (LUCK_GREEN if word == "lucky"
            else RED_HI if word in ("dry", "unlucky") else BONE)
    wtxt = "Luck: {}".format(word)
    wf = _sans(30, True)
    draw.text((MARGIN + CONTENT_W - draw.textlength(wtxt, font=wf), 322),
              wtxt, font=wf, fill=wcol)
    y = 380

    def rows(title, entries, mode):
        nonlocal y
        draw.line([MARGIN, y, MARGIN + CONTENT_W, y], fill=LINE)
        y += 18
        draw.text((MARGIN, y), title, font=_sans(25, True), fill=DIM)
        y += 40
        odraw = _ID.Draw(img, "RGBA")
        for e in entries:
            # Same owned/not-owned tiles as the clog cards:
            # dark tile behind missing drops, tan tile with a
            # bright outline behind obtained ones.
            if mode == "missing":
                odraw.rounded_rectangle(
                    [MARGIN - 4, y - 4, MARGIN + 34, y + 34],
                    radius=6, fill=DARK_PLATE + (255,),
                    outline=DARK_EDGE + (255,), width=1)
            else:
                odraw.rounded_rectangle(
                    [MARGIN - 4, y - 4, MARGIN + 34, y + 34],
                    radius=6, fill=PLATE + (255,),
                    outline=OWNED_EDGE + (255,), width=2)
            if e.get("icon"):
                if mode == "missing":
                    dim = _dim_icon(e["icon"], 30)
                    if dim is not None:
                        img.paste(dim, (MARGIN, y), dim)
                else:
                    _paste_item_icon(img, draw, MARGIN + 15, y + 15, 30,
                                     e["icon"])
            label = str(e.get("name") or "")
            if e.get("pieces"):
                label = "{}  ({})".format(label, e["pieces"])
            pf = _sans(25, True)
            score = e.get("score")
            pct = e.get("pct")
            txt, col = None, BONE
            if score is not None:
                n = int(score)
                txt = "{}{}".format(n, _ordinal(n))
                col = _score_rgb(score, text=True)
            elif pct is not None:
                txt = "{}%".format(int(pct))
                if mode == "missing":
                    col = RED_HI if pct >= 75 else BONE
                else:
                    col = LUCK_GREEN if pct < 50 else BONE
            lim = CONTENT_W - 54 - 16
            if txt is not None:
                lim -= draw.textlength(txt, font=pf)
                draw.text((MARGIN + CONTENT_W - draw.textlength(txt, font=pf),
                           y + 4), txt, font=pf, fill=col)
            nf = _serif(29)
            while draw.textlength(label, font=nf) > lim and len(label) > 4:
                label = label[:-1]
            draw.text((MARGIN + 54, y + 1), label, font=nf, fill=BONE)
            y += ROW

    if miss_show:
        rows("STILL MISSING", miss_show, "missing")
        if len(missing) > len(miss_show):
            draw.text((MARGIN, y),
                      "+{} more missing".format(len(missing)
                                                - len(miss_show)),
                      font=_sans(25), fill=DIM)
            y += 40
    else:
        draw.line([MARGIN, y, MARGIN + CONTENT_W, y], fill=LINE)
        y += 18
        draw.text((MARGIN, y), "Nothing missing. Every scored drop"
                  " on this page is in the log.",
                  font=_sans(25), fill=BONE)
        y += 50
    if obt_show:
        rows("LUCKIEST DROPS", obt_show, "obtained")
    if not any_score:
        draw.text((MARGIN, y + 8),
                  "% = share of players who have the item by this KC",
                  font=_sans(25), fill=DIM)
    return to_png(img)


def render_gains(data):
    """!gains card: XP and KC gained over a period, from Wise
    Old Man deltas. Top skills and top bosses by gain."""
    skills = data.get("skills") or []
    bosses = data.get("bosses") or []
    height = (484 + (40 + len(skills) * 46 if skills else 36)
              + (44 + len(bosses) * 46 if bosses else 0) + 28)
    img, draw = base_canvas(height=max(H, height))
    big_name(img, draw, str(data.get("rsn") or ""), badge=_badge_img(data.get("badge")))
    subject(draw, "Gains")
    span = data.get("spanDays") or 0
    draw.text((MARGIN, 294),
              "Last {} day{}".format(int(span), "" if span == 1 else "s"),
              font=_sans(25), fill=DIM)
    tiles = [("+{:,}".format(int(data.get("totalXp") or 0)), "XP gained"),
             ("+{:,}".format(int(data.get("totalKc") or 0)), "KC gained")]
    tw = (CONTENT_W - 14) // 2
    for i, (value, label) in enumerate(tiles):
        _e2_tile(draw, MARGIN + i * (tw + 14), 344, tw, 112, value, label)
    y = 484
    if not skills and not bosses:
        draw.text((MARGIN, y), "No gains recorded in this period.",
                  font=_sans(25), fill=BONE)

    def block(title, entries, icon_fn, key_fn, val_key):
        nonlocal y
        draw.text((MARGIN, y), title, font=_sans(25, True), fill=DIM)
        y += 40
        for idx, e in enumerate(entries):
            ic = icon_fn(key_fn(e), 30)
            if ic is not None:
                img.paste(ic, (MARGIN + 2, y + 3), ic)
            txt = "+{:,}".format(int(e.get(val_key) or 0))
            tf = _serif(30, True)
            draw.text((MARGIN + CONTENT_W - draw.textlength(txt, font=tf),
                       y), txt, font=tf, fill=BONE)
            draw.text((MARGIN + 46, y), str(e.get("name") or ""),
                      font=_serif(30), fill=BONE)
            if idx < len(entries) - 1:
                draw.line([MARGIN, y + 41, MARGIN + CONTENT_W, y + 41],
                          fill=(42, 51, 80), width=1)
            y += 46

    if skills:
        block("TOP SKILLS", skills, skill_icon,
              lambda e: e.get("skill"), "xp")
        y += 4
    if bosses:
        block("TOP BOSSES", bosses, boss_icon,
              lambda e: e.get("metric"), "kc")
    return to_png(img)


def render_comp(data):
    """/comp card: the running clan comp, its live top 3, the
    caller's own place line, and past winners. Data comes from
    the bot's comp hub (buildCompCardData): numbers and words
    only, drawn here in the house style."""
    status = data.get("status") or "unavailable"
    top3 = data.get("top3") or []
    past = data.get("pastWinners") or []
    h = 226
    if status == "running":
        h += (60 if data.get("timeLeft") else 0)
        h += (40 + len(top3) * 64 if top3 else 50) + 40
        if data.get("callerLine"):
            h += 2 * 36 + 16
    else:
        h += 150
    h += 46 + (len(past) * 76 if past else 40) + 30
    img, draw = base_canvas(height=max(H, h))
    lab = _sans(25, True)
    if status == "running":
        big_name(img, draw, str(data.get("title") or "Competition"))
        y = 250
        tl = data.get("timeLeft")
        if tl:
            draw.text((MARGIN, y), str(tl), font=_sans(28), fill=DIM)
            y += 60
        y += 10
        if top3:
            draw.text((MARGIN, y), "TOP 3", font=lab, fill=DIM)
            y += 40
            for r in top3:
                draw.text((MARGIN, y), "{}.".format(int(r.get("place") or 0)),
                          font=_serif(42, True), fill=RED_HI)
                draw.text((MARGIN + 62, y), str(r.get("rsn") or ""),
                          font=_serif(42, True), fill=BONE)
                txt = str(r.get("gained") or "")
                tf = _sans(30, True)
                draw.text(((MARGIN + CONTENT_W)
                           - draw.textlength(txt, font=tf), y + 8),
                          txt, font=tf, fill=BONE)
                y += 64
        elif data.get("boardLine"):
            draw.text((MARGIN, y), str(data["boardLine"]),
                      font=_sans(27), fill=BONE)
            y += 50
        y += 20
        if data.get("callerLine"):
            for line in _wrap(draw, str(data["callerLine"]),
                              _sans(28), CONTENT_W, lines=2):
                draw.text((MARGIN, y), line, font=_sans(28), fill=BONE)
                y += 36
            y += 16
    else:
        big_name(img, draw, "Competitions")
        y = 250
        if data.get("statusLine"):
            for line in _wrap(draw, str(data["statusLine"]),
                              _sans(28), CONTENT_W, lines=3):
                draw.text((MARGIN, y), line, font=_sans(28), fill=BONE)
                y += 38
            y += 14
    draw.text((MARGIN, y), "PAST WINNERS", font=lab, fill=DIM)
    y += 42
    if past:
        for p in past:
            draw.text((MARGIN, y), str(p.get("winner") or ""),
                      font=_serif(36, True), fill=BONE)
            y += 42
            draw.text((MARGIN, y), str(p.get("title") or ""),
                      font=_sans(25), fill=DIM)
            y += 34
    elif data.get("pastWinnersLine"):
        draw.text((MARGIN, y), str(data["pastWinnersLine"]),
                  font=_sans(27), fill=BONE)
    return to_png(img)


def render_poll(data):
    """Poll card: the question, the options and their live counts,
    drawn for the bot's /poll posts (open, staff review, and the
    closed final results share the one face). The bot computes
    every number and word; this only draws. Rows arrive as
    [{label, countText, pct, winner, tag}] in poll order: a winner
    row takes the compare cards' gold treatment (gold number, text
    and count, gold bar, gold triangle marker), a tie golds every
    tied row and the bot's state line says so in plain words.
    Payload: {question, byline, stateLine, stateTone, rows,
    footLine}."""
    rows = data.get("rows") or []
    question = str(data.get("question") or "Poll")
    probe = base_canvas(height=10, panel=False)[1]
    # The question is the headline: the largest display size whose
    # wrap still fits three lines, floored at the smallest size.
    q_size, q_lines = 28, None
    for size in (60, 52, 46, 40, 34, 28):
        lines = _wrap(probe, question, _display(size), CONTENT_W, lines=99)
        q_size, q_lines = size, lines
        if len(lines) <= 3:
            break
    if len(q_lines) > 4:
        q_lines = _wrap(probe, question, _display(q_size), CONTENT_W, lines=4)
    q_step = q_size + 14
    num_f = _serif(34, True)
    lab_f = _serif(34)
    cnt_f = _sans(26, True)
    tag_f = _sans(23, True)
    blocks = []
    for i, row in enumerate(rows):
        right = str(row.get("countText") or "")
        right_w = probe.textlength(right, font=cnt_f)
        if row.get("tag"):
            right_w += probe.textlength(str(row["tag"]), font=tag_f) + 18
        label_w = CONTENT_W - 56 - right_w - 16
        lines = _wrap(probe, str(row.get("label") or ""), lab_f, label_w, lines=2)
        blocks.append((i, row, lines, right, right_w))
    top = 118 + len(q_lines) * q_step + 16 + 36
    if data.get("stateLine"):
        top += 46
    top += 26
    height = top + sum(len(lines) * 44 + 38 for _, _, lines, _, _ in blocks) + 40 + 52
    img, draw = base_canvas(height=max(360, height))
    y = 118
    for ln in q_lines:
        draw.text((MARGIN, y), ln, font=_display(q_size), fill=BONE)
        y += q_step
    y += 16
    if data.get("byline"):
        draw.text((MARGIN, y), str(data["byline"]), font=_sans(25), fill=DIM)
    y += 36
    if data.get("stateLine"):
        tone = GOLD if data.get("stateTone") == "gold" else DIM
        draw.text((MARGIN, y), str(data["stateLine"]), font=_serif(30, True), fill=tone)
        y += 46
    y += 26
    for i, row, lines, right, right_w in blocks:
        winner = bool(row.get("winner"))
        main = GOLD if winner else BONE
        if winner:
            cy = y + 20
            draw.polygon([(MARGIN + 2, cy - 9), (MARGIN + 2, cy + 9), (MARGIN + 18, cy)], fill=GOLD)
        draw.text((MARGIN + 24, y), "{}.".format(i + 1), font=num_f,
                  fill=GOLD if winner else RED_HI)
        for j, ln in enumerate(lines):
            draw.text((MARGIN + 56, y + j * 44), ln, font=lab_f, fill=main)
        rx = MARGIN + CONTENT_W - right_w
        if row.get("tag"):
            draw.text((rx, y + 6), str(row["tag"]), font=tag_f, fill=GOLD)
            rx += probe.textlength(str(row["tag"]), font=tag_f) + 18
        draw.text((rx, y + 4), right, font=cnt_f, fill=main)
        bar_y = y + len(lines) * 44 + 6
        frac = max(0.0, min(1.0, (row.get("pct") or 0) / 100.0))
        bar(draw, MARGIN + 56, bar_y, CONTENT_W - 56, frac, h=16,
            color=BAR_GOLD if winner else RED_HI)
        y = bar_y + 38
    if data.get("footLine"):
        draw.text((MARGIN, y + 6), str(data["footLine"]), font=_sans(24), fill=DIM)
    return to_png(img)


def render_help_banner(data):
    """/help banner: the picture above the tappable command list.
    Brand canvas and the word Help, nothing else."""
    img, draw = base_canvas(height=330)
    big_name(img, draw, "Help")
    draw.text((MARGIN, 220), "Bot commands and guides",
              font=_serif(34), fill=DIM)
    return to_png(img)


POSTER_W = 1000
INK = (34, 25, 17)
PARCH = (219, 193, 145)

# Poster variants (drafts for the owner's pick, 2026-11-01). Classic is
# the approved draft; the rest vary paper, ink, and layout.
POSTER_VARIANTS = {
    "classic": dict(base=PARCH, noise=0.10, stains=26, burn=120,
                    ink=INK, accent=(107, 14, 14), frame_w=6, screws=True,
                    wanted_red=False, full=False),
    "dark": dict(base=(168, 138, 96), noise=0.14, stains=34, burn=175,
                 ink=(26, 18, 12), accent=(224, 73, 47), frame_w=6,
                 screws=True, wanted_red=False, full=False),
    "zamorak": dict(base=PARCH, noise=0.10, stains=26, burn=120,
                    ink=INK, accent=(107, 14, 14), frame_w=7, screws=True,
                    wanted_red=True, full=False),
    "clean": dict(base=(233, 211, 169), noise=0.05, stains=8, burn=42,
                  ink=(40, 32, 22), accent=(107, 14, 14), frame_w=3,
                  screws=False, wanted_red=False, full=False),
    "full": dict(base=PARCH, noise=0.10, stains=26, burn=120,
                 ink=INK, accent=(107, 14, 14), frame_w=6, screws=True,
                 wanted_red=False, full=True),
    "v3": dict(base=(206, 168, 110), noise=0.10, stains=14, burn=210,
               ink=(43, 33, 22), accent=(107, 14, 14), frame_w=3,
               screws=False, wanted_red=False, full=False, v3=True),
}


def _western(size):
    """Rye, the western slab face (Google Fonts, OFL). Falls back to
    serif bold when the asset is missing."""
    path = os.path.join(ASSETS, "Rye-Regular.ttf")
    if os.path.exists(path):
        return _load_font(path, size)
    return _serif(size, bold=True)


def _parchment(w, h, cfg):
    """Procedural aged paper: grain, stains, speckles, burnt edges.
    Seeded so every contract poster shares the same sheet of paper."""
    import random
    from PIL import Image, ImageDraw, ImageFilter
    rnd = random.Random(20261101)
    base = Image.new("RGB", (w, h), cfg["base"])
    noise = Image.effect_noise((w, h), 22).convert("RGB")
    img = Image.blend(base, noise, cfg["noise"])
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    tones = [(176, 142, 92), (198, 166, 112), (160, 124, 76)]
    if cfg["base"] != PARCH:
        tones = [(128, 100, 62), (148, 118, 74), (112, 86, 52)]
    for _ in range(cfg["stains"]):
        cx, cy = rnd.randint(-60, w), rnd.randint(-60, h)
        r = rnd.randint(40, 190)
        ld.ellipse([cx - r, cy - r, cx + r, cy + r],
                   fill=rnd.choice(tones) + (rnd.randint(10, 26),))
    layer = layer.filter(ImageFilter.GaussianBlur(28))
    img = Image.alpha_composite(img.convert("RGBA"), layer)
    edge = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ed = ImageDraw.Draw(edge)
    for i in range(46):
        a = int(cfg["burn"] * (1 - i / 46) ** 2)
        ed.rectangle([i, i, w - 1 - i, h - 1 - i], outline=(96, 62, 30, a))
    edge = edge.filter(ImageFilter.GaussianBlur(12))
    img = Image.alpha_composite(img, edge).convert("RGB")
    sp = ImageDraw.Draw(img)
    for _ in range(240):
        sp.point((rnd.randint(0, w - 1), rnd.randint(0, h - 1)),
                 fill=(150, 118, 74))
    return img


def _star(draw, cx, cy, r, fill):
    import math
    pts = []
    for i in range(10):
        ang = -math.pi / 2 + i * math.pi / 5
        rad = r if i % 2 == 0 else r * 0.45
        pts.append((cx + rad * math.cos(ang), cy + rad * math.sin(ang)))
    draw.polygon(pts, fill=fill)


_SEAL_CACHE = None


def _seal_img():
    """The wax seal photo (the owner's pick, 2026-11-01), loaded once."""
    global _SEAL_CACHE
    if _SEAL_CACHE is None:
        path = os.path.join(ASSETS, "wax-seal.png")
        try:
            from PIL import Image
            _SEAL_CACHE = Image.open(path).convert("RGBA")
        except Exception:
            _SEAL_CACHE = False
    return _SEAL_CACHE or None


def _poster_stamp(draw_img, cx, cy, status, accent):
    """Status stamp across the art frame, shrunk to fit the canvas."""
    from PIL import Image, ImageDraw
    draw = ImageDraw.Draw(draw_img)
    sf = _shrink(status.upper(), _western, 64, 800)
    tw = draw.textlength(status.upper(), font=sf)
    layer = Image.new("RGBA", (int(tw) + 90, 130), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    ld.rectangle([6, 18, layer.width - 6, 112], outline=accent, width=5)
    ld.text((layer.width / 2, 65), status.upper(), font=sf, fill=accent,
            anchor="mm")
    layer = layer.rotate(-4, expand=True, resample=Image.BICUBIC)
    draw_img.paste(layer, (cx - layer.width // 2, cy - layer.height // 2),
                   layer)


def _poster_raw(data):
    """The poster's subject picture(s): the images list when the
    payload carries one (a set contract shows its whole set), else
    the single image."""
    return data.get("images") or data.get("image")


def _fit_art(art, max_w, max_h):
    """Fit art inside max_w x max_h, growing it as well as shrinking
    it. Image.thumbnail() only ever shrinks, which is how a 28x24
    inventory icon landed as a speck in the middle of a 700x370
    poster frame (the owner's catch, Dec 28, 2026). Icon-sized
    sources grow by whole steps with NEAREST so the pixel art stays
    crisp; larger art scales smoothly with LANCZOS either way."""
    from PIL import Image
    if art.width < 1 or art.height < 1 or max_w < 1 or max_h < 1:
        return art
    scale = min(max_w / art.width, max_h / art.height)
    if 0.99 < scale < 1.01:
        return art
    if scale > 1 and max(art.width, art.height) <= 64:
        step = max(1, int(scale))
        return art.resize((art.width * step, art.height * step),
                          Image.NEAREST)
    return art.resize((max(1, round(art.width * scale)),
                       max(1, round(art.height * scale))),
                      Image.LANCZOS)


def _paste_art_cells(img, box, raw, pad):
    """Paste the poster's subject picture(s) into the frame box.
    raw is one base64 picture or a list of them: a set contract
    (one that pays on any of a set) shows its whole set side by
    side, each picture fitted to its own cell of the frame.
    No shadow is added under the art: the source pictures carry
    no ground shadow of their own, and the owner's ruling
    (Dec 28, 2026) is that the poster shows the art as it is.
    Returns True when at least one picture landed."""
    from PIL import Image
    fx0, fy0, fx1, fy1 = box
    raws = raw if isinstance(raw, (list, tuple)) else ([raw] if raw else [])
    arts = []
    for r in raws:
        if not r:
            continue
        try:
            arts.append(Image.open(io.BytesIO(base64.b64decode(r))).convert("RGBA"))
        except Exception:
            continue
    if not arts:
        return False
    inner_w = fx1 - fx0 - 2 * pad
    inner_h = fy1 - fy0 - 2 * pad
    gap = 12 if len(arts) > 1 else 0
    cell_w = (inner_w - gap * (len(arts) - 1)) // len(arts)
    for i, art in enumerate(arts):
        art = _fit_art(art, cell_w, inner_h)
        ax = fx0 + pad + i * (cell_w + gap) + (cell_w - art.width) // 2
        ay = fy0 + pad + (inner_h - art.height) // 2
        img.paste(art, (ax, ay), art)
    return True


def _poster_art(img, draw, box, raw, ink):
    """Frame + centered item art, no added shadow. raw is one
    base64 picture or a list of them (a set contract shows its
    whole set, side by side). Returns a fresh draw object (paste
    invalidates the old one)."""
    from PIL import ImageDraw
    fx0, fy0, fx1, fy1 = box
    draw.rectangle([fx0, fy0, fx1, fy1], outline=ink, width=3)
    if raw:
        try:
            if _paste_art_cells(img, box, raw, 18):
                draw = ImageDraw.Draw(img)
        except Exception:
            pass
    return draw


def _poster_seal(img, cxp, cyp, size):
    from PIL import Image, ImageFilter
    seal = _seal_img()
    if seal is None:
        return
    try:
        s = seal.resize((size, size), Image.LANCZOS)
        sh = Image.new("RGBA", s.size, (25, 10, 5, 0))
        sh.paste((25, 10, 5, 150), (0, 0), s.split()[3])
        sh = sh.filter(ImageFilter.GaussianBlur(5))
        img.paste(sh, (cxp - size // 2 + 3, cyp - size // 2 + 4), sh)
        img.paste(s, (cxp - size // 2, cyp - size // 2), s)
    except Exception:
        pass


def _poster_divider(draw, dy, ink, accent, cx=500):
    draw.line([190, dy, 452, dy], fill=ink, width=2)
    draw.line([548, dy, 810, dy], fill=ink, width=2)
    draw.polygon([(cx, dy - 11), (cx + 13, dy), (cx, dy + 11),
                  (cx - 13, dy)], fill=accent)


def _render_bounty_standard(data, cfg):
    """Standard bounty poster (Easy/Medium/Hard; the owner approved
    2026-11-01): WANTED, item name, Source, paired dividers around
    the art, REWARD with the title at hero size, the two fact lines,
    issuer foot line with the wax seal. 1000x1240."""
    from PIL import ImageDraw
    W, H = 1000, 1240
    ink, accent = cfg["ink"], cfg["accent"]
    img = _parchment(W, H, cfg)
    draw = ImageDraw.Draw(img)
    cx = W // 2
    draw.rectangle([26, 26, W - 26, H - 26], outline=ink, width=3)
    draw.rectangle([40, 40, W - 40, H - 40], outline=accent, width=2)
    wf = _shrink("WANTED", _western, 150, 840)
    draw.text((cx, 54), "WANTED", font=wf, fill=ink, anchor="ma")
    name = str(data.get("target") or "Unknown target").upper()
    nf = _shrink(name, _western, 68, 820)
    draw.text((cx, 238), name, font=nf, fill=ink, anchor="ma")
    location = str(data.get("location") or "")
    if location:
        draw.text((cx, 326), f"Source: {location}", font=_sans(30),
                  fill=(74, 58, 40), anchor="ma")
    _poster_divider(draw, 380, ink, accent)
    draw = _poster_art(img, draw, (150, 406, 850, 776),
                       _poster_raw(data), ink)
    _poster_divider(draw, 806, ink, accent)
    draw.text((cx, 830), "REWARD", font=_western(44), fill=ink, anchor="ma")
    title = str(data.get("rewardTitle") or "")
    if title:
        tf = _shrink(title, _display, 96, 840)
        draw.text((cx, 884), title, font=tf, fill=accent, anchor="ma")
    word = str(data.get("hunterWord") or
               ("skiller" if data.get("lane") == "Skilling" else "hunter"))
    draw.text((cx, 1004), f"First {word} back with the drop takes the title.",
              font=_shrink(f"First {word} back with the drop takes the title.",
                           lambda s: _serif(s), 27, 820),
              fill=ink, anchor="ma")
    draw.text((cx, 1040), "Drops from before this posting do not count.",
              font=_serif(27), fill=ink, anchor="ma")
    draw.line([70, 1096, 930, 1096], fill=ink, width=2)
    posted = str(data.get("postedText") or "")
    issuer = ("By order of the Oath Forsaken, posted " + posted + "."
              if posted else "By order of the Oath Forsaken.")
    draw.text((78, 1112), issuer, font=_serif(25), fill=(74, 58, 40),
              anchor="la")
    status = str(data.get("statusText") or "")
    if status:
        _poster_stamp(img, cx, 591, status, accent)
    _poster_seal(img, 842, 1140, 120)
    return img


def _render_bounty_extreme(data, cfg):
    """Extreme bounty poster (Owner approved 2026-11-01): a
    proclamation letter. Seal at the top, 'By order of the Oath
    Forsaken:', the clan seeks the target, the same two fact lines
    as the standard poster, the art, the reward title at hero size,
    the posted date. 1000x1240."""
    from PIL import ImageDraw
    W, H = 1000, 1240
    ink, accent = cfg["ink"], cfg["accent"]
    img = _parchment(W, H, cfg)
    draw = ImageDraw.Draw(img)
    cx = W // 2
    draw.rectangle([26, 26, W - 26, H - 26], outline=ink, width=3)
    draw.rectangle([40, 40, W - 40, H - 40], outline=accent, width=2)
    _poster_seal(img, cx, 150, 120)
    draw = ImageDraw.Draw(img)
    heading = "By order of the Oath Forsaken:"
    hf = _shrink(heading, _display, 56, 840)
    draw.text((cx, 236), heading, font=hf, fill=ink, anchor="ma")
    target = str(data.get("target") or "Unknown target")
    location = str(data.get("location") or "")
    word = str(data.get("hunterWord") or
               ("skiller" if data.get("lane") == "Skilling" else "hunter"))
    lines = [
        (f"To all able {word}s of the clan.", 0, False),
        ("The clan seeks:", 30, False),
        (target, 0, True),
    ]
    if location:
        lines.append((f"Its source is {location}.", 0, False))
    lines += [
        (f"First {word} back with the drop takes the title.", 30, False),
        ("Drops from before this posting do not count.", 0, False),
    ]
    y = 330
    for text, gap, bold in lines:
        y += gap
        fn = (lambda s, b=bold: _serif(s, b))
        draw.text((cx, y), text, font=_shrink(text, fn, 33 if bold else 31, 800),
                  fill=ink, anchor="ma")
        y += 46
    fy0 = y + 24
    fy1 = fy0 + 230
    draw = _poster_art(img, draw, (250, fy0, 750, fy1),
                       _poster_raw(data), ink)
    draw.text((cx, fy1 + 26), "The reward:", font=_serif(28), fill=ink,
              anchor="ma")
    title = str(data.get("rewardTitle") or "")
    if title:
        tf = _shrink(title, _display, 84, 820)
        draw.text((cx, fy1 + 66), title, font=tf, fill=accent, anchor="ma")
    posted = str(data.get("postedText") or "")
    if posted:
        draw.text((cx, fy1 + 184), f"Posted {posted}.", font=_serif(25),
                  fill=(74, 58, 40), anchor="ma")
    status = str(data.get("statusText") or "")
    if status:
        _poster_stamp(img, cx, (fy0 + fy1) // 2, status, accent)
    return img


def render_bounty(data):
    """Bounty contract as a true wanted poster (the owner's reference,
    2026-11-01): aged parchment, WANTED in a western slab face, the
    in-game item image in the framed box, REWARD along the bottom.
    Portrait. Payload: {target, location, tier, lane, rewardTitle,
    daysLeft, proofText, hunters (optional), variant (optional),
    image: base64 PNG or null, images: [base64 PNG, ...] for a set
    contract (the whole set, side by side in the frame)}
    """
    from PIL import Image, ImageDraw
    cfg = POSTER_VARIANTS.get(str(data.get("variant") or "v3"),
                              POSTER_VARIANTS["v3"])
    if cfg.get("v3"):
        if str(data.get("tier") or "").lower() == "extreme":
            return to_png(_render_bounty_extreme(data, cfg))
        return to_png(_render_bounty_standard(data, cfg))
    ink, accent = cfg["ink"], cfg["accent"]
    height = 1500 if cfg["full"] else 1350
    img = _parchment(POSTER_W, height, cfg)
    draw = ImageDraw.Draw(img)
    cx = POSTER_W // 2
    if cfg["screws"]:
        for sx, sy in ((52, 52), (POSTER_W - 52, 52),
                       (52, height - 52), (POSTER_W - 52, height - 52)):
            draw.ellipse([sx - 17, sy - 17, sx + 17, sy + 17],
                         fill=(74, 66, 58), outline=(40, 34, 28), width=3)
            draw.line([sx - 10, sy + 4, sx + 10, sy - 4],
                      fill=(30, 26, 22), width=4)

    wf = _shrink("WANTED", _western, 190, 860)
    draw.text((cx, 54), "WANTED", font=wf,
              fill=accent if cfg["wanted_red"] else ink, anchor="ma")

    name = str(data.get("target") or "Unknown target").upper()
    nf = _shrink(name, _western, 64, 790)
    nw = draw.textlength(name, font=nf)
    draw.text((cx, 272), name, font=nf, fill=ink, anchor="ma")
    star_fill = accent if cfg["wanted_red"] else ink
    _star(draw, cx - nw / 2 - 46, 272 + 30, 15, star_fill)
    _star(draw, cx + nw / 2 + 46, 272 + 30, 15, star_fill)
    location = str(data.get("location") or "")
    if location and not cfg["full"]:
        draw.text((cx, 348), location, font=_sans(30), fill=(74, 58, 40),
                  anchor="ma")

    fx0, fy0, fx1, fy1 = 128, 404, POSTER_W - 128, 1006
    draw.rectangle([fx0, fy0, fx1, fy1],
                   outline=accent if cfg["wanted_red"] else ink,
                   width=cfg["frame_w"])
    raw = _poster_raw(data)
    if raw:
        try:
            if _paste_art_cells(img, (fx0, fy0, fx1, fy1), raw, 28):
                draw = ImageDraw.Draw(img)
        except Exception:
            pass

    bits = []
    if data.get("tier"):
        bits.append(str(data["tier"]).upper())
    if data.get("lane"):
        bits.append(str(data["lane"]).upper() + " LANE")
    days = data.get("daysLeft")
    if days is not None:
        bits.append(f"{days} DAY{'S' if days != 1 else ''} LEFT")
    hunters = data.get("hunters")
    if hunters is not None:
        bits.append(f"{hunters} HUNTER{'S' if hunters != 1 else ''}")
    proof = str(data.get("proofText") or "")
    title = str(data.get("rewardTitle") or "")

    if cfg["full"]:
        # Ruled details block between the frame and the reward, the
        # way real posters list the crimes under the picture.
        draw.line([fx0, 1032, fx1, 1032], fill=ink, width=2)
        if location:
            draw.text((cx, 1048), "LAST SEEN: " + location.upper(),
                      font=_serif(32, True), fill=ink, anchor="ma")
        if bits:
            draw.text((cx, 1098), " · ".join(bits), font=_sans(28, True),
                      fill=ink, anchor="ma")
        if proof:
            draw.text((cx, 1144), proof, font=_sans(26), fill=(74, 58, 40),
                      anchor="ma")
        draw.line([fx0, 1196, fx1, 1196], fill=ink, width=2)
        draw.text((cx, 1224), "REWARD", font=_western(56), fill=ink,
                  anchor="ma")
        tf = _shrink(title, _western, 74, 840)
        draw.text((cx, 1294), title, font=tf, fill=accent, anchor="ma")
        bf = _display(24)
        bw = draw.textlength("OATH FORSAKEN", font=bf)
        draw.text((cx - bw / 2, 1420), "OATH ", font=bf, fill=(74, 58, 40))
        draw.text((cx - bw / 2 + draw.textlength("OATH ", font=bf), 1420),
                  "FORSAKEN", font=bf, fill=accent)
    else:
        draw.text((cx, 1024), "REWARD", font=_western(56), fill=ink,
                  anchor="ma")
        tf = _shrink(title, _western, 74, 840)
        draw.text((cx, 1106), title, font=tf, fill=accent, anchor="ma")
        badges = data.get("badges") or []
        notes = data.get("noteLines") or []
        bottom = data.get("bottomLine") or None
        if bottom and not data.get("statusText"):
            # Single-line bottom (round 3): badges, then one line.
            # kind 'rule' = red bold sans; 'voice' = serif ink.
            if badges:
                bf2 = _sans(26, True)
                widths = [draw.textlength(b, font=bf2) + 36 for b in badges]
                total = sum(widths) + 16 * (len(badges) - 1)
                bx = cx - total / 2
                for b, bw in zip(badges, widths):
                    draw.rectangle([bx, 1196, bx + bw, 1242], outline=ink, width=2)
                    draw.text((bx + bw / 2, 1219), b, font=bf2, fill=ink, anchor="mm")
                    bx += bw + 16
            if bottom.get("kind") == "rule":
                draw.text((cx, 1272), str(bottom.get("text") or ""),
                          font=_sans(28, True), fill=accent, anchor="ma")
            else:
                draw.text((cx, 1268), str(bottom.get("text") or ""),
                          font=_serif(32, True), fill=ink, anchor="ma")
            badges, notes = [], []
        if badges or notes:
            # Clarity layout (draft): facts as bordered badges, then
            # plain note lines. First note is the flavor line (serif),
            # the second the hard rule (red, bold), the rest small.
            if badges:
                bf2 = _sans(26, True)
                widths = [draw.textlength(b, font=bf2) + 36 for b in badges]
                total = sum(widths) + 16 * (len(badges) - 1)
                bx = cx - total / 2
                for b, bw in zip(badges, widths):
                    draw.rectangle([bx, 1188, bx + bw, 1234], outline=ink, width=2)
                    draw.text((bx + bw / 2, 1211), b, font=bf2, fill=ink, anchor="mm")
                    bx += bw + 16
            ny = 1252
            for i, line in enumerate(notes[:3]):
                if i == 0:
                    draw.text((cx, ny), line, font=_serif(30, True), fill=ink, anchor="ma")
                    ny += 38
                elif i == 1:
                    draw.text((cx, ny), line, font=_sans(26, True), fill=accent, anchor="ma")
                    ny += 34
                else:
                    draw.text((cx, ny), line, font=_sans(24), fill=(74, 58, 40), anchor="ma")
                    ny += 32
        status = str(data.get("statusText") or "")
        if status:
            # Rotated stamp across the bottom strip, like ink hit
            # with a rubber stamp after the fact.
            from PIL import Image as _Img
            layer = _Img.new("RGBA", (POSTER_W, 120), (0, 0, 0, 0))
            ld = ImageDraw.Draw(layer)
            sf = _shrink(status.upper(), _western, 48, 820)
            ld.text((cx, 60), status.upper(), font=sf, fill=accent + (255,),
                    anchor="mm")
            layer = layer.rotate(-4, resample=_Img.BICUBIC)
            img.paste(layer, (0, 1170), layer)
        elif not (badges or notes or bottom):
            if bits:
                draw.text((cx, 1224), " · ".join(bits), font=_sans(30, True),
                          fill=ink, anchor="ma")
            if proof:
                draw.text((cx, 1272), proof, font=_sans(27),
                          fill=(74, 58, 40), anchor="ma")
    return to_png(img)


def render_skill(data):
    """Solo single-skill card: one player, one skill big, its
    collection log sections underneath as icon tile strips (the
    compare inspect's sections for one player). Tiles carry
    level, XP, clan rank."""
    secs = data.get("sections") or []
    pets = data.get("pets") or []

    def section_h(s):
        items = s.get("items") or []
        h = 46 + ((len(items) + 9) // 10) * 92
        if s.get("luckLine"):
            h += 36
        return h + 16

    sec_total = sum(section_h(s) for s in secs) if secs else 30
    height = 470 + 72 * len(pets) + sec_total + 24
    img, draw = base_canvas(height=height)
    big_name(img, draw, str(data.get("rsn") or ""),
             badge=_badge_img(data.get("badge")))
    subject(draw, str(data.get("skillName") or ""))
    icon = skill_icon(data.get("skillKey"), 84)
    if icon is not None:
        img.paste(icon, (600, 208), icon)
    tiles = []
    lvl = data.get("level")
    if isinstance(lvl, (int, float)):
        tiles.append(("{:,}".format(int(lvl)), "Level"))
    xp = data.get("xp")
    if isinstance(xp, (int, float)):
        tiles.append(("{:,}".format(int(xp)), "XP"))
    rank = data.get("rank")
    if rank:
        tiles.append(("#{:,}".format(int(rank)), "Clan rank"))
    if tiles:
        tw = (CONTENT_W - (len(tiles) - 1) * 14) // len(tiles)
        for i, (value, label) in enumerate(tiles):
            _e2_tile(draw, MARGIN + i * (tw + 14), 322, tw, 112, value, label)
    y = 470
    odraw = _ID.Draw(img, "RGBA")
    pf = _sans(25, True)
    for pet in pets:
        has = bool(pet.get("has"))
        px, py = MARGIN, y + 4
        if has:
            odraw.rounded_rectangle([px, py, px + 64, py + 52],
                                    radius=6, fill=PLATE + (255,),
                                    outline=OWNED_EDGE + (255,), width=2)
            if pet.get("icon"):
                _paste_item_icon(img, draw, px + 32, py + 26, 40,
                                 pet["icon"])
        else:
            odraw.rounded_rectangle([px, py, px + 64, py + 52],
                                    radius=6, fill=DARK_PLATE + (255,),
                                    outline=DARK_EDGE + (255,), width=1)
            dim = _dim_icon(pet.get("icon"), 40)
            if dim is not None:
                img.paste(dim, (px + 12, py + 6), dim)
        draw.text((MARGIN + 80, y + 15), str(pet.get("name") or "Pet"),
                  font=pf, fill=BONE if has else DIM)
        y += 72
    if not secs and not data.get("noSections"):
        draw.text((MARGIN, y), "No collection log synced",
                  font=_sans(25, True), fill=DIM)
        y += 36
    cf = _sans(25, True)
    for s in secs:
        draw.text((MARGIN, y), str(s.get("title") or ""),
                  font=_sans(28, True), fill=BONE)
        ct = "{:,} / {:,}".format(int(s.get("got") or 0),
                                  int(s.get("total") or 0))
        draw.text((MARGIN + CONTENT_W - draw.textlength(ct, font=cf),
                   y + 2), ct, font=cf, fill=DIM)
        y += 46
        y = _full_strip(img, draw, MARGIN, y, s.get("items") or [])
        if s.get("luckLine"):
            draw.text((MARGIN, y), str(s["luckLine"]),
                      font=_sans(25, True), fill=DIM)
            y += 36
        y += 16
    return to_png(img)


def render_dry_list(data):
    """/dry on a name alone: the player's most dry drops
    overall or in one collection log section, worst first.
    Each row wears the luck tile (dim icon on the dark plate,
    ordinal under it, box tinted by the percentile) with the
    dryness figure beside the set convention."""
    rows = data.get("rows") or []
    cat = str(data.get("cat") or "all")
    subject_line = "Driest items" if cat == "all" else "Driest items: {}".format(cat)
    subs = {
        "all": "The drops this account is driest on, worst first.",
        "Uniques": "The important drops this account is driest on, worst first.",
        "Bosses": "Boss drops this account is driest on, worst first.",
        "Clues": "Clue drops this account is driest on, worst first.",
        "Minigames": "Minigame drops this account is driest on, worst first.",
        "Other": "Other drops this account is driest on, worst first.",
    }
    row_h = 98
    h = 336 + max(1, len(rows)) * row_h + 24
    img, draw = base_canvas(height=h)
    big_name(img, draw, str(data.get("rsn") or ""),
             badge=_badge_img(data.get("badge")), word=data.get("badgeWord"))
    draw = _ID.Draw(img)
    subject(draw, subject_line)
    draw.text((MARGIN, 290), subs.get(cat, subs["all"]),
              font=_serif(25), fill=DIM)
    y = 336
    if not rows:
        draw.text((MARGIN, y + 20), "Nothing scored here yet.",
                  font=_serif(28), fill=DIM)
    for i, e in enumerate(rows):
        score = int(e.get("score") or 0)
        fill = _score_rgb(score)
        odraw = _ID.Draw(img, "RGBA")
        odraw.rounded_rectangle([MARGIN, y + 4, MARGIN + 80, y + 92],
                                radius=8, fill=fill + (165,),
                                outline=fill + (255,), width=2)
        draw = _ID.Draw(img)
        draw.rounded_rectangle([MARGIN + 14, y + 10, MARGIN + 66, y + 54],
                               radius=5, fill=DARK_PLATE, outline=DARK_EDGE, width=1)
        if e.get("icon"):
            dim = _dim_icon(e["icon"], 38)
            if dim is not None:
                img.paste(dim, (MARGIN + 21, y + 13), dim)
                draw = _ID.Draw(img)
        ord_txt = "{}{}".format(score, _ordinal(score))
        of = _sans(25, True)
        draw.text((MARGIN + (80 - draw.textlength(ord_txt, font=of)) / 2, y + 58),
                  ord_txt, font=of, fill=_score_rgb(score, text=True))
        rank = "{}.".format(i + 1)
        draw.text((MARGIN + 96, y + 12), rank, font=_serif(30, True), fill=(122, 128, 150))
        nx = MARGIN + 96 + draw.textlength("10. ", font=_serif(30, True))
        iname = str(e.get("name") or "")
        rate_txt = "({})".format(e["rateText"]) if e.get("rateText") else ""
        rate_w = draw.textlength(rate_txt, font=_serif(25)) + 12 if rate_txt else 0
        _inf = _shrink(iname, _serif, 32, max(120, 330 - rate_w), floor=26)
        draw.text((nx, y + 10), iname, font=_inf, fill=BONE)
        if rate_txt:
            draw.text((nx + draw.textlength(iname, font=_inf) + 12, y + 15),
                      rate_txt, font=_serif(25), fill=DIM)
        sub = str(e.get("page") or "")
        if e.get("kc"):
            kc_txt = "{:,} KC".format(int(e["kc"]))
            sub = "{}  ·  {}".format(sub, kc_txt) if sub else kc_txt
        if e.get("pieces"):
            sub = "{}  ·  {} pieces".format(sub, e["pieces"]) if sub else "{} pieces".format(e["pieces"])
        if sub:
            draw.text((nx, y + 54), sub, font=_serif(25), fill=DIM)
        dtxt = "{}% would have this by now".format(e["dryness"] if isinstance(e.get("dryness"), (int, float)) else max(0, 100 - 2 * score))
        df = _serif(25)
        draw.text((MARGIN + CONTENT_W - draw.textlength(dtxt, font=df), y + 32),
                  dtxt, font=df, fill=_score_rgb(score, text=True))
        y += row_h
        if i < len(rows) - 1:
            draw.line([MARGIN, y - 3, MARGIN + CONTENT_W, y - 3], fill=(42, 51, 80), width=1)
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


# Spec weapon presentation for the team board: category order and
# short labels, the same set the find-a-team board has always shown.
TEAM_SPEC_LABELS = {
    "bgs": "BGS", "dwh": "DWH", "eldermaul": "ELDER MAUL",
    "tonalztics": "TONALZTICS", "accursed": "ACCURSED",
    "emberlight": "EMBERLIGHT", "crystalhalberd": "C HALBERD",
    "eyeofayak": "EYE OF AYAK", "soulflame": "SOULFLAME", "zcb": "ZCB",
    "voidwaker": "VOIDWAKER", "dragonclaws": "D CLAWS",
    "burningclaws": "B CLAWS", "webweaver": "WEBWEAVER",
    "crimsonkisten": "KISTEN", "sgs": "SGS", "zgs": "ZGS",
    "dinhs": "DINH'S",
}
TEAM_SPEC_CATS = [
    ("DEFENSE LOWERING", ["bgs", "dwh", "eldermaul", "tonalztics",
                          "accursed", "crystalhalberd", "emberlight",
                          "eyeofayak"]),
    ("OFFENSIVE", ["soulflame", "zcb", "voidwaker", "dragonclaws",
                   "burningclaws", "webweaver", "crimsonkisten"]),
    ("UTILITY", ["sgs", "zgs", "dinhs"]),
]
TEAM_GRAY = (120, 120, 120)
TEAM_MAX_ROWS = 12


def _paste_centered(img, raw, cx, cy, size):
    """Paste a base64 icon centered on (cx, cy), scaled so its longer
    side is `size`. Missing or bad icons draw nothing."""
    icon = _badge_img(raw)
    if icon is None:
        return
    from PIL import Image
    s = size / max(icon.width, icon.height)
    icon = icon.resize((max(1, round(icon.width * s)),
                        max(1, round(icon.height * s))), Image.NEAREST)
    img.paste(icon, (round(cx - icon.width / 2), round(cy - icon.height / 2)),
              icon)


def render_team_board(data):
    """Find-a-team board: one row per member (badge, RSN, combat stats
    or a single skill level, activity KC, clog count) with spec weapon
    groups under each member. Geometry follows the approved draft:
    58px member line, 118px per spec group, 14px member padding."""
    rows_in = data.get("rows") or []
    extra = int(data.get("extraCount") or 0)
    shown = rows_in[:TEAM_MAX_ROWS]
    compact = bool(data.get("compact"))
    columns = [str(c) for c in (data.get("columns") or [])]
    kc_cols = data.get("kcColumns") or []
    clog_col = bool(data.get("clogColumn"))
    stat_icons = data.get("statIcons") or {}
    spec_icons = data.get("specIcons") or {}

    def groups_for(specs):
        out = []
        for cat, ids in TEAM_SPEC_CATS:
            have = [s for s in ids if s in (specs or [])]
            if have:
                out.append((cat, have))
        return out

    ROW1_H, GROUP_H, PAD = 58, 124, 14
    cat_f, lab_f = _sans(25, True), _sans(25, True)
    _probe = base_canvas(height=10, panel=False)[1]
    SPEC_X0 = MARGIN + 44
    SPEC_RIGHT = W - MARGIN

    def spec_blocks(r):
        """The member's weapon groups as side-by-side blocks that
        flow onto a second strip only when the width runs out:
        [[(cat, ids, block_w), ...] per strip]."""
        strips, cur, x = [], [], SPEC_X0
        for cat, ids in groups_for(r.get("specs")):
            iw = [max(72, _probe.textlength(TEAM_SPEC_LABELS.get(sid, sid.upper()), font=lab_f) + 18)
                  for sid in ids]
            bw = max(sum(iw), _probe.textlength(cat, font=cat_f))
            if cur and x + bw > SPEC_RIGHT:
                strips.append(cur)
                cur, x = [], SPEC_X0
            cur.append((cat, ids, iw, bw))
            x += bw + 36
        if cur:
            strips.append(cur)
        return strips

    def member_h(r):
        if compact:
            return ROW1_H + PAD
        return ROW1_H + len(spec_blocks(r)) * GROUP_H + PAD

    height = 236 + sum(member_h(r) for r in shown) + (52 if extra > 0 else 30)
    img, draw = base_canvas(height=height, panel=False)

    title = str(data.get("title") or "Team")
    draw.text((MARGIN, 102), title, font=_display(58), fill=RED_HI)
    cnt = "{} in team".format(int(data.get("memberCount") or len(rows_in)))
    cf = _serif(27)
    draw.text((W - MARGIN - draw.textlength(cnt, font=cf), 122), cnt,
              font=cf, fill=DIM)

    STAT_X0, COL_W = 400, 62
    stats_end = STAT_X0 + COL_W * max(1, len(columns))
    right = W - MARGIN
    clog_w = 118 if clog_col else 0
    kc_end = right - clog_w
    kc_cxs = []
    if kc_cols:
        w_each = (kc_end - stats_end) / len(kc_cols)
        kc_cxs = [stats_end + w_each * (i + 0.5) for i in range(len(kc_cols))]
    clog_cx = right - clog_w / 2 if clog_col else None

    hy = 196
    for i, c in enumerate(columns):
        _paste_centered(img, stat_icons.get(c),
                        STAT_X0 + COL_W * i + COL_W / 2, hy, 38)
    hf = _serif(26, True)
    for i, col in enumerate(kc_cols):
        cx = kc_cxs[i]
        if col.get("icon"):
            _paste_centered(img, col["icon"], cx, hy, 44)
        else:
            lab = str(col.get("label") or "KC")
            f = _serif(24, True) if col.get("label") else hf
            draw.text((cx - draw.textlength(lab, font=f) / 2, hy - 13),
                      lab, font=f, fill=DIM)
    if clog_col:
        lab = "CLOG"
        draw.text((clog_cx - draw.textlength(lab, font=hf) / 2, hy - 13),
                  lab, font=hf, fill=DIM)
    draw.rectangle([MARGIN, 224, W - MARGIN, 227], fill=RED)

    name_f, stat_f = _serif(32, True), _serif(30)
    crowded = len(kc_cols) > 1 and clog_col
    kc_f = _serif(29 if crowded else 32, True)
    clog_f = _serif(25 if crowded else 27)

    y = 236
    for idx, r in enumerate(shown):
        stats = r.get("stats")
        has = isinstance(stats, list)
        tone = BONE if has else TEAM_GRAY
        _paste_centered(img, r.get("badge"), MARGIN + 18, y + 26, 36)
        name = str(r.get("name") or "member")
        if draw.textlength(name, font=name_f) > 316:
            while name and draw.textlength(name + "…", font=name_f) > 316:
                name = name[:-1]
            name += "…"
        draw.text((MARGIN + 44, y + 8), name, font=name_f, fill=tone)
        for i in range(len(columns)):
            cx = STAT_X0 + COL_W * i + COL_W / 2
            v = stats[i] if has and i < len(stats) else None
            t = str(int(v)) if isinstance(v, (int, float)) else "-"
            draw.text((cx - draw.textlength(t, font=stat_f) / 2, y + 10),
                      t, font=stat_f, fill=tone)
        kcs = r.get("kc") or []
        for i in range(len(kc_cols)):
            v = kcs[i] if i < len(kcs) else None
            t = "{:,}".format(int(v)) if isinstance(v, (int, float)) else "-"
            draw.text((kc_cxs[i] - draw.textlength(t, font=kc_f) / 2, y + 8),
                      t, font=kc_f, fill=tone)
        if clog_col:
            clog = r.get("clog")
            if clog:
                t = "{} / {}".format(int(clog.get("obtained") or 0),
                                     int(clog.get("total") or 0))
            else:
                t = "-"
            draw.text((clog_cx - draw.textlength(t, font=clog_f) / 2, y + 12),
                      t, font=clog_f, fill=(DIM if has else TEAM_GRAY))
        y += ROW1_H
        if not compact:
            for strip in spec_blocks(r):
                x = SPEC_X0
                for cat, ids, iw, bw in strip:
                    draw.text((x, y), cat, font=cat_f, fill=DIM)
                    gx = x
                    for sid, w_ in zip(ids, iw):
                        _paste_centered(img, spec_icons.get(sid), gx + w_ / 2,
                                        y + 62, 52)
                        lab = TEAM_SPEC_LABELS.get(sid, sid.upper())
                        draw.text((gx + w_ / 2, y + 92), lab, font=lab_f, fill=BONE,
                                  anchor="ma")
                        gx += w_
                    x += bw + 36
                y += GROUP_H
        y += PAD
        if idx < len(shown) - 1:
            draw.rectangle([MARGIN, y - 8, W - MARGIN, y - 7], fill=BAR_TRACK)
    if extra > 0:
        t = "+{} more".format(extra)
        f = _serif(26)
        draw.text(((W - draw.textlength(t, font=f)) / 2, y + 4), t,
                  font=f, fill=DIM)
    return to_png(img)


def render_profile(data):
    """Overview profile card (Nov 2026 design): identity tiles,
    rarity-colored completion bars, and the driest-item luck tile.
    For players the site does not track (the bot's RuneProfile-fed
    fallback); mirrors the website share card."""
    def num(v):
        return "{:,}".format(int(v)) if v is not None else None

    def pair(d):
        if not d or not d.get("total"):
            return None
        return (int(d.get("done") or 0), int(d.get("total") or 0))

    clues = data.get("cluesTotal")
    has_clues = clues is not None
    bars = []
    for label, d in (("Collection log", pair(data.get("clog"))),
                     ("Combat tasks", pair(data.get("combatTasks"))),
                     ("Quests", pair(data.get("quests"))),
                     ("Achievement diaries", pair(data.get("achievements"))),
                     ("Pets", pair(data.get("pets")))):
        if d:
            bars.append((label, d))
    if has_clues and data.get("skillsTotal") and data.get("n99") is not None:
        bars.append(("Skills at 99",
                     (int(data["n99"]), int(data["skillsTotal"]))))
    unit = data.get("luckUnit")

    tiles = [(num(data.get("totalLevel")), "Total level"),
             (num(data.get("totalXp")), "Total XP"),
             (num(data.get("combat")), "Combat"),
             (num(clues), "Clues completed") if has_clues
             else (num(data.get("n99")), "Skills at 99")]
    tiles = [(v, label) for v, label in tiles if v]
    tiles_y, tile_h, tgap = (340 if data.get("clan") else 330), 76, 12
    trows = (len(tiles) + 1) // 2
    tiles_end = tiles_y + trows * tile_h + max(0, trows - 1) * tgap
    bar_top = tiles_end + 26 if tiles else tiles_y
    height = bar_top + len(bars) * 70
    if unit:
        height += 6 + 40 + 118
    elif data.get("luckLine"):
        height += 6 + 36
    height += 36
    img, draw = base_canvas(height=height)
    big_name(img, draw, str(data.get("rsn") or ""), badge=_badge_img(data.get("badge")), word=data.get("badgeWord"))
    subject(draw, str(data.get("accountLabel") or "Profile"))
    clan = data.get("clan")
    if clan:
        draw.text((MARGIN, 292), "Clan: {}".format(clan),
                  font=_serif(25), fill=DIM)

    # Stat tiles: two to a row, value left and its label right on one
    # line so every label stands at the row size.
    colw = (CONTENT_W - tgap) // 2
    for i, (value, label) in enumerate(tiles):
        r, c = divmod(i, 2)
        last_alone = (i == len(tiles) - 1 and len(tiles) % 2 == 1)
        tx = MARGIN + (0 if last_alone else c * (colw + tgap))
        tw = CONTENT_W if last_alone else colw
        ty = tiles_y + r * (tile_h + tgap)
        draw.rectangle([tx, ty, tx + tw, ty + tile_h], fill=PANEL,
                       outline=LINE)
        draw.rectangle([tx, ty, tx + tw, ty + 4], fill=RED)
        lf = _sans(25)
        lw = draw.textlength(label, font=lf)
        vs = 44
        while vs > 28 and draw.textlength(value, font=_serif(vs, True)) > tw - lw - 44:
            vs -= 2
        vf = _serif(vs, True)
        draw.text((tx + 16, ty + 8 + (44 - vs) // 2 + 4), value, font=vf,
                  fill=BONE)
        draw.text((tx + tw - 16 - lw, ty + 30), label, font=lf, fill=DIM)

    y = bar_top
    for label, (done, total) in bars:
        pct = int(round(100 * done / total)) if total else 0
        # An empty collection log at 0 / total reads as "has nothing";
        # name the website's third state instead (ruling 2026-11-21).
        nodata = label == "Collection log" and done == 0
        val = "No data yet" if nodata else "{:,} / {:,}".format(done, total)
        y = _e1_prog_row(draw, y, label, val, pct, rarity_color(pct),
                         show_pct=not nodata)

    if unit:
        y += 6
        draw.text((MARGIN, y), "Driest item", font=_serif(25), fill=DIM)
        by = y + 40
        score = int(unit.get("score") or 0)
        fill = _score_rgb(score)
        odraw = _ID.Draw(img, "RGBA")
        box_w, box_h = 124, 118
        odraw.rounded_rectangle([MARGIN, by, MARGIN + box_w, by + box_h],
                                radius=9, fill=fill + (165,),
                                outline=fill + (255,), width=3)
        pw2, ph2 = 76, 62
        px, py = MARGIN + (box_w - pw2) // 2, by + 9
        odraw.rounded_rectangle([px, py, px + pw2, py + ph2], radius=6,
                                fill=DARK_PLATE + (255,),
                                outline=DARK_EDGE + (255,), width=1)
        dim = _dim_icon(unit.get("icon"), 52)
        if dim is not None:
            img.paste(dim, (MARGIN + (box_w - 52) // 2, by + 14), dim)
        txt = "{}{}".format(score, _ordinal(score))
        lf = _sans(25, True)
        tw = draw.textlength(txt, font=lf)
        draw.text((MARGIN + (box_w - tw) / 2, by + 80), txt, font=lf,
                  fill=_score_rgb(score, text=True))
        tx = MARGIN + box_w + 20
        nf = _serif(34)
        name = _e1_fit(str(unit.get("name") or ""), nf, CONTENT_W - box_w - 20)
        draw.text((tx, by + 16), name, font=nf, fill=BONE)
        draw.text((tx, by + 66),
                  "{}% would have this by now".format(unit.get("dryness")),
                  font=_serif(25), fill=_score_rgb(score, text=True))
    elif data.get("luckLine"):
        f = _serif(25)
        draw.text((MARGIN, y + 8), "Driest item:  ", font=f, fill=DIM)
        x = MARGIN + draw.textlength("Driest item:  ", font=f)
        draw.text((x, y + 8), _e1_fit(str(data["luckLine"]), f,
                                      CONTENT_W - (x - MARGIN)), font=f,
                  fill=BONE)
    return to_png(img)

def render_profile_band(data):
    """The rank band drawn into a finished profile card picture
    (Dec 26, 2026). The site share card file itself is never
    touched: the bot sends its own copy of the picture plus the
    band facts its tenure math computed, and this only draws.

    Placement: the band stands in its own strip cut into the
    picture just above the footer row, on every card the same.
    The approved sample put the band in the dead space under the
    Top boss line, but that space only exists on sparse cards: a
    full card (every completion row present) runs its content to
    within a few pixels of the footer, and a fixed in-card band
    would draw over the completion rows. So the picture is cut
    at a line verified empty (background and frame sides only),
    a strip is opened there, the footer and the frame's bottom
    shift down intact, and the band draws inside the strip in
    the share card's own palette and serif: a "Rank progress"
    row with the rung count at the right, a drawn bar under it
    (the Collection log bar's track and fill), and the next-rank
    line in red under the bar. nextLine null (the top rank)
    draws no third line. If the cut line is not empty on some
    future card layout, the picture returns unbanded rather
    than cut through content. Coordinates are the 1200x630
    share card's, scaled to whatever picture arrives."""
    from PIL import Image, ImageDraw
    raw = base64.b64decode(str(data.get("image") or ""))
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    w, h = img.size
    sx, sy = w / 1200.0, h / 630.0
    cut = int(592 * sy)
    # The cut line must be empty: background pixels and the
    # frame's two side lines only. Anything else means the card
    # layout changed; never slice through content.
    bg = img.getpixel((2, 2))
    px = img.load()
    for y in range(max(0, cut - 3), min(h, cut + 4)):
        nonbg = 0
        for x in range(w):
            p = px[x, y]
            if abs(p[0] - bg[0]) + abs(p[1] - bg[1]) + abs(p[2] - bg[2]) > 40:
                nonbg += 1
        if nonbg > 12:
            print("profile-band: cut line not empty at y={} ({} px); "
                  "returning the picture unbanded".format(y, nonbg),
                  file=sys.stderr)
            return to_png(img)
    # No next-rank line (top rank): the strip closes up under the bar.
    strip = int((124 if data.get("nextLine") else 92) * sy)
    out = Image.new("RGB", (w, h + strip), bg)
    out.paste(img.crop((0, 0, w, cut)), (0, 0))
    out.paste(img.crop((0, cut, w, h)), (0, cut + strip))
    # Extend the cut row (background + frame sides) down the strip.
    row = img.crop((0, cut - 1, w, cut))
    for y in range(cut, cut + strip):
        out.paste(row, (0, y))
    draw = ImageDraw.Draw(out)
    cream = (243, 239, 235)
    red = (220, 38, 38)
    track = (30, 13, 13)
    fill = (228, 224, 220)
    x0, x1 = int(435 * sx), int(1160 * sx)
    row_y = cut + int(8 * sy)
    label = str(data.get("label") or "Rank progress")
    count = str(data.get("count") or "")
    lf = _serif(int(round(31 * sx)))
    cf = _serif(int(round(31 * sx)), True)
    draw.text((x0, row_y), label, font=lf, fill=cream)
    if count:
        tw = draw.textlength(count, font=cf)
        draw.text((x1 - tw, row_y), count, font=cf, fill=cream)
    frac = data.get("fraction")
    frac = float(frac) if isinstance(frac, (int, float)) else 0.0
    frac = min(1.0, max(0.0, frac))
    bar_y0, bar_y1 = cut + int(59 * sy), cut + int(72 * sy)
    draw.rectangle([x0, bar_y0, x1, bar_y1], fill=track)
    fw = int(round((x1 - x0) * frac))
    if fw > 0:
        draw.rectangle([x0, bar_y0, x0 + fw - 1, bar_y1], fill=fill)
    nxt = data.get("nextLine")
    if nxt:
        nf = _serif(int(round(29 * sx)), True)
        draw.text((x0, cut + int(86 * sy)), str(nxt), font=nf, fill=red)
    return to_png(out)


def render_clue_summary(data):
    from PIL import Image
    rows = data.get("rows") or []
    row_h = 156
    height = 345 + len(rows) * row_h + 16
    img, draw = base_canvas(height=height, panel=False)
    big_name(img, draw, str(data["rsn"]), badge=_badge_img(data.get("badge")))
    subject(draw, "Clue Scrolls", y=210)
    if data.get("totalCompleted") is not None:
        f = _serif(32)
        x = MARGIN
        num = "{:,}".format(int(data["totalCompleted"]))
        draw.text((x, 280), num, font=f, fill=BONE)
        x += draw.textlength(num, font=f)
        draw.text((x, 280), " clues completed", font=f, fill=DIM)
    odraw = _ID.Draw(img, "RGBA")
    y = 345
    for idx, row in enumerate(rows):
        draw.text((MARGIN, y + 8), str(row.get("tier") or ""), font=_serif(38), fill=BONE)
        f = _serif(34)
        x = MARGIN
        segs = []
        if row.get("completed") is not None:
            segs.append(("{:,}".format(int(row["completed"])), BONE))
            segs.append((" completed", DIM))
        if row.get("obtained") is not None and row.get("total") is not None:
            if segs:
                segs.append(("  ·  ", DIM))
            segs.append((str(int(row["obtained"])), BONE))
            segs.append((" / ", DIM))
            segs.append((str(int(row["total"])), BONE))
            segs.append((" logged", DIM))
        if not segs:
            segs.append(("Not synced yet", DIM))
        for txt, col in segs:
            draw.text((x, y + 60), txt, font=f, fill=col)
            x += draw.textlength(txt, font=f)
        items = (row.get("items") or [])[:4]
        tile_x = W - MARGIN - 384 + 42
        cy = y + 56
        for i, item in enumerate(items):
            cx = tile_x + i * 100
            odraw.rounded_rectangle([cx - 42, cy - 42, cx + 42, cy + 42],
                                    radius=8, fill=PLATE + (255,),
                                    outline=OWNED_EDGE + (255,), width=3)
            raw = item.get("icon")
            if raw:
                try:
                    icon = Image.open(io.BytesIO(base64.b64decode(raw))).convert("RGBA")
                except Exception:
                    icon = None
                if icon is not None:
                    w, h = icon.size
                    s = min(64 / w, 64 / h)
                    icon = icon.resize((max(1, round(w * s)),
                                        max(1, round(h * s))), Image.NEAREST)
                    img.paste(icon, (cx - icon.width // 2, cy - icon.height // 2), icon)
            score = item.get("score")
            if score is not None:
                n = int(round(float(score)))
                txt = "{}{}".format(n, _ordinal(n))
                lf = _sans(25, True)
                draw.text((cx - draw.textlength(txt, font=lf) / 2, cy + 46),
                          txt, font=lf,
                          fill=_score_rgb(float(score), text=True))
        y += row_h
        if idx < len(rows) - 1:
            draw.line([(MARGIN, y - 14), (W - MARGIN, y - 14)], fill=LINE, width=2)
    return to_png(img)



def render_pvm(data):
    """Application PvM card (design ruled by the owner, 2026-11-28):
    full-width, no mascot panel. Top 5 bosses by KC with the
    website boss icons, then six raid boxes split by mode -
    CoX, CoX CM, ToB, ToA Normal, ToA Expert, TFA. The ToB box
    carries a +N HMT line only when the player has hard mode
    kills. A zero box renders dimmed; a player with no PvM at
    all gets a plain No PvM data card."""
    bosses = [b for b in (data.get("topBosses") or [])
              if isinstance(b.get("kc"), (int, float)) and b["kc"] > 0][:5]
    raids = list(data.get("raids") or [])
    has_pvm = bool(bosses) or any(
        isinstance(r.get("kc"), (int, float)) and r["kc"] > 0 for r in raids)
    any_sub = any(r.get("sub") for r in raids)
    bh = 132 if any_sub else 102
    row_h = 58
    height = (330 + len(bosses) * row_h + 46 + bh + 30) if has_pvm else 460
    img, draw = base_canvas(height=height, panel=False)
    name = str(data["rsn"])
    size = 72
    while size > 36 and draw.textlength(name, font=_display(size)) > 560:
        size -= 4
    draw.text((MARGIN, 92), name, font=_display(size), fill=BONE)
    badge = _badge_img(data.get("badge"))
    if badge is not None:
        bx = MARGIN + draw.textlength(name, font=_display(size)) + 14
        if bx + 40 < W - MARGIN:
            _paste_badge(img, badge, bx, 98, 64)
    draw.text((MARGIN, 178), "PvM Card", font=_display(40), fill=RED_HI)
    if not has_pvm:
        text = "No PvM data"
        f = _sans(28, True)
        draw.text(((W - draw.textlength(text, font=f)) / 2, 300),
                  text, font=f, fill=DIM)
        return to_png(img)
    draw.text((MARGIN, 240), "TOP 5 BOSSES", font=_sans(25, True), fill=DIM)
    y = 282
    for i, b in enumerate(bosses):
        icon = boss_icon(b.get("key"), 44)
        tx = MARGIN
        if icon is not None:
            img.paste(icon, (MARGIN, y), icon)
            tx = MARGIN + 60
        draw.text((tx, y + 4),
                  "{}. {}".format(i + 1, b.get("name") or ""),
                  font=_sans(32, True), fill=BONE)
        num = "{:,}".format(int(b["kc"]))
        nf = _serif(38, True)
        sf = _sans(25)
        gw = draw.textlength(num, font=nf) + 8 + draw.textlength("KC", font=sf)
        gx = W - MARGIN - gw
        draw.text((gx, y + 2), num, font=nf, fill=BONE)
        draw.text((gx + draw.textlength(num, font=nf) + 8, y + 14), "KC",
                  font=sf, fill=DIM)
        if i < len(bosses) - 1:
            draw.line([MARGIN, y + 50, W - MARGIN, y + 50], fill=LINE)
        y += row_h
    y += 8
    draw.text((MARGIN, y), "RAIDS", font=_sans(25, True), fill=DIM)
    y += 40
    gap = 12
    bw = (W - 2 * MARGIN - (len(raids) - 1) * gap) // len(raids) if raids else 0
    by = y
    for i, r in enumerate(raids):
        x = MARGIN + i * (bw + gap)
        kc = r.get("kc")
        kc = int(kc) if isinstance(kc, (int, float)) else 0
        zero = kc <= 0
        draw.rectangle([x, by, x + bw, by + bh],
                       fill=(13, 16, 29) if zero else PANEL, outline=LINE)
        draw.rectangle([x, by, x + bw, by + 4],
                       fill=(70, 74, 92) if zero else RED)
        sub = r.get("sub")
        val = "{:,}".format(kc)
        vf = _serif(38, True)
        icon = boss_icon(r.get("key"), 34)
        vw = draw.textlength(val, font=vf)
        gw = vw + (44 if icon is not None else 0)
        gx = x + (bw - gw) / 2
        top = by + 14 + (0 if any_sub else 0)
        if icon is not None:
            img.paste(icon, (int(gx), top + 5), icon)
            gx += 44
        draw.text((gx, top), val, font=vf, fill=FAINT if zero else BONE)
        lab = str(r.get("label") or "").upper()
        lf = _sans(25, True)
        if draw.textlength(lab, font=lf) > bw - 20:
            lf = _sans(25)
        draw.text((x + (bw - draw.textlength(lab, font=lf)) / 2, top + 52),
                  lab, font=lf, fill=FAINT if zero else DIM)
        if sub:
            sf2 = _sans(25)
            s_ = str(sub)
            draw.text((x + (bw - draw.textlength(s_, font=sf2)) / 2, top + 84),
                      s_, font=sf2, fill=DIM)
    return to_png(img)


MAX_TILES = 49
PALE_GOLD = (230, 204, 128)


def _clip(draw, text, font, width):
    text = str(text or "")
    while text and draw.textlength(text, font=font) > width:
        text = text[:-1]
    return text


def _wrap(draw, text, font, width, lines=2):
    """Word-wrap to at most `lines` lines; an overlong word breaks by letter;
    only the last allowed line is clipped (with an ellipsis)."""
    words = str(text or "").split()
    out, cur = [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        if draw.textlength(trial, font=font) <= width:
            cur = trial
            continue
        if cur:
            out.append(cur)
            cur = ""
        while draw.textlength(w, font=font) > width and len(w) > 1:
            n = len(w)
            while n > 1 and draw.textlength(w[:n], font=font) > width:
                n -= 1
            out.append(w[:n])
            w = w[n:]
        cur = w
    if cur:
        out.append(cur)
    if len(out) > lines:
        rest = " ".join(out[lines - 1:])
        out = out[:lines - 1] + [rest]
        last = out[-1]
        if draw.textlength(last, font=font) > width:
            while last and draw.textlength(last + "...", font=font) > width:
                last = last[:-1]
            out[-1] = last + "..."
    return out


def _int(v, lo=0, hi=100):
    try:
        return max(lo, min(hi, int(v)))
    except Exception:
        return lo


def render_board(data):
    from PIL import Image, ImageDraw
    tiles = list(data.get("tiles") or [])[:MAX_TILES]
    cols = 7 if int(data.get("cols") or 0) == 7 or len(tiles) > 25 else 5
    rows = max(1, -(-len(tiles) // cols))
    done = max(0, int(data.get("done") or 0))
    total = max(0, int(data.get("total") or 0))
    title = str(data.get("title") or "Goal board")[:40]
    rsn = str(data.get("rsn") or "")[:24]

    goal = data.get("goal") if isinstance(data.get("goal"), dict) else None
    if goal is not None:
        goal = {"name": str(goal.get("name") or "")[:60],
                "line": str(goal.get("line") or "")[:240],
                "pct": None if goal.get("pct") is None else _int(goal.get("pct"))}
        if not goal["name"]:
            goal = None

    # Cells are sized so every word on them is 25px: a label wraps
    # to two lines at the cell width, the detail sits under it.
    cell, gap, margin = (156, 10, 48) if cols == 7 else (176, 10, 48)
    LH = 28  # line height at 25px
    ch = 8 + 52 + 6 + 2 * LH + 4 + LH + 14
    grid_w = cols * cell + (cols - 1) * gap
    width = grid_w + 2 * margin
    head = 214
    goal_h = 0
    goal_lines = []
    gf = _serif(25)
    if goal:
        goal_lines = _wrap(ImageDraw.Draw(Image.new("RGB", (1, 1))),
                           goal["line"], gf, grid_w - 40, 3)
        goal_h = 16 + 30 + 46 + 32 * len(goal_lines) + (36 if goal["pct"] is not None else 0) + 16 + 20
    height = head + goal_h + rows * ch + (rows - 1) * gap + margin + 8
    img = Image.new("RGB", (width, height), BG)
    draw = ImageDraw.Draw(img)

    brand = _display(30)
    draw.text((margin, 28), "OATH ", font=brand, fill=BONE)
    draw.text((margin + draw.textlength("OATH ", font=brand), 28),
              "FORSAKEN", font=brand, fill=RED_HI)

    count = "{} of {}".format(done, total)
    cf = _serif(34, True)
    cw_ = draw.textlength(count, font=cf)
    draw.text((width - margin - cw_, 24),
              count, font=cf, fill=PALE_GOLD if total and done >= total else BONE)
    size = 64
    while size > 28 and draw.textlength(title, font=_display(size)) > width - 2 * margin:
        size -= 4
    draw.text((margin, 72), title, font=_display(size), fill=BONE)
    if rsn:
        draw.text((margin, 72 + size + 8), rsn, font=_serif(30), fill=DIM)

    bw, bx, by = grid_w, margin, head - 26
    draw.rectangle([bx, by, bx + bw, by + 14], fill=LINE)
    frac = min(1.0, done / total) if total else 0
    draw.rectangle([bx, by, bx + round(bw * frac), by + 14],
                   fill=PALE_GOLD if total and done >= total else RED_HI)

    top = head
    if goal:
        gy = head
        draw.rectangle([margin, gy, margin + grid_w, gy + goal_h - 20], fill=PANEL,
                       outline=LINE)
        draw.text((margin + 20, gy + 14), "CURRENT GOAL", font=_sans(25, True), fill=DIM)
        draw.text((margin + 20, gy + 48), goal["name"], font=_display(36), fill=BONE)
        ty = gy + 48 + 52
        for ln in goal_lines:
            draw.text((margin + 20, ty), ln, font=gf, fill=BONE)
            ty += 32
        if goal["pct"] is not None:
            full = goal["pct"] >= 100
            ptxt = "{}%".format(goal["pct"])
            pf = _sans(25, True)
            pw_ = draw.textlength(ptxt, font=pf)
            bx2, by2 = margin + 20, ty + 14
            bw2 = grid_w - 40 - pw_ - 16
            draw.rectangle([bx2, by2, bx2 + bw2, by2 + 12], fill=LINE)
            draw.rectangle([bx2, by2, bx2 + round(bw2 * min(100, goal["pct"]) / 100), by2 + 12],
                           fill=PALE_GOLD if full else RED_HI)
            draw.text((margin + grid_w - 20 - pw_, by2 + 6), ptxt, font=pf,
                      fill=PALE_GOLD if full else BONE, anchor="lm")
        top = head + goal_h

    lf = _sans(25)
    df = _sans(25)
    for i, t in enumerate(tiles):
        x = margin + (i % cols) * (cell + gap)
        y = top + (i // cols) * (ch + gap)
        if not isinstance(t, dict):
            draw.rectangle([x, y, x + cell, y + ch], outline=LINE)
            continue
        ok = bool(t.get("done"))
        draw.rectangle([x, y, x + cell, y + ch], fill=PANEL,
                       outline=RED_HI if ok else LINE, width=2 if ok else 1)
        icon = None
        if t.get("icon"):
            try:
                raw = base64.b64decode(str(t["icon"]), validate=False)
                if len(raw) < 400000:
                    icon = Image.open(io.BytesIO(raw)).convert("RGBA")
            except Exception:
                icon = None
        ink = BONE if ok else FAINT
        if icon is not None:
            icon.thumbnail((52, 52))
            if not ok:
                icon.putalpha(icon.getchannel("A").point(lambda a: a * 0.45))
            img.paste(icon, (x + (cell - icon.width) // 2, y + 8 + (52 - icon.height) // 2), icon)
        else:
            letter = str(t.get("letter") or t.get("label") or "?")[:1].upper()
            lt = _display(40)
            draw.text((x + cell / 2, y + 8 + 26), letter, font=lt, fill=ink, anchor="mm")
        ly = y + 8 + 52 + 6
        for ln in _wrap(draw, t.get("label"), lf, cell - 8, 2):
            draw.text((x + cell / 2, ly), ln, font=lf, fill=ink, anchor="ma")
            ly += LH
        det = _clip(draw, str(t.get("detail") or "")[:40], df, cell - 8)
        if det:
            draw.text((x + cell / 2, y + ch - 14 - LH + 2), det, font=df,
                      fill=DIM if ok else (120, 126, 148), anchor="ma")
        pct = _int(t.get("pct"))
        if pct > 0 and not ok:
            by3 = y + ch - 10
            draw.rectangle([x + 8, by3, x + cell - 8, by3 + 5], fill=LINE)
            draw.rectangle([x + 8, by3, x + 8 + round((cell - 16) * min(100, pct) / 100), by3 + 5],
                           fill=PALE_GOLD if pct >= 100 else RED_HI)
        if ok:
            draw.rectangle([x, y, x + cell, y + 4], fill=RED)

    draw.rectangle([0, height - 8, width, height], fill=RED)
    return to_png(img)


# ─── /activity views (Mine / Top / Server) ──────────────────────────
# Statbot's structure in the house style (Dec 11, 2026): one
# card, three views, 1d/7d/14d windows everywhere, an hourly chart
# booth with smoothed curves, legend peak values, and dated peak
# dots. The bot computes every number; this only draws.

ACT_X = 64
ACT_W = 1072  # content column for activity cards (full width, no mascot panel)
ACT_BOOTH_H = 312  # chart panel
ACT_BOOTH_BLOCK = ACT_BOOTH_H + 40  # panel + peak-date labels
ACT_TILES_H = 54 + 3 * 54 + 2 * 8 + 12
PANEL2 = (17, 24, 41)
ROW_BG = (10, 14, 25)
PILL_BG = (4, 6, 12)
METER = (94, 11, 29)
CHART_GREEN = (136, 216, 130)
CHART_VOICE = (238, 38, 66)
CHART_GRID = (35, 44, 69)
CONTRIB_BAR = (58, 68, 95)



def _serif_italic(size):
    names = ["LiberationSerif-Italic.ttf", "DejaVuSerif-Italic.ttf",
             "LiberationSerif-Regular.ttf", "DejaVuSerif.ttf"]
    return _font([os.path.join(d, n) for d in FONT_DIRS for n in names], size)


def _act_int(n):
    try:
        return "{:,}".format(int(round(float(n))))
    except (TypeError, ValueError):
        return "0"


def _act_hours(seconds):
    """Voice seconds -> '3.8' style hour text (the unit is drawn
    separately, in italic, by the tiles)."""
    try:
        h = float(seconds or 0) / 3600.0
    except (TypeError, ValueError):
        h = 0.0
    if 0 < h < 0.05:
        return "<0.1"
    return "{:.1f}".format(h)


def _act_avatar(raw_b64, size, radius=22, border_w=3):
    """A square avatar with rounded corners and a red border, or
    None when no usable image was sent."""
    im = _badge_img(raw_b64)
    if im is None:
        return None
    from PIL import Image, ImageDraw
    side = min(im.width, im.height)
    im = im.crop(((im.width - side) // 2, (im.height - side) // 2,
                  (im.width + side) // 2, (im.height + side) // 2))
    im = im.resize((size, size), Image.LANCZOS).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    od = ImageDraw.Draw(out)
    od.rounded_rectangle([border_w // 2, border_w // 2,
                          size - 1 - border_w // 2, size - 1 - border_w // 2],
                         radius=radius, outline=RED + (255,), width=border_w)
    return out


def _act_icon_img(raw_b64, size):
    """An emoji image fitted inside size x size, or None."""
    im = _badge_img(raw_b64)
    if im is None:
        return None
    from PIL import Image
    im = im.copy()
    im.thumbnail((size, size), Image.LANCZOS)
    return im


def _act_panel(draw, x, y, w, h):
    draw.rectangle([x, y, x + w, y + h], fill=PANEL2, outline=LINE)
    draw.rectangle([x, y, x + w, y + 4], fill=RED)


def _act_speaker(draw, cx, cy, s, color):
    draw.polygon([(cx - s, cy - s // 4), (cx - s // 3, cy - s // 4),
                  (cx + s // 2, cy - s), (cx + s // 2, cy + s),
                  (cx - s // 3, cy + s // 4), (cx - s, cy + s // 4)], fill=color)
    draw.arc([cx + s // 3, cy - s // 2, cx + s, cy + s // 2], -60, 60, fill=color, width=2)


def _act_panel_title(draw, x, y, w, text, icon=None):
    draw.text((x + 16, y + 11), text, font=_serif(30), fill=BONE)
    if icon == "hash":
        f = _serif(30, True)
        draw.text((x + w - 16 - draw.textlength("#", font=f), y + 11), "#", font=f, fill=RED)
    elif icon == "voice":
        _act_speaker(draw, x + w - 26, y + 28, 12, RED)
    elif icon == "person":
        draw.ellipse([x + w - 34, y + 13, x + w - 22, y + 25], fill=RED)
        draw.pieslice([x + w - 38, y + 24, x + w - 18, y + 44], 180, 360, fill=RED)
    elif icon == "crown":
        draw.polygon([(x + w - 40, y + 32), (x + w - 40, y + 16), (x + w - 33, y + 23),
                      (x + w - 27, y + 14), (x + w - 21, y + 23), (x + w - 14, y + 16),
                      (x + w - 14, y + 32)], fill=RED)
    elif icon == "chart":
        draw.line([(x + w - 40, y + 34), (x + w - 31, y + 24), (x + w - 24, y + 29),
                   (x + w - 15, y + 15)], fill=RED, width=3, joint="curve")


def _act_stat_tile(draw, x, y, w, title, icon, rows):
    """rows: [(pill, value, unit)] — the nested pill stat tile (every
    word at the 25px row floor)."""
    h = 54 + len(rows) * 54 + (len(rows) - 1) * 8 + 12
    _act_panel(draw, x, y, w, h)
    _act_panel_title(draw, x, y, w, title, icon)
    ry = y + 54
    pf = _sans(25, True)
    vf = _serif(34, True)
    uf = _serif_italic(25)
    for pill, value, unit in rows:
        draw.rectangle([x + 12, ry, x + w - 12, ry + 54], fill=ROW_BG)
        draw.rectangle([x + 12, ry, x + 15, ry + 54], fill=RED)
        draw.rectangle([x + 15, ry, x + 91, ry + 54], fill=PILL_BG)
        draw.text((x + 53, ry + 27), pill, font=pf, fill=BONE, anchor="mm")
        base = ry + 38
        draw.text((x + 106, base), value, font=vf, fill=BONE, anchor="ls")
        if unit:
            draw.text((x + 106 + draw.textlength(value, font=vf) + 9, base),
                      unit, font=uf, fill=DIM, anchor="ls")
        ry += 62
    return h


def _act_rank_tile(draw, x, y, w, title, icon, rows):
    """rows: [(label, value)] — wide label cell, big centred value.
    Sized to the stat tiles beside it (same height)."""
    rh = (3 * 54 + 2 * 8 - (len(rows) - 1) * 8) // max(1, len(rows))
    h = 54 + len(rows) * rh + (len(rows) - 1) * 8 + 12
    _act_panel(draw, x, y, w, h)
    _act_panel_title(draw, x, y, w, title, icon)
    ry = y + 54
    lf = _sans(25, True)
    for label, value in rows:
        draw.rectangle([x + 12, ry, x + w - 12, ry + rh], fill=ROW_BG)
        draw.rectangle([x + 12, ry, x + 15, ry + rh], fill=RED)
        draw.rectangle([x + 15, ry, x + 145, ry + rh], fill=PILL_BG)
        draw.text((x + 80, ry + rh // 2), label, font=lf, fill=BONE, anchor="mm")
        vsize = 46
        vf = _serif(vsize, True)
        room = w - 12 - 145 - 12
        while vsize > 25 and draw.textlength(value, font=vf) > room:
            vsize -= 2
            vf = _serif(vsize, True)
        draw.text((x + 145 + room / 2 + 6, ry + rh // 2), value, font=vf,
                  fill=BONE, anchor="mm")
        ry += rh + 8
    return h


def _act_meter_row(img, draw, x, y, w, h, frac, kind, name, value, unit,
                   avatar=None, icon_b64=None, glyph=None, paint_bg=True):
    """One ranked/list row: crimson meter behind, kind marker, name,
    value + italic unit on the right. kind: 'text' | 'voice' |
    'emoji' | 'member'. The name is the biggest thing on the row;
    nothing is under 25px."""
    if paint_bg:
        draw.rectangle([x, y, x + w, y + h], fill=ROW_BG)
        frac = max(0.0, min(1.0, frac or 0))
        if frac > 0:
            draw.rectangle([x, y, x + round(w * frac), y + h], fill=METER)
    cy = y + h // 2
    # Half-width panels have no room for the word "messages" (the
    # panel title already says it) and shorten hours to "h".
    if w < 700:
        if unit == "messages":
            unit = None
        elif unit == "hours":
            unit = "h"
    tx = x + 14
    if kind == "text":
        draw.text((tx, cy), "#", font=_serif(30, True), fill=DIM, anchor="lm")
        tx += 30
    elif kind == "voice":
        _act_speaker(draw, tx + 9, cy, 11, DIM)
        tx += 34
    elif kind == "member" and avatar is not None:
        av = _act_avatar(avatar, 44, radius=9, border_w=2)
        if av is not None:
            img.paste(av, (tx, y + (h - 44) // 2), av)
        tx += 56
    elif kind == "emoji":
        im = _act_icon_img(icon_b64, 40) if icon_b64 else None
        if im is not None:
            img.paste(im, (tx + (40 - im.width) // 2, y + (h - im.height) // 2), im)
            tx += 54
            if glyph:
                name = ""  # the picture is the label
        elif glyph and _e4_glyph_ok(glyph):
            gf = _e4_glyph_font(glyph)
            draw.text((tx + 20, cy), glyph, font=gf, fill=BONE, anchor="mm")
            tx += 54
            name = ""
        elif glyph:
            # No picture and no font that can draw it: a drawn
            # stand-in face, never a tofu box.
            _e4_face(draw, tx + 20, cy, 17, DIM)
            tx += 54
            if str(name or "") == str(glyph):
                name = ""
        else:
            _e4_face(draw, tx + 20, cy, 17, DIM)
            tx += 54
    nf = _serif(30, True)
    name = str(name or "")
    vf = _serif(30, True)
    uf = _serif_italic(25)
    unit_w = (draw.textlength(unit, font=uf) + 8) if unit else 0
    val_w = draw.textlength(str(value), font=vf)
    max_name = w - (tx - x) - val_w - unit_w - 28
    while name and draw.textlength(name, font=nf) > max_name and nf.size > 25:
        nf = _serif(nf.size - 1, True)
    if draw.textlength(name, font=nf) > max_name:
        while name and draw.textlength(name + "…", font=nf) > max_name:
            name = name[:-1]
        name = name + "…" if name else ""
    base = cy + 10
    draw.text((tx, base), name, font=nf, fill=BONE, anchor="ls")
    draw.text((x + w - 14 - unit_w - val_w, base), str(value), font=vf, fill=BONE, anchor="ls")
    if unit:
        draw.text((x + w - 14 - unit_w + 8, base), unit, font=uf, fill=DIM, anchor="ls")


def _act_rank_row(img, draw, x, y, w, h, rank, frac, kind, name, value, unit, avatar=None):
    """A Top-view row: red rank square, then a meter row's contents."""
    draw.rectangle([x, y, x + w, y + h], fill=ROW_BG)
    frac = max(0.0, min(1.0, frac or 0))
    if frac > 0:
        draw.rectangle([x, y, x + round(w * frac), y + h], fill=METER)
    sq = 42
    sy = y + (h - sq) // 2
    draw.rectangle([x + 8, sy, x + 8 + sq, sy + sq], fill=RED)
    draw.text((x + 8 + sq / 2, sy + sq / 2), str(rank), font=_sans(25, True),
              fill=(255, 255, 255), anchor="mm")
    # The rest of the row's contents, without repainting the ground.
    _act_meter_row(img, draw, x + 58, y, w - 58, h, 0, kind, name, value, unit,
                   avatar=avatar, paint_bg=False)


def _act_list_panel(img, draw, x, y, w, title, icon, rows, slots=None, row_h=56, gap=8):
    """rows: pre-built dicts for _act_meter_row/_act_rank_row with a
    'frac' each. Only as many rows as there are entries; a panel with
    none says so in one row. Returns the panel height."""
    n = max(1, len(rows))
    h = 54 + n * row_h + (n - 1) * gap + 12
    _act_panel(draw, x, y, w, h)
    _act_panel_title(draw, x, y, w, title, icon)
    ry = y + 54
    if not rows:
        draw.rectangle([x + 12, ry, x + w - 12, ry + row_h], fill=ROW_BG)
        draw.text((x + 28, ry + row_h // 2 + 10), "No data yet", font=_serif(30),
                  fill=FAINT, anchor="ls")
        return h
    for r in rows:
        if r.get("rank"):
            _act_rank_row(img, draw, x + 12, ry, w - 24, row_h, r["rank"], r.get("frac", 0),
                          r.get("kind", "text"), r.get("name", ""), r.get("value", ""),
                          r.get("unit"), avatar=r.get("avatar"))
        else:
            _act_meter_row(img, draw, x + 12, ry, w - 24, row_h, r.get("frac", 0),
                           r.get("kind", "text"), r.get("name", ""), r.get("value", ""),
                           r.get("unit"), avatar=r.get("avatar"),
                           icon_b64=r.get("icon"), glyph=r.get("glyph"))
        ry += row_h + gap
    return h


def _act_list_h(n, row_h=56, gap=8):
    n = max(1, n)
    return 54 + n * row_h + (n - 1) * gap + 12


def _e4_glyph_font(glyph):
    """A font that really holds `glyph`, or None. The tofu test
    compares the glyph's mask with the font's missing-glyph mask."""
    names = ["DejaVuSans.ttf"]
    cands = [os.path.join(d, n) for d in FONT_DIRS for n in names]
    cands += ["/usr/share/fonts/truetype/noto/NotoSansSymbols2-Regular.ttf",
              "/usr/share/fonts/truetype/noto/NotoSansSymbols-Regular.ttf"]
    for p in cands:
        if not os.path.exists(p):
            continue
        try:
            from PIL import ImageFont
            f = ImageFont.truetype(p, 30)
            m = f.getmask(str(glyph))
            miss = f.getmask("\U0010fffe")
            if m.size == (0, 0):
                continue
            if m.size == miss.size and bytes(m) == bytes(miss):
                continue
            return f
        except Exception:
            continue
    return None


def _e4_glyph_ok(glyph):
    return _e4_glyph_font(glyph) is not None


def _e4_face(draw, cx, cy, r, color):
    """A small drawn face, the stand-in for an emoji with no picture."""
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=color, width=3)
    draw.ellipse([cx - r // 2 - 2, cy - r // 3 - 2, cx - r // 2 + 2, cy - r // 3 + 2], fill=color)
    draw.ellipse([cx + r // 2 - 2, cy - r // 3 - 2, cx + r // 2 + 2, cy - r // 3 + 2], fill=color)
    draw.arc([cx - r // 2 - 2, cy - r // 4, cx + r // 2 + 2, cy + r // 2 + 2], 20, 160,
             fill=color, width=3)


# ─── The chart booth ────────────────────────────────────────────────

def _act_smooth(a):
    ker = [1, 2, 3, 2, 1]
    out = []
    for i in range(len(a)):
        s = w = 0.0
        for j, kw in zip(range(i - 2, i + 3), ker):
            if 0 <= j < len(a):
                s += a[j] * kw
                w += kw
        out.append(s / w if w else 0.0)
    return out



def _act_monotone_tangents(ys):
    n = len(ys)
    if n < 2:
        return [0.0] * n
    delta = [ys[i + 1] - ys[i] for i in range(n - 1)]
    mm = [0.0] * n
    mm[0] = delta[0]
    mm[-1] = delta[-1]
    for i in range(1, n - 1):
        mm[i] = 0.0 if delta[i - 1] * delta[i] <= 0 else (delta[i - 1] + delta[i]) / 2.0
    for i in range(n - 1):
        if delta[i] == 0:
            mm[i] = mm[i + 1] = 0.0
        else:
            a = mm[i] / delta[i]
            b = mm[i + 1] / delta[i]
            s = a * a + b * b
            if s > 9:
                t = 3.0 / (s ** 0.5)
                mm[i] = t * a * delta[i]
                mm[i + 1] = t * b * delta[i]
    return mm


def _act_curve_points(ys, x0, x1, ytop, ybase):
    n = len(ys)
    top = max(ys) if ys else 0
    if n < 2 or top <= 0:
        return []
    mm = _act_monotone_tangents(ys)
    pts = []
    for i in range(n - 1):
        for f in (0.0, 0.25, 0.5, 0.75):
            t = f
            h00 = 2 * t ** 3 - 3 * t ** 2 + 1
            h10 = t ** 3 - 2 * t ** 2 + t
            h01 = -2 * t ** 3 + 3 * t ** 2
            h11 = t ** 3 - t ** 2
            val = h00 * ys[i] + h10 * mm[i] + h01 * ys[i + 1] + h11 * mm[i + 1]
            fx = i + f
            pts.append((x0 + (x1 - x0) * fx / (n - 1),
                        ybase - (val / top) * (ybase - ytop)))
    pts.append((x1, ybase - (ys[-1] / top) * (ybase - ytop)))
    return pts


def _act_booth(img, draw, x, y, w, data, show_m, show_v, contrib_days=None):
    """The chart panel: hourly smoothed curves (each series scaled
    to its own max, like Statbot), legend chips carrying the daily
    peak of each shown series, a dated dot on each curve's highest
    point, day ticks, and — on the Server view — contributor bars
    behind the lines. Peak dates are drawn under the panel in the
    series colour. Returns the block height (panel + peak labels)."""
    from PIL import Image, ImageDraw
    hours = data.get("hours") or {}
    hm = [float(v or 0) for v in (hours.get("m") or [])]
    hv = [float(v or 0) for v in (hours.get("v") or [])]
    days = int(data.get("periodDays") or 7)
    labels = data.get("dayLabels") or []
    panel_h = ACT_BOOTH_H
    _act_panel(draw, x, y, w, panel_h)
    draw.text((x + 16, y + 11), str(data.get("periodLabel") or ""), font=_serif(30), fill=BONE)

    # Daily peaks (the legend's scale) from the raw hourly points.
    def daily_peak(vals):
        best = 0.0
        for k in range(days):
            best = max(best, sum(vals[k * 24:(k + 1) * 24]))
        return best

    chips = []
    if show_m and hm:
        chips.append((CHART_GREEN, "Messages — peak {}/day".format(_act_int(daily_peak(hm))), "dot"))
    if show_v and hv:
        chips.append((CHART_VOICE, "Voice — peak {:.1f}h/day".format(daily_peak(hv)), "dot"))
    if contrib_days:
        chips.append((CONTRIB_BAR, "Contributors", "square"))
    lf = _sans(25, True)
    lx = x + w - 16
    for color, text, shape in reversed(chips):
        tw = draw.textlength(text, font=lf)
        lx -= tw
        draw.text((lx, y + 13), text, font=lf, fill=BONE)
        lx -= 24
        if shape == "square":
            draw.rectangle([lx + 4, y + 18, lx + 18, y + 32], fill=color)
        else:
            draw.ellipse([lx + 4, y + 18, lx + 18, y + 32], fill=color)
        lx -= 18

    # Plot layer at 3x, downscaled — the round-2 recipe.
    S = 3
    pw, ph = w - 30, 200
    layer = Image.new("RGB", (pw * S, ph * S), PANEL2)
    ld = ImageDraw.Draw(layer)
    x0, x1 = 6 * S, (pw - 6) * S
    ytop, ybase = 8 * S, (ph - 8) * S
    # Faint UTC-midnight separators.
    for k in range(days + 1):
        gx = x0 + (x1 - x0) * k / days
        ld.line([(gx, ytop), (gx, ybase)], fill=CHART_GRID, width=S)
    if contrib_days:
        cmax = max(contrib_days) or 1
        bw = (x1 - x0) / days
        for k, c in enumerate(contrib_days):
            bh = (float(c) / cmax) * (ybase - ytop)
            ld.rectangle([x0 + k * bw + 2 * S, ybase - bh, x0 + (k + 1) * bw - 2 * S, ybase],
                         fill=CONTRIB_BAR)
    ld.line([(x0, ybase), (x1, ybase)], fill=CHART_GRID, width=S)
    sm = _act_smooth(hm)
    sv = _act_smooth(hv)
    if show_m:
        pts = _act_curve_points(sm, x0, x1, ytop, ybase)
        if pts:
            ld.line(pts, fill=CHART_GREEN, width=2 * S, joint="curve")
    if show_v:
        pts = _act_curve_points(sv, x0, x1, ytop, ybase)
        if pts:
            ld.line(pts, fill=CHART_VOICE, width=2 * S, joint="curve")
    # Peak dots sit at each shown curve's highest point (the smoothed
    # argmax); its date is labelled under the panel below.
    peak_marks = []
    for show, series, color in ((show_m, sm, CHART_GREEN), (show_v, sv, CHART_VOICE)):
        if not show or not series or max(series) <= 0:
            continue
        idx = max(range(len(series)), key=lambda i: series[i])
        dx = x0 + (x1 - x0) * idx / max(1, len(series) - 1)
        ld.ellipse([dx - 6 * S, ytop - 6 * S, dx + 6 * S, ytop + 6 * S],
                   fill=color, outline=BONE, width=2 * S)
        day_idx = min(days - 1, idx // 24)
        peak_marks.append((x + 15 + dx / S, labels[day_idx] if day_idx < len(labels) else "", color))
    img.paste(layer.resize((pw, ph), Image.LANCZOS), (x + 15, y + 56))

    # Day ticks under the plot, inside the panel.
    tf = _sans(25)
    step = 2 if days >= 10 else 1
    for k in range(0, days, step):
        if k >= len(labels):
            break
        lab = labels[k]
        tx = x + 15 + (pw - 12) * k / days
        tw = draw.textlength(lab, font=tf)
        tx = min(max(tx - tw / 2, x + 6), x + w - 6 - tw)
        draw.text((tx, y + panel_h - 36), lab, font=tf, fill=FAINT)
    # Peak dates under the panel, in the series colours.
    pf = _sans(25, True)
    edge = x - 1e9
    for px, lab, color in sorted(peak_marks, key=lambda m: m[0]):
        if not lab:
            continue
        tw = draw.textlength(lab, font=pf)
        tx = min(max(px - tw / 2, x), x + w - tw)
        tx = max(tx, edge + 14)  # two labels never overprint
        draw.text((tx, y + panel_h + 6), lab, font=pf, fill=color)
        edge = tx + tw
    if not (show_m and hm and max(sm) > 0) and not (show_v and hv and max(sv) > 0):
        nd = "No data yet"
        nf = _serif(30)
        draw.text((x + w / 2, y + 150), nd, font=nf, fill=FAINT, anchor="mm")
    return ACT_BOOTH_BLOCK


def _act_footer(draw, height, period_label):
    """One full-size row: the lookback window and the timezone."""
    f = _sans(25)
    fb = _sans(25, True)
    y = height - 8 - 22 - 36
    x = ACT_X
    draw.text((x, y), "Server Lookback:", font=fb, fill=BONE)
    x += draw.textlength("Server Lookback:", font=fb) + 8
    draw.text((x, y), str(period_label or ""), font=f, fill=DIM)
    x += draw.textlength(str(period_label or ""), font=f) + 10
    draw.text((x, y), "—  Timezone:", font=fb, fill=BONE)
    x += draw.textlength("—  Timezone:", font=fb) + 8
    draw.text((x, y), "UTC", font=f, fill=DIM)


def _act_date_chip(draw, x, y, w, tab, value):
    draw.rectangle([x, y, x + w, y + 74], fill=PANEL2, outline=LINE)
    tf = _sans(25, True)
    tw = draw.textlength(tab, font=tf) + 26
    tx = x + (w - tw) / 2
    draw.rectangle([tx, y - 17, tx + tw, y + 17], fill=RED)
    draw.text((tx + tw / 2, y), tab, font=tf, fill=(255, 255, 255), anchor="mm")
    vf = _serif(32)
    draw.text((x + w / 2, y + 48), value, font=vf, fill=BONE, anchor="mm")


def _act_emoji_rows(data):
    entries = data.get("emojis") or []
    counts = []
    for e in entries:
        try:
            counts.append(int(e.get("count") or 0))
        except (TypeError, ValueError):
            counts.append(0)
    top = max(counts) if counts else 0
    rows = []
    for e, count in zip(entries, counts):
        rows.append({
            "kind": "emoji", "name": str(e.get("name") or ""), "value": _act_int(count),
            "unit": None, "frac": (count / top) if top else 0,
            "icon": e.get("icon"), "glyph": e.get("glyph"),
        })
    return rows


def _act_cc_coverage(cc_since):
    """The clan-chat coverage line for the /activity cards: the
    relay floor, and the honesty rule in one short line. A zero is
    never proof of inactivity — the relay only hears a member while
    a relay client is online."""
    if cc_since:
        return ("Clan chat counted since {} — relayed lines; "
                "a zero means not heard, not inactive.").format(cc_since)
    return "Clan chat: no relayed lines counted yet."


def _act_cc_wide_tile(draw, x, y, w, cc):
    """The clan-chat stat as a full-width slim tile under the
    three-across row: the three period counts side by side, each
    in the stat tiles' pill shape."""
    h = 54 + 54 + 12
    _act_panel(draw, x, y, w, h)
    _act_panel_title(draw, x, y, w, "Clan chat", None)
    seg_w = (w - 24) // 3
    vf = _serif(34, True)
    uf = _serif_italic(25)
    pf = _sans(25, True)
    for i, (pill, key) in enumerate((("1d", "d1"), ("7d", "d7"), ("14d", "d14"))):
        sx = x + 12 + i * seg_w
        ry = y + 54
        draw.rectangle([sx, ry, sx + seg_w - 8, ry + 54], fill=ROW_BG)
        draw.rectangle([sx, ry, sx + 3, ry + 54], fill=RED)
        draw.rectangle([sx + 3, ry, sx + 79, ry + 54], fill=PILL_BG)
        draw.text((sx + 41, ry + 27), pill, font=pf, fill=BONE, anchor="mm")
        value = _act_int(cc.get(key))
        draw.text((sx + 94, ry + 38), value, font=vf, fill=BONE, anchor="ls")
        draw.text((sx + 94 + draw.textlength(value, font=vf) + 9, ry + 38),
                  "lines", font=uf, fill=DIM, anchor="ls")
    return h


def render_activity_mine(data):
    name = str(data.get("name") or "Member")
    metric = data.get("metric") or "both"
    show_m = metric != "voice"
    show_v = metric != "messages"
    msgs = data.get("messages") or {}
    voice = data.get("voice") or {}

    cc = data.get("cc")
    tiles_y = 366
    tiles_h = ACT_TILES_H
    # With a CC stat, a wide clan-chat tile rides under the tiles
    # row with two note lines (last active, CC coverage) under it;
    # without one the card keeps the plain layout.
    cc_block_h = (14 + 120 + 12 + 34 + 30 - 18 + 26) if cc is not None else 0
    top_y = tiles_y + tiles_h + 18 + cc_block_h
    top_rows = []
    for e in data.get("topText") or []:
        top_rows.append({"kind": "text", "name": e.get("name"), "value": e.get("value"),
                         "unit": "messages", "raw": float(e.get("value") or 0)})
    tv = data.get("topVoice")
    if tv:
        top_rows.append({"kind": "voice", "name": tv.get("name"), "value": tv.get("value"),
                         "unit": "hours", "raw": float(tv.get("value") or 0)})
    # Meters scale within their own kind on this panel.
    for kind in ("text", "voice"):
        top = max([r["raw"] for r in top_rows if r["kind"] == kind] or [0])
        for r in top_rows:
            if r["kind"] == kind:
                r["frac"] = (r["raw"] / top) if top else 0
                r["value"] = _act_int(r["raw"]) if kind == "text" else _act_hours(r["raw"])
    top_h = _act_list_h(len(top_rows))
    emoji_y = top_y + top_h + 18
    emoji_rows = _act_emoji_rows(data)
    emoji_h = _act_list_h(len(emoji_rows))
    booth_y = emoji_y + emoji_h + 18
    height = booth_y + ACT_BOOTH_BLOCK + 76

    img, draw = base_canvas(height=height, panel=False)
    # Header: avatar, name, username line; Activity subject; date chips.
    av = _act_avatar(data.get("avatar"), 112)
    if av is not None:
        img.paste(av, (ACT_X, 106), av)
    size = 92
    nf = _display(size)
    while size > 40 and draw.textlength(name, font=nf) > ACT_W - 150:
        size -= 6
        nf = _display(size)
    draw.text((ACT_X + 136, 102), name, font=nf, fill=BONE)
    sub = "@{} · {}".format(data.get("username") or "", data.get("guildName") or "Oath Forsaken")
    draw.text((ACT_X + 136, 216), sub, font=_sans(28), fill=DIM)
    draw.text((ACT_X, 266), "Activity", font=_display(52), fill=RED_HI)
    _act_date_chip(draw, ACT_X + ACT_W - 300, 276, 300, "JOINED ON",
                   str(data.get("joinedLabel") or "-"))
    _act_date_chip(draw, ACT_X + ACT_W - 616, 276, 300, "CREATED ON",
                   str(data.get("createdLabel") or "-"))

    tw = (ACT_W - 26) // 3
    _act_rank_tile(draw, ACT_X, tiles_y, tw, "Server ranks", "crown",
                   [("Messages", str(data.get("msgRank") or "No data")),
                    ("Voice", str(data.get("voiceRank") or "No data"))])
    _act_stat_tile(draw, ACT_X + tw + 13, tiles_y, tw, "Messages", "hash",
                   [("1d", _act_int(msgs.get("d1")), "messages"),
                    ("7d", _act_int(msgs.get("d7")), "messages"),
                    ("14d", _act_int(msgs.get("d14")), "messages")])
    _act_stat_tile(draw, ACT_X + 2 * (tw + 13), tiles_y, tw, "Voice activity", "voice",
                   [("1d", _act_hours(voice.get("d1")), "hours"),
                    ("7d", _act_hours(voice.get("d7")), "hours"),
                    ("14d", _act_hours(voice.get("d14")), "hours")])
    if cc is not None:
        cc_y = tiles_y + tiles_h + 14
        _act_cc_wide_tile(draw, ACT_X, cc_y, ACT_W, cc)
        nf = _serif(25)
        draw.text((ACT_X, cc_y + 120 + 12),
                  "Last active {}".format(data.get("lastActiveLabel") or "—"),
                  font=nf, fill=DIM)
        draw.text((ACT_X, cc_y + 120 + 46),
                  _act_cc_coverage(data.get("ccSince")), font=nf, fill=DIM)

    _act_list_panel(img, draw, ACT_X, top_y, ACT_W, "Top channels", "chart", top_rows)
    _act_list_panel(img, draw, ACT_X, emoji_y, ACT_W, "Emoji", None, emoji_rows)
    _act_booth(img, draw, ACT_X, booth_y, ACT_W, data, show_m, show_v)
    _act_footer(draw, height, data.get("periodLabel"))
    return to_png(img)


def render_activity_top(data):
    guild_name = str(data.get("guildName") or "Oath Forsaken")
    head_y = 336
    pw = (ACT_W - 16) // 2

    img_probe = None

    def ranked(entries, kind, fmt, unit):
        rows = []
        vals = [float(e.get("value") or 0) for e in entries]
        top = max(vals) if vals else 0
        for i, (e, v) in enumerate(zip(entries, vals)):
            rows.append({"rank": i + 1, "kind": kind,
                         "name": str(e.get("name") or ("Unknown member" if kind == "member" else "Unknown channel")),
                         "value": fmt(v), "unit": unit, "avatar": e.get("avatar"),
                         "frac": (v / top) if top else 0})
        return rows

    mm = ranked(data.get("membersMsg") or [], "member", _act_int, "messages")
    cm = ranked(data.get("channelsMsg") or [], "text", _act_int, "messages")
    mv = ranked(data.get("membersVoice") or [], "member", _act_hours, "hours")
    cv = ranked(data.get("channelsVoice") or [], "voice", _act_hours, "hours")
    r1 = max(_act_list_h(len(mm)), _act_list_h(len(cm)))
    r2 = max(_act_list_h(len(mv)), _act_list_h(len(cv)))
    height = head_y + r1 + 16 + r2 + 40

    img, draw = base_canvas(height=height, panel=False)
    size = 100
    nf = _display(size)
    while size > 44 and draw.textlength(guild_name, font=nf) > ACT_W:
        size -= 6
        nf = _display(size)
    draw.text((ACT_X, 100), guild_name, font=nf, fill=BONE)
    draw.text((ACT_X, 222), "Top Statistics", font=_display(52), fill=RED_HI)
    draw.text((ACT_X, 290),
              "Server Lookback: {}  —  Timezone: UTC".format(data.get("periodLabel") or ""),
              font=_serif(28), fill=DIM)
    _act_list_panel(img, draw, ACT_X, head_y, pw, "Top members — Messages", "person", mm)
    _act_list_panel(img, draw, ACT_X + pw + 16, head_y, pw, "Top channels — Messages", "hash", cm)
    y2 = head_y + r1 + 16
    _act_list_panel(img, draw, ACT_X, y2, pw, "Top members — Voice", "voice", mv)
    _act_list_panel(img, draw, ACT_X + pw + 16, y2, pw, "Top channels — Voice", "voice", cv)
    return to_png(img)


def render_activity_server(data):
    guild_name = str(data.get("guildName") or "Oath Forsaken")
    msgs = data.get("messages") or {}
    voice = data.get("voice") or {}
    contrib = data.get("contributors") or {}

    cc = data.get("cc")
    tiles_y = 316
    tiles_h = ACT_TILES_H
    cc_block_h = (14 + 120 + 12 + 34 + 30 - 18 + 26) if cc is not None else 0
    mid_y = tiles_y + tiles_h + 18 + cc_block_h

    def ranked_mixed(msg_entries, voice_entry, voice_is_member):
        rows = []
        vals = [float(e.get("value") or 0) for e in msg_entries]
        top = max(vals) if vals else 0
        for i, (e, v) in enumerate(zip(msg_entries, vals)):
            rows.append({"rank": i + 1, "kind": "member" if voice_is_member else "text",
                         "name": str(e.get("name") or "Unknown"), "value": _act_int(v),
                         "unit": "messages", "avatar": e.get("avatar"),
                         "frac": (v / top) if top else 0})
        if voice_entry:
            rows.append({"rank": 1, "kind": "voice",
                         "name": str(voice_entry.get("name") or "Unknown"),
                         "value": _act_hours(voice_entry.get("value")), "unit": "hours",
                         "frac": 1.0})
        return rows

    mid_rows = ranked_mixed((data.get("topMembers") or [])[:3], data.get("topVoiceMember"), True)
    chan_rows = ranked_mixed((data.get("topChannels") or [])[:3], data.get("topVoiceChannel"), False)
    mid_h = max(_act_list_h(len(mid_rows)), _act_list_h(len(chan_rows)))
    emoji_y = mid_y + mid_h + 18
    emoji_rows = _act_emoji_rows(data)
    emoji_h = _act_list_h(len(emoji_rows))
    booth_y = emoji_y + emoji_h + 18
    height = booth_y + ACT_BOOTH_BLOCK + 76

    img, draw = base_canvas(height=height, panel=False)
    size = 100
    nf = _display(size)
    while size > 44 and draw.textlength(guild_name, font=nf) > ACT_W - 360:
        size -= 6
        nf = _display(size)
    draw.text((ACT_X, 100), guild_name, font=nf, fill=BONE)
    draw.text((ACT_X, 222), "Server Overview", font=_display(52), fill=RED_HI)
    _act_date_chip(draw, ACT_X + ACT_W - 300, 128, 300, "CREATED ON",
                   str(data.get("createdLabel") or "-"))

    tw = (ACT_W - 26) // 3
    _act_stat_tile(draw, ACT_X, tiles_y, tw, "Messages", "hash",
                   [("1d", _act_int(msgs.get("d1")), "messages"),
                    ("7d", _act_int(msgs.get("d7")), "messages"),
                    ("14d", _act_int(msgs.get("d14")), "messages")])
    _act_stat_tile(draw, ACT_X + tw + 13, tiles_y, tw, "Voice activity", "voice",
                   [("1d", _act_hours(voice.get("d1")), "hours"),
                    ("7d", _act_hours(voice.get("d7")), "hours"),
                    ("14d", _act_hours(voice.get("d14")), "hours")])
    _act_stat_tile(draw, ACT_X + 2 * (tw + 13), tiles_y, tw, "Contributors", "person",
                   [("1d", _act_int(contrib.get("d1")), "members"),
                    ("7d", _act_int(contrib.get("d7")), "members"),
                    ("14d", _act_int(contrib.get("d14")), "members")])
    if cc is not None:
        cc_y = tiles_y + tiles_h + 14
        _act_cc_wide_tile(draw, ACT_X, cc_y, ACT_W, cc)
        speakers = data.get("ccSpeakers") or {}
        pdays = data.get("periodDays") or 7
        skey = {1: "d1", 7: "d7", 14: "d14"}.get(pdays, "d7")
        per = {1: "last 24 hours", 7: "last 7 days", 14: "last 14 days"}.get(pdays, "last 7 days")
        nf = _serif(25)
        draw.text((ACT_X, cc_y + 120 + 12),
                  "Clan chat speakers: {} in the {}".format(_act_int(speakers.get(skey)), per),
                  font=nf, fill=DIM)
        draw.text((ACT_X, cc_y + 120 + 46),
                  _act_cc_coverage(data.get("ccSince")), font=nf, fill=DIM)

    pw = (ACT_W - 16) // 2
    _act_list_panel(img, draw, ACT_X, mid_y, pw, "Top members", "person", mid_rows)
    _act_list_panel(img, draw, ACT_X + pw + 16, mid_y, pw, "Top channels", "chart", chan_rows)
    _act_list_panel(img, draw, ACT_X, emoji_y, ACT_W, "Emoji", None, emoji_rows)
    _act_booth(img, draw, ACT_X, booth_y, ACT_W, data, True, True,
               contrib_days=data.get("contribDays"))
    _act_footer(draw, height, data.get("periodLabel"))
    return to_png(img)


def render_activity(data):
    """Activity cards (/activity): three views — Mine (a member's
    Statbot-shaped card), Top (leaderboards), Server (overview) —
    switched by buttons on one message. Bodies without a `view`
    field are the pre-upgrade single-view shape and keep the legacy
    layout below."""
    view = data.get("view")
    if view == "top":
        return render_activity_top(data)
    if view == "server":
        return render_activity_server(data)
    if view == "mine":
        return render_activity_mine(data)
    return render_activity_legacy(data)


QUIET_ROW_H = 108


def _quiet_row(draw, x, y, w, h, row):
    """One quiet-roster row in the staff panel look (cards-improve
    pass, Dec 26, 2026): the name leads at the panel name size, the
    standing and last-active line sits under it at the row size, and
    the window's messages, clan chat and voice hours stand on the
    right as three number-over-label cells. Zero counts draw dim so
    the active rows stand out; a person who has never been counted
    says so in red where the date would go."""
    draw.rounded_rectangle([x, y, x + w, y + h], radius=8,
                           fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
    msgs = row.get("messages") or 0
    cc = row.get("cc") or 0
    voice_s = row.get("voiceSeconds") or 0
    f_v = _sans(PANEL_ROW + 5, True)
    f_l = _sans(PANEL_ROW)
    cells = [(_act_int(msgs), "messages", msgs > 0),
             (_act_int(cc), "clan chat", cc > 0),
             (_act_hours(voice_s), "hours", voice_s > 0)]
    cell_w = max(max(draw.textlength(l, font=f_l), draw.textlength(str(v), font=f_v))
                 for v, l, _a in cells) + 26
    cx = x + w - 14 - cell_w * len(cells)
    for i, (v, lab, active) in enumerate(cells):
        mx = cx + i * cell_w + cell_w / 2
        draw.text((mx - draw.textlength(str(v), font=f_v) / 2, y + 14), str(v),
                  font=f_v, fill=BONE if active else DIM)
        draw.text((mx - draw.textlength(lab, font=f_l) / 2, y + 14 + 36), lab,
                  font=f_l, fill=DIM)
    nf = _sans(PANEL_NAME, True)
    name = _panel_fit(draw, row.get("name") or "Unknown member", nf, w - 20 - cell_w * len(cells) - 40)
    draw.text((x + 20, y + 15), name, font=nf, fill=BONE)
    standing = str(row.get("standing") or "")
    prefix = "{} \u00b7 ".format(standing) if standing else ""
    sub_w = w - 20 - cell_w * len(cells) - 40
    if row.get("never"):
        draw.text((x + 20, y + 15 + 46), _panel_fit(draw, prefix + "Never active", _sans(PANEL_ROW, True), sub_w),
                  font=_sans(PANEL_ROW, True), fill=RED_HI)
    else:
        draw.text((x + 20, y + 15 + 46),
                  _panel_fit(draw, prefix + "Last active {}".format(row.get("lastActive") or "-"),
                             _sans(PANEL_ROW), sub_w),
                  font=_sans(PANEL_ROW), fill=DIM)


@_staff_density
def render_quiet_roster(data):
    """Quiet roster card (Owner Controls): one view of the clan
    roster, a section (Friends of the Clan, Guests, or Members)
    or the Gone Quiet view across all three, quietest first, one
    page of rows. The bot computes standing, the window totals and
    the last-active days; this only draws. The coverage floors ride
    under the header so a zero is never read as more than the store
    can honestly say. Drawn in the staff panel look: only as many
    rows as there are people, nothing under the row text size."""
    section_label = str(data.get("sectionLabel") or "")
    window_label = str(data.get("windowLabel") or "")
    rows = data.get("rows") or []
    cw = W - 2 * MARGIN
    probe = base_canvas(height=10, panel=False)[1]
    msg_since = data.get("messagesSince")
    voice_since = data.get("voiceSince")
    cc_since = data.get("ccSince")
    stats = [
        {"value": str(msg_since) if msg_since else "none yet", "label": "messages since"},
        {"value": str(voice_since) if voice_since else "none yet", "label": "voice since"},
        {"value": str(cc_since) if cc_since else "none yet", "label": "clan chat since"},
    ]
    caveat = "A clan chat zero means not heard while a relay was online \u2014 not proof of inactivity"
    cav_lines = _wrap(probe, caveat, _serif(PANEL_ROW), cw, lines=2)
    BAND_H = 112
    y0 = 196
    h = y0 + 40 + 14 + BAND_H + 14 + len(cav_lines) * 32 + 14
    h += 50 + (len(rows) * (QUIET_ROW_H + 10) if rows else 76)
    height = h + 34
    img, draw = base_canvas(height=height, panel=False)
    draw.text((MARGIN, 118), "Quiet Roster", font=_display(56), fill=RED_HI)
    sub = "{}  \u00b7  {} (UTC)  \u00b7  Page {} of {}  \u00b7  {} people".format(
        section_label, window_label, data.get("page") or 1, data.get("pages") or 1,
        _act_int(data.get("total") or 0))
    draw.text((MARGIN, 196), _panel_fit(draw, sub, _sans(PANEL_ROW + 3, True), cw),
              font=_sans(PANEL_ROW + 3, True), fill=BONE)
    y = y0 + 40 + 14
    # The coverage band: where each count starts, as number-over-label cells.
    draw.rounded_rectangle([MARGIN, y, MARGIN + cw, y + BAND_H], radius=10,
                           fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
    n = len(stats)
    f_v = _sans(PANEL_ROW + 5, True)
    f_l = _sans(PANEL_ROW)
    for i, st in enumerate(stats):
        cx = MARGIN + i * cw / n
        if i:
            draw.line([cx, y + 18, cx, y + BAND_H - 18], fill=BLOCK_EDGE, width=2)
        draw.text((cx + 24, y + 22), _panel_fit(draw, st["value"], f_v, cw / n - 40),
                  font=f_v, fill=BONE)
        draw.text((cx + 24, y + 22 + 38), st["label"], font=f_l, fill=DIM)
    y += BAND_H + 14
    for ln in cav_lines:
        draw.text((MARGIN, y), ln, font=_serif(PANEL_ROW), fill=DIM)
        y += 32
    y += 14
    draw.text((MARGIN, y), section_label.upper(), font=_sans(PANEL_ROW, True), fill=BONE)
    y += 34
    draw.line([MARGIN, y, MARGIN + cw, y], fill=RED, width=3)
    y += 16
    if not rows:
        draw.rounded_rectangle([MARGIN, y, MARGIN + cw, y + 66], radius=8,
                               fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
        draw.text((MARGIN + 20, y + 18),
                  _panel_fit(draw, data.get("emptyText") or "No one is in this section.",
                             _sans(PANEL_ROW, True), cw - 40),
                  font=_sans(PANEL_ROW, True), fill=DIM)
    for r in rows:
        _quiet_row(draw, MARGIN, y, cw, QUIET_ROW_H, r)
        y += QUIET_ROW_H + 10
    return to_png(img)


def render_activity_legacy(data):
    """Member activity card (/activity): server ranks, message and
    voice totals for 1d/7d/28d, top channels, and a per-day line
    chart. The bot computes and formats everything; this only draws.
    The chart scales each metric to its own max (the two units never
    share an axis), like Statbot's card."""
    name = str(data.get("name") or "Member")
    metric = data.get("metric") or "both"
    show_m = metric != "voice"
    show_v = metric != "messages"
    series = data.get("series") or []
    period_label = str(data.get("periodLabel") or "Last 7 days")

    top_rows = []
    tt = data.get("topText")
    if tt:
        top_rows.append(("# " + str(tt.get("name") or "Unknown channel"),
                         str(tt.get("value") or "")))
    tv = data.get("topVoice")
    if tv:
        top_rows.append((str(tv.get("name") or "Unknown channel"),
                         str(tv.get("value") or "")))

    # Layout, top to bottom, in the content column (MARGIN..+CONTENT_W).
    meta_y = 300
    ranks_label_y, ranks_y = 352, 390
    msg_label_y, msg_y = 536, 574
    voice_label_y, voice_y = 720, 758
    top_label_y, top_y = 904, 944
    top_h = 46 * max(1, len(top_rows))
    chart_label_y = top_y + top_h + 22
    plot_top = chart_label_y + 46
    plot_bot = plot_top + 150
    height = plot_bot + 66

    img, draw = base_canvas(height=height)
    big_name(img, draw, name)
    subject(draw, "Activity")

    meta = "Created {}".format(data.get("createdLabel") or "-")
    if data.get("joinedLabel") and data["joinedLabel"] != "-":
        meta += "  ·  Joined {}".format(data["joinedLabel"])
    mf = _serif(24)
    while draw.textlength(meta, font=mf) > CONTENT_W and mf.size > 17:
        mf = _serif(mf.size - 1)
    draw.text((MARGIN, meta_y), meta, font=mf, fill=DIM)

    def section_label(text, y):
        draw.text((MARGIN, y), text, font=_serif(25), fill=DIM)

    def tile_row(y, triples):
        tw = (CONTENT_W - (len(triples) - 1) * 14) // len(triples)
        for i, (value, label) in enumerate(triples):
            tile(draw, MARGIN + i * (tw + 14), y, tw, 112, value, label)

    # One Server ranks heading; the two ranks are its two tiles.
    section_label("Server ranks", ranks_label_y)
    tile_row(ranks_y, [
        (str(data.get("msgRank") or "No data"), "Messages"),
        (str(data.get("voiceRank") or "No data"), "Voice"),
    ])

    msgs = data.get("messages") or {}
    section_label("Messages", msg_label_y)
    tile_row(msg_y, [
        (str(msgs.get("d1") or "0"), "Last 24 hours"),
        (str(msgs.get("d7") or "0"), "Last 7 days"),
        (str(msgs.get("d28") or "0"), "Last 28 days"),
    ])

    voice = data.get("voice") or {}
    section_label("Voice activity", voice_label_y)
    tile_row(voice_y, [
        (str(voice.get("d1") or "0 hours"), "Last 24 hours"),
        (str(voice.get("d7") or "0 hours"), "Last 7 days"),
        (str(voice.get("d28") or "0 hours"), "Last 28 days"),
    ])

    section_label("Top channels", top_label_y)
    if top_rows:
        ry = top_y
        for label, value in top_rows:
            lf = _serif(26)
            text = label
            while draw.textlength(text, font=lf) > CONTENT_W - 240 and lf.size > 18:
                lf = _serif(lf.size - 1)
            draw.text((MARGIN, ry), text, font=lf, fill=BONE)
            vf = _serif(26, True)
            draw.text((MARGIN + CONTENT_W - draw.textlength(value, font=vf), ry),
                      value, font=vf, fill=BONE)
            ry += 46
    else:
        draw.text((MARGIN, top_y), "No data yet", font=_serif(24), fill=FAINT)

    # Chart heading, with the legend right-aligned over the plot.
    draw.text((MARGIN, chart_label_y), period_label, font=_serif(25), fill=DIM)
    legend = []
    if show_m:
        legend.append((LUCK_GREEN, "Messages"))
    if show_v:
        legend.append((RED_HI, "Voice"))
    lx = MARGIN + CONTENT_W
    lf = _sans(16)
    for color, word in reversed(legend):
        lx -= draw.textlength(word, font=lf)
        draw.text((lx, chart_label_y + 4), word, font=lf, fill=DIM)
        lx -= 22
        draw.rectangle([lx, chart_label_y + 6, lx + 14, chart_label_y + 20],
                       fill=color)
        lx -= 26

    x0, x1 = MARGIN, MARGIN + CONTENT_W
    for frac in (0.25, 0.5, 0.75, 1.0):
        gy = round(plot_bot - frac * (plot_bot - plot_top))
        draw.line([(x0, gy), (x1, gy)], fill=LINE, width=1)
    draw.line([(x0, plot_bot), (x1, plot_bot)], fill=DIM, width=1)

    def plot(key, color):
        vals = []
        for p in series:
            try:
                vals.append(float(p.get(key) or 0))
            except (TypeError, ValueError):
                vals.append(0.0)
        if len(vals) < 2 or max(vals) <= 0:
            return False
        top = max(vals)
        pts = []
        for i, v in enumerate(vals):
            px = x0 + (x1 - x0) * i / (len(vals) - 1)
            py = plot_bot - (v / top) * (plot_bot - plot_top)
            pts.append((px, py))
        draw.line(pts, fill=color, width=3, joint="curve")
        return True

    drew = False
    if show_m:
        drew = plot("m", LUCK_GREEN) or drew
    if show_v:
        drew = plot("v", RED_HI) or drew
    if not drew:
        nd = "No data yet"
        nf = _serif(24)
        draw.text((x0 + (x1 - x0 - draw.textlength(nd, font=nf)) / 2,
                   (plot_top + plot_bot) / 2 - 14), nd, font=nf, fill=FAINT)

    foot = "{}  ·  Times in UTC".format(period_label)
    ff = _sans(16)
    draw.text((MARGIN + (CONTENT_W - draw.textlength(foot, font=ff)) / 2,
               height - 44), foot, font=ff, fill=FAINT)
    return to_png(img)


# /total: the in-game skills tab, rendered by the pure-PIL panel module
# in tools/panel/ (assets baked from the approved renderer, 2026-11-26).
from panel.render_total import render_total as _panel_render_total


def render_total_card(data):
    levels = data.get("levels") or []
    return _panel_render_total([int(x) for x in levels], int(data.get("total")))


@_staff_density
@_staff_density
def render_needs_attention(data):
    """Needs Attention card: the six queues and the same words the
    embed panel carries, drawn as hub rows (cards-improve pass,
    Dec 26, 2026): the queue name leads, the count sits in a tag on
    the right, the oldest case sits under it and the wait gets its
    own tag beside it. Nothing under the row text size and no foot
    line. The bot computes the counts and the words; this only draws.
    Rows arrive as {name, count, countText, detail, waitText} in
    panel order."""
    rows = data.get("rows") or []
    cw = W - 2 * MARGIN
    probe = base_canvas(height=10, panel=False)[1]
    entries = []
    total = 0
    for row in rows:
        e = {"name": row.get("name"), "countText": row.get("countText"),
             "facts": row.get("detail")}
        if row.get("waitText"):
            e["chip"] = {"text": row["waitText"], "tone": "overdue"}
        if not row.get("count"):
            e["countText"] = row.get("countText")
        lines, h = _hub_entry_h(probe, e, cw)
        entries.append((e, lines))
        total += h + 10
    top = 244
    height = top + total + 24
    img, draw = base_canvas(height=height, panel=False)
    draw.text((MARGIN, 118), str(data.get("title") or "Needs Attention"),
              font=_display(56), fill=RED_HI)
    if data.get("intro"):
        draw.text((MARGIN, 198), str(data["intro"]), font=_serif(27, True), fill=BONE)
    y = top
    for e, lines in entries:
        y = _hub_entry(draw, MARGIN, y, cw, e, lines, img)
    return to_png(img)


# =====================================================================
# STAFF HUB (the one-card merge: Needs Attention queues + Reminders
# detail + WOM Sync cases on a single staff card; Dec 19, 2026:
# "Build it"). The v4 treatment throughout: a verdict line at the top,
# a red START HERE banner naming the single longest wait, wait chips
# coloured by urgency (blue today, amber days, red two weeks or more)
# with a plain legend, counts neutral, empty queues shrunk to one
# calm line, oldest first, mascot off, names shown once.
# =====================================================================

TONE_CHIPS = {
    "today": ((30, 58, 95), (140, 190, 255)),
    "days": ((84, 58, 14), (255, 196, 92)),
    "overdue": ((66, 18, 30), (255, 120, 130)),
    "none": ((38, 44, 66), (168, 178, 205)),
}
COUNT_CHIP_BG = (38, 44, 66)
COUNT_CHIP_TX = (168, 178, 205)
BANNER_BG = (163, 22, 33)
BLOCK_BG = (19, 24, 42)
BLOCK_EDGE = (46, 56, 88)


def render_member_360(data):
    """Member 360 (Dec 27, 2026: the drawn form of the staff 360
    card, ruled an improvement on the draft and sent the same day).
    The person's name in its own block, then one label-over-value
    block per field in the panel shape: the label small and grey,
    the value in serif under it, and a value's own lines standing
    as separate lines inside its block (the RSNs). The bot
    assembles the seven fields from the same live record the text
    form read (src/staff/member-360.js buildCardData); this only
    draws. No raw Discord ID stands in the picture (the staff card
    rule): the name carries the card. Payload: {name, fields:
    [{label, value}]}."""
    cw = W - 2 * MARGIN
    name = str(data.get("name") or "")
    probe = base_canvas(height=10, panel=False)[1]
    val_f = _serif(27)
    blocks = []
    for f in data.get("fields") or []:
        if not isinstance(f, dict):
            continue
        lines = []
        for part in str(f.get("value") or "").split("\n"):
            lines += _wrap(probe, part, val_f, cw - 32, lines=99)
        blocks.append((str(f.get("label") or ""), lines,
                       16 + 28 + 8 + len(lines) * 34 + 14))
    name_h = 16 + 44 + 14
    top = 118 + 64 + 26
    height = top + name_h + 12 + sum(h + 12 for _, _, h in blocks) + 40
    img, draw = base_canvas(height=height, panel=False)
    draw.text((MARGIN, 118), "Member 360", font=_display(64), fill=RED_HI)
    y = top
    draw.rounded_rectangle([MARGIN, y, MARGIN + cw, y + name_h], radius=8,
                           fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
    draw.text((MARGIN + 16, y + 13), name, font=_sans(44, True), fill=BONE)
    y += name_h + 12
    lab_f = _sans(26, True)
    for label, lines, h in blocks:
        draw.rounded_rectangle([MARGIN, y, MARGIN + cw, y + h], radius=8,
                               fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
        draw.text((MARGIN + 16, y + 12), label, font=lab_f, fill=DIM)
        ly = y + 16 + 28 + 6
        for ln in lines:
            draw.text((MARGIN + 16, ly), ln, font=val_f, fill=BONE)
            ly += 34
        y += h + 12
    return to_png(img)


_rank_icon_cache = {}


def rank_icon(slug):
    """A clan rank icon from assets/rank-icons/<slug>.png (the set
    the site uses), or None when the rank has no icon file."""
    if not slug:
        return None
    if slug in _rank_icon_cache:
        return _rank_icon_cache[slug]
    im = None
    path = os.path.join(ASSETS, "rank-icons", "{}.png".format(slug))
    if os.path.exists(path):
        try:
            from PIL import Image
            im = Image.open(path).convert("RGBA")
        except Exception:
            im = None
    _rank_icon_cache[slug] = im
    return im


def _rank_line_w(probe, rl):
    f = _sans(25)
    w = 0
    if rl.get("old") and rank_icon(rl.get("old")):
        w += 34
    w += probe.textlength(str(rl.get("oldName") or ""), font=f)
    w += probe.textlength(" to ", font=f)
    if rl.get("new") and rank_icon(rl.get("new")):
        w += 34
    w += probe.textlength(str(rl.get("newName") or ""), font=f)
    w += probe.textlength(str(rl.get("tail") or ""), font=f)
    return w


# Hub rows (the Staff Hub and every staff panel that is not the
# standing Modmail / Notes layout). Cards-improve pass, Dec 26, 2026:
# nothing under 25, names at 34, the tags sit beside the name and
# the detail line instead of on a line of their own.
HUB_ROW = 25
HUB_NAME = 34


def _hub_chip(draw, x1, y, text, bg, tx, maxw=None):
    # A tag is always drawn whole (hub cards pass, Dec 27, 2026: no
    # card ships with words trailing off). maxw stays in the call
    # shape; layouts that cannot give a tag room move its words to a
    # line of their own instead of cutting them.
    f = _sans(HUB_ROW, True)
    text = str(text or "")
    tw = draw.textlength(text, font=f) + 28
    draw.rounded_rectangle([x1 - tw, y, x1, y + 40], radius=20, fill=bg)
    draw.text((x1 - tw + 14, y + 6), text, font=f, fill=tx)
    return tw


def _hub_chip_w(probe, text):
    return probe.textlength(str(text or ""), font=_sans(HUB_ROW, True)) + 28


# The one type voice of the staff cards (hub cards pass, Dec 27,
# 2026): the display face for the card title only, and the house
# sans for every other word - names bold and bright, details regular
# and dim. The old-style serif under bold sans read as two voices.
def _hub_detail_font():
    return _sans(HUB_ROW)


# The START HERE lead (hub cards pass, Dec 27, 2026): the row that
# holds the longest wait carries the START HERE mark itself, a red
# band across its top, instead of a separate box above the list
# repeating the same person and the same wait.
HUB_LEAD_H = 40
LEAD_BG = (43, 15, 27)
LEAD_TX = (255, 120, 130)


def _calm_layout(probe, e, cw):
    """(side_lines, height) for a calm row: the right-hand words sit
    on the name line when they fit whole, else on lines of their own
    under the name, never cut."""
    side = str(e.get("countText") or "")
    plain = bool(e.get("plain"))
    name_x = 20 if plain else 54
    name_w = probe.textlength(str(e.get("name") or ""), font=_sans(HUB_ROW, True))
    if not side:
        return [], 66
    if plain:
        side_w = probe.textlength(side, font=_hub_detail_font())
    else:
        side_w = _hub_chip_w(probe, side)
    if name_x + name_w + 32 + side_w + 18 <= cw:
        return [], 66
    lines = _wrap(probe, side, _hub_detail_font(), cw - name_x - 20, lines=6)
    return lines, 66 + len(lines) * 32 + 4


def _hub_entry_h(probe, e, cw):
    lead = HUB_LEAD_H if e.get("lead") else 0
    if e.get("calm"):
        lines, h = _calm_layout(probe, e, cw)
        return lines, h + lead
    facts = str(e.get("facts") or "")
    rl = e.get("rankLine")
    chip = isinstance(e.get("chip"), dict) and e["chip"].get("text")
    count = bool(e.get("countText"))
    right2 = _hub_chip_w(probe, e["chip"]["text"]) + 18 if (chip and count) else 0
    if isinstance(rl, dict) and _rank_line_w(probe, rl) <= cw - 40 - right2:
        lines = []
        body = 34
    else:
        # The detail wraps beside the second tag when there is one,
        # full width otherwise, and never trails off.
        lines = _wrap(probe, facts, _hub_detail_font(), cw - 40 - right2, lines=6) if facts else []
        body = len(lines) * 32
        if chip and count:
            body = max(body, 46)
    return lines, lead + 16 + 40 + (body + 4 if body else 0) + 14


def _hub_lead_band(draw, x, y, w):
    f_b = _sans(HUB_ROW, True)
    draw.text((x + 20, y + 10), "START HERE", font=f_b, fill=LEAD_TX)
    sx = x + 20 + draw.textlength("START HERE", font=f_b)
    draw.text((sx, y + 10), "  \u00b7  Longest Wait On The Card", font=_sans(HUB_ROW), fill=LEAD_TX)


def _hub_entry(draw, x, y, w, e, lines, img=None):
    lead = bool(e.get("lead"))
    fill, edge, ew = (LEAD_BG, RED, 2) if lead else (BLOCK_BG, BLOCK_EDGE, 1)
    if e.get("calm"):
        side_lines, _h = _calm_layout(draw, e, w)
        if lead:
            _h += HUB_LEAD_H
        draw.rounded_rectangle([x, y, x + w, y + _h], radius=8,
                               fill=fill, outline=edge, width=ew)
        y0 = y
        if lead:
            _hub_lead_band(draw, x, y, w)
            y += HUB_LEAD_H
        plain = bool(e.get("plain"))
        name_x = x + 20
        if not plain:
            # The tick means nothing is waiting; a plain row (a door,
            # not a queue) carries none. The tick is drawn by hand:
            # the card's sans font has no check-mark glyph.
            draw.line([x + 20, y + 33, x + 27, y + 41], fill=DIM, width=3)
            draw.line([x + 27, y + 41, x + 40, y + 24], fill=DIM, width=3)
            name_x = x + 54
        count_text = str(e.get("countText") or "")
        f_name = _sans(HUB_ROW, True)
        draw.text((name_x, y + 18), str(e.get("name") or ""), font=f_name,
                  fill=BONE if plain else DIM)
        if count_text and not side_lines:
            if plain:
                tw = draw.textlength(count_text, font=_hub_detail_font())
                draw.text((x + w - 20 - tw, y + 18), count_text, font=_hub_detail_font(), fill=DIM)
            else:
                _hub_chip(draw, x + w - 18, y + 13, count_text, COUNT_CHIP_BG, COUNT_CHIP_TX)
        ly = y + 58
        for ln in side_lines:
            draw.text((name_x, ly), ln, font=_hub_detail_font(), fill=DIM)
            ly += 32
        return y0 + _h + 10
    name_f = _sans(HUB_NAME, True)
    detail_f = _hub_detail_font()
    _, h = _hub_entry_h(draw, e, w)
    if not e.get("_joined"):
        draw.rounded_rectangle([x, y, x + w, y + h], radius=8,
                               fill=fill, outline=edge, width=ew)
    y0 = y
    if lead:
        _hub_lead_band(draw, x, y, w)
        y += HUB_LEAD_H
    chip = e.get("chip") if isinstance(e.get("chip"), dict) and e["chip"].get("text") else None
    count_text = str(e.get("countText") or "")
    right = 0
    # Name line: the count tag when there is one, else the wait tag.
    if count_text:
        right = _hub_chip(draw, x + w - 18, y + 16, count_text, COUNT_CHIP_BG, COUNT_CHIP_TX) + 18
    elif chip:
        bg, tx = TONE_CHIPS.get(str(chip.get("tone") or "none"), TONE_CHIPS["none"])
        right = _hub_chip(draw, x + w - 18, y + 16, str(chip["text"]), bg, tx) + 18
    draw.text((x + 20, y + 15), _panel_fit(draw, e.get("name"), name_f, w - 40 - right - 16),
              font=name_f, fill=BONE)
    ly = y + 16 + 40 + 2
    rl = e.get("rankLine")
    if chip and count_text:
        bg, tx = TONE_CHIPS.get(str(chip.get("tone") or "none"), TONE_CHIPS["none"])
        _hub_chip(draw, x + w - 18, ly + 2, str(chip["text"]), bg, tx)
        ly += 4
    if isinstance(rl, dict) and img is not None and not lines:
        sx = x + 20
        for key, name_key in (("old", "oldName"), ("new", "newName")):
            if key == "new":
                draw.text((sx, ly), " to ", font=detail_f, fill=DIM)
                sx += int(round(draw.textlength(" to ", font=detail_f)))
            icon = rank_icon(rl.get(key))
            if icon:
                from PIL import Image
                _ic = icon.resize((28 * _ss(), 28 * _ss()), Image.NEAREST)
                img.paste(_ic, (int(round(sx * _ss())), int(round((ly + 1) * _ss()))), _ic)
                sx += 34
            label = str(rl.get(name_key) or "")
            draw.text((sx, ly), label, font=detail_f, fill=DIM)
            sx += int(round(draw.textlength(label, font=detail_f)))
        tail = str(rl.get("tail") or "")
        if tail:
            draw.text((sx, ly), tail, font=detail_f, fill=DIM)
    else:
        for ln in lines:
            draw.text((x + 20, ly), ln, font=detail_f, fill=DIM)
            ly += 32
    return y0 + h + 10


# =====================================================================
# STANDING PANEL LAYOUT (Dec 26, 2026, the panels improvement pass):
# the Modmail panel and the Mod-And-Notes dashboard. Payloads that
# carry layout: "panel" draw here; every other staff card keeps the
# hub layout below untouched. The owner's rules for these two:
# no text smaller than the row text, no instruction lines, no foot
# line, no dead space, the person's name the biggest and brightest
# thing on its row. Modmail is the inbox (a count band leads);
# Notes is the record (the rows lead, the totals close the card as
# a proper row at the same size).
#
# Payload: {layout: "panel", title,
#           hero?: {value, label},          the count band
#           stats?: [{value, label}],       in the count band when
#                                           there is a hero, else a
#                                           totals row under the list
#           sections: [{title, rows: [{name, side?, sub?, chip?,
#                       more?}]} | {title, calm}]}
# =====================================================================

PANEL_ROW = 25          # the row text size: the floor for every word
PANEL_NAME = 34         # names: the biggest, brightest thing on a row
PANEL_STAT = 46         # stat numbers in the count band / totals row


def _panel_fit(draw, text, font, width):
    text = str(text or "")
    if draw.textlength(text, font=font) <= width:
        return text
    while text and draw.textlength(text + "\u2026", font=font) > width:
        text = text[:-1]
    return text.rstrip() + "\u2026"


def _panel_row_layout(probe, row, cw):
    """(sub_lines, height) for one panel row."""
    if row.get("more"):
        return [], 60
    sub = str(row.get("sub") or "")
    lines = _wrap(probe, sub, _sans(PANEL_ROW), cw - 40, lines=6) if sub else []
    return lines, 16 + 40 + (len(lines) * 32 + 4 if lines else 0) + 14


def _panel_stat_cells(draw, x0, x1, y, h, stats, align_right=False):
    """Stat cells (number over its label) split across x0..x1 with a
    thin divider between them, vertically centred in the band."""
    if not stats:
        return
    f_v = _sans(PANEL_STAT, True)
    f_l = _sans(PANEL_ROW)
    n = len(stats)
    cell_w = (x1 - x0) / n
    block_h = PANEL_STAT + 8 + PANEL_ROW + 4
    ty = y + (h - block_h) / 2 - 4
    for i, st in enumerate(stats):
        cx = x0 + i * cell_w
        if i:
            draw.line([cx, y + 20, cx, y + h - 20], fill=BLOCK_EDGE, width=2)
        label = _panel_fit(draw, st.get("label"), f_l, cell_w - 44)
        draw.text((cx + 24, ty), str(st.get("value") or "0"), font=f_v, fill=BONE)
        draw.text((cx + 24, ty + PANEL_STAT + 10), label, font=f_l, fill=DIM)


def _panel_head_repeats(sec, title, hero):
    """A section header that only repeats the card title, or the
    count band's label right above it (Modmail's "WAITING" under "3
    WAITING NOW"), is not drawn: each name once (hub cards pass,
    Dec 27, 2026). A calm or empty section keeps its header so its
    line still says what is empty."""
    t = sec.get("title")
    if _repeats_title(t, title):
        return True
    if hero and not sec.get("calm") and _repeats_title(t, hero.get("label")):
        return True
    return False


def _render_panel(data):
    sections = data.get("sections") or []
    cw = W - 2 * MARGIN
    probe = base_canvas(height=10, panel=False)[1]
    hero = data.get("hero") if isinstance(data.get("hero"), dict) else None
    stats = [s for s in (data.get("stats") or []) if isinstance(s, dict)]
    HERO_H = 156
    FOOT_H = 112
    # Layout pass.
    y0 = 196
    h = y0
    if hero:
        h += HERO_H + 26
    laid = []
    title = str(data.get("title") or "")
    for sec in sections:
        rows = []
        head = 0 if _panel_head_repeats(sec, title, hero) else 50
        if sec.get("calm"):
            sh = head + 66 + 10
        else:
            sh = head
            for r in sec.get("rows") or []:
                lines, rh = _panel_row_layout(probe, r, cw)
                rows.append((r, lines, rh))
                sh += rh + 10
        laid.append((sec, rows))
        h += sh
    if stats and not hero:
        h += 6 + FOOT_H + 10
    height = h - 10 + 44
    img, draw = base_canvas(height=height, panel=False)
    draw.text((MARGIN, 118), str(data.get("title") or ""),
              font=_display(56), fill=RED_HI)
    y = y0
    if hero:
        # The count band: the inbox's lead. A red edge on the left,
        # the count huge, its label in red caps beside it, the
        # week's numbers at full size on the right.
        draw.rounded_rectangle([MARGIN, y, MARGIN + cw, y + HERO_H], radius=10,
                               fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
        value = str(hero.get("value") or "0")
        f_val = _display(150)
        bb = draw.textbbox((0, 0), value, font=f_val)
        vx = MARGIN + 36
        vy = y + (HERO_H - (bb[3] - bb[1])) / 2 - bb[1]
        draw.text((vx, vy), value, font=f_val, fill=BONE)
        label = str(hero.get("label") or "").upper()
        f_lab = _sans(32, True)
        lx = vx + (bb[2] - bb[0]) + 30
        stats_w = 0
        if stats:
            # Each cell as wide as its widest word plus padding, so a
            # label never clips; the count keeps the left of the band.
            f_l = _sans(PANEL_ROW)
            f_v = _sans(PANEL_STAT, True)
            cell = max(max(draw.textlength(str(st.get("label") or ""), font=f_l),
                           draw.textlength(str(st.get("value") or ""), font=f_v))
                       for st in stats) + 52
            stats_w = min(cw * 0.58, cell * len(stats))
        label = _panel_fit(draw, label, f_lab, MARGIN + cw - stats_w - lx - 20)
        draw.text((lx, y + HERO_H / 2 - 20), label, font=f_lab, fill=RED_HI)
        if stats:
            sx0 = MARGIN + cw - stats_w
            draw.line([sx0, y + 20, sx0, y + HERO_H - 20], fill=BLOCK_EDGE, width=2)
            _panel_stat_cells(draw, sx0, MARGIN + cw, y, HERO_H, stats)
        y += HERO_H + 26
    f_sec = _sans(PANEL_ROW, True)
    f_name = _sans(PANEL_NAME, True)
    f_row = _sans(PANEL_ROW)
    f_chip = _sans(PANEL_ROW, True)
    f_sub = _sans(PANEL_ROW)
    for sec, rows in laid:
        if not _panel_head_repeats(sec, title, hero):
            draw.text((MARGIN, y), str(sec.get("title") or "").upper(), font=f_sec, fill=BONE)
            y += 34
            draw.line([MARGIN, y, MARGIN + cw, y], fill=RED, width=3)
            y += 16
        if sec.get("calm"):
            draw.rounded_rectangle([MARGIN, y, MARGIN + cw, y + 66], radius=8,
                                   fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
            # The tick means all clear; a failed read (unread: true)
            # draws its line without one.
            tx0 = MARGIN + 20
            if not sec.get("unread"):
                draw.line([MARGIN + 20, y + 33, MARGIN + 27, y + 41], fill=DIM, width=3)
                draw.line([MARGIN + 27, y + 41, MARGIN + 40, y + 24], fill=DIM, width=3)
                tx0 = MARGIN + 54
            draw.text((tx0, y + 18),
                      _panel_fit(draw, sec["calm"], f_chip, MARGIN + cw - 20 - tx0),
                      font=f_chip, fill=DIM)
            y += 66 + 10
            continue
        for r, lines, rh in rows:
            x = MARGIN
            draw.rounded_rectangle([x, y, x + cw, y + rh], radius=8,
                                   fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
            if r.get("more"):
                draw.text((x + 20, y + 16), _panel_fit(draw, r.get("name"), f_chip, cw - 40),
                          font=f_chip, fill=DIM)
                y += rh + 10
                continue
            right_w = 0
            chip = r.get("chip") if isinstance(r.get("chip"), dict) else None
            side = str(r.get("side") or "")
            if chip and chip.get("text"):
                ctext = _panel_fit(draw, chip["text"], f_chip, cw * 0.45)
                bg, tx = TONE_CHIPS.get(str(chip.get("tone") or "none"), TONE_CHIPS["none"])
                tw = draw.textlength(ctext, font=f_chip) + 28
                draw.rounded_rectangle([x + cw - 18 - tw, y + 16, x + cw - 18, y + 56],
                                       radius=20, fill=bg)
                draw.text((x + cw - 18 - tw + 14, y + 22), ctext, font=f_chip, fill=tx)
                right_w = tw + 18
            elif side:
                stext = _panel_fit(draw, side, f_row, cw * 0.45)
                tw = draw.textlength(stext, font=f_row)
                draw.text((x + cw - 20 - tw, y + 24), stext, font=f_row, fill=DIM)
                right_w = tw + 20
            name = _panel_fit(draw, r.get("name"), f_name, cw - 40 - right_w - 20)
            draw.text((x + 20, y + 15), name, font=f_name, fill=BONE)
            ly = y + 16 + 40 + 2
            for ln in lines:
                draw.text((x + 20, ly), ln, font=f_sub, fill=DIM)
                ly += 32
            y += rh + 10
    if stats and not hero:
        # The totals row: the record's closing line, at full size.
        y += 6
        draw.rounded_rectangle([MARGIN, y, MARGIN + cw, y + FOOT_H], radius=10,
                               fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
        _panel_stat_cells(draw, MARGIN, MARGIN + cw, y, FOOT_H, stats)
    return to_png(img)


# Where a staff card's content starts when it carries no verdict line:
# right under the title (hub cards pass, Dec 27, 2026), the standing
# panel layout's own start.
HUB_TOP_BARE = 196


def _name_words(text):
    import re
    return [w for w in re.findall(r"[a-z0-9]+", str(text or "").lower())]


def _repeats_title(label, title):
    """True when a header line only says the card's name again (the
    WOM Sync card's "WOM SYNC" under "WOM Sync Check", Gone Quiet's
    "GONE QUIET" under "Gone Quiet"): one name, once."""
    words = _name_words(label)
    if not words:
        return False
    tw = set(_name_words(title))
    return all(w in tw for w in words)


# Sheets stacked on top of a staff card are baked pictures. Two fixes
# ride at paste time (hub cards pass, Dec 27, 2026), in the sheet's
# own 1x pixel rows: the foot line (the wordmark name and "rank reference",
# drawn far under the 25px floor and only repeating the wordmark) is
# cut with the empty band around it, and the old-style subtitle is
# redrawn in the card's one sans voice, same words.
SHEET_FIXES = {
    "cc-rank-sheet": {
        "cut": (618, 688),
        "caption": (196, 238, "The in-game rank icons, for the CC checklist."),
    },
}


def _trim_sheet(sheet, name):
    fix = SHEET_FIXES.get(name)
    if not fix or not fix.get("cut"):
        return sheet
    from PIL import Image
    s = _ss()
    # The sheet arrives resized to the card width; map its 1x rows.
    k = sheet.width / float(W)
    a, b = int(fix["cut"][0] * k), int(fix["cut"][1] * k)
    if not (0 < a < b < sheet.height):
        return sheet
    out = Image.new("RGB", (sheet.width, sheet.height - (b - a)), BG)
    out.paste(sheet.crop((0, 0, sheet.width, a)), (0, 0))
    out.paste(sheet.crop((0, b, sheet.width, sheet.height)), (0, a))
    return out


def _sheet_caption(draw, name):
    fix = SHEET_FIXES.get(name)
    if not fix or not fix.get("caption"):
        return
    y0, y1, text = fix["caption"]
    draw.rectangle([0, y0, W, y1], fill=BG)
    draw.text((MARGIN, 198), text, font=_sans(27, True), fill=BONE)


@_staff_density
def render_staff_hub(data):
    """The one staff card. The bot computes every word and number;
    this only draws. Sections arrive in display order, entries
    oldest first. An optional hero ({value, label}) draws one big
    number under the verdict, the count-led lead (the Modmail
    panel's waiting count, Dec 26, 2026); payloads that do not set
    it draw exactly as before. Payloads with layout: "panel" (the
    Modmail panel and the Mod-And-Notes dashboard) draw in the
    standing panel layout above instead."""
    if data.get("layout") == "panel":
        return _render_panel(data)
    sections = data.get("sections") or []
    cw = W - 2 * MARGIN
    # Optional sheet image stacked on top of the card (Dec 20,
    # 2026: "Put one card on top of each other"): the CC
    # rank sheet rides INSIDE the checklist card as one tall
    # picture instead of a second attachment beside it. The sheet
    # covers the wordmark; the card content starts below it.
    sheet = None
    ts = str(data.get("topSheet") or "")
    if ts:
        try:
            from PIL import Image as _Im
            _p = os.path.join(ASSETS, ts + ".png")
            sheet = _Im.open(_p).convert("RGB")
            tw = W * _ss()
            if sheet.width != tw:
                sheet = sheet.resize((tw, int(sheet.height * tw / sheet.width)))
        except Exception:
            sheet = None
    if sheet is not None:
        sheet = _trim_sheet(sheet, ts)
    # the sheet already carries the wordmark: no empty band under it
    off = (sheet.height // _ss() - 88) if sheet is not None else 0
    probe = base_canvas(height=10, panel=False)[1]
    title = str(data.get("title") or "Staff Hub")
    verdict = str(data.get("verdict") or "")
    # START HERE rides the lead row itself when the bot marks one
    # (hub cards pass, Dec 27, 2026); the separate box stands only
    # for a payload that marks no row.
    has_lead = any(isinstance(e, dict) and e.get("lead")
                   for sec in sections for grp in (sec.get("groups") or [])
                   for e in (grp.get("entries") or []))
    start_here = data.get("startHere") if not has_lead else None
    # Layout pass: measure everything before fixing the height. With
    # no verdict line the content starts right under the title (the
    # Controls cards opened on an empty verdict slot).
    top = (244 if verdict else HUB_TOP_BARE) + off
    hero = data.get("hero") if isinstance(data.get("hero"), dict) else None
    if hero:
        top += 132
    if start_here:
        top += 116
    total = 0
    laid = []
    def _norm(t):
        return " ".join(_name_words(t))
    # An empty card's calm line that only repeats the verdict word for
    # word ("Nobody is on the quiet list." twice) is not drawn, nor its
    # header: the verdict already says the whole state once.
    sections = [sec for sec in sections
                if not (sec.get("calm") and verdict and _norm(sec["calm"]) == _norm(verdict))]
    for sec in sections:
        show_title = not _repeats_title(sec.get("title"), title)
        sec_h = 52 if show_title else 0
        groups = []
        if sec.get("calm"):
            sec_h += 36 if show_title else 46
        else:
            for grp in sec.get("groups") or []:
                entries = []
                label = grp.get("label")
                if label and _repeats_title(label, title):
                    label = None
                if label:
                    sec_h += 34
                joined = bool(sec.get("joined"))
                for e in grp.get("entries") or []:
                    if joined:
                        e = dict(e, _joined=True)
                    lines, h = _hub_entry_h(probe, e, cw)
                    entries.append((e, lines, h))
                    sec_h += h + (0 if joined else 10)
                sec_h += 14 if joined else 4
                groups.append((label, entries))
        sec_h += 10
        laid.append((sec, show_title, groups, sec_h))
        total += sec_h
    height = top + total + 34
    img, draw = base_canvas(height=height, panel=False)
    if sheet is not None:
        from PIL import ImageDraw as _ID2
        img.paste(sheet, (0, 0))
        draw = _wrap_draw(_ID2.Draw(img))
        _sheet_caption(draw, ts)
    draw.text((MARGIN, 118 + off), title, font=_display(56), fill=RED_HI)
    if verdict:
        draw.text((MARGIN, 198 + off), verdict, font=_sans(27, True), fill=BONE)
    y = (244 if verdict else HUB_TOP_BARE) + off
    if hero:
        # The lead number, drawn large in the display font: the
        # count itself in bone, its label in red caps beside it.
        value = str(hero.get("value") or "")
        label = str(hero.get("label") or "")
        f_val = _display(118)
        draw.text((MARGIN, y - 4), value, font=f_val, fill=BONE)
        if label:
            vw = draw.textlength(value, font=f_val)
            draw.text((MARGIN + vw + 30, y + 34), label.upper(),
                      font=_sans(28, True), fill=RED_HI)
        y += 132
    if start_here:
        sh = start_here
        sh_text = str(sh.get("text") or "") if isinstance(sh, dict) else str(sh)
        sh_chip = str(sh.get("chip") or "") if isinstance(sh, dict) else ""
        draw.rounded_rectangle([MARGIN, y, MARGIN + cw, y + 104], radius=10,
                               fill=LEAD_BG, outline=RED, width=2)
        draw.text((MARGIN + 20, y + 12), "START HERE", font=_sans(HUB_ROW, True),
                  fill=LEAD_TX)
        f_b = _sans(30, True)
        if sh_chip:
            _hub_chip(draw, MARGIN + cw - 18, y + 12, sh_chip, (66, 18, 30), LEAD_TX)
        draw.text((MARGIN + 20, y + 52), _panel_fit(draw, sh_text, f_b, cw - 40),
                  font=f_b, fill=BONE)
        y += 116
    f_sec = _sans(25, True)
    f_grp = _sans(25, True)
    f_calm = _sans(25)
    for sec, show_title, groups, _sec_h in laid:
        if show_title:
            draw.text((MARGIN, y), str(sec.get("title") or "").upper(), font=f_sec, fill=BONE)
            y += 34
            draw.line([MARGIN, y, MARGIN + cw, y], fill=RED, width=3)
            y += 18
        if sec.get("calm"):
            draw.text((MARGIN, y), str(sec["calm"]), font=f_calm, fill=DIM)
            y += 46
            continue
        for label, entries in groups:
            if label:
                draw.text((MARGIN, y), str(label), font=f_grp, fill=GOLD)
                y += 34
            if sec.get("joined") and entries:
                # One block per group (hub cards pass, Dec 27, 2026):
                # the group's rows share one frame with a hairline
                # between them, so a group reads as one thing.
                bh = sum(_h for _e, _l, _h in entries)
                draw.rounded_rectangle([MARGIN, y, MARGIN + cw, y + bh], radius=8,
                                       fill=BLOCK_BG, outline=BLOCK_EDGE, width=1)
                for i, (e, lines, _h) in enumerate(entries):
                    if i:
                        draw.line([MARGIN + 20, y, MARGIN + cw - 20, y], fill=BLOCK_EDGE, width=1)
                    _hub_entry(draw, MARGIN, y, cw, e, lines, img)
                    y += _h
                y += 14
                continue
            for e, lines, _h in entries:
                y = _hub_entry(draw, MARGIN, y, cw, e, lines, img)
            y += 4
        y += 10
    return to_png(img)


# The Wrapped slide renderer (Dec 19, 2026, Owner: "Go research how
# these things look"). Built on the recap language shared by Spotify
# Wrapped, PlayStation Wrap-Up, Xbox Year in Review, Duolingo's year
# review and game run-completion screens: one fact per screen, the
# number enormous, the headline states the insight not the metric,
# a loud full-bleed gradient per screen, supporting numbers only as
# a small tile row at the bottom. The bot computes the words; this
# only draws. Payload: {kicker, headline, color, hero {value, label,
# sub}, second {value, label, sub} | null, tiles [{value, label}],
# note, footer}.
WRAPPED_COLORS = {
    "crimson": ((128, 16, 36), (40, 5, 16), (255, 196, 92)),
    "violet": ((80, 34, 148), (24, 10, 52), (196, 168, 255)),
    "royal": ((36, 68, 168), (10, 18, 52), (150, 200, 255)),
    "ember": ((158, 78, 10), (52, 26, 4), (255, 214, 130)),
    "teal": ((8, 104, 96), (4, 34, 36), (140, 240, 220)),
}
WRAPPED_SOFT = (226, 222, 235)


def _wrapped_fit(draw, text, width, start):
    size = start
    while size > 40 and draw.textlength(text, font=_sans(size, True)) > width:
        size -= 8
    return _sans(size, True), size


OSRS_YELLOW = (255, 255, 0)
OSRS_ORANGE = (255, 152, 31)
OSRS_PARCH = (216, 198, 158)
OSRS_SOFT = (233, 227, 209)
OSRS_BROWN = (66, 46, 20)
_wrapped_art_cache = {}


def _wrapped_art(name):
    """Real game art for the wrapped slides, from
    assets/wrapped-art/<name>.png (OSRS Wiki renders, self-hosted)."""
    if not name:
        return None
    if name in _wrapped_art_cache:
        return _wrapped_art_cache[name]
    im = None
    path = os.path.join(ASSETS, "wrapped-art", "{}.png".format(name))
    if os.path.exists(path):
        try:
            from PIL import Image
            im = Image.open(path).convert("RGBA")
        except Exception:
            im = None
    _wrapped_art_cache[name] = im
    return im


def _osrs_fit(draw, text, width, start):
    """Largest bold-sans size whose stroked width fits."""
    size = start
    while size > 40:
        font = _sans(size, True)
        sw = max(4, size // 14)
        if draw.textlength(text, font=font) + 2 * sw <= width:
            return font, size, sw
        size -= 8
    font = _sans(size, True)
    return font, size, max(4, size // 14)


def _osrs_bg(height, parchment):
    """Stone or parchment surface: vertical tone shift, speckle,
    darkened edges. Deterministic per height."""
    import random
    from PIL import Image, ImageDraw, ImageFilter
    if parchment:
        top, bot = (224, 205, 163), (186, 163, 111)
    else:
        top, bot = (76, 66, 51), (30, 25, 20)
    img = Image.new("RGB", (W, height), top)
    grad = ImageDraw.Draw(img)
    for row in range(height):
        t = row / max(1, height - 1)
        grad.line([(0, row), (W, row)], fill=tuple(
            round(top[i] + (bot[i] - top[i]) * t) for i in range(3)))
    rng = random.Random(1234 + height)
    spk = ImageDraw.Draw(img, "RGBA")
    for _ in range(height * 2):
        x, y = rng.randrange(W), rng.randrange(height)
        r = rng.randrange(1, 4)
        if parchment:
            fill = (120, 96, 52, rng.randrange(14, 44))
        else:
            fill = (0, 0, 0, rng.randrange(16, 52)) if rng.random() < 0.6 \
                else (255, 244, 214, rng.randrange(8, 26))
        spk.ellipse([x - r, y - r, x + r, y + r], fill=fill)
    vig = Image.new("L", (W, height), 0)
    vd = ImageDraw.Draw(vig)
    vd.ellipse([-int(W * 0.25), -int(height * 0.35),
                int(W * 1.25), int(height * 1.3)], fill=255)
    vig = vig.filter(ImageFilter.GaussianBlur(160))
    dark = Image.new("RGB", (W, height),
                     (46, 38, 24) if parchment else (10, 8, 6))
    img = Image.composite(img, dark, vig.point(lambda v: 110 + v * 145 // 255))
    return img


def _osrs_color_bg(height, top_rgb, bot_rgb, accent):
    """The Wrapped loud colour field, deepened toward game tones
    and finished with stone speckle and darkened edges."""
    import random
    from PIL import Image, ImageDraw, ImageFilter
    top = tuple(round(c * 0.78) for c in top_rgb)
    bot = tuple(round(c * 0.72) for c in bot_rgb)
    img = Image.new("RGB", (W, height), top)
    grad = ImageDraw.Draw(img)
    for row in range(height):
        t = row / max(1, height - 1)
        grad.line([(0, row), (W, row)], fill=tuple(
            round(top[i] + (bot[i] - top[i]) * t) for i in range(3)))
    glow = Image.new("RGBA", (W, height), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-320, -260, 420, 480], fill=accent + (46,))
    gd.ellipse([W - 380, height - 520, W + 340, height + 200], fill=accent + (34,))
    img = Image.alpha_composite(img.convert("RGBA"),
                                glow.filter(ImageFilter.GaussianBlur(110))).convert("RGB")
    rng = random.Random(1234 + height)
    spk = ImageDraw.Draw(img, "RGBA")
    for _ in range(height * 2):
        x, y = rng.randrange(W), rng.randrange(height)
        r = rng.randrange(1, 4)
        fill = (0, 0, 0, rng.randrange(16, 52)) if rng.random() < 0.6 \
            else (255, 244, 214, rng.randrange(8, 26))
        spk.ellipse([x - r, y - r, x + r, y + r], fill=fill)
    vig = Image.new("L", (W, height), 0)
    vd = ImageDraw.Draw(vig)
    vd.ellipse([-int(W * 0.25), -int(height * 0.35),
                int(W * 1.25), int(height * 1.3)], fill=255)
    vig = vig.filter(ImageFilter.GaussianBlur(160))
    dark = Image.new("RGB", (W, height), (8, 6, 5))
    return Image.composite(img, dark, vig.point(lambda v: 120 + v * 135 // 255))


# --- Recap deck visual rework (Dec 20, 2026, Owner: the deck
# "needs 100% to be improved visually", readability first). One
# system for every slide, the /profile card standard: dark stone,
# bone type, the slide colour carried by accents only, no outlined
# yellow lettering, generous spacing. Wording and data are the
# bot's; only the look lives here.

RC_BONE = (233, 230, 220)
RC_SOFT = (178, 182, 194)
RC_FAINT = (148, 152, 164)
RC_PANEL = (22, 27, 45)
RC_EDGE = (54, 62, 88)
RC_GOLD = (255, 206, 72)
RC_INK = (66, 46, 20)
RC_INK_SOFT = (110, 86, 48)


def _rc_fit(draw, text, width, start, floor=28):
    """Largest bold sans whose plain width fits (no stroke)."""
    size = start
    while size > floor:
        font = _sans(size, True)
        if draw.textlength(str(text), font=font) <= width:
            return font, size
        size -= 6
    return _sans(floor, True), floor


def _rc_surface(height, seed):
    return _recap_surface(height, (23, 26, 38), (10, 11, 17), seed, (5, 5, 8))


def _e5_tiles_h(draw, tiles):
    """Height _rc_tiles will draw (label lines at the 25px floor)."""
    if not tiles:
        return 0
    tw = (W - 2 * MARGIN - 16 * (len(tiles) - 1)) // len(tiles)
    f = _sans(25)
    n = max(len(_wrap(draw, str(t.get("label") or ""), f, tw - 44, lines=2))
            for t in tiles)
    return 78 + 30 * max(n, 1) + 14


def _rc_tiles(draw, y, tiles, accent, ink=None):
    """System tiles: stone panels, accent value, quiet label.
    E5: labels at the 25px floor in the bright bone tone (they
    carry names), tile height follows the label lines."""
    cw = W - 2 * MARGIN
    gap = 16
    tw = (cw - gap * (len(tiles) - 1)) // len(tiles)
    f_tval = _sans(44, True)
    f_tlab = _sans(25)
    val_c = accent if ink is None else ink
    lab_c = (240, 238, 232) if ink is None else RC_INK
    fill = RC_PANEL if ink is None else (240, 226, 182)
    edge = RC_EDGE if ink is None else (146, 120, 74)
    wraps = [_wrap(draw, str(t.get("label") or ""), f_tlab, tw - 44, lines=2)
             for t in tiles]
    th = 78 + 30 * max([len(w) for w in wraps] or [1]) + 14
    for i, t in enumerate(tiles):
        x = MARGIN + i * (tw + gap)
        draw.rounded_rectangle([x, y, x + tw, y + th], radius=12,
                               fill=fill, outline=edge, width=2)
        draw.text((x + 22, y + 16), str(t.get("value") or ""), font=f_tval, fill=val_c)
        ly = y + 78
        for line in wraps[i]:
            draw.text((x + 22, ly), line, font=f_tlab, fill=lab_c)
            ly += 30
    return y + th


def _rc_paste(img, im, x, y):
    from PIL import Image, ImageDraw, ImageFilter
    shadow = Image.new("RGBA", im.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).bitmap((0, 0), im.split()[3], fill=(0, 0, 0, 150))
    blur = shadow.filter(ImageFilter.GaussianBlur(10))
    img.paste(blur, (x + 8, y + 12), blur)
    img.paste(im, (x, y), im)


def _rc_fit_art(im, box_w, box_h):
    from PIL import Image
    if im is None:
        return None
    scale = min(box_w / im.width, box_h / im.height)
    return im.resize((max(1, round(im.width * scale)),
                      max(1, round(im.height * scale))), Image.LANCZOS)


def render_wrapped_osrs(data):
    """The recap deck's stat slides in the reworked system: dark
    stone, bone headline, the hero number in the slide accent with
    no outline, stone tiles. Parchment closes the deck in brown
    ink."""
    from PIL import Image, ImageDraw
    parchment = str(data.get("surface") or "") == "parchment"
    _top, _bot, accent = WRAPPED_COLORS.get(
        str(data.get("color") or "crimson"), WRAPPED_COLORS["crimson"])
    cw = W - 2 * MARGIN
    probe = ImageDraw.Draw(Image.new("RGB", (W, 10)))

    kicker = str(data.get("kicker") or "")
    headline = str(data.get("headline") or "")
    hero = data.get("hero") or {}
    second = data.get("second") or None
    tiles = [t for t in (data.get("tiles") or [])][:3]
    note = str(data.get("note") or "")

    art = _wrapped_art(str(data.get("art") or ""))
    art2 = _wrapped_art(str(data.get("art2") or ""))

    if parchment:
        head_c, hero_c, label_c, sub_c = RC_INK, (146, 84, 10), RC_INK, RC_INK_SOFT
        kick_c = (146, 84, 10)
    else:
        head_c, hero_c, label_c, sub_c = RC_BONE, accent, RC_BONE, RC_SOFT
        kick_c = accent

    text_w = cw - (476 if art else 0)
    art_im = _rc_fit_art(art, 440, 9999) if art else None
    head_font, head_size = _rc_fit(probe, headline, text_w, 62) if headline else (_sans(62, True), 62)
    head_lines = _wrap(probe, headline, head_font, text_w, lines=3) if headline else []
    hero_font, hero_size = _rc_fit(probe, str(hero.get("value") or ""), text_w, 205)
    f_hlabel = _sans(36, True)
    f_hsub = _sans(28)
    label_lines = _wrap(probe, str(hero.get("label") or ""), f_hlabel, text_w, lines=2)
    sub_lines = _wrap(probe, str(hero.get("sub") or ""), f_hsub, text_w, lines=2) if hero.get("sub") else []
    if second:
        sec_text_w = cw - (496 if art2 else 0)
        sec_font, sec_size = _rc_fit(probe, str(second.get("value") or ""), sec_text_w, 120)
        f_slabel = _sans(32, True)
        f_ssub = _sans(26)
        slabel_lines = _wrap(probe, str(second.get("label") or ""), f_slabel, sec_text_w, lines=2)
        ssub_lines = _wrap(probe, str(second.get("sub") or ""), f_ssub, sec_text_w, lines=2) if second.get("sub") else []
        art2_im = _rc_fit_art(art2, 460, 300) if art2 else None
    f_note = _sans(27)
    note_lines = _wrap(probe, note, f_note, cw, lines=3) if note else []

    # Measure pass.
    y = 118
    if kicker:
        y += 38
    y += 14
    head_top = y
    y += len(head_lines) * (head_size + 16)
    y += 26
    rule_y = y
    y += 34
    hero_top = y
    y += hero_size + 16 + len(label_lines) * 44 + (len(sub_lines) * 36 if sub_lines else 0) + 10
    text_bottom = y
    art_bottom = hero_top + (art_im.height if art_im else 0)
    if second:
        y += 30
        sec_top = y
        y += sec_size + 14 + len(slabel_lines) * 40 + (len(ssub_lines) * 34 if ssub_lines else 0) + 8
        text_bottom = y
        art2_bottom = sec_top + (art2_im.height if art2_im else 0)
    else:
        sec_top = None
        art2_bottom = 0
    content_bottom = max(text_bottom, art_bottom, art2_bottom)
    if tiles:
        content_bottom += 30 + _e5_tiles_h(probe, tiles)
    if note_lines:
        content_bottom += 26 + len(note_lines) * 38
    height = content_bottom + 96

    if parchment:
        img = _osrs_bg(height, True)
    else:
        seed = 7000 + (sum(ord(c) for c in str(data.get("color") or "x")) % 500)
        img = _rc_surface(height, seed)
    draw = ImageDraw.Draw(img)

    brand = _display(46)
    draw.text((MARGIN, 40), "OATH ", font=brand,
              fill=RC_INK if parchment else RC_BONE)
    draw.text((MARGIN + draw.textlength("OATH ", font=brand), 40),
              "FORSAKEN", font=brand,
              fill=(146, 84, 10) if parchment else RED_HI)
    y = 118
    if kicker:
        draw.text((MARGIN, y), kicker, font=_sans(25, True), fill=kick_c)
        y += 38
    y += 14
    for line in head_lines:
        draw.text((MARGIN, y), line, font=head_font, fill=head_c)
        y += head_size + 16
    y += 26
    draw.rectangle([MARGIN, rule_y, MARGIN + 72, rule_y + 6],
                   fill=(146, 84, 10) if parchment else accent)
    y += 34
    if art_im:
        _rc_paste(img, art_im, W - MARGIN - art_im.width, hero_top)
        draw = ImageDraw.Draw(img)

    def stat(block, font, size, f_label, f_sub, label_ls, sub_ls, val_c):
        nonlocal y
        draw.text((MARGIN, y), str(block.get("value") or ""), font=font, fill=val_c)
        y += size + 16
        for line in label_ls:
            draw.text((MARGIN, y), line, font=f_label, fill=label_c)
            y += 44 if f_label is f_hlabel else 40
        for line in sub_ls:
            draw.text((MARGIN, y), line, font=f_sub, fill=sub_c)
            y += 36 if f_sub is f_hsub else 34
        y += 10

    stat(hero, hero_font, hero_size, f_hlabel, f_hsub, label_lines, sub_lines, hero_c)
    if second:
        y += 30
        if art2_im:
            draw.rounded_rectangle(
                [W - MARGIN - art2_im.width - 16, y - 14,
                 W - MARGIN + 16, y + art2_im.height + 14],
                radius=14, fill=(16, 15, 20) if not parchment else (240, 226, 182),
                outline=RC_EDGE if not parchment else (146, 120, 74), width=2)
            _rc_paste(img, art2_im, W - MARGIN - art2_im.width, y)
            draw = ImageDraw.Draw(img)
        stat(second, sec_font, sec_size, f_slabel, f_ssub, slabel_lines, ssub_lines, hero_c)
    y = max(y, art_bottom, art2_bottom)
    if tiles:
        y += 30
        y = _rc_tiles(draw, y, tiles, accent, ink=RC_INK if parchment else None)
    if note_lines:
        y += 26
        for line in note_lines:
            draw.text((MARGIN, y), line, font=f_note, fill=sub_c)
            y += 38
    draw.line([(MARGIN, height - 74), (W - MARGIN, height - 74)],
              fill=(146, 120, 74) if parchment else RC_EDGE, width=2)
    draw.text((MARGIN, height - 58), str(data.get("footer") or ""),
              font=_sans(25), fill=RC_INK_SOFT if parchment else RC_FAINT)
    return to_png(img)


# --- Comp recap deck: four new OSRS-blend treatments (Dec 19, 2026,
# Owner: "build it with claude"). Keyed by the payload's `kind`
# field; a payload with no kind takes render_wrapped_osrs above,
# unchanged, so the five live demo treatments stay byte-for-byte.
#   cover  the boss on its home ground, dark, colour low
#   guess  the question and three name plates
#   drops  a dark room with a gold beam from the top
#   toll   quiet grey stone, no colour wash, white and yellow only

OSRS_GOLD = (255, 206, 72)
OSRS_WHITE = (240, 238, 232)
OSRS_GREY = (176, 176, 180)


def _recap_surface(height, top, bot, seed, edge):
    """A plain game surface: vertical tone shift, speckle and dark
    edges. No colour wash."""
    import random
    from PIL import Image, ImageDraw, ImageFilter
    img = Image.new("RGB", (W, height), top)
    grad = ImageDraw.Draw(img)
    for row in range(height):
        t = row / max(1, height - 1)
        grad.line([(0, row), (W, row)], fill=tuple(
            round(top[i] + (bot[i] - top[i]) * t) for i in range(3)))
    rng = random.Random(seed + height)
    spk = ImageDraw.Draw(img, "RGBA")
    for _ in range(height * 2):
        x, y = rng.randrange(W), rng.randrange(height)
        r = rng.randrange(1, 4)
        fill = (0, 0, 0, rng.randrange(16, 56)) if rng.random() < 0.6 \
            else (255, 255, 255, rng.randrange(6, 20))
        spk.ellipse([x - r, y - r, x + r, y + r], fill=fill)
    vig = Image.new("L", (W, height), 0)
    vd = ImageDraw.Draw(vig)
    vd.ellipse([-int(W * 0.25), -int(height * 0.35),
                int(W * 1.25), int(height * 1.3)], fill=255)
    vig = vig.filter(ImageFilter.GaussianBlur(160))
    dark = Image.new("RGB", (W, height), edge)
    return Image.composite(img, dark, vig.point(lambda v: 110 + v * 145 // 255))


def _recap_brand(draw, soft, accent):
    brand = _display(46)
    draw.text((MARGIN, 40), "OATH ", font=brand, fill=soft)
    draw.text((MARGIN + draw.textlength("OATH ", font=brand), 40),
              "FORSAKEN", font=brand, fill=accent)


def _recap_footer(draw, height, text, rule, ink):
    draw.line([(MARGIN, height - 74), (W - MARGIN, height - 74)],
              fill=rule, width=2)
    draw.text((MARGIN, height - 58), str(text or ""), font=_sans(25), fill=ink)


def _recap_paste(img, im, x, y):
    from PIL import Image, ImageDraw, ImageFilter
    shadow = Image.new("RGBA", im.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).bitmap((0, 0), im.split()[3], fill=(0, 0, 0, 150))
    blur = shadow.filter(ImageFilter.GaussianBlur(10))
    img.paste(blur, (x + 8, y + 12), blur)
    img.paste(im, (x, y), im)


def _recap_fit_art(im, box_w, box_h):
    from PIL import Image
    if im is None:
        return None
    scale = min(box_w / im.width, box_h / im.height)
    return im.resize((max(1, round(im.width * scale)),
                      max(1, round(im.height * scale))), Image.LANCZOS)


def render_recap_cover(data):
    """Cover: the boss large on dark stone, then a solid text band
    across the bottom holding the comp name, the two bosses and
    the dates, so the words never sit on the art."""
    from PIL import Image, ImageDraw
    cw = W - 2 * MARGIN
    height = 1180
    img = _rc_surface(height, 4321)
    draw = ImageDraw.Draw(img)
    art = _rc_fit_art(_wrapped_art(str(data.get("art") or "")), 720, 520)
    art2 = _rc_fit_art(_wrapped_art(str(data.get("art2") or "")), 500, 230)
    if art is not None:
        _rc_paste(img, art, (W - art.width) // 2, 140)
    if art2 is not None:
        _rc_paste(img, art2, W - MARGIN - art2.width, 690 - art2.height)
    draw = ImageDraw.Draw(img)
    _recap_brand(draw, RC_BONE, RED_HI)
    kicker = str(data.get("kicker") or "")
    if kicker:
        draw.text((MARGIN, 102), kicker, font=_sans(25, True), fill=RC_GOLD)
    # The text band.
    band_top = 716
    draw.rectangle([0, band_top, W, height], fill=(12, 13, 19))
    draw.rectangle([0, band_top, W, band_top + 5], fill=RED_HI)
    probe = ImageDraw.Draw(Image.new("RGB", (W, 10)))
    title = str(data.get("headline") or "")
    size = 118
    while size > 60 and probe.textlength(title, font=_display(size)) > cw:
        size -= 8
    draw.text((MARGIN, band_top + 36), title, font=_display(size), fill=RC_BONE)
    y = band_top + 36 + size + 26
    f_boss = _sans(38, True)
    for line in [str(b) for b in (data.get("bosses") or [])][:3]:
        draw.text((MARGIN, y), line, font=f_boss, fill=RC_GOLD)
        y += 52
    note = str(data.get("note") or "")
    if note:
        draw.text((MARGIN, height - 118), note, font=_sans(27), fill=RC_SOFT)
    _recap_footer(draw, height, data.get("footer"), RC_EDGE, RC_FAINT)
    return to_png(img)


def render_recap_guess(data):
    """Guess first: the question in bone, then the three names on
    stone plates with accent numbers."""
    from PIL import Image, ImageDraw
    cw = W - 2 * MARGIN
    probe = ImageDraw.Draw(Image.new("RGB", (W, 10)))
    headline = str(data.get("headline") or "")
    head_font, head_size = _rc_fit(probe, headline, cw, 96)
    head_lines = _wrap(probe, headline, head_font, cw, lines=2)
    options = [str(o) for o in (data.get("options") or [])][:3]
    note = str(data.get("note") or "")
    plate_h, plate_gap = 124, 20
    height = 118 + 38 + 14 + len(head_lines) * (head_size + 16) + 44 \
        + len(options) * (plate_h + plate_gap) + (58 if note else 0) + 100
    img = _rc_surface(height, 2468)
    draw = ImageDraw.Draw(img)
    _recap_brand(draw, RC_BONE, RED_HI)
    y = 118
    kicker = str(data.get("kicker") or "")
    if kicker:
        draw.text((MARGIN, y), kicker, font=_sans(25, True), fill=RC_GOLD)
        y += 38
    y += 14
    for line in head_lines:
        draw.text((MARGIN, y), line, font=head_font, fill=RC_BONE)
        y += head_size + 16
    y += 44
    f_num = _sans(56, True)
    f_name = _sans(48, True)
    for i, name in enumerate(options):
        draw.rounded_rectangle([MARGIN, y, W - MARGIN, y + plate_h], radius=14,
                               fill=RC_PANEL, outline=RC_EDGE, width=2)
        draw.text((MARGIN + 36, y + (plate_h - 56) // 2 - 4), str(i + 1),
                  font=f_num, fill=RC_GOLD)
        nm = _wrap(draw, name, f_name, cw - 190, lines=1)[0] if name else ""
        draw.text((MARGIN + 128, y + (plate_h - 48) // 2 - 4), nm, font=f_name,
                  fill=RC_BONE)
        y += plate_h + plate_gap
    if note:
        y += 12
        draw.text((MARGIN, y), note, font=_sans(27), fill=RC_SOFT)
    _recap_footer(draw, height, data.get("footer"), RC_EDGE, RC_FAINT)
    return to_png(img)


def _recap_stat(data, surface, beam, accent, hero_c, label_c):
    """Shared stat layout for drops and toll, in the reworked
    system: kicker, bone headline, accent rule, the one big
    number with no outline, label, sub, system tiles, a note."""
    from PIL import Image, ImageDraw
    cw = W - 2 * MARGIN
    probe = ImageDraw.Draw(Image.new("RGB", (W, 10)))
    kicker = str(data.get("kicker") or "")
    headline = str(data.get("headline") or "")
    hero = data.get("hero") or {}
    tiles = [t for t in (data.get("tiles") or [])][:3]
    note = str(data.get("note") or "")
    icon_size = 300 if (beam and data.get("icon")) else 0
    head_font, head_size = _rc_fit(probe, headline, cw, 60) if headline else (_sans(60, True), 60)
    head_lines = _wrap(probe, headline, head_font, cw, lines=3) if headline else []
    hero_font, hero_size = _rc_fit(probe, str(hero.get("value") or ""), cw, 205)
    f_label = _sans(36, True)
    f_sub = _sans(28)
    f_note = _sans(27)
    label_lines = _wrap(probe, str(hero.get("label") or ""), f_label, cw, lines=2)
    sub_lines = _wrap(probe, str(hero.get("sub") or ""), f_sub, cw, lines=2) if hero.get("sub") else []
    note_lines = _wrap(probe, note, f_note, cw, lines=4) if note else []
    height = 118 + (38 if kicker else 0) + 14 + len(head_lines) * (head_size + 16) + 26 + 6 + 34
    height += (icon_size + 24) if icon_size else 0
    height += hero_size + 16 + len(label_lines) * 44 + (len(sub_lines) * 36 if sub_lines else 0) + 10
    if tiles:
        height += 30 + _e5_tiles_h(probe, tiles)
    if note_lines:
        height += 26 + len(note_lines) * 38
    height += 96
    img = surface(height)
    if beam:
        # The loot beam: a soft gold shaft from the top, kept dim
        # so the words stay on top of it.
        from PIL import ImageFilter
        glow = Image.new("RGBA", (W, height), (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow)
        top_w, bot_w = 180, 520
        for row in range(height):
            t = row / max(1, height - 1)
            half = (top_w + (bot_w - top_w) * t) / 2
            a = int(64 * (1 - t) ** 1.6)
            gd.line([(W / 2 - half, row), (W / 2 + half, row)], fill=RC_GOLD + (a,))
        glow = glow.filter(ImageFilter.GaussianBlur(60))
        img = Image.alpha_composite(img.convert("RGBA"), glow).convert("RGB")
    draw = ImageDraw.Draw(img)
    _recap_brand(draw, RC_BONE, accent)
    y = 118
    if kicker:
        draw.text((MARGIN, y), kicker, font=_sans(25, True), fill=accent)
        y += 38
    y += 14
    head_top = y
    for line in head_lines:
        draw.text((MARGIN, y), line, font=head_font, fill=RC_BONE)
        y += head_size + 16
    y += 26
    draw.rectangle([MARGIN, y, MARGIN + 72, y + 6], fill=accent)
    y += 40
    if icon_size:
        _paste_item_icon(img, draw, W // 2, y + icon_size // 2, icon_size, data.get("icon"))
        y += icon_size + 24
    draw.text((MARGIN, y), str(hero.get("value") or ""), font=hero_font, fill=hero_c)
    y += hero_size + 16
    for line in label_lines:
        draw.text((MARGIN, y), line, font=f_label, fill=label_c)
        y += 44
    for line in sub_lines:
        draw.text((MARGIN, y), line, font=f_sub, fill=RC_SOFT)
        y += 36
    y += 10
    if tiles:
        y += 30
        y = _rc_tiles(draw, y, tiles, accent)
    if note_lines:
        y += 26
        for line in note_lines:
            draw.text((MARGIN, y), line, font=f_note, fill=RC_SOFT)
            y += 38
    _recap_footer(draw, height, data.get("footer"), RC_EDGE, RC_FAINT)
    return to_png(img)


def render_recap_drops(data):
    """The drops: a dark room, a dim gold beam, the crowned drop
    in gold. The only gold slide in the deck."""
    return _recap_stat(
        data,
        lambda h: _recap_surface(h, (26, 22, 16), (9, 7, 4), 1357, (2, 2, 1)),
        True, RC_GOLD, RC_GOLD, RC_GOLD)


def render_recap_toll(data):
    """The toll: dark grey stone, bone and pale yellow only.
    Quiet on purpose."""
    return _recap_stat(
        data,
        lambda h: _recap_surface(h, (38, 38, 42), (16, 16, 18), 8642, (6, 6, 7)),
        False, OSRS_YELLOW, RC_BONE, RC_BONE)



# --- Recap posters, third pass (Dec 20, 2026, Owner: "Try it
# again", poster-style). Posters, not dashboards: full-bleed colour,
# one colour story per slide, the boss art treated and cropped
# into the slide, no tile boxes, no footer, no slide count, no
# speckle, no small print furniture, no dead space. One type voice
# per slide, huge. Where the headline and the big number say the
# same thing (the drops slide), the headline steps aside and the
# number carries it; every word shown is the payload's own.

POSTER_FIELDS = {
    "crimson": ((116, 14, 32), (38, 4, 12), (255, 196, 92)),
    "violet": ((84, 36, 150), (26, 10, 58), (205, 178, 255)),
    "royal": ((34, 66, 170), (10, 20, 60), (158, 205, 255)),
    "ember": ((166, 82, 10), (56, 28, 4), (255, 216, 138)),
    "teal": ((8, 110, 100), (3, 38, 36), (148, 242, 224)),
    "gold": ((102, 70, 12), (26, 18, 4), (255, 206, 72)),
    "grey": ((78, 78, 82), (26, 26, 28), (255, 226, 138)),
}


def _poster_field(height, top, bot):
    from PIL import Image, ImageDraw
    img = Image.new("RGB", (W, height), top)
    d = ImageDraw.Draw(img)
    for row in range(height):
        t = row / max(1, height - 1)
        d.line([(0, row), (W, row)], fill=tuple(
            round(top[i] + (bot[i] - top[i]) * t) for i in range(3)))
    return img


def _poster_slide_art(im, target_h, bot_rgb):
    """Treat the boss art into the slide: scaled large, darkened a
    touch, graded toward the field colour, and faded on its left
    and bottom edges so it melts into the field instead of sitting
    on it as a cutout. No shadow."""
    from PIL import Image
    if im is None:
        return None
    scale = target_h / im.height
    art = im.resize((max(1, round(im.width * scale)), target_h), Image.LANCZOS).convert("RGBA")
    alpha = art.split()[3]
    rgb = Image.blend(art.convert("RGB"), Image.new("RGB", art.size, bot_rgb), 0.12)
    art = rgb.convert("RGBA")
    art.putalpha(alpha)
    px = art.load()
    w, h = art.size
    fade_l = int(w * 0.42)
    fade_b = int(h * 0.30)
    fade_t = int(h * 0.16)
    for x in range(fade_l):
        f = x / fade_l
        for y in range(h):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, int(a * f))
    for y in range(h - fade_b, h):
        f = (h - y) / fade_b
        for x in range(w):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, int(a * f))
    for y in range(fade_t):
        f = 0.25 + 0.75 * (y / fade_t)
        for x in range(w):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, int(a * f))
    return art


def render_recap_poster(data):
    from PIL import Image, ImageDraw, ImageFilter
    kind = str(data.get("kind") or "")
    parchment = str(data.get("surface") or "") == "parchment"
    if kind == "cover":
        field = POSTER_FIELDS["crimson"]
    elif kind == "guess":
        field = POSTER_FIELDS["violet"]
    elif kind == "drops":
        field = POSTER_FIELDS["gold"]
    elif kind == "toll":
        field = POSTER_FIELDS["grey"]
    elif parchment:
        field = None
    else:
        field = POSTER_FIELDS.get(str(data.get("color") or "crimson"), POSTER_FIELDS["crimson"])

    M = 72
    cw = W - 2 * M
    probe = ImageDraw.Draw(Image.new("RGB", (W, 10)))
    headline = str(data.get("headline") or "")
    hero = data.get("hero") or {}
    second = data.get("second") or None
    tiles = [t for t in (data.get("tiles") or [])][:3]
    note = str(data.get("note") or "")
    options = [str(o) for o in (data.get("options") or [])][:3]

    if parchment:
        top, bot = (226, 208, 168), (188, 166, 114)
        accent = (146, 84, 10)
        bone = (66, 46, 20)
        soft = (110, 86, 48)
    else:
        top, bot, accent = field
        bone = (240, 238, 232)
        soft = (216, 214, 224) if kind != "toll" else (196, 196, 200)

    art_src = _wrapped_art(str(data.get("art") or ""))

    # ---- cover: art bleeds across the top, the title carries the bottom
    if kind == "cover":
        height = 1240
        img = _poster_field(height, top, bot)
        art = _poster_slide_art(art_src, 920, bot)
        if art is not None:
            img.paste(art, (W - int(art.width * 0.94), -70), art)
        draw = ImageDraw.Draw(img)
        size = 178
        while size > 80 and probe.textlength(headline, font=_display(size)) > cw:
            size -= 8
        draw.text((M, 716), headline, font=_display(size), fill=bone)
        y = 716 + size + 44
        for line in [str(b) for b in (data.get("bosses") or [])][:3]:
            draw.text((M, y), line, font=_sans(48, True), fill=accent)
            y += 64
        if note:
            draw.text((M, y + 18), note, font=_sans(34), fill=soft)
        return to_png(img)

    # The drops headline repeats the hero value word for word in
    # prose; the number carries the slide on its own.
    show_headline = bool(headline) and kind != "drops"

    art_zone = 450 if (art_src is not None and kind != "guess") else 0
    text_w = cw - (art_zone if art_zone else 0)
    head_font, head_size = _rc_fit(probe, headline, cw, 96) if show_headline else (_sans(96, True), 96)
    head_lines = _wrap(probe, headline, head_font, cw, lines=3) if show_headline else []
    hero_font, hero_size = _rc_fit(probe, str(hero.get("value") or ""), text_w if text_w else cw, 320)
    f_label = _sans(54, True)
    f_sub = _sans(36)
    label_lines = _wrap(probe, str(hero.get("label") or ""), f_label, text_w if text_w else cw, lines=2)
    sub_lines = _wrap(probe, str(hero.get("sub") or ""), f_sub, text_w if text_w else cw, lines=3) if hero.get("sub") else []
    if second:
        sec_font, sec_size = _rc_fit(probe, str(second.get("value") or ""), cw, 190)
        f_slabel = _sans(48, True)
        f_ssub = _sans(33)
        slabel_lines = _wrap(probe, str(second.get("label") or ""), f_slabel, cw, lines=2)
        ssub_lines = _wrap(probe, str(second.get("sub") or ""), f_ssub, cw, lines=2) if second.get("sub") else []
    f_fact_v = _sans(58, True)
    f_fact_l = _sans(41)
    f_note = _sans(34)
    note_lines = _wrap(probe, note, f_note, cw, lines=3) if note else []
    f_opt = _sans(74, True)

    # Measure.
    y = 88
    if head_lines:
        y += len(head_lines) * (head_size + 12) + 40
    hero_top = y
    if options:
        y += 26 + len(options) * 118
        text_bottom = y
    else:
        y += hero_size + 20 + len(label_lines) * 64 + len(sub_lines) * 48 + 6
        text_bottom = y
    if second:
        y += 56 + sec_size + 18 + len(slabel_lines) * 58 + len(ssub_lines) * 44
        text_bottom = y
    art_bottom = hero_top + 640 if art_zone else 0
    content_bottom = max(text_bottom, art_bottom)
    if tiles:
        content_bottom += 52 + len(tiles) * 78
    if note_lines:
        content_bottom += 44 + len(note_lines) * 48
    height = content_bottom + 88

    img = _poster_field(height, top, bot)
    if kind == "drops":
        glow = Image.new("RGBA", (W, height), (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow)
        gd.ellipse([-200, hero_top - 260, W + 200, hero_top + 620], fill=(255, 190, 60, 66))
        img = Image.alpha_composite(img.convert("RGBA"),
                                      glow.filter(ImageFilter.GaussianBlur(120))).convert("RGB")
    draw = ImageDraw.Draw(img)
    art = _poster_slide_art(art_src, 640, bot) if art_zone else None
    if art is not None:
        img.paste(art, (W - int(art.width * 0.86), hero_top - 10), art)
        draw = ImageDraw.Draw(img)

    y = 88
    for line in head_lines:
        draw.text((M, y), line, font=head_font, fill=bone)
        y += head_size + 12
    if head_lines:
        y += 40
    if options:
        y += 26
        for i, name in enumerate(options):
            draw.text((M, y), str(i + 1), font=f_opt, fill=accent)
            nm = _wrap(draw, name, f_opt, cw - 130, lines=1)[0] if name else ""
            draw.text((M + 118, y), nm, font=f_opt, fill=bone)
            y += 118
    else:
        draw.text((M, y), str(hero.get("value") or ""), font=hero_font, fill=accent)
        y += hero_size + 20
        for line in label_lines:
            draw.text((M, y), line, font=f_label, fill=bone)
            y += 64
        for line in sub_lines:
            draw.text((M, y), line, font=f_sub, fill=soft)
            y += 48
        y += 6
    if second:
        y = max(y, hero_top + 200) if False else y + 56
        draw.text((M, y), str(second.get("value") or ""), font=sec_font, fill=accent)
        y += sec_size + 18
        for line in slabel_lines:
            draw.text((M, y), line, font=f_slabel, fill=bone)
            y += 58
        for line in ssub_lines:
            draw.text((M, y), line, font=f_ssub, fill=soft)
            y += 44
    y = max(y, art_bottom)
    if tiles:
        y += 52
        for t in tiles:
            val = str(t.get("value") or "")
            draw.text((M, y), val, font=f_fact_v, fill=accent)
            vw = draw.textlength(val, font=f_fact_v)
            lab = str(t.get("label") or "")
            lf = f_fact_l
            while draw.textlength(lab, font=lf) > cw - vw - 30 and lf.size > 28:
                lf = _sans(lf.size - 3)
            draw.text((M + vw + 26, y + 12), lab, font=lf, fill=bone)
            y += 78
    if note_lines:
        y += 44
        for line in note_lines:
            draw.text((M, y), line, font=f_note, fill=soft)
            y += 48
    return to_png(img)



# --- Recap story slides, fourth pass (Dec 20, 2026, the owner's
# reference set: My Rune Year + the Jagex #MyYearInOSRS card).
# Near-black slides, story progress bars across the top, gold
# serif display type, one claim per slide staged teaser then
# reveal, real item icon on the drops slide, stat rows split by
# thin dividers, a red ribbon carrying the winners line, and the
# last slide finished as a share card. Posters not dashboards
# still holds: no tiles, no footer, no speckle, no cutouts, no
# dead space. Wording and numbers are the payload's own.

STORY_GOLD = (216, 178, 106)
STORY_GOLD_PALE = (232, 208, 156)
STORY_BONE = (238, 234, 224)
STORY_SOFT = (168, 168, 178)
STORY_SUB = (209, 207, 199)
STORY_LINE = (255, 255, 255, 26)
STORY_RIBBON = (166, 22, 38)
STORY_RIBBON_EDGE = (110, 12, 24)

# Per-slide accents (Dec 20, 2026: every slide the same gold
# "feels the same"). The payload's own color field picks the accent;
# gold stays the fallback and the cover's brand color.
STORY_ACCENTS = {
    "gold": (216, 178, 106),
    "crimson": (233, 102, 116),
    "violet": (182, 152, 248),
    "royal": (112, 170, 250),
    "ember": (248, 160, 86),
    "teal": (76, 208, 190),
}


def _story_accent(data):
    return STORY_ACCENTS.get(str(data.get("color") or "gold").lower(), STORY_GOLD)


def _pale_of(rgb):
    return tuple(min(255, int(c + (255 - c) * 0.38)) for c in rgb)


def _hero_fit_pirata(probe, value, size=190, max_w=820):
    f = _display(size)
    while size > 60 and probe.textlength(str(value), font=f) > max_w:
        size -= 10
        f = _display(size)
    return f, size


def _story_field(height, tint):
    from PIL import Image, ImageDraw
    top = tuple(round(t * 0.16 + 10) for t in tint)
    bot = (9, 9, 12)
    img = Image.new("RGB", (W, height), top)
    d = ImageDraw.Draw(img)
    for row in range(height):
        t = row / max(1, height - 1)
        d.line([(0, row), (W, row)], fill=tuple(
            round(top[i] + (bot[i] - top[i]) * t) for i in range(3)))
    return img


def _story_art(im, target_h):
    """The boss art as the slide's hero picture: scaled large and
    faded on all four edges so it melts into the near-black field."""
    from PIL import Image
    if im is None:
        return None
    scale = target_h / im.height
    art = im.resize((max(1, round(im.width * scale)), target_h), Image.LANCZOS).convert("RGBA")
    px = art.load()
    w, h = art.size
    fl = int(w * 0.30)
    fb = int(h * 0.30)
    ft = int(h * 0.14)
    for x in range(fl):
        f = x / fl
        for y in range(h):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, int(a * f))
    for x in range(w - fl, w):
        f = (w - x) / fl
        for y in range(h):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, int(a * f))
    for y in range(h - fb, h):
        f = (h - y) / fb
        for x in range(w):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, int(a * f))
    for y in range(ft):
        f = 0.3 + 0.7 * (y / ft)
        for x in range(w):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, int(a * f))
    return art


def _story_bars(draw, bar, inset=0, y=30):
    if not bar:
        return
    idx, total = int(bar[0]), max(1, int(bar[1]))
    gap = 10
    x0 = 72 + inset
    seg_w = (W - 2 * x0 - (total - 1) * gap) / total
    for i in range(total):
        x = x0 + i * (seg_w + gap)
        fill = STORY_GOLD if i < idx else (52, 52, 60)
        draw.rectangle([x, y, x + seg_w, y + 7], fill=fill)


def _story_center(draw, y, text, font, fill):
    tw = draw.textlength(text, font=font)
    draw.text(((W - tw) / 2, y), text, font=font, fill=fill)
    return font.size


def _story_fit(draw, text, width, start, floor=40):
    size = start
    while size > floor and draw.textlength(text, font=_serif(size, True)) > width:
        size -= 6
    return _serif(size, True), size


def _recap_display(size, heavy=False):
    """Cinzel, the recap display face. Falls back to serif bold."""
    import os
    from PIL import ImageFont
    path = os.path.join(ASSETS, "fonts", "Cinzel-900.ttf" if heavy else "Cinzel-700.ttf")
    if os.path.exists(path):
        try:
            return ImageFont.truetype(path, size)
        except Exception:
            pass
    return _serif(size, True)


def _recap_sans(size, weight=400):
    """Inter, the recap text face. Falls back to the house sans."""
    import os
    from PIL import ImageFont
    name = {400: "Inter-400.ttf", 600: "Inter-600.ttf", 800: "Inter-800.ttf"}.get(weight, "Inter-400.ttf")
    path = os.path.join(ASSETS, "fonts", name)
    if os.path.exists(path):
        try:
            return ImageFont.truetype(path, size)
        except Exception:
            pass
    return _sans(size, weight >= 600)


def _headline_fit(draw, text, width, max_size=76, min_size=52):
    """Largest display size at which the headline wraps to at most
    two lines. One size system for every slide headline."""
    size = max_size
    while size > min_size:
        f = _recap_display(size)
        if len(_wrap(draw, text, f, width, lines=3)) <= 2:
            return f, size
        size -= 4
    return _recap_display(min_size), min_size


def _fit_with(draw, text, width, size, maker, floor=40):
    """Largest maker(size) font whose text fits the width."""
    f = maker(size)
    while draw.textlength(str(text), font=f) > width and size > floor:
        size -= 4
        f = maker(size)
    return f, size


def _hero_fit(draw, text, max_width=760, size=190):
    """Hero numbers share one size; only an over-wide value shrinks,
    and only enough to keep the standard side margins."""
    f = _recap_display(size, heavy=True)
    while draw.textlength(str(text), font=f) > max_width and size > 60:
        size -= 6
        f = _recap_display(size, heavy=True)
    return f, size


def render_recap_cover_sleek(data):
    """Cover variant, sleek editorial pass: regular-weight serif title,
    art large and right of centre, one hairline, quiet tier lines."""
    from PIL import Image, ImageDraw
    probe = ImageDraw.Draw(Image.new("RGBA", (8, 8)))
    top = (26, 10, 14)
    bot = (7, 7, 10)
    height = 1560
    img = Image.new("RGB", (W, height))
    px = img.load()
    for yy in range(height):
        t = yy / max(1, height - 1)
        px[0, yy] = tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(3))
    img = img.resize((W, height))
    for yy in range(height):
        t = yy / max(1, height - 1)
        c = tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(3))
        ImageDraw.Draw(img).line([(0, yy), (W, yy)], fill=c)
    img = img.convert("RGBA")
    draw = ImageDraw.Draw(img, "RGBA")
    _story_bars(draw, data.get("bar"))
    kicker = str(data.get("kicker") or "")
    headline = str(data.get("headline") or "")
    note = str(data.get("note") or "")
    y = 148
    if kicker:
        _story_center(draw, y, kicker, _recap_sans(25, 600), (188, 158, 100))
        y += 66
    art = _story_art(_wrapped_art(data.get("art")), 600)
    if art is not None:
        img.paste(art, ((W - art.width) // 2 + 150, y), art)
        draw = ImageDraw.Draw(img, "RGBA")
    y += 600 + 58
    tf, _tsz = _fit_with(draw, headline, W - 2 * MARGIN, 148, lambda sz: _recap_display(sz, heavy=True))
    tw = draw.textlength(headline, font=tf)
    draw.text(((W - tw) / 2, y), headline, font=tf, fill=(216, 178, 106))
    y += 148 + 44
    draw.line([(W / 2 - 180, y), (W / 2 + 180, y)], fill=(216, 178, 106, 110), width=2)
    y += 40
    bf = _recap_display(42)
    _bosses = data.get("bosses") or []
    if isinstance(_bosses, str):
        _bosses = _bosses.split("\n")
    for line in _bosses:
        if ": " in line:
            left, right = line.split(": ", 1)
            left += ": "
        else:
            left, right = line, ""
        lw = draw.textlength(left, font=bf)
        rw = draw.textlength(right, font=bf) if right else 0
        x = (W - lw - rw) / 2
        draw.text((x, y), left, font=bf, fill=STORY_BONE)
        if right:
            draw.text((x + lw, y), right, font=bf, fill=STORY_GOLD)
        y += 62
    if note:
        y += 18
        _story_center(draw, y, note, _recap_sans(30), STORY_SOFT)
        y += 44
    img = img.crop((0, 0, W, y + 84))
    return to_png(img)


PHOTO_SHADES_SRC = {
    # Feathered dark patches over the game UI baked into the
    # screenshot (boss health bar, overhead icons), source coords.
    "fighting-zulrah": [(55, 80, 265, 125), (490, 222, 545, 272)],
}


def _photo_art(name, width, height, xbias=0.5, bright=0.52, blur=0.0):
    import os
    from PIL import Image, ImageEnhance, ImageFilter
    path = os.path.join(ASSETS, "wrapped-photos", str(name or "") + ".png")
    if not os.path.exists(path):
        return None
    try:
        im = Image.open(path).convert("RGB")
    except Exception:
        return None
    scale = max(width / im.width, height / im.height)
    im = im.resize((max(1, round(im.width * scale)), max(1, round(im.height * scale))), Image.LANCZOS)
    x = int((im.width - width) * xbias)
    y = (im.height - height) // 2
    im = im.crop((x, y, x + width, y + height))
    if blur:
        im = im.filter(ImageFilter.GaussianBlur(blur))
    im = ImageEnhance.Brightness(im).enhance(bright)
    im = ImageEnhance.Color(im).enhance(0.82)
    shades = PHOTO_SHADES_SRC.get(str(name or ""))
    if shades:
        from PIL import Image as _Im, ImageDraw as _ID, ImageFilter as _IF
        mask = _Im.new("L", im.size, 0)
        md = _ID.Draw(mask)
        for bx0, by0, bx1, by1 in shades:
            md.rectangle([bx0 * scale - x, by0 * scale - y,
                          bx1 * scale - x, by1 * scale - y], fill=255)
        mask = mask.filter(_IF.GaussianBlur(18))
        im = _Im.composite(_Im.new("RGB", im.size, (6, 6, 8)), im, mask)
    return im.convert("RGBA")


def render_recap_cover_photo(data):
    """Cover variant, photo pass: a real in-game shot full-bleed and
    darkened, the claim set over it in the lower third."""
    from PIL import Image, ImageDraw
    height = 1240
    img = _photo_art(data.get("photo") or "fighting-zulrah", W, height, xbias=0.10, bright=0.44, blur=0.7)
    if img is None:
        return render_recap_cover_sleek(data)
    grad = Image.new("RGBA", (W, height), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grad)
    for yy in range(height):
        t = yy / height
        a = int(150 * (t ** 1.6)) if t > 0.45 else int(70 * (1 - t / 0.45)) if t < 0.22 else 26
        gd.line([(0, yy), (W, yy)], fill=(4, 4, 8, a))
    img.alpha_composite(grad)
    img = img.convert("RGB")
    draw = ImageDraw.Draw(img)
    _story_bars(draw, data.get("bar"))
    kicker = str(data.get("kicker") or "")
    headline = str(data.get("headline") or "")
    note = str(data.get("note") or "")
    if kicker:
        _story_center(draw, 118, kicker, _recap_sans(25, 600), (206, 172, 112))
    y = 806
    tf, _tsz = _fit_with(draw, headline, W - 2 * MARGIN, 140, lambda sz: _recap_display(sz, heavy=True))
    tw = draw.textlength(headline, font=tf)
    draw.text(((W - tw) / 2, y), headline, font=tf, fill=(216, 178, 106))
    y += 140 + 40
    draw.line([(W / 2 - 180, y), (W / 2 + 180, y)], fill=(150, 124, 74), width=2)
    y += 38
    bf = _recap_display(42)
    _bosses = data.get("bosses") or []
    if isinstance(_bosses, str):
        _bosses = _bosses.split("\n")
    for line in _bosses:
        if ": " in line:
            left, right = line.split(": ", 1)
            left += ": "
        else:
            left, right = line, ""
        lw = draw.textlength(left, font=bf)
        rw = draw.textlength(right, font=bf) if right else 0
        x = (W - lw - rw) / 2
        draw.text((x, y), left, font=bf, fill=STORY_BONE)
        if right:
            draw.text((x + lw, y), right, font=bf, fill=STORY_GOLD)
        y += 62
    if note:
        y += 16
        _story_center(draw, y, note, _recap_sans(30), STORY_SOFT)
    return to_png(img)


def render_recap_photo_stat(data):
    """Stat slide over a photo: full-bleed darkened shot, headline and
    heroes set over it, fact rows on divider lines. No ribbon."""
    from PIL import Image, ImageDraw
    hero = data.get("hero") or {}
    second = data.get("second")
    tiles = data.get("tiles") or []
    note = str(data.get("note") or "")
    headline = str(data.get("headline") or "")
    kicker = str(data.get("kicker") or "")
    accent = _story_accent(data)
    probe = ImageDraw.Draw(Image.new("RGBA", (8, 8)))
    cw = W - 2 * MARGIN
    head_font, head_size = _headline_fit(probe, headline, cw - 40)
    head_lines = _wrap(probe, headline, head_font, cw - 40, lines=2)
    def hero_h(h, base=190):
        if second:
            # Winners layout: the NAME is the hero, not the number
            # (Dec 20, 2026: the font does "a shit job showing
            # who won" — the people get the focus, big and bold).
            n = 116 + 88
            if " · " in str(h.get("sub") or ""):
                n += 54
            return n, 96
        v = str(h.get("value") or "")
        _f, sz = _hero_fit(probe, v, size=base)
        n = sz + 32 + 58
        if h.get("label"):
            n += 58 * len(_wrap(probe, str(h["label"]), _recap_sans(44, 800), cw, lines=2))
        if h.get("sub"):
            n += 54
        return n, sz
    h1, hero_size = hero_h(hero)
    h2 = hero_h(second)[0] + 30 if second else 0
    height = 124 + 54 + len(head_lines) * (head_size + 10) + 36 + h1 + h2
    if tiles:
        height += 52 + len(tiles) * 106
    if note:
        height += 66
    height += 84
    img = _photo_art(data.get("photo") or "fighting-zulrah", W, height,
                     bright=float(data.get("photoBright") or 0.40),
                     blur=float(data.get("photoBlur") or 0.7))
    if img is None:
        return render_recap_story(data)
    grad = Image.new("RGBA", (W, height), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grad)
    for yy in range(height):
        t = yy / height
        a = int(165 * (t ** 1.7)) if t > 0.40 else 30
        if t < 0.30:
            a = max(a, int(155 * (1 - t / 0.30)))
        gd.line([(0, yy), (W, yy)], fill=(4, 4, 8, a))
    img.alpha_composite(grad)
    img = img.convert("RGB")
    draw = ImageDraw.Draw(img)
    _story_bars(draw, data.get("bar"))
    y = 124
    if kicker:
        _story_center(draw, y, kicker, _recap_sans(26, 600), _pale_of(accent))
        y += 54
    for line in head_lines:
        _story_center(draw, y, line, head_font, accent)
        y += head_size + 10
    y += 36
    f_label = _recap_sans(44, 800)
    f_sub = _recap_sans(37, 700)
    def draw_hero(h, size):
        nonlocal y
        if second:
            sub = str(h.get("sub") or "")
            name, _, rest = sub.partition(" · ")
            nf, _ns = _fit_with(draw, name, cw, 96, lambda sz: _recap_display(sz, heavy=True))
            _story_center(draw, y, name, nf, STORY_BONE)
            y += 116
            line = f"{h.get('value') or ''} {h.get('label') or ''}".strip()
            _story_center(draw, y, line, _recap_sans(56, 800), accent)
            y += 88
            if rest:
                _story_center(draw, y, rest, f_sub, STORY_SUB)
                y += 54
            return
        v = str(h.get("value") or "")
        vf, _vs = _hero_fit(draw, v, size=size)
        _story_center(draw, y, v, vf, accent)
        y += size + 32
        if h.get("label"):
            for ln in _wrap(draw, str(h["label"]), f_label, cw, lines=2):
                _story_center(draw, y, ln, f_label, STORY_BONE)
                y += 58
        if h.get("sub"):
            for ln in _wrap(draw, str(h["sub"]), f_sub, cw, lines=2):
                _story_center(draw, y, ln, f_sub, STORY_SUB)
                y += 54
    draw_hero(hero, hero_size)
    if second:
        y += 30
        draw_hero(second, hero_h(second)[1])
    if tiles:
        y += 52
        _vf = _recap_display(48)
        _colw = max(draw.textlength(str(t.get("value") or ""), font=_vf) for t in tiles)
        for t in tiles:
            draw.line([(MARGIN, y), (W - MARGIN, y)], fill=(58, 58, 64), width=2)
            y += 22
            val = str(t.get("value") or "")
            draw.text((MARGIN, y), val, font=_vf, fill=accent)
            lab = str(t.get("label") or "")
            lf = _recap_sans(35)
            vx = MARGIN + _colw + 28
            while draw.textlength(lab, font=lf) > W - MARGIN - vx and lf.size > 26:
                lf = _recap_sans(lf.size - 2)
            draw.text((vx, y + 12), lab, font=lf, fill=STORY_BONE)
            y += 84
        draw.line([(MARGIN, y), (W - MARGIN, y)], fill=(58, 58, 64), width=2)
    if note:
        y += 30
        for ln in _wrap(draw, note, f_sub, cw, lines=3):
            _story_center(draw, y, ln, f_sub, STORY_SOFT)
            y += 46
    return to_png(img)


import re


def _e5_name_sub(draw, y, line, f_sub, bone, soft):
    """Story sub line 'Name · 1st place' / 'Name · High Tier winner':
    the person's name is the biggest, brightest part. Returns True
    when it drew the line."""
    m = re.match(r"^([^0-9]+?) \u00b7 (.+(?:winner|place))$", line)
    if not m:
        return False
    nf = _recap_sans(f_sub.size + 8, 800)
    name, tail = m.group(1), " \u00b7 " + m.group(2)
    nw = draw.textlength(name, font=nf)
    tw = draw.textlength(tail, font=f_sub)
    if nw + tw > W - 2 * 40:
        return False
    x = (W - nw - tw) / 2
    draw.text((x, y - 4), name, font=nf, fill=bone)
    draw.text((x + nw, y), tail, font=f_sub, fill=soft)
    return True


def render_recap_story(data):
    from PIL import Image, ImageDraw
    kind = str(data.get("kind") or "")
    accent = _story_accent(data)
    M = 72
    cw = W - 2 * M
    top_rgb, _bot, _acc = WRAPPED_COLORS.get(
        str(data.get("color") or "crimson"), WRAPPED_COLORS["crimson"])
    if kind == "cover":
        top_rgb = WRAPPED_COLORS["crimson"][0]
    elif kind == "guess":
        top_rgb = WRAPPED_COLORS["violet"][0]
    elif kind == "drops":
        top_rgb = (120, 84, 16)
    elif kind == "toll":
        top_rgb = (70, 70, 74)

    probe = ImageDraw.Draw(Image.new("RGB", (W, 10)))
    kicker = str(data.get("kicker") or "")
    headline = str(data.get("headline") or "")
    hero = data.get("hero") or {}
    second = data.get("second") or None
    tiles = [t for t in (data.get("tiles") or [])][:3]
    note = str(data.get("note") or "")
    options = [str(o) for o in (data.get("options") or [])][:3]
    bosses = [str(b) for b in (data.get("bosses") or [])][:3]
    show_headline = bool(headline) and kind != "drops"
    ribbon = kind in ("cover",) or (kind == "" and False)
    winners_ribbon = False

    art_src = _wrapped_art(str(data.get("art") or ""))
    art_h = 470 if kind == "cover" else 350
    has_art = art_src is not None and not options and not second

    f_kick = _recap_sans(26, 600)
    head_font, head_size = _headline_fit(probe, headline, cw - 40)
    head_lines = _wrap(probe, headline, head_font, cw - 40, lines=2) if show_headline and not winners_ribbon else []
    if kind == "close" or str(data.get("color") or "").lower() == "royal":
        hero_font, hero_size = _hero_fit_pirata(probe, str(hero.get("value") or ""))
    else:
        hero_font, hero_size = _hero_fit(probe, str(hero.get("value") or ""))
    f_label = _recap_sans(44, 800)
    f_sub = _recap_sans(37, 700)
    label_lines = _wrap(probe, str(hero.get("label") or ""), f_label, cw, lines=2) if hero.get("label") else []
    if kind == "drops":
        # The tile already names the item; the hero label under
        # the big number would say it a second time.
        label_lines = []
    sub_lines = _wrap(probe, str(hero.get("sub") or ""), f_sub, cw, lines=3) if hero.get("sub") else []
    if second:
        sec_font, sec_size = _hero_fit(probe, str(second.get("value") or ""))
        slabel_lines = _wrap(probe, str(second.get("label") or ""), f_label, cw, lines=2) if second.get("label") else []
        ssub_lines = _wrap(probe, str(second.get("sub") or ""), f_sub, cw, lines=2) if second.get("sub") else []
    f_note = _recap_sans(33)
    note_lines = _wrap(probe, note, f_note, cw, lines=3) if note else []
    f_opt_n = _recap_display(62, heavy=True)
    f_opt = _recap_sans(58, 700)
    title_font, title_size = _fit_with(probe, headline, cw, 136, lambda sz: _recap_display(sz, heavy=True)) if kind == "cover" else (head_font, head_size)

    # Measure.
    y = 124
    if kicker:
        y += 54
    if kind == "cover":
        y += 26 + art_h + 30 + title_size + 40 + len(bosses) * 56 + 34
        if note_lines:
            y += len(note_lines) * 46 + 10
        height = y + 84
    else:
        if winners_ribbon:
            y += 118
        elif head_lines:
            y += len(head_lines) * (head_size + 10) + 30
        if has_art:
            y += art_h + 16
        if options:
            y += len(options) * 108 + 20
        else:
            if data.get("icon"):
                y += 392 if kind == "drops" else 202
            if data.get("who"):
                y += 112
            y += hero_size + 32 + len(label_lines) * 58 + len(sub_lines) * 52
            if second:
                y += 40 + sec_size + 22 + len(slabel_lines) * 58 + len(ssub_lines) * 52
        if tiles:
            y += 52 + len(tiles) * 106
        if note_lines:
            y += 40 + len(note_lines) * 46
        height = y + 84

    img = _story_field(height, top_rgb)
    draw = ImageDraw.Draw(img, "RGBA")
    _framed = str(data.get("surface") or "") == "parchment"
    _story_bars(draw, data.get("bar"), inset=48 if _framed else 0, y=48 if _framed else 30)
    y = 124
    if kicker:
        _story_center(draw, y, kicker, f_kick, _pale_of(accent))
        y += 54

    if kind == "cover":
        art = _story_art(art_src, art_h)
        if art is not None:
            img.paste(art, ((W - art.width) // 2, y + 16), art)
            draw = ImageDraw.Draw(img, "RGBA")
        y += 26 + art_h + 30
        _story_center(draw, y, headline, title_font, STORY_GOLD)
        y += title_size + 40
        if bosses:
            bf = _recap_display(42)
            for line in bosses:
                if ": " in line:
                    left, right = line.split(": ", 1)
                    left += ": "
                else:
                    left, right = line, ""
                lw = draw.textlength(left, font=bf)
                rw = draw.textlength(right, font=bf) if right else 0
                x = (W - lw - rw) / 2
                draw.text((x, y), left, font=bf, fill=STORY_BONE)
                if right:
                    draw.text((x + lw, y), right, font=bf, fill=STORY_GOLD)
                y += 56
            y += 34
        for line in note_lines:
            _story_center(draw, y, line, f_note, STORY_SOFT)
            y += 46
        return to_png(img)

    if winners_ribbon:
        draw.rectangle([0, y, W, y + 88], fill=STORY_RIBBON)
        draw.line([(0, y), (W, y)], fill=STORY_RIBBON_EDGE, width=3)
        draw.line([(0, y + 88), (W, y + 88)], fill=STORY_RIBBON_EDGE, width=3)
        rf, _rs = _story_fit(probe, headline, cw - 60, 54, floor=34)
        tw = draw.textlength(headline, font=rf)
        draw.text(((W - tw) / 2, y + (88 - rf.size) / 2 - 4), headline, font=rf, fill=STORY_BONE)
        y += 116
    else:
        for line in head_lines:
            _story_center(draw, y, line, head_font, accent)
            y += head_size + 10
        if head_lines:
            y += 30
    if has_art:
        art = _story_art(art_src, art_h)
        if art is not None:
            img.paste(art, ((W - art.width) // 2, y), art)
            draw = ImageDraw.Draw(img, "RGBA")
        y += art_h + 16
    if options:
        rows = []
        block_w = 0
        col_w = 0
        for i, name in enumerate(options):
            num = str(i + 1)
            nw = draw.textlength(num, font=f_opt_n)
            tw = draw.textlength(name, font=f_opt)
            rows.append((num, name))
            col_w = max(col_w, nw)
            block_w = max(block_w, nw + 34 + tw)
        block_w = col_w + 34 + max(draw.textlength(nm, font=f_opt) for _n, nm in rows)
        x0 = (W - block_w) / 2
        for num, name in rows:
            draw.text((x0, y), num, font=f_opt_n, fill=accent)
            draw.text((x0 + col_w + 34, y), name, font=f_opt, fill=STORY_BONE)
            y += 108
        y += 20
    else:
        if data.get("icon") and kind == "drops":
            # The drop shown the way our own clog cards show it
            # (Dec 20, 2026): the item on its brown log
            # plate, the plate inside a box tinted with the luck
            # color, and the luck score under the plate in the
            # brightened luck color. Same _score_rgb the clog
            # strips use: red at 0, gold at 50, green at 100.
            y += 30
            if data.get("item"):
                _story_center(draw, y, str(data["item"]).upper(), _recap_sans(38, 800), STORY_BONE)
            y += 62
            score = data.get("score")
            cell_w, cell_h = 340, 196
            cx0 = (W - cell_w) // 2
            if score is not None:
                sc = _score_rgb(score)
                od = ImageDraw.Draw(img, "RGBA")
                od.rounded_rectangle([cx0, y, cx0 + cell_w, y + cell_h], radius=12,
                                     fill=sc + (55,), outline=sc + (255,), width=3)
            pw, ph = 170, 120
            px, py = (W - pw) // 2, y + 14
            draw.rounded_rectangle([px, py, px + pw, py + ph], radius=6,
                                   fill=PLATE, outline=OWNED_EDGE, width=2)
            _paste_item_icon(img, draw, W // 2, py + ph // 2, 104, data.get("icon"))
            draw = ImageDraw.Draw(img, "RGBA")
            if score is not None:
                n = int(score)
                txt = "{}{}".format(n, _ordinal(n))
                lf = _sans(30, True)
                tw = draw.textlength(txt, font=lf)
                draw.text(((W - tw) / 2, y + cell_h - 44), txt, font=lf,
                          fill=_score_rgb(score, text=True))
            y += cell_h + 18
            _story_center(draw, y, "NEW TO THE COLLECTION LOG", _recap_sans(27, 600), (255, 144, 64))
            y += 40
            if data.get("kcLine"):
                _story_center(draw, y, str(data["kcLine"]), _recap_sans(27, 600), STORY_BONE)
                y += 38
        elif data.get("icon"):
            y += 26
            _paste_item_icon(img, draw, W // 2, y + 62, 118, data.get("icon"))
            y += 176
        if data.get("who"):
            # The name the card is about gets its own big line
            # (Dec 20, 2026: every card with an RSN gives
            # the name the focus, or nobody knows who it's about).
            wf, _ws = _fit_with(draw, str(data["who"]), cw, 92, lambda sz: _recap_display(sz, heavy=True))
            _story_center(draw, y, str(data["who"]), wf, STORY_BONE)
            y += 112
        hero_fill = _pale_of(accent) if kind == "toll" else accent
        _story_center(draw, y, str(hero.get("value") or ""), hero_font, hero_fill)
        y += hero_size + 32
        for line in label_lines:
            _story_center(draw, y, line, f_label, STORY_BONE)
            y += 58
        for line in sub_lines:
            if not _e5_name_sub(draw, y, line, f_sub, STORY_BONE, STORY_SUB):
                _story_center(draw, y, line, f_sub, STORY_SUB)
            y += 52
        if second:
            y += 40
            _story_center(draw, y, str(second.get("value") or ""), sec_font, accent)
            y += sec_size + 22
            for line in slabel_lines:
                _story_center(draw, y, line, f_label, STORY_BONE)
                y += 58
            for line in ssub_lines:
                if not _e5_name_sub(draw, y, line, f_sub, STORY_BONE, STORY_SUB):
                    _story_center(draw, y, line, f_sub, STORY_SUB)
                y += 52
    if tiles:
        y += 52
        _vf = _recap_display(48)
        _colw = max(draw.textlength(str(t.get("value") or ""), font=_vf) for t in tiles)
        for t in tiles:
            draw.line([(M, y), (W - M, y)], fill=STORY_LINE, width=2)
            y += 22
            val = str(t.get("value") or "")
            draw.text((M, y), val, font=_vf, fill=accent)
            lab = str(t.get("label") or "")
            lf = _recap_sans(35)
            vx = M + _colw + 28
            while draw.textlength(lab, font=lf) > W - M - vx and lf.size > 26:
                lf = _recap_sans(lf.size - 2)
            draw.text((vx, y + 12), lab, font=lf, fill=STORY_BONE)
            y += 84
        draw.line([(M, y), (W - M, y)], fill=STORY_LINE, width=2)
    if note_lines:
        y += 40
        for line in note_lines:
            _story_center(draw, y, line, f_note, STORY_SOFT)
            y += 46
    if kind == "" and data.get("surface") == "parchment":
        pass
    if str(data.get("surface") or "") == "parchment":
        draw.rectangle([26, 26, W - 26, height - 26], outline=(216, 178, 106, 120), width=3)
    return to_png(img)


RECAP_KINDS = {
    "cover": render_recap_cover,
    "guess": render_recap_guess,
    "drops": render_recap_drops,
    "toll": render_recap_toll,
}


def render_wrapped_slide(data):
    from PIL import Image, ImageDraw, ImageFilter
    if str(data.get("theme") or "") == "osrs":
        # Claude's work pass is the deck renderer now (Dec 20,
        # 2026: "Build it"). Deck slides carry their
        # story bar; anything else (winner cards) keeps the
        # renderers below. A shape his pass never saw falls
        # back instead of failing.
        if data.get("bar") and str(data.get("id") or data.get("kind") or "") in _CP_BY_ID:
            try:
                _cp = render_recap_claude(data)
                if _cp:
                    return _cp
            except Exception as _e:
                print("claude pass render failed:", _e)
        _variant = str(data.get("variant") or "")
        if _variant == "sleek":
            return render_recap_cover_sleek(data)
        if _variant == "photo":
            return render_recap_cover_photo(data)
        if _variant == "photostat":
            return render_recap_photo_stat(data)
        return render_recap_story(data)
    top_rgb, bot_rgb, accent = WRAPPED_COLORS.get(
        str(data.get("color") or "crimson"), WRAPPED_COLORS["crimson"])
    cw = W - 2 * MARGIN
    probe_img = Image.new("RGB", (W, 10))
    probe = ImageDraw.Draw(probe_img)

    kicker = str(data.get("kicker") or "")
    headline = str(data.get("headline") or "")
    hero = data.get("hero") or {}
    second = data.get("second") or None
    tiles = [t for t in (data.get("tiles") or [])][:3]
    note = str(data.get("note") or "")

    f_kick = _sans(25, True)
    f_head = _serif(52, True)
    head_lines = _wrap(probe, headline, f_head, cw, lines=3) if headline else []
    hero_font, hero_size = _wrapped_fit(probe, str(hero.get("value") or ""), cw, 240)
    f_hlabel = _sans(36, True)
    f_hsub = _serif(29)
    if second:
        sec_font, sec_size = _wrapped_fit(probe, str(second.get("value") or ""), cw, 150)
        f_slabel = _sans(31, True)
        f_ssub = _serif(26)
    f_note = _serif(29)
    # E5: tile height follows the label lines (25px labels).
    _tw = (cw - 16 * (max(1, len(tiles)) - 1)) // max(1, len(tiles))
    _tl = max([len(_wrap(probe, str(t.get("label") or ""), _sans(25),
                         _tw - 40, lines=2)) for t in tiles] or [1])
    tile_h = 96 + 30 * _tl
    note_lines = _wrap(probe, note, f_note, cw, lines=3) if note else []

    # Measure pass.
    y = 48 + 58  # wordmark row
    if kicker:
        y += 40
    y += 18
    y += len(head_lines) * 62
    y += 34
    y += hero_size + 16 + 48 + 40  # value, label, sub
    if second:
        y += 40 + sec_size + 14 + 42 + 36
    if tiles:
        y += 30 + tile_h
    if note_lines:
        y += 26 + len(note_lines) * 38
    height = y + 92

    # Full-bleed vertical gradient with a soft accent glow.
    img = Image.new("RGB", (W, height), top_rgb)
    grad = ImageDraw.Draw(img)
    for row in range(height):
        t = row / max(1, height - 1)
        grad.line([(0, row), (W, row)], fill=tuple(
            round(top_rgb[i] + (bot_rgb[i] - top_rgb[i]) * t) for i in range(3)))
    glow = Image.new("RGBA", (W, height), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-320, -260, 420, 480], fill=accent + (52,))
    gd.ellipse([W - 380, height - 520, W + 340, height + 200], fill=accent + (38,))
    img = Image.alpha_composite(img.convert("RGBA"),
                                glow.filter(ImageFilter.GaussianBlur(110))).convert("RGB")
    draw = ImageDraw.Draw(img)

    brand = _display(46)
    draw.text((MARGIN, 44), "OATH ", font=brand, fill=(255, 255, 255))
    draw.text((MARGIN + draw.textlength("OATH ", font=brand), 44),
              "FORSAKEN", font=brand, fill=accent)
    y = 106
    if kicker:
        draw.text((MARGIN, y), kicker, font=f_kick, fill=accent)
        y += 40
    y += 18
    for line in head_lines:
        draw.text((MARGIN, y), line, font=f_head, fill=(255, 255, 255))
        y += 62
    y += 34

    def stat_block(block, font, size, f_label, f_sub):
        nonlocal y
        draw.text((MARGIN, y), str(block.get("value") or ""), font=font,
                  fill=(255, 255, 255))
        y += size + 16
        if block.get("label"):
            draw.text((MARGIN, y), str(block["label"]), font=f_label, fill=accent)
        y += 48
        if block.get("sub"):
            draw.text((MARGIN, y), str(block["sub"]), font=f_sub, fill=WRAPPED_SOFT)
        y += 40

    stat_block(hero, hero_font, hero_size, f_hlabel, f_hsub)
    if second:
        y += 40
        stat_block(second, sec_font, sec_size, f_slabel, f_ssub)
    if tiles:
        y += 30
        gap = 16
        tw = (cw - gap * (len(tiles) - 1)) // len(tiles)
        tile_fill = tuple(round(bot_rgb[i] + (255 - bot_rgb[i]) * 0.13) for i in range(3))
        f_tval = _sans(44, True)
        f_tlab = _sans(25)
        for i, t in enumerate(tiles):
            x = MARGIN + i * (tw + gap)
            draw.rounded_rectangle([x, y, x + tw, y + tile_h], radius=16, fill=tile_fill)
            draw.text((x + 20, y + 14), str(t.get("value") or ""), font=f_tval,
                      fill=(255, 255, 255))
            lab_lines = _wrap(draw, str(t.get("label") or ""), f_tlab, tw - 40, lines=2)
            ly = y + 72
            for line in lab_lines:
                draw.text((x + 20, ly), line, font=f_tlab, fill=WRAPPED_SOFT)
                ly += 30
        y += tile_h
    if note_lines:
        y += 26
        for line in note_lines:
            draw.text((MARGIN, y), line, font=f_note, fill=WRAPPED_SOFT)
            y += 38
    draw.text((MARGIN, height - 62), str(data.get("footer") or ""),
              font=_sans(25), fill=WRAPPED_SOFT)
    return to_png(img)


ROUTES = {
    "/api/cards/needs-attention": render_needs_attention,
    "/api/cards/wrapped-slide": render_wrapped_slide,
    "/api/cards/staff-hub": render_staff_hub,
    "/api/cards/staff-panel": render_staff_hub,
    "/api/cards/member-360": render_member_360,
    "/api/cards/board": render_board,
    "/api/cards/activity": render_activity,
    "/api/cards/quiet-roster": render_quiet_roster,
    "/api/cards/kc": render_kc,
    "/api/cards/clue-summary": render_clue_summary,
    "/api/cards/profile": render_profile,
    "/api/cards/profile-band": render_profile_band,
    "/api/cards/bounty": render_bounty,
    "/api/cards/clog-total": render_clog_total,
    "/api/cards/clog-page": render_clog_page,
    "/api/cards/leaderboard": render_leaderboard,
    "/api/cards/pb": render_pb,
    "/api/cards/pb-notice": render_pb_notice,
    "/api/cards/skills": render_skills,
    "/api/cards/pvm": render_pvm,
    "/api/cards/total": render_total_card,
    "/api/cards/skill": render_skill,
    "/api/cards/compare": render_compare,
    "/api/cards/compare-boss": render_compare_boss,
    "/api/cards/compare-boss-base": render_compare_boss_base,
    "/api/cards/compare-skill": render_compare_skill,
    "/api/cards/compare-skills": render_compare_skills,
    "/api/cards/compare-clog": render_compare_clog,
    "/api/cards/dry": render_dry,
    "/api/cards/dry-list": render_dry_list,
    "/api/cards/gains": render_gains,
    "/api/cards/team-board": render_team_board,
    "/api/cards/comp": render_comp,
    "/api/cards/poll": render_poll,
    "/api/cards/help-banner": render_help_banner,
    "/api/cards/lore": render_lore,
}


# Finished-card cache: a repeat of the exact same request inside
# 60 seconds returns the bytes of the first render instead of
# rendering again. Keyed on a hash of the route plus the raw request
# body, so ANY difference in the payload is a different key and can
# never serve the wrong card. Bounded at 128 entries, oldest out.
import hashlib
import threading
import time
from collections import OrderedDict

_card_cache = OrderedDict()
_card_cache_lock = threading.Lock()
_CARD_CACHE_TTL = 60.0
_CARD_CACHE_MAX = 128


def _card_cache_get(key):
    now = time.monotonic()
    with _card_cache_lock:
        ent = _card_cache.get(key)
        if ent is None:
            return None
        expires, data = ent
        if now > expires:
            del _card_cache[key]
            return None
        _card_cache.move_to_end(key)
        return data


def _card_cache_put(key, data):
    with _card_cache_lock:
        _card_cache[key] = (time.monotonic() + _CARD_CACHE_TTL, data)
        _card_cache.move_to_end(key)
        while len(_card_cache) > _CARD_CACHE_MAX:
            _card_cache.popitem(last=False)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_POST(self):
        route = self.path.split("?")[0]
        render = ROUTES.get(route)
        if render is None:
            return self._json(404, {"error": "unknown card"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            return self._json(400, {"error": "bad body size"})
        body = self.rfile.read(length)
        cache_key = hashlib.sha256(
            route.encode() + b"\n" + body).hexdigest()
        png = _card_cache_get(cache_key)
        if png is None:
            try:
                png = render(json.loads(body))
            except Exception as exc:  # render errors must not kill the service
                print("card render failed:", repr(exc), file=sys.stderr)
                return self._json(400, {"error": "could not render card"})
            _card_cache_put(cache_key, png)
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(png)))
        self.end_headers()
        self.wfile.write(png)

    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "serve":
        server = ThreadingHTTPServer((HOST, PORT), Handler)
        print("card service on {}:{}".format(HOST, PORT), flush=True)
        server.serve_forever()
        return 0
    print("usage: card_service.py serve")
    return 2





# ============================================================
# CLAUDE PASS renderers (Dec 20, 2026: "Build it").
# A port of Claude's work pass on the recap deck
# (~/work/claude-deck-pass-src/make_deck.py on muse-vm): square
# 1200x1200 slides, Inter throughout, names as the focus, boss
# art melted into the background, story bars with the right
# count. Driven by the bot's own payloads. Differences from his
# renders, forced by the live data: the drops tile draws the
# luck tint, score and KC line only when the payload carries
# them (the live feed gives none of the three, so the live tile
# is the plain log plate), and his demo asserts became guards
# that fall back to the story renderer on shapes he never saw.
# ============================================================

_CP_ACCENT = {
    "gold": (222, 184, 108), "crimson": (236, 96, 110),
    "violet": (182, 150, 255), "royal": (110, 168, 255),
    "ember": (250, 150, 84),
}
_CP_BASE = (9, 9, 11)
_CP_BONE = (244, 240, 232)
_CP_SOFT = (170, 168, 172)
_CP_GOLD = (222, 184, 108)
_CP_M = 84


def _cp_inter(weight, size):
    from PIL import ImageFont
    name = {4: "400Regular", 5: "500Medium", 6: "600SemiBold",
            7: "700Bold", 8: "800ExtraBold", 9: "900Black"}[weight]
    return ImageFont.truetype(
        os.path.join(ASSETS, "fonts", "Inter_%s.ttf" % name), size)


def _cp_tracking(size):
    return -0.03 * size if size >= 90 else (-0.015 * size if size >= 48 else 0)


def _cp_offsets(draw, s, f):
    tr, out, extra = _cp_tracking(f.size), [], 0.0
    for i in range(len(s)):
        if i and " " not in (s[i - 1], s[i]):
            extra += tr
        out.append(draw.textlength(s[:i], font=f) + extra)
    return out, draw.textlength(s, font=f) + extra


def _cp_tlen(draw, s, f):
    return _cp_offsets(draw, s, f)[1]


def _cp_text(draw, x, y, s, f, fill, anchor="ls"):
    w = _cp_tlen(draw, s, f)
    if anchor == "rs":
        x -= w
    elif anchor == "ms":
        x -= w / 2
    tr = _cp_tracking(f.size)
    if not tr:
        draw.text((x, y), s, font=f, fill=fill, anchor="ls")
        return w
    offs, _ = _cp_offsets(draw, s, f)
    for ch, o in zip(s, offs):
        draw.text((x + o, y), ch, font=f, fill=fill, anchor="ls")
    return w


def _cp_fit(draw, s, weight, size, max_w, floor=40):
    f = _cp_inter(weight, size)
    while _cp_tlen(draw, s, f) > max_w and size > floor:
        size -= 2
        f = _cp_inter(weight, size)
    return f


def _cp_cap(f):
    return -f.getbbox("H", anchor="ls")[1]


def _cp_lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def _cp_canvas(top=(18, 17, 20)):
    from PIL import Image, ImageDraw
    img = Image.new("RGB", (1200, 1200), _CP_BASE)
    d = ImageDraw.Draw(img)
    for y in range(1200):
        d.line([(0, y), (1200, y)],
               fill=_cp_lerp(top, _CP_BASE, min(1, y / (1200 * 0.8))))
    return img


def _cp_ramp(w, h, fn):
    # Every shade function used here is smooth, so the ramp is
    # evaluated on a small grid and scaled up: a per-pixel Python
    # loop over 1200x1200 took longer than the bot's 15-second
    # card timeout and the deck came back empty (Dec 20, 2026).
    from PIL import Image
    gw, gh = max(2, min(64, w)), max(2, min(64, h))
    m = Image.new("L", (gw, gh))
    px = m.load()
    for y in range(gh):
        for x in range(gw):
            px[x, y] = max(0, min(255, int(255 * fn(x / gw, y / gh))))
    if (gw, gh) != (w, h):
        m = m.resize((w, h), Image.BICUBIC)
    return m


def _cp_smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def _cp_photo(img, name, bright, sat=0.7, blur=0.0, box=None,
              shades=(), shade_fn=None, xbias=0.5, ybias=0.5):
    from PIL import Image, ImageDraw, ImageEnhance, ImageFilter
    x0, y0, w, h = box or (0, 0, 1200, 1200)
    im = Image.open(os.path.join(
        ASSETS, "wrapped-photos", name + ".png")).convert("RGB")
    s = max(w / im.width, h / im.height)
    sw, sh = round(im.width * s), round(im.height * s)
    im = im.resize((sw, sh), Image.LANCZOS)
    cx, cy = int((sw - w) * xbias), int((sh - h) * ybias)
    im = im.crop((cx, cy, cx + w, cy + h))
    if shades:
        mk = Image.new("L", im.size)
        md = ImageDraw.Draw(mk)
        for a, b, c, e in shades:
            md.rectangle([a * s - cx, b * s - cy, c * s - cx, e * s - cy],
                         fill=255)
        im = Image.composite(Image.new("RGB", im.size, _CP_BASE), im,
                             mk.filter(ImageFilter.GaussianBlur(20)))
    if blur:
        im = im.filter(ImageFilter.GaussianBlur(blur))
    im = ImageEnhance.Color(im).enhance(sat)
    im = ImageEnhance.Brightness(im).enhance(bright)
    if shade_fn:
        im = Image.composite(Image.new("RGB", im.size, _CP_BASE), im,
                             _cp_ramp(w, h, shade_fn))
    img.paste(im, (x0, y0))


def _cp_melt(img, name, cx, cy, height, strength=0.55, fade=None, sat=0.85):
    from PIL import Image, ImageEnhance
    a = Image.open(os.path.join(
        ASSETS, "wrapped-art", name + ".png")).convert("RGBA")
    s = height / a.height
    a = a.resize((round(a.width * s), round(a.height * s)), Image.LANCZOS)
    rgb = ImageEnhance.Color(a.convert("RGB")).enhance(sat)
    rgb = ImageEnhance.Brightness(rgb).enhance(strength)
    alpha = a.getchannel("A")
    if fade:
        f = _cp_ramp(a.width, a.height, fade)
        alpha = Image.composite(alpha, Image.new("L", a.size, 0), f)
    x, y = int(cx - a.width / 2), int(cy - a.height / 2)
    img.paste(rgb, (x, y), alpha)


def _cp_bars(draw, bar):
    idx, total = (list(bar) + [1, 7])[:2]
    gap, top = 10, 34
    seg = (1200 - 2 * _CP_M - (total - 1) * gap) / total
    for i in range(total):
        x = _CP_M + i * (seg + gap)
        draw.rounded_rectangle([x, top, x + seg, top + 6], radius=3,
                               fill=_CP_GOLD if i < idx else (62, 62, 68))


def _cp_kicker(draw, s, colour=_CP_SOFT):
    if s:
        _cp_text(draw, _CP_M, 104, s, _cp_inter(6, 26), colour)


def _cp_slide_cover(p):
    from PIL import Image, ImageDraw
    img = Image.new("RGB", (1200, 1200), _CP_BASE)

    def shade(u, v):
        low = _cp_smooth((v - 0.40) / 0.45) * 0.93
        left = _cp_smooth((0.75 - u) / 0.75) * 0.35 * _cp_smooth(v / 0.5)
        top = _cp_smooth((0.12 - v) / 0.12) * 0.7
        corner = _cp_smooth((u - 0.80) / 0.12) * _cp_smooth((v - 0.84) / 0.08)
        return min(0.95, low + left + top) * (1 - 0.75 * corner)
    _cp_photo(img, p["photo"], bright=0.78, sat=0.6, blur=0.6, shade_fn=shade)
    d = ImageDraw.Draw(img)
    _cp_bars(d, p.get("bar"))
    head = str(p.get("headline") or "")
    lines = ["Boss of", "the Week"]
    if " ".join(lines) != head:
        lines = [head]
    fh = _cp_inter(9, 176)
    y = 720
    for ln in lines:
        _cp_text(d, _CP_M - 6, y, ln, fh, _CP_GOLD)
        y += 156
    y = 960
    col = [_CP_M, _CP_M + 430]
    for x, entry in zip(col, p.get("bosses") or []):
        label, boss = entry.split(": ", 1)
        _cp_text(d, x, y, label + ":", _cp_inter(6, 28), _CP_SOFT)
        _cp_text(d, x, y + 72, boss, _cp_inter(8, 66), _CP_BONE)
    _cp_text(d, _CP_M, 1128, str(p.get("note") or ""), _cp_inter(5, 28), _CP_SOFT)
    return to_png(img)


def _cp_slide_winners(p):
    from PIL import ImageDraw
    acc = _CP_ACCENT.get(str(p.get("color") or "crimson"), (236, 96, 110))
    img = _cp_canvas(top=_CP_BASE)
    _cp_melt(img, p["art"], 930, 420, 700, strength=0.42,
             fade=lambda u, v: _cp_smooth((0.85 - v) / 0.45) * _cp_smooth((u - 0.05) / 0.4))

    def sh(u, v):
        return min(1, _cp_smooth((0.55 - u) / 0.55) * 0.9 + _cp_smooth((0.35 - v) / 0.35) + 0.35)
    _cp_photo(img, p["photo"], bright=0.38, sat=0.45, box=(0, 640, 1200, 560),
              shade_fn=sh, xbias=0.9, ybias=0.25)
    d = ImageDraw.Draw(img)
    _cp_bars(d, p.get("bar"))
    _cp_kicker(d, p.get("kicker"))
    _cp_text(d, _CP_M, 200, str(p.get("headline") or ""), _cp_inter(7, 52), acc)

    def block(y, blk):
        who, tier = blk["sub"].split(" \u00b7 ")
        tier = tier.replace(" winner", "")
        _cp_text(d, _CP_M, y, tier.upper(), _cp_inter(7, 26), acc)
        fn = _cp_fit(d, who, 9, 150, 1200 - 2 * _CP_M)
        _cp_text(d, _CP_M - 4, y + 16 + _cp_cap(fn), who, fn, _CP_BONE)
        first, rest = blk["label"].split(" ", 1)
        stat = "%s %s %s" % (blk["value"], first.title(),
                             rest if rest == "KC" else rest.lower())
        _cp_text(d, _CP_M, y + 16 + _cp_cap(fn) + 82, stat, _cp_inter(7, 54), acc)
    block(360, p["hero"])
    if p.get("second"):
        block(820, p["second"])
    return to_png(img)


def _cp_slide_week(p):
    from PIL import ImageDraw
    acc = _CP_ACCENT.get(str(p.get("color") or "violet"), (182, 150, 255))
    img = _cp_canvas()
    shade = lambda u, v: min(1, 0.25 + _cp_smooth((0.55 - u) / 0.55) * 0.75 + _cp_smooth((v - 0.45) / 0.35))
    _cp_photo(img, p["photo"], bright=0.62, sat=0.75, blur=1.2, shade_fn=shade,
              shades=[(55, 80, 265, 125)], xbias=0.0, ybias=0.0,
              box=(0, 0, 1200, 1200))
    d = ImageDraw.Draw(img)
    _cp_bars(d, p.get("bar"))
    _cp_kicker(d, p.get("kicker"))
    import re as _re
    parts = []
    for sent in _re.findall(r"(\d+)\s+([^.]+\.)", str(p.get("headline") or "")):
        parts.append((sent[0], sent[1]))
    tiers = ["HIGH TIER", "LOW TIER"]
    fn = _cp_inter(9, 320)
    num_w = max([_cp_tlen(d, n, fn) for n, _ in parts] or [0])
    y = 440
    for i, (n, words) in enumerate(parts[:2]):
        _cp_text(d, _CP_M + num_w, y, n, fn, acc, anchor="rs")
        x = _CP_M + num_w + 44
        _cp_text(d, x, y - 150, tiers[i] if i < len(tiers) else "", _cp_inter(7, 26), acc)
        wparts = words.split(" ", 1)
        _cp_text(d, x, y - 70, wparts[0], _cp_inter(8, 64), _CP_BONE)
        if len(wparts) > 1:
            _cp_text(d, x, y, wparts[1], _cp_inter(8, 64), _CP_BONE)
        y += 320
    y = 1070
    d.line([(_CP_M, y - 160), (1200 - _CP_M, y - 160)], fill=(58, 58, 64), width=2)
    x = _CP_M
    for t in (p.get("tiles") or [])[1:]:
        fv = _cp_inter(9, 110)
        w = _cp_text(d, x, y, str(t["value"]), fv, _CP_BONE)
        _cp_text(d, x + w + 22, y, str(t["label"]), _cp_inter(5, 40), _CP_SOFT)
        x += 520
    return to_png(img)


def _cp_slide_pb(p):
    from PIL import ImageDraw
    acc = _CP_ACCENT.get(str(p.get("color") or "royal"), (110, 168, 255))
    img = _cp_canvas(top=(12, 16, 30))
    if p.get("art"):
        _cp_melt(img, p["art"], 900, 500, 820, strength=0.5,
                 fade=lambda u, v: _cp_smooth((0.95 - v) / 0.5) * _cp_smooth((u - 0.02) / 0.35) * _cp_smooth((v - 0.02) / 0.2))
    d = ImageDraw.Draw(img)
    _cp_bars(d, p.get("bar"))
    _cp_kicker(d, p.get("kicker"))
    head = str(p.get("headline") or "")
    who, _, rest = head.partition(" set a new ")
    if not rest:
        who, rest = head, ""
    else:
        rest = "set a new " + rest
    fn = _cp_fit(d, who, 9, 170, 1200 - 2 * _CP_M)
    _cp_text(d, _CP_M - 6, 610, who, fn, _CP_BONE)
    _cp_text(d, _CP_M, 690, rest, _cp_inter(6, 52), _CP_SOFT)
    hero = p.get("hero") or {}
    _cp_text(d, _CP_M - 6, 940, str(hero.get("value") or ""), _cp_inter(9, 150), acc)
    _cp_text(d, _CP_M, 1050, str(hero.get("sub") or ""), _cp_inter(5, 40), _CP_SOFT)
    return to_png(img)


def _cp_slide_drops(p):
    hero = p.get("hero") or {}
    if not p.get("who") or not str(hero.get("value") or "").startswith("1 IN"):
        return None
    from PIL import Image, ImageDraw
    import base64 as _b64
    acc = _CP_ACCENT.get(str(p.get("color") or "gold"), _CP_GOLD)
    img = _cp_canvas(top=(24, 20, 14))
    d = ImageDraw.Draw(img, "RGBA")
    _cp_bars(d, p.get("bar"))
    _cp_kicker(d, p.get("kicker"))
    score = p.get("score")
    bx, by, bw, bh = _CP_M, 190, 250, 250
    # No icon and no score (the live feed carries neither): no
    # tile at all. An empty plate reads as a bug, so the item
    # lines take the tile's place at the top of the slide.
    if not p.get("icon") and score is None:
        _cp_text(d, _CP_M, by + 92, str(p.get("item") or "").upper(), _cp_inter(8, 56), _CP_BONE)
        _cp_text(d, _CP_M, by + 150, "NEW TO THE COLLECTION LOG", _cp_inter(7, 28), (255, 150, 72))
        who = str(p["who"])
        fn = _cp_fit(d, who, 9, 176, 1200 - 2 * _CP_M)
        _cp_text(d, _CP_M - 6, 700, who, fn, _CP_BONE)
        _cp_text(d, _CP_M, 790, "hit the", _cp_inter(6, 52), _CP_SOFT)
        _cp_text(d, _CP_M - 6, 950, str(hero.get("value") or "").lower() + ".",
                 _cp_inter(9, 150), acc)
        _cp_text(d, _CP_M, 1060, str(hero.get("sub") or ""), _cp_inter(5, 40), _CP_SOFT)
        return to_png(img)
    if score is not None:
        sc = _score_rgb(score)
        d.rounded_rectangle([bx, by, bx + bw, by + bh], radius=18,
                            fill=sc + (40,), outline=sc + (255,), width=3)
    else:
        d.rounded_rectangle([bx, by, bx + bw, by + bh], radius=18,
                            fill=(38, 34, 30, 255), outline=(99, 84, 58, 255), width=3)
    pw, ph = 170, 140
    px, py = bx + (bw - pw) // 2, by + 26
    d.rounded_rectangle([px, py, px + pw, py + ph], radius=8,
                        fill=(117, 100, 74), outline=(150, 132, 100), width=2)
    if p.get("icon"):
        icon = Image.open(io.BytesIO(_b64.b64decode(p["icon"]))).convert("RGBA")
        s = 112 / max(icon.size)
        icon = icon.resize((round(icon.width * s), round(icon.height * s)),
                           Image.NEAREST)
        img.paste(icon, (px + (pw - icon.width) // 2, py + (ph - icon.height) // 2), icon)
        d = ImageDraw.Draw(img, "RGBA")
    if score is not None:
        _cp_text(d, bx + bw / 2, by + bh - 30, "%d%s" % (score, _ordinal(score)),
                 _cp_inter(8, 36), _score_rgb(score, text=True), anchor="ms")
    tx = bx + bw + 48
    _cp_text(d, tx, by + 92, str(p.get("item") or "").upper(), _cp_inter(8, 56), _CP_BONE)
    _cp_text(d, tx, by + 150, "NEW TO THE COLLECTION LOG", _cp_inter(7, 28), (255, 150, 72))
    if p.get("kcLine"):
        _cp_text(d, tx, by + 194, str(p["kcLine"]), _cp_inter(7, 28), _CP_SOFT)
    who = str(p["who"])
    fn = _cp_fit(d, who, 9, 176, 1200 - 2 * _CP_M)
    _cp_text(d, _CP_M - 6, 700, who, fn, _CP_BONE)
    _cp_text(d, _CP_M, 790, "hit the", _cp_inter(6, 52), _CP_SOFT)
    _cp_text(d, _CP_M - 6, 950, str(hero.get("value") or "").lower() + ".",
             _cp_inter(9, 150), acc)
    _cp_text(d, _CP_M, 1060, str(hero.get("sub") or ""), _cp_inter(5, 40), _CP_SOFT)
    return to_png(img)


def _cp_slide_toll(p):
    hero = p.get("hero") or {}
    head = str(p.get("headline") or "")
    n, _, words = head.partition(" ")
    if not n.isdigit() or str(hero.get("value") or "") != n:
        return None
    tiles = p.get("tiles") or []
    if len(tiles) < 2 or ", " not in str(tiles[0].get("label") or ""):
        return None
    from PIL import Image, ImageDraw
    acc = _CP_ACCENT.get(str(p.get("color") or "gold"), _CP_GOLD)
    img = Image.new("RGB", (1200, 1200), _CP_BASE)
    shade = lambda u, v: min(0.97, 0.35 + _cp_smooth((v - 0.30) / 0.4) * 0.62 + _cp_smooth((0.5 - u) / 0.5) * 0.25)
    if p.get("photo"):
        _cp_photo(img, p["photo"], bright=0.45, sat=0.5, shade_fn=shade, xbias=0.55)
    d = ImageDraw.Draw(img)
    _cp_bars(d, p.get("bar"))
    _cp_kicker(d, p.get("kicker"))
    pale = _cp_lerp(acc, (255, 255, 255), 0.35)
    fn = _cp_inter(9, 330)
    w = _cp_text(d, _CP_M - 12, 520, n, fn, pale)
    fwd = _cp_inter(8, 64)
    wx = _CP_M + w + 30
    if _cp_tlen(d, words, fwd) <= 1200 - _CP_M - wx:
        _cp_text(d, wx, 520, words, fwd, _CP_BONE)
    else:
        # E5: long wording stacks on two lines instead of running off.
        toks = words.split(" ")
        best = None
        for k in range(1, len(toks)):
            a, b = " ".join(toks[:k]), " ".join(toks[k:])
            m = max(_cp_tlen(d, a, fwd), _cp_tlen(d, b, fwd))
            if best is None or m < best[0]:
                best = (m, a, b)
        if best is None:
            best = (0, words, "")
        fwd = _cp_fit(d, best[1] if _cp_tlen(d, best[1], fwd) >= _cp_tlen(d, best[2], fwd) else best[2],
                      8, 64, 1200 - _CP_M - wx, floor=40)
        _cp_text(d, wx, 486, best[1], fwd, _CP_BONE)
        if best[2]:
            _cp_text(d, wx, 556, best[2], fwd, _CP_BONE)
    d.line([(_CP_M, 610), (1200 - _CP_M, 610)], fill=(64, 62, 60), width=2)
    who, what = str(tiles[0]["label"]).split(", ", 1)
    fw = _cp_fit(d, who, 9, 120, 1200 - 2 * _CP_M)
    _cp_text(d, _CP_M - 4, 760, who, fw, (255, 255, 255))
    _cp_text(d, _CP_M, 830, what, _cp_inter(6, 44), _CP_SOFT)
    t = tiles[1]
    day, _, tail = str(t["label"]).rpartition(", ")
    w = _cp_text(d, _CP_M - 4, 1070, str(t["value"]), _cp_inter(9, 150), pale)
    room = 1200 - _CP_M - (_CP_M + w + 36)
    fd = _cp_fit(d, day + ",", 7, 44, room, floor=26)
    ft = _cp_fit(d, tail, 5, 44, room, floor=26)
    _cp_text(d, _CP_M + w + 36, 1000, day + ",", fd, _CP_BONE)
    _cp_text(d, _CP_M + w + 36, 1060, tail, ft, _CP_SOFT)
    return to_png(img)


def _cp_slide_close(p):
    if not p.get("who"):
        return None
    from PIL import ImageDraw
    acc = _CP_ACCENT.get(str(p.get("color") or "ember"), (250, 150, 84))
    img = _cp_canvas(top=(26, 18, 14))
    if p.get("art"):
        _cp_melt(img, p["art"], 940, 540, 860, strength=0.45,
                 fade=lambda u, v: _cp_smooth((0.95 - v) / 0.5) * _cp_smooth((u - 0.02) / 0.35) * _cp_smooth((v - 0.02) / 0.2))
    d = ImageDraw.Draw(img)
    _cp_bars(d, p.get("bar"))
    _cp_kicker(d, p.get("kicker"))
    _cp_text(d, _CP_M, 220, str(p.get("headline") or ""), _cp_inter(7, 52), acc)
    who = str(p["who"])
    fn = _cp_fit(d, who, 9, 250, 1200 - 2 * _CP_M)
    _cp_text(d, _CP_M - 10, 700, who, fn, _CP_BONE)
    hero = p.get("hero") or {}
    fv = _cp_inter(9, 190)
    w = _cp_text(d, _CP_M - 8, 990, str(hero.get("value") or ""), fv, acc)
    tier = str(hero.get("label") or "").split(" \u00b7 ")[0]
    x = _CP_M + w + 44
    _cp_text(d, x, 900, tier, _cp_inter(7, 30), acc)
    sub = str(hero.get("sub") or "")
    a, _, b = sub.partition(", ")
    _cp_text(d, x, 950, (a + ",") if b else a, _cp_inter(7, 42), _CP_BONE)
    if b:
        _cp_text(d, x, 1000, b, _cp_inter(5, 42), _CP_SOFT)
    return to_png(img)


_CP_BY_ID = {
    "cover": _cp_slide_cover, "winners": _cp_slide_winners,
    "week": _cp_slide_week, "pb": _cp_slide_pb,
    "drops": _cp_slide_drops, "toll": _cp_slide_toll,
    "close": _cp_slide_close,
}


def render_recap_claude(data):
    fn = _CP_BY_ID.get(str(data.get("id") or data.get("kind") or ""))
    if fn is None:
        return None
    return fn(data)


if __name__ == "__main__":
    sys.exit(main())