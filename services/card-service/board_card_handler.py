"""Goal Board share card for the card service (POST /api/cards/board).

Drop-in piece for the card service module: paste render_board into it (or
import this file there) and add one ROUTES line:

    "/api/cards/board": render_board,

Body: {title, rsn, done, total, cols, goal, tiles: [null | {label, detail, pct,
done, icon, letter}]}
icon is a base64 PNG or null; goal is null or {name, line, pct}. The handler reads no stored data; it draws
only what it is sent, and caps every field.
"""
import base64
import io

from card_service import (BG, BONE, DIM, FAINT, LINE, PANEL, RED, RED_HI,
                          _display, _sans, _serif, to_png)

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

    cell, ch, gap, margin = 118, 132, 10, 48
    grid_w = cols * cell + (cols - 1) * gap
    width = grid_w + 2 * margin
    head = 210
    goal_h = 0
    goal_lines = []
    gf = _serif(22)
    if goal:
        goal_lines = _wrap(ImageDraw.Draw(Image.new("RGB", (1, 1))),
                           goal["line"], gf, grid_w - 40, 3)
        goal_h = 24 + 34 + 28 * len(goal_lines) + (26 if goal["pct"] is not None else 0) + 20
    height = head + goal_h + rows * ch + (rows - 1) * gap + margin + 8
    img = Image.new("RGB", (width, height), BG)
    draw = ImageDraw.Draw(img)

    brand = _display(30)
    draw.text((margin, 28), "OATH ", font=brand, fill=BONE)
    draw.text((margin + draw.textlength("OATH ", font=brand), 28),
              "FORSAKEN", font=brand, fill=RED_HI)

    size = 64
    while size > 28 and draw.textlength(title, font=_display(size)) > width - 2 * margin:
        size -= 4
    draw.text((margin, 72), title, font=_display(size), fill=BONE)
    if rsn:
        draw.text((margin, 72 + size + 6), rsn, font=_serif(26), fill=DIM)

    count = "{} of {}".format(done, total)
    cf = _serif(30, True)
    draw.text((width - margin - draw.textlength(count, font=cf), 28),
              count, font=cf, fill=PALE_GOLD if total and done >= total else BONE)
    bw, bx, by = grid_w, margin, head - 28
    draw.rectangle([bx, by, bx + bw, by + 14], fill=LINE)
    frac = min(1.0, done / total) if total else 0
    draw.rectangle([bx, by, bx + round(bw * frac), by + 14],
                   fill=PALE_GOLD if total and done >= total else RED_HI)

    top = head
    if goal:
        gy = head
        draw.rectangle([margin, gy, margin + grid_w, gy + goal_h - 20], fill=PANEL,
                       outline=LINE)
        draw.text((margin + 20, gy + 14), "CURRENT GOAL", font=_sans(13), fill=DIM)
        draw.text((margin + 20, gy + 34), goal["name"], font=_display(26), fill=BONE)
        ty = gy + 34 + 38
        for ln in goal_lines:
            draw.text((margin + 20, ty), ln, font=gf, fill=BONE)
            ty += 28
        if goal["pct"] is not None:
            full = goal["pct"] >= 100
            bx2, by2, bw2 = margin + 20, ty + 6, grid_w - 40 - 60
            draw.rectangle([bx2, by2, bx2 + bw2, by2 + 10], fill=LINE)
            draw.rectangle([bx2, by2, bx2 + round(bw2 * goal["pct"] / 100), by2 + 10],
                           fill=PALE_GOLD if full else RED_HI)
            draw.text((bx2 + bw2 + 12, by2 - 8), "{}%".format(goal["pct"]),
                      font=_sans(16), fill=PALE_GOLD if full else BONE)
        top = head + goal_h

    lf = _sans(14)
    df = _sans(12)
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
            lt = _display(34)
            draw.text((x + (cell - draw.textlength(letter, font=lt)) / 2, y + 12),
                      letter, font=lt, fill=ink)
        ly = y + 64
        for ln in _wrap(draw, t.get("label"), lf, cell - 10, 2):
            draw.text((x + (cell - draw.textlength(ln, font=lf)) / 2, ly), ln, font=lf, fill=ink)
            ly += 16
        det = _clip(draw, str(t.get("detail") or "")[:40], df, cell - 10)
        if det:
            draw.text((x + (cell - draw.textlength(det, font=df)) / 2, y + 98),
                      det, font=df, fill=DIM)
        pct = _int(t.get("pct"))
        if pct > 0 and not ok:
            by3 = y + ch - 9
            draw.rectangle([x + 8, by3, x + cell - 8, by3 + 4], fill=LINE)
            draw.rectangle([x + 8, by3, x + 8 + round((cell - 16) * pct / 100), by3 + 4],
                           fill=PALE_GOLD if pct >= 100 else RED_HI)
        if ok:
            draw.rectangle([x, y, x + cell, y + 4], fill=RED)

    draw.rectangle([0, height - 8, width, height], fill=RED)
    return to_png(img)
