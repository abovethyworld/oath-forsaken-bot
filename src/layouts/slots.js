// Slot fill for stored templates. A template marks a live value
// with its name in square brackets, the way the templates pack
// writes them: "[Member name]", "[User ID]", "[Picture]". The
// builder hands over the same live values it puts in its own frame;
// each known marker is replaced wherever it stands (text, labels,
// URLs, custom ids, option values). A marker the builder does not
// know is left exactly as written and reported back, so the loader
// can log it once.
//
// Markdown links ("[Bot Guide](https://…)") are not markers.

const MARKER = /\[([A-Z][A-Za-z0-9 #'/-]{0,40})\](?!\()/g;
const TEXT_TYPE = 10;

function slotMarkersIn(text) {
  const out = [];
  for (const m of String(text).matchAll(MARKER)) out.push(m[1]);
  return out;
}

function fillText(text, slots, unknown) {
  return text.replace(MARKER, (whole, name) => {
    if (Object.prototype.hasOwnProperty.call(slots, name)) {
      const v = slots[name];
      if (typeof v === 'string' || typeof v === 'number') return String(v);
    }
    unknown.add(name);
    return whole;
  });
}

// A text block that reads exactly "[Name]" with a list of
// components for Name is replaced by those components.
function componentSlot(node, slots) {
  if (!node || node.type !== TEXT_TYPE || typeof node.content !== 'string') return null;
  const m = /^\[([A-Z][A-Za-z0-9 #'/-]{0,40})\]$/.exec(node.content.trim());
  if (!m) return null;
  const v = slots[m[1]];
  return Array.isArray(v) ? v : null;
}

function walk(node, slots, unknown) {
  if (typeof node === 'string') return fillText(node, slots, unknown);
  if (Array.isArray(node)) {
    const out = [];
    for (const item of node) {
      const swap = componentSlot(item, slots);
      if (swap) out.push(...JSON.parse(JSON.stringify(swap.map((c) => (c && typeof c.toJSON === 'function' ? c.toJSON() : c)))));
      else out.push(walk(item, slots, unknown));
    }
    return out;
  }
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) out[k] = walk(v, slots, unknown);
  return out;
}

// Returns { value, unknown: [names] }. The input is not changed.
function fillSlots(value, slots = {}) {
  const unknown = new Set();
  const filled = walk(value, slots || {}, unknown);
  return { value: filled, unknown: [...unknown] };
}

module.exports = { fillSlots, slotMarkersIn };
