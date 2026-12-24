'use strict';

// Card population guard (Dec 23, 2026): the runtime half of the
// StoryboardIM fix. That fix aligned the two populations - the
// names the bot counts as tracked (and so promises a website
// profile card for) and the names the website actually builds
// cards for - and pinned the publisher store list in a test. A
// test pins the code; it cannot watch the live system. This check
// can: every 3 hours (the competitions / calendar cadence) it
// walks the bot's tracked names and probes the card the website
// has built for each, through the same existence rule /profile
// itself uses (the live card URL answering with a real PNG). A
// tracked name with no built card raises ONE Bot Health entry
// per divergence spell - the alert is the no-ping kind, staff
// and the owner are never pinged - and the same set staying
// diverged stays silent, so the class fails loudly once instead
// of silently forever or noisily every run.
//
// A probe that cannot be answered (the site unreachable, a 5xx)
// skips the whole run: an unanswerable check records nothing and
// alerts nothing, because a site outage is not a divergence and
// must not read as one.
const fs = require('node:fs');
const path = require('node:path');
const store = require('../store');
const { normRsnName } = require('../rsn-links');

const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'card-population.json');
const ALERT_KEY = 'card-population';
const MAX_NAMED = 15;

// The one RSN name fold lives in rsn-links (normRsnName); this
// guard calls it like every other surface instead of keeping a
// local copy with a narrower rule.
const fold = (n) => normRsnName(n);

// The divergence, pure: tracked names with no built card, in
// tracked order. `built` is the set of folded names the probe
// confirmed. Names compare folded, like every RSN match in the
// bot (the site slugifies, WOM capitalises, links keep their own
// casing).
function divergence(tracked, built) {
  const have = built instanceof Set ? built : new Set((built || []).map(fold));
  const out = [];
  const seen = new Set();
  for (const rsn of tracked || []) {
    const key = fold(rsn);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!have.has(key)) out.push(String(rsn).trim());
  }
  return out;
}

// The default existence probe: the very payload /profile fetches.
// siteCardPayload returns a payload when the card exists, null
// when the site has none for the name, and throws when the site
// cannot be asked - the three answers this check needs.
async function defaultProbe(rsn) {
  const payload = await require('../cards/showoff').siteCardPayload(rsn);
  return !!payload;
}

function defaultLoadState() {
  const raw = store.loadJsonPlain(STATE_FILE, () => null);
  return raw && typeof raw === 'object' ? raw : {};
}

function defaultSaveState(state) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    store.atomicWrite(STATE_FILE, state);
  } catch (e) {
    console.error('[card-population] state write failed:', e.message);
  }
}

// One check run. Never throws. Returns { skipped: true } when a
// probe could not be answered, else { missing: [...] } with the
// alert decision made: the Bot Health entry posts only when the
// diverged set differs from the last alerted set, and a healed
// set re-arms silently.
async function checkCardPopulation(client, deps = {}) {
  const trackedNames = deps.trackedNames || (() => require('../cards/showoff').cardTrackedNames());
  const probeCard = deps.probeCard || defaultProbe;
  const alert = deps.alert || ((text) => require('../bot-health').alertHealth(client, ALERT_KEY, text));
  const loadState = deps.loadState || defaultLoadState;
  const saveState = deps.saveState || defaultSaveState;
  try {
    const tracked = await trackedNames();
    const built = new Set();
    for (const rsn of tracked || []) {
      let ok;
      try {
        ok = await probeCard(rsn);
      } catch (e) {
        console.error(`[card-population] probe unanswered for ${rsn}, run skipped:`, e.message);
        return { skipped: true, missing: null };
      }
      if (ok) built.add(fold(rsn));
    }
    const missing = divergence(tracked, built);
    const sig = missing.map(fold).sort().join('|');
    const prev = loadState() || {};
    if (!missing.length) {
      if (prev.sig) saveState({ sig: null, missing: [], at: Date.now() });
      return { skipped: false, missing };
    }
    if (prev.sig !== sig) {
      const named = missing.slice(0, MAX_NAMED).join(', ')
        + (missing.length > MAX_NAMED ? `, and ${missing.length - MAX_NAMED} more` : '');
      const sent = await alert(
        `Profile card check: ${missing.length} tracked name${missing.length === 1 ? '' : 's'} `
        + `ha${missing.length === 1 ? 's' : 've'} no card on the website: ${named}. `
        + '/profile will answer "isn\'t ready yet" for them until the site builds their cards.'
      ).catch(() => false);
      // The spell is recorded only when the entry actually went
      // out, so a failed post retries on the next run instead of
      // being swallowed (the checklist reconcile's rule).
      if (sent) saveState({ sig, missing, at: Date.now() });
    }
    return { skipped: false, missing };
  } catch (e) {
    console.error('[card-population] check failed:', e.message);
    return { skipped: true, missing: null };
  }
}

module.exports = { divergence, checkCardPopulation, STATE_FILE, ALERT_KEY };
