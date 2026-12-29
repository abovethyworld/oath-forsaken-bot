#!/usr/bin/env python3
"""Poster guard for the bounty wanted poster (owner's ruling,
Dec 28, 2026: a fix means the problem does not come back).

Renders posters from synthetic pictures whose colours cannot
collide with the parchment, then measures what actually landed
in the frame:

- A speck check: a 28x24 inventory icon must come out filling
  its frame, not sitting in the middle of it at native size.
  Image.thumbnail() only ever shrinks, which is how the icon
  for the Any Hunter Pet contract shipped as a speck; this
  check fails if that ever happens again, on the standard
  poster and on the legacy variant.
- A set check: a set contract (one that pays on any of a set)
  shows its whole set side by side. Every picture in the set
  must land in the frame, in order; a render with fewer
  pictures than the set fails.
- A large-picture check: a full-size picture still fits the
  frame the way it always did.

Run: CARD_ASSETS=<assets dir> python3 test_poster.py
Exit 0 = every check passed; 1 = a check failed.
"""

import base64
import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import card_service  # noqa: E402
from PIL import Image  # noqa: E402

RED = (255, 0, 0)
GREEN = (0, 200, 0)
BLUE = (0, 0, 255)
YELLOW = (255, 220, 0)


def solid_b64(rgb, w, h):
    buf = io.BytesIO()
    Image.new("RGBA", (w, h), rgb + (255,)).save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def payload(**kw):
    p = {
        "target": "Guard Check",
        "location": "Somewhere",
        "tier": "Hard",
        "hunterWord": "hunter",
        "postedText": "28 December 2026",
        "lane": "PvM",
        "rewardTitle": "Reaper of Chaos",
        "daysLeft": 14,
        "proofText": None,
        "hunters": 0,
        "bottomLine": {"text": "First back with the drop takes the title.",
                       "kind": "voice"},
        "statusText": None,
        "image": None,
    }
    p.update(kw)
    return p


def colour_hits(img, rgb):
    """Pixel positions (x, y) matching a synthetic colour."""
    r, g, b = rgb
    px = img.load()
    hits = []
    for y in range(img.height):
        for x in range(img.width):
            pr, pg, pb = px[x, y][:3]
            if rgb == RED and pr > 180 and pr - pg > 100 and pr - pb > 100:
                hits.append((x, y))
            elif rgb == GREEN and pg > 150 and pg - pr > 80 and pg - pb > 80:
                hits.append((x, y))
            elif rgb == BLUE and pb > 180 and pb - pr > 100 and pb - pg > 100:
                hits.append((x, y))
            elif rgb == YELLOW and pr > 200 and pg > 180 and pb < 100:
                hits.append((x, y))
    return hits


def bbox(hits):
    xs = [h[0] for h in hits]
    ys = [h[1] for h in hits]
    return min(xs), min(ys), max(xs), max(ys)


def in_box(hits, box):
    return [h for h in hits if box[0] <= h[0] <= box[2] and box[1] <= h[1] <= box[3]]


FAILURES = []


def check(name, ok, detail):
    print(("PASS " if ok else "FAIL ") + name + ": " + detail)
    if not ok:
        FAILURES.append(name)


def render(data):
    return Image.open(io.BytesIO(card_service.render_bounty(data))).convert("RGB")


STD_FRAME = (150, 406, 850, 776)
STD_INNER_H = STD_FRAME[3] - STD_FRAME[1] - 36
LEGACY_FRAME = (128, 404, 872, 1006)
LEGACY_INNER_H = LEGACY_FRAME[3] - LEGACY_FRAME[1] - 56

ICON = solid_b64(RED, 28, 24)          # inventory-icon sized
LARGE = solid_b64(BLUE, 1200, 900)     # full-size picture
SET4 = [solid_b64(RED, 28, 24), solid_b64(GREEN, 800, 600),
        solid_b64(BLUE, 1200, 900), solid_b64(YELLOW, 500, 500)]
SET_COLOURS = [RED, GREEN, BLUE, YELLOW]

# 1. Standard poster, one tiny icon: it must fill the frame.
img = render(payload(image=ICON))
hits = in_box(colour_hits(img, RED), STD_FRAME)
if hits:
    _, y0, _, y1 = bbox(hits)
    span = y1 - y0 + 1
    check("standard tiny icon fills its frame",
          len(hits) > 50000 and span >= 0.7 * STD_INNER_H,
          f"{len(hits)} px, {span} of {STD_INNER_H} inner rows")
else:
    check("standard tiny icon fills its frame", False, "no art in the frame")

# 2. Standard poster, set of four: every picture lands, in order.
img = render(payload(images=SET4))
centres = []
all_in = True
for i, colour in enumerate(SET_COLOURS):
    hits = in_box(colour_hits(img, colour), STD_FRAME)
    if len(hits) < 3000:
        all_in = False
        check(f"standard set picture {i + 1} of 4 lands", False,
              f"only {len(hits)} px in the frame")
    else:
        x0, _, x1, _ = bbox(hits)
        centres.append((x0 + x1) / 2)
if all_in:
    ordered = all(centres[i] < centres[i + 1] for i in range(len(centres) - 1))
    check("standard set of 4 lands side by side, in order", ordered,
          f"centres at {[round(c) for c in centres]}")

# 3. Standard poster, one large picture: still fits the frame.
img = render(payload(image=LARGE))
hits = in_box(colour_hits(img, BLUE), STD_FRAME)
if hits:
    x0, y0, x1, y1 = bbox(hits)
    fit = (x1 - x0 + 1) >= 0.9 * (STD_FRAME[2] - STD_FRAME[0] - 36) or \
          (y1 - y0 + 1) >= 0.9 * STD_INNER_H
    check("standard large picture still fits its frame", fit,
          f"bbox {x1 - x0 + 1}x{y1 - y0 + 1}")
else:
    check("standard large picture still fits its frame", False,
          "no art in the frame")

# 4. Extreme poster, set of four: every picture lands.
img = render(payload(tier="Extreme", images=SET4))
missing = [i + 1 for i, colour in enumerate(SET_COLOURS)
           if len(colour_hits(img, colour)) < 1500]
check("extreme set of 4 lands in full", not missing,
      "missing pictures: " + (", ".join(map(str, missing)) or "none"))

# 5. Legacy variant, one tiny icon: it must fill its frame too.
img = render(payload(variant="classic", image=ICON))
hits = in_box(colour_hits(img, RED), LEGACY_FRAME)
if hits:
    _, y0, _, y1 = bbox(hits)
    span = y1 - y0 + 1
    check("legacy tiny icon fills its frame",
          len(hits) > 50000 and span >= 0.7 * LEGACY_INNER_H,
          f"{len(hits)} px, {span} of {LEGACY_INNER_H} inner rows")
else:
    check("legacy tiny icon fills its frame", False, "no art in the frame")

if FAILURES:
    print(f"POSTER GUARD FAILED: {len(FAILURES)} check(s): {', '.join(FAILURES)}")
    sys.exit(1)
print("POSTER GUARD PASSED: every check green")
