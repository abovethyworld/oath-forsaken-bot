"""OSRS skills-tab panel for /total - stdlib + PIL only.

render_total(levels, total) -> PNG bytes.

Every pixel comes from assets baked from the approved glyph-copy renderer
(stats-snapshot render_panel.py): template.png is the template as that
renderer decoded it; cells/cNN.png holds, for cell NN, the renderer's own
output for levels 1..99 stacked vertically (crop box in index.json = union
of pixels the renderer can change for that cell); total/tSS.png holds its
total line for totals SS*100 .. SS*100+99 (one shared crop box).

Assets live in a `panel/` directory next to this file (or the directory
this file sits in, if it is itself that panel/ directory).
"""
import io
import json
from pathlib import Path
from PIL import Image

_HERE = Path(__file__).resolve().parent
ASSETS = _HERE / 'panel' if (_HERE / 'panel' / 'index.json').exists() else _HERE
_INDEX = json.loads((ASSETS / 'index.json').read_text())


def _crop_row(path, box_w, box_h, row):
    """Open a stacked sheet from disk and return stamp number `row`."""
    with Image.open(path) as im:
        return im.crop((0, row * box_h, box_w, (row + 1) * box_h)).convert('RGB')


def render_total(levels, total):
    levels = [int(v) for v in levels]
    if len(levels) != 24:
        raise ValueError('need 24 levels')
    lo, hi = _INDEX['levels']
    if any(v < lo or v > hi for v in levels):
        raise ValueError(f'levels must be {lo}..{hi}')
    total = int(total)
    tlo, thi = _INDEX['totals']
    if total < tlo or total > thi:
        raise ValueError(f'total must be {tlo}..{thi}')

    with Image.open(ASSETS / 'template.png') as t:
        img = t.convert('RGB')
    for i, v in enumerate(levels):
        x0, y0, x1, y1 = _INDEX['cells'][i]['box']
        stamp = _crop_row(ASSETS / 'cells' / f'c{i:02d}.png', x1 - x0, y1 - y0, v - lo)
        img.paste(stamp, (x0, y0))
    x0, y0, x1, y1 = _INDEX['total']['box']
    per = _INDEX['total']['per_sheet']
    sheet, row = divmod(total, per)
    stamp = _crop_row(ASSETS / 'total' / f't{sheet:02d}.png', x1 - x0, y1 - y0, row)
    img.paste(stamp, (x0, y0))

    buf = io.BytesIO()
    img.save(buf, 'PNG')
    return buf.getvalue()


if __name__ == '__main__':
    import sys
    if len(sys.argv) != 27:
        sys.exit('usage: render_total.py L1 .. L24 TOTAL OUT.png')
    nums = [int(a) for a in sys.argv[1:26]]
    Path(sys.argv[26]).write_bytes(render_total(nums[:24], nums[24]))
