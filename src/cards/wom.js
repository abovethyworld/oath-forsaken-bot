// Wise Old Man API client for the party board.
// Good-citizen rules (per WOM docs and the Oct 25, 2026 rate-limit
// announcement): paced requests, identifying user agent, 24h cache,
// never poll, and all live requests gated through the shared limiter in
// wom-limiter.js (keyless 20/min, 500/hr, 3,000/day; keyed 100/min,
// 20,000/day). Cached reads never count against the caps.
const fs = require('fs');
const path = require('path');
const store = require('../store');
const { atomicWrite } = store;
const { createLimiter } = require('../wom-limiter');
const { HOUR_MS, DAY_MS } = require('../utils');

const limiter = createLimiter();

const BASE = 'https://api.wiseoldman.net/v2';
const USER_AGENT = 'OathForsaken-Bot/1.0 (https://oathforsaken.cc)';
const CACHE_FILE = path.join(__dirname, '..', '..', 'data', 'wom-cache-v3.json');
const VAULT_FILE = path.join(__dirname, '..', '..', 'data', 'player-vault.json');
const CACHE_MS = DAY_MS;
const NOTFOUND_MS = 6 * HOUR_MS; // unknown names re-check after 6h, not 24h
const MIN_GAP_MS = 1200; // min time between WOM requests

const SKILLS = ['attack', 'strength', 'defence', 'ranged', 'prayer', 'magic', 'hitpoints'];
// Non-combat skills shown on skilling-minigame boards (level only, no combat math).
const SKILL_LEVELS = ['firemaking', 'runecraft', 'fishing', 'mining', 'agility'];

// ---- Write batching (gains sync, Dec 15, 2026, deep review E2) --
// The full gains sync used to rewrite the whole stats cache, the
// whole gains file (once per stale period per player) and the
// whole identity vault (once per player) on every write - hundreds
// of full-file writes per run. Inside a batch, the save* functions
// stash the latest copy and the load* functions serve it, so a
// whole sync costs one write per store. Outside a batch nothing
// changes: every save still lands immediately, exactly as before.
let batchDepth = 0;
let pendingCache = null;
let pendingGains = null;
let pendingVault = null;
function beginWriteBatch() { batchDepth++; }
function endWriteBatch() {
  if (batchDepth > 0) batchDepth--;
  if (batchDepth > 0) return;
  if (pendingCache) { const c = pendingCache; pendingCache = null; writeCacheNow(c); }
  if (pendingGains) { const g = pendingGains; pendingGains = null; writeGainsNow(g); }
  if (pendingVault) { const v = pendingVault; pendingVault = null; writeVaultNow(v); }
}

function loadCache() {
  if (pendingCache) return pendingCache;
  // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
  const parsed = store.loadJsonPlain(CACHE_FILE, () => null);
  return parsed && typeof parsed === 'object' ? parsed : {};
}

function writeCacheNow(cache) {
  // Prune expired entries so the file doesn't grow one row per RSN forever.
  const cutoff = Date.now() - CACHE_MS;
  for (const [key, entry] of Object.entries(cache)) {
    if (!entry || typeof entry.fetchedAt !== 'number' || entry.fetchedAt < cutoff) delete cache[key];
  }
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  atomicWrite(CACHE_FILE, cache);
}

function saveCache(cache) {
  if (batchDepth > 0) { pendingCache = cache; return; }
  writeCacheNow(cache);
}

// The vault is the permanent record next to the cache: every verified
// player ever looked up, never pruned. The cache decides when stats
// are fresh enough to serve without a fetch; the vault is what the
// clan remembers. Entries refresh only when a real lookup fetches
// fresh stats - the vault never polls on its own.
const VAULT_MAX_AGE_MS = 180 * DAY_MS;
let vaultPruned = false;

function memberRsnKeys() {
  // Lazy: the link store (src/rsn-links.js) is only needed here.
  const keys = new Set();
  try {
    for (const entry of Object.values(require('../rsn-links').loadRsnLinks() || {})) {
      const e = entry && typeof entry === 'object' ? entry : {};
      for (const n of [...(Array.isArray(e.rsns) ? e.rsns : []), e.rsn, e.active]) {
        if (n) keys.add(String(n).toLowerCase().trim());
      }
    }
  } catch { /* no links readable: caller keeps everything */ return null; }
  return keys;
}

// B22: drop vault entries last seen over 180 days ago; anyone in rsn-links
// is exempt. Runs once per boot, on the first vault load (there is no daily
// vault maintenance job). Returns the number dropped.
function pruneVault(vault, now = Date.now(), exempt = memberRsnKeys()) {
  if (!exempt) return 0;
  let dropped = 0;
  for (const [key, entry] of Object.entries(vault)) {
    const seen = entry && typeof entry.fetchedAt === 'number' ? entry.fetchedAt : 0;
    if (now - seen > VAULT_MAX_AGE_MS && !exempt.has(key)) {
      delete vault[key];
      dropped++;
    }
  }
  return dropped;
}

function loadVault() {
  if (pendingVault) return pendingVault;
  // B20: corrupt vault is moved aside and reported, not read as empty.
  const vault = store.loadJsonSafe(VAULT_FILE, () => ({}), (v) => v && typeof v === 'object' && !Array.isArray(v));
  if (!vaultPruned) {
    vaultPruned = true;
    try {
      if (pruneVault(vault) > 0) saveVault(vault);
    } catch (err) {
      console.warn('Vault prune failed:', err.message);
    }
  }
  return vault;
}

function writeVaultNow(vault) {
  fs.mkdirSync(path.dirname(VAULT_FILE), { recursive: true });
  atomicWrite(VAULT_FILE, vault);
}

function saveVault(vault) {
  if (batchDepth > 0) { pendingVault = vault; return; }
  writeVaultNow(vault);
}

function vaultUpsert(key, stats, fetchedAt) {
  if (!key || !stats || stats.notFound || typeof fetchedAt !== 'number') return;
  try {
    const vault = loadVault();
    const held = vault[key];
    if (held && typeof held.fetchedAt === 'number' && held.fetchedAt >= fetchedAt) return;
    vault[key] = { fetchedAt, stats };
    saveVault(vault);
  } catch (err) {
    console.warn('Vault write failed:', err.message);
  }
}

// Every known player: per name, the fresher of the cache and vault
// entries. Standings read this, so a searched player stays counted
// after their cache entry ages out.
function mergedPlayers() {
  const merged = { ...loadVault() };
  for (const [key, entry] of Object.entries(loadCache())) {
    if (!entry || !entry.stats || entry.stats.notFound) continue;
    const held = merged[key];
    if (!held || (entry.fetchedAt || 0) >= (held.fetchedAt || 0)) merged[key] = entry;
  }
  return merged;
}

// Serialized, paced request queue. All WOM traffic goes through here.
let queueTail = Promise.resolve();
let lastRequestAt = 0;

function paced(fn) {
  const run = queueTail.then(async () => {
    const wait = MIN_GAP_MS - (Date.now() - lastRequestAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequestAt = Date.now();
    return fn();
  });
  // A failure must not break the chain for later requests.
  queueTail = run.catch(() => {});
  return run;
}

const FETCH_TIMEOUT_MS = 15000;

async function womFetch(method, endpoint, body, opts = {}) {
  // Every live request takes a limiter slot first. Cached reads never
  // reach here, so they never count against WOM's caps.
  await limiter.takeSlot();
  const timeoutMs = opts && typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : FETCH_TIMEOUT_MS;
  const headers = { 'User-Agent': USER_AGENT, 'Content-Type': 'application/json' };
  if (process.env.WOM_API_KEY) headers['x-api-key'] = process.env.WOM_API_KEY;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${BASE}${endpoint}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`WOM request timed out after ${timeoutMs / 1000}s`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 429) {
    const retryAfter = parseInt(res.headers.get('Retry-After') || '60', 10);
    // Back off: record the block and do NOT retry this request. The next
    // call re-enters the limiter after the block instead of hammering.
    limiter.noteRateLimited(retryAfter);
    const err = new Error(`WOM rate limited, retry after ${retryAfter}s`);
    // Retry-After can be an HTTP-date, which parses to NaN; only expose a
    // numeric value when it is a finite positive number of seconds.
    if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfter = retryAfter;
    err.rateLimited = true;
    throw err;
  }
  // Only a real success clears the consecutive-429 escalation; a 5xx must not.
  if (res.ok) limiter.noteSuccess();
  return res;
}

// OSRS combat level from skill levels.
function combatLevel(s) {
  const base = 0.25 * (s.defence + s.hitpoints + Math.floor(s.prayer / 2));
  const melee = 0.325 * (s.attack + s.strength);
  const ranged = 0.325 * (Math.floor(s.ranged / 2) + s.ranged);
  const magic = 0.325 * (Math.floor(s.magic / 2) + s.magic);
  return Math.floor(base + Math.max(melee, ranged, magic));
}

function parseStats(playerJson) {
  // Defensive: snapshot shape has moved before. Try known locations.
  const snap = playerJson.latestSnapshot || playerJson.snapshot || {};
  const skills = (snap.data && snap.data.skills) || snap.skills || {};
  const levels = {};
  for (const sk of SKILLS) {
    const entry = skills[sk];
    const lvl = entry && typeof entry.level === 'number' ? entry.level : null;
    levels[sk] = lvl == null || lvl < 1 ? 1 : Math.min(lvl, 99);
  }
  const hasAny = SKILLS.some((sk) => {
    const entry = skills[sk];
    return entry && typeof entry.level === 'number';
  });
  if (!hasAny) return null;
  const bosses = (snap.data && snap.data.bosses) || snap.bosses || {};
  const kc = {};
  const ehb = {};
  for (const [key, entry] of Object.entries(bosses)) {
    if (entry && typeof entry.kills === 'number' && entry.kills >= 0) {
      kc[key] = entry.kills;
      // WOM sends each boss's EHB in the same entry. Keep it in a map
      // parallel to kc (same kept keys) instead of dropping it: EHB
      // boards and profile facts read it from here.
      if (typeof entry.ehb === 'number' && entry.ehb >= 0) ehb[key] = entry.ehb;
    }
  }
  // Minigame scores live under activities (score, not kills). WOM marks
  // unranked bosses -1 kills (verified live 2026-10-20), so both maps
  // keep only values >= 0; unranked renders as '-' downstream.
  const activities = (snap.data && snap.data.activities) || snap.activities || {};
  for (const [key, entry] of Object.entries(activities)) {
    if (entry && typeof entry.score === 'number' && entry.score >= 0) kc[key] = entry.score;
  }
  for (const sk of SKILL_LEVELS) {
    // WOM names the skill runecrafting; the board shorthand is runecraft.
    const entry = skills[sk === 'runecraft' ? 'runecrafting' : sk];
    const lvl = entry && typeof entry.level === 'number' ? entry.level : null;
    // Missing in WOM's snapshot (their record can be missing a skill
    // entirely) renders as null -> the board shows '-', never a fake 1.
    levels[sk] = lvl == null ? null : Math.min(Math.max(lvl, 1), 99);
  }
  // Full skill picture (added Oct 30, 2026): WOM sends every skill with
  // level and XP in the same snapshot. The party board only reads the
  // subset above, but the website, profile pages, and the ladder need
  // all 24 skills, so keep them all here instead of dropping them.
  const allSkills = {};
  for (const [sk, entry] of Object.entries(skills)) {
    if (!entry || typeof entry.level !== 'number') continue;
    allSkills[sk] = {
      level: entry.level,
      xp: typeof entry.experience === 'number' ? entry.experience : null,
      // WOM sends each skill's EHP beside its XP. Keep it (null when
      // absent, same convention as xp) for EHP-aware pages.
      ehp: typeof entry.ehp === 'number' ? entry.ehp : null,
    };
  }
  // Player-level totals and freshness, straight off the WOM player
  // object: the computed EHP/EHB totals (snapshot computed block,
  // falling back to the player's own totals) and lastChangedAt, the
  // last time WOM saw the player's stats change. Kept so the site can
  // show EHB/EHP totals and a real last-active time.
  const computed = (snap.data && snap.data.computed) || snap.computed || {};
  const computedVal = (group) => {
    const e = computed[group];
    return e && typeof e.value === 'number' ? e.value : null;
  };
  const ehpTotal = computedVal('ehp') ?? (typeof playerJson.ehp === 'number' ? playerJson.ehp : null);
  const ehbTotal = computedVal('ehb') ?? (typeof playerJson.ehb === 'number' ? playerJson.ehb : null);
  const lastChangedAt = typeof playerJson.lastChangedAt === 'string' ? playerJson.lastChangedAt : null;
  const accountType = typeof playerJson.type === 'string' ? playerJson.type : null;
  // Canonical spelling of the name as Wise Old Man holds it. The
  // application pre-link check (recruit.js) confirms names back to
  // the applicant exactly as written here.
  const username = typeof playerJson.username === 'string' ? playerJson.username : null;
  const displayName = typeof playerJson.displayName === 'string' ? playerJson.displayName : null;
  return { combat: combatLevel(levels), ...levels, kc, ehb, ehpTotal, ehbTotal, lastChangedAt, accountType, skills: allSkills, username, displayName };
}

async function fetchPlayerDetails(username) {
  const res = await womFetch('GET', `/players/${encodeURIComponent(username)}`);
  if (res.status === 404) return { notFound: true };
  if (!res.ok) throw new Error(`WOM lookup failed: ${res.status}`);
  return { player: await res.json() };
}

// Synchronous cache read for stale-while-revalidate rendering.
// Returns { stats, fresh } for a cached name, or null when never cached.
// fresh = fetched within CACHE_MS; stale entries are still returned so a
// board can draw immediately while a background refresh runs.
function cacheLookup(cache, rsn) {
  const key = String(rsn || '').toLowerCase().trim();
  if (!key) return null;
  const hit = cache[key];
  if (!hit || typeof hit.fetchedAt !== 'number') return null;
  const ttl = hit.stats && hit.stats.notFound ? NOTFOUND_MS : CACHE_MS;
  return { stats: hit.stats, fresh: Date.now() - hit.fetchedAt < ttl };
}

function getCachedStats(rsn) {
  return cacheLookup(loadCache(), rsn);
}

// When the cached snapshot for a name was fetched, or null when
// the name has no cache entry. Card footers show the age of the
// numbers from this stamp.
function statsFetchedAt(rsn) {
  const key = String(rsn || '').toLowerCase().trim();
  if (!key) return null;
  const hit = loadCache()[key];
  return hit && typeof hit.fetchedAt === 'number' ? hit.fetchedAt : null;
}

// The member claims the clan standings count over (Dec 27, 2026
// ruling: Friends unranked, members counted against members only).
// The claims are the RSNs linked to a record with 'member'
// standing, read through the same doors the ranked pool reads:
// the store's membership records, membership's link read, and
// membership's entryRsns. rankedNames itself (in showoff.js) is
// async and sits downstream of this file, so the claims are read
// here through the doors both lanes share. Names are folded
// through the one shared fold (membership's normName), and cache
// keys are folded the same way before the test, so a name spelled
// with an underscore in one store and a space in the other still
// meets. Returns null when the records cannot be read at all:
// the standings then read as no ranks rather than falling back
// to the whole cache population the ruling removed.
function memberStandsKeys() {
  try {
    const config = require('../config');
    const membership = require('../membership');
    const links = membership.loadLinks();
    const recs = store.getMembership(config.guildId) || {};
    const out = new Set();
    for (const [userId, rec] of Object.entries(recs)) {
      if (!rec || rec.standing !== 'member') continue;
      for (const rsn of membership.entryRsns(links[userId])) {
        const key = membership.normName(rsn);
        if (key) out.add(key);
      }
    }
    return out;
  } catch { return null; }
}

// Is this cache key one of the member claims? Both sides meet at
// the shared fold (see memberStandsKeys).
function isStandsMember(members, cacheKey) {
  return members.has(require('../membership').normName(cacheKey));
}

// Every cached member with KC on one metric, best first:
// [{ name, kc }] with name in cache-key (lowercase) form. The
// count is members only (see memberStandsKeys): a Friend or a
// searched stranger stands in the cache with their own numbers
// but never in these rows, so a member's rank and the clan total
// the callers sum from these rows count members alone. Cache-only:
// standings never fire a network lookup.
function kcStandings(metric) {
  const members = memberStandsKeys();
  if (!members) return [];
  const cache = mergedPlayers();
  const rows = [];
  for (const [name, entry] of Object.entries(cache)) {
    if (!isStandsMember(members, name)) continue;
    const kc = entry && entry.stats && entry.stats.kc ? entry.stats.kc[metric] : null;
    if (typeof kc === 'number' && kc > 0) rows.push({ name, kc });
  }
  rows.sort((a, b) => b.kc - a.kc);
  return rows;
}

// Clan standings for one skill (or overall) by XP, members only:
// [{ name, xp }] with name in cache-key (lowercase) form, counted
// over the same member claims as kcStandings. This is the door
// the skills cards' ranks read through; showoff.js still carries
// its own local copy over the whole cache population, named in
// the Dec 27, 2026 follow-up report as the one line that lane
// has to repoint here.
function skillStandings(skillKey) {
  const members = memberStandsKeys();
  if (!members) return [];
  const dataKey = skillKey === 'runecraft' ? 'runecrafting' : skillKey;
  const rows = [];
  try {
    for (const [name, entry] of Object.entries(mergedPlayers())) {
      if (!isStandsMember(members, name)) continue;
      const st = entry && entry.stats;
      if (!st || st.notFound || !st.skills) continue;
      const sk = st.skills[dataKey];
      if (!sk || typeof sk.xp !== 'number' || sk.xp <= 0) continue;
      rows.push({ name, xp: sk.xp });
    }
  } catch { /* cache only */ }
  return rows.sort((a, b) => b.xp - a.xp);
}

// Returns { combat, attack, strength, defence, ranged, prayer, magic, hitpoints }
// or { notFound: true } when WOM has never seen the name, or null on error.
async function getStats(rsn) {
  const key = String(rsn).toLowerCase().trim();
  if (!key) return null;
  const cache = loadCache();
  const hit = cache[key];
  const ttl = hit && hit.stats && hit.stats.notFound ? NOTFOUND_MS : CACHE_MS;
  if (hit && Date.now() - hit.fetchedAt < ttl) {
    vaultUpsert(key, hit.stats, hit.fetchedAt);
    return hit.stats;
  }

  // Cache unknown names too (shorter TTL): repeat lookups of a garbage
  // name must not re-run the GET/POST/GET track flow and burn quota.
  const rememberNotFound = () => {
    const freshCache = loadCache();
    freshCache[key] = { fetchedAt: Date.now(), stats: { notFound: true } };
    saveCache(freshCache);
    return { notFound: true };
  };

  return paced(async () => {
    try {
      let details = await fetchPlayerDetails(key);
      if (details.notFound) {
        // Start tracking them (the intended one-time flow), then read back.
        const track = await womFetch('POST', `/players/${encodeURIComponent(key)}`, {});
        if (track.status === 404 || track.status === 400) return rememberNotFound();
        details = await fetchPlayerDetails(key);
        if (details.notFound || !details.player) return rememberNotFound();
      }
      const stats = parseStats(details.player);
      if (!stats) return null;
      const fresh = loadCache();
      fresh[key] = { fetchedAt: Date.now(), stats };
      saveCache(fresh);
      vaultUpsert(key, stats, fresh[key].fetchedAt);
      return stats;
    } catch (err) {
      console.warn('WOM lookup failed:', err.message);
      return null;
    }
  });
}

// Identity lookups for the rename watcher. A WOM player id is stable
// across renames, so id -> current username is the rename detector, and
// username -> id seeds it. Both paced through the shared limiter; null
// on any failure.
async function getPlayerIdentity(rsn) {
  const key = String(rsn || '').toLowerCase().trim();
  if (!key) return null;
  return paced(async () => {
    try {
      const details = await fetchPlayerDetails(key);
      if (details.notFound || !details.player) return null;
      const { id, username } = details.player;
      return typeof id === 'number' && username ? { id, username } : null;
    } catch {
      return null;
    }
  });
}

async function getPlayerById(id) {
  if (typeof id !== 'number') return null;
  return paced(async () => {
    try {
      const res = await womFetch('GET', `/players/id/${encodeURIComponent(id)}`);
      if (!res.ok) return null;
      const player = await res.json();
      return player && player.username ? { id: player.id, username: player.username } : null;
    } catch {
      return null;
    }
  });
}

// Empty-group guard (Dec 9, 2026): a group response with no
// memberships array, an empty list, or a list that collapsed versus
// the last good read is a FAILED fetch, not a true picture of the
// clan. Returning it as real once fed sweeps that filed "missing"
// cases for the whole clan and reset tenure from an empty seed.
// Null makes every caller keep its last good state and skip.
// The baseline persists across restarts (fix pass): in memory it
// reset on every boot, so the shrink leg was blind until the first
// good read after each restart - exactly when a bad read matters.
//
// Shrink leg hardened (Dec 15, 2026, deep review B3): the old rule
// only rejected a collapse below HALF the baseline, so a partial
// 31-of-60 response passed and the sweep filed ~29 false cases -
// and every accepted read ratcheted the baseline, so consecutive
// partial reads could walk it down. Now a drop of more than 10%
// (or more than 5 names, whichever is larger) is suspicious: the
// read is refused, the baseline does NOT move, and the smaller
// size is only accepted once a second, independent read at least
// SHRINK_CONFIRM_MS later agrees on the same size - which is also
// what destructive consumers (the departed prune) inherit, since
// they only ever see accepted lists. A genuine mass departure can
// be accepted at once by setting "acceptSize" to the new size in
// data/wom-group-size.json (the owner override).
const GROUP_SIZE_FILE = path.join(__dirname, '..', '..', 'data', 'wom-group-size.json');
const SHRINK_CONFIRM_MS = 10 * 60 * 1000;
let lastGroupSize = 0;
let pendingShrink = null; // { size, at } - a refused smaller size awaiting an agreeing read
let pendingAccept = null; // owner override, read from the baseline file
let baselineLoaded = false;
function loadBaseline() {
  if (baselineLoaded) return;
  baselineLoaded = true;
  try {
    // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
    const raw = store.loadJsonPlain(GROUP_SIZE_FILE, () => null);
    if (raw && typeof raw.size === 'number' && raw.size > 0) lastGroupSize = raw.size;
    if (raw && typeof raw.pendingSize === 'number' && raw.pendingSize > 0) {
      pendingShrink = { size: raw.pendingSize, at: typeof raw.pendingAt === 'number' ? raw.pendingAt : 0 };
    }
    if (raw && typeof raw.acceptSize === 'number' && raw.acceptSize > 0) pendingAccept = raw.acceptSize;
  } catch { /* no baseline yet: the empty-list leg still guards */ }
}
function saveBaseline() {
  try {
    fs.mkdirSync(path.dirname(GROUP_SIZE_FILE), { recursive: true });
    atomicWrite(GROUP_SIZE_FILE, {
      size: lastGroupSize,
      at: Date.now(),
      ...(pendingShrink ? { pendingSize: pendingShrink.size, pendingAt: pendingShrink.at } : {}),
    });
  } catch { /* best-effort: the in-memory baseline still guards this run */ }
}
function groupListOrNull(memberships, label) {
  loadBaseline();
  if (!Array.isArray(memberships)) {
    console.error(`[wom] ${label}: response carried no memberships list - treating as a failed fetch`);
    return null;
  }
  if (memberships.length === 0) {
    console.error(`[wom] ${label}: group size 0 vs last good ${lastGroupSize} - treating as a failed fetch`);
    return null;
  }
  const n = memberships.length;
  if (lastGroupSize === 0) {
    lastGroupSize = n;
    saveBaseline();
    return memberships;
  }
  const drop = lastGroupSize - n;
  const tolerance = Math.max(5, Math.ceil(lastGroupSize * 0.10));
  if (drop > tolerance) {
    // Suspicious shrink: refuse unless the owner overrode it, or a
    // previous refused read of the SAME size is old enough to count
    // as an independent agreement.
    if (pendingAccept === n) {
      console.warn(`[wom] ${label}: group size ${n} accepted by owner override (baseline was ${lastGroupSize})`);
      lastGroupSize = n;
      pendingShrink = null;
      pendingAccept = null;
      saveBaseline();
      return memberships;
    }
    const now = Date.now();
    if (pendingShrink && pendingShrink.size === n && now - pendingShrink.at >= SHRINK_CONFIRM_MS) {
      console.warn(`[wom] ${label}: group size ${n} confirmed by two agreeing reads; new baseline (was ${lastGroupSize})`);
      lastGroupSize = n;
      pendingShrink = null;
      saveBaseline();
      return memberships;
    }
    if (!pendingShrink || pendingShrink.size !== n) {
      pendingShrink = { size: n, at: now };
      saveBaseline();
    }
    console.error(`[wom] ${label}: group size ${n} vs last good ${lastGroupSize} - drop of ${drop} exceeds tolerance ${tolerance}; treating as a failed fetch until a second read agrees`);
    return null;
  }
  // Growth, same size, or a drop inside tolerance: accept and let
  // the baseline follow the accepted read (and only accepted ones).
  if (n !== lastGroupSize || pendingShrink) {
    lastGroupSize = n;
    pendingShrink = null;
    saveBaseline();
  }
  return memberships;
}

// The clan's WOM group membership, as display names. One paced, limiter-
// gated GET; returns null on any failure so callers keep their last list.
async function getGroupMembers(groupId) {
  if (!groupId) return null;
  return paced(async () => {
    try {
      const res = await womFetch('GET', `/groups/${encodeURIComponent(groupId)}`);
      if (!res.ok) return null;
      const group = await res.json();
      const memberships = groupListOrNull(group && group.memberships, 'group members');
      if (!memberships) return null;
      const names = [];
      for (const m of memberships) {
        const name = m.player && (m.player.displayName || m.player.username);
        if (name) names.push(name);
      }
      return names;
    } catch (err) {
      console.warn('WOM group lookup failed:', err.message);
      return null;
    }
  });
}

// Same single group read as getGroupMembers, but keeps each
// member's WOM player id beside the display name: [{ name, playerId }]
// (playerId null when the payload carries none). A player id is
// stable across in-game renames, so id-keyed callers (the WOM sync
// removal alert) can still recognise a departed player after they
// rename. Same paced GET and the same empty-group guard - callers
// that need ids use this INSTEAD of getGroupMembers, never as well,
// so the API volume is unchanged.
async function getGroupMemberIds(groupId) {
  if (!groupId) return null;
  return paced(async () => {
    try {
      const res = await womFetch('GET', `/groups/${encodeURIComponent(groupId)}`);
      if (!res.ok) return null;
      const group = await res.json();
      const memberships = groupListOrNull(group && group.memberships, 'group member ids');
      if (!memberships) return null;
      const out = [];
      for (const m of memberships) {
        const name = m.player && (m.player.displayName || m.player.username);
        if (!name) continue;
        const playerId = typeof m.playerId === 'number' ? m.playerId
          : (m.player && typeof m.player.id === 'number' ? m.player.id : null);
        out.push({ name, playerId });
      }
      return out;
    } catch (err) {
      console.warn('WOM group lookup failed:', err.message);
      return null;
    }
  });
}

// Same group read as getGroupMembers, but keeps the dates the tenure
// ledger seeds from (src/ranks/tenure.js): the synced in-game join date when
// present, else the WOM group membership creation date.
async function getGroupMemberships(groupId) {
  if (!groupId) return null;
  return paced(async () => {
    try {
      const res = await womFetch('GET', `/groups/${encodeURIComponent(groupId)}`);
      if (!res.ok) return null;
      const group = await res.json();
      const memberships = groupListOrNull(group && group.memberships, 'group memberships');
      if (!memberships) return null;
      const out = [];
      for (const m of memberships) {
        const name = m.player && (m.player.displayName || m.player.username);
        if (name) {
          out.push({
            name,
            createdAt: m.createdAt || null,
            clientSyncJoinedAt: m.clientSyncJoinedAt || null,
          });
        }
      }
      return out;
    } catch (err) {
      console.warn('WOM group lookup failed:', err.message);
      return null;
    }
  });
}

// The group's competitions (staff create them on Wise Old Man). Returns
// the raw list, or null on failure so callers keep their last good data.
async function getGroupCompetitions(groupId) {
  if (!groupId) return null;
  return paced(async () => {
    try {
      const res = await womFetch('GET', `/groups/${encodeURIComponent(groupId)}/competitions`);
      if (!res.ok) return null;
      const list = await res.json();
      return Array.isArray(list) ? list : null;
    } catch (err) {
      console.warn('WOM group competitions lookup failed:', err.message);
      return null;
    }
  });
}

async function getCompetition(competitionId) {
  if (competitionId == null) return null;
  return paced(async () => {
    try {
      const res = await womFetch('GET', `/competitions/${encodeURIComponent(competitionId)}`);
      if (!res.ok) return null;
      return await res.json();
    } catch (err) {
      console.warn('WOM competition lookup failed:', err.message);
      return null;
    }
  });
}

// ---- Player gains (WOM deltas) ----
// WOM computes day/week/month/year gains from its own snapshot
// history. Normalized once at fetch time and kept in a small
// file cache: the gains card reads fresh entries (1h TTL), the
// clan board reads totals at any age, and the daily sync job
// keeps both warm.
const GAINS_PERIODS = ['day', 'week', 'month', 'year'];
const GAINS_FILE = path.join(__dirname, '..', '..', 'data', 'wom-gains.json');
const GAINS_TTL_MS = HOUR_MS;

function loadGains() {
  if (pendingGains) return pendingGains;
  // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
  const parsed = store.loadJsonPlain(GAINS_FILE, () => null);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function writeGainsNow(gains) {
  try {
    fs.mkdirSync(path.dirname(GAINS_FILE), { recursive: true });
    atomicWrite(GAINS_FILE, gains);
  } catch { /* cache only: a failed write just means a refetch next time */ }
}

function persistGains(gains) {
  if (batchDepth > 0) { pendingGains = gains; return; }
  writeGainsNow(gains);
}

function normalizeGains(json) {
  const d = (json && json.data) || {};
  const title = (k) => k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const skills = [];
  let totalXp = 0;
  for (const [key, v] of Object.entries(d.skills || {})) {
    const g = v && v.experience ? v.experience.gained : null;
    if (typeof g !== 'number') continue;
    if (key === 'overall') { totalXp = Math.max(0, g); continue; }
    if (g > 0) {
      skills.push({
        skill: key === 'runecrafting' ? 'runecraft' : key,
        name: title(key), xp: g,
      });
    }
  }
  skills.sort((a, b) => b.xp - a.xp);
  const bosses = [];
  let totalKc = 0;
  for (const [key, v] of Object.entries(d.bosses || {})) {
    const g = v && v.kills ? v.kills.gained : null;
    if (typeof g !== 'number' || g <= 0) continue;
    bosses.push({ metric: key, name: title(key), kc: g });
    totalKc += g;
  }
  bosses.sort((a, b) => b.kc - a.kc);
  return {
    totalXp, totalKc, skills, bosses,
    startsAt: json.startsAt || null, endsAt: json.endsAt || null,
  };
}

// One player's normalized gains for a period: fresh file entry
// when under the TTL, else one paced live call. A failed call
// serves the stale entry rather than nothing.
async function getPlayerGains(username, period) {
  if (!GAINS_PERIODS.includes(period)) return null;
  const key = String(username || '').toLowerCase().trim();
  if (!key) return null;
  const store = loadGains();
  const hit = store[key] && store[key][period];
  if (hit && Date.now() - hit.at < GAINS_TTL_MS) return hit.data;
  return paced(async () => {
    try {
      const res = await womFetch('GET', `/players/${encodeURIComponent(key)}/gained?period=${period}`);
      if (res.status === 404) return null;
      if (!res.ok) return hit ? hit.data : null;
      const data = normalizeGains(await res.json());
      const fresh = loadGains();
      if (!fresh[key]) fresh[key] = {};
      fresh[key][period] = { at: Date.now(), data };
      persistGains(fresh);
      return data;
    } catch (err) {
      console.warn(`WOM gains lookup failed for ${key}:`, err.message);
      return hit ? hit.data : null;
    }
  });
}

// Synchronous totals read for board rendering, any cache age.
// { xp, kc } | null when the player has no cached gains.
function getGainsTotals(username, period) {
  const store = loadGains();
  const hit = store[String(username || '').toLowerCase().trim()];
  const e = hit && hit[period];
  if (!e || !e.data) return null;
  return { xp: e.data.totalXp || 0, kc: e.data.totalKc || 0 };
}

// Ask WOM to refresh a player's snapshot from the hiscores
// (POST /players/:username, the update/track endpoint). True
// when WOM accepted it. The response seeds the stats cache, so
// every WOM-fed card gets the fresher numbers, not just gains.
// This used to POST /players/update with a JSON body, an
// endpoint that does not exist: every call 404'd, res.ok was
// false, and the daily sync reported 0/15 updated (Nov 2, 2026).
async function updatePlayer(username) {
  const key = String(username || '').toLowerCase().trim();
  if (!key) return false;
  return paced(async () => {
    try {
      // The update POST makes WOM re-fetch the hiscores server-side
      // and can be much slower than a read: it gets its own 30s
      // budget instead of the shared 15s one (Dec 15, 2026, E2).
      const res = await womFetch('POST', `/players/${encodeURIComponent(key)}`, undefined, { timeoutMs: 30000 });
      if (!res.ok) {
        console.warn(`WOM update rejected for ${key}: HTTP ${res.status}`);
        return false;
      }
      const player = await res.json().catch(() => null);
      const stats = player ? parseStats(player) : null;
      if (stats) {
        const fresh = loadCache();
        fresh[key] = { fetchedAt: Date.now(), stats };
        saveCache(fresh);
        vaultUpsert(key, stats, fresh[key].fetchedAt);
      }
      return true;
    } catch (err) {
      console.warn(`WOM update failed for ${key}:`, err.message);
      return false;
    }
  });
}

// Player search for the compare autocomplete: partial-name
// matches from Wise Old Man, paced and limiter-gated like every
// other live request. Returns display names; empty on any
// failure, because the autocomplete falls back to local names.
async function searchPlayers(username) {
  const q = String(username || '').trim();
  if (!q) return [];
  return paced(async () => {
    try {
      const res = await womFetch('GET', `/players/search?username=${encodeURIComponent(q)}&limit=25`);
      if (!res.ok) return [];
      const arr = await res.json().catch(() => null);
      if (!Array.isArray(arr)) return [];
      return arr
        .map((p) => p && (p.displayName || p.username))
        .filter((n) => typeof n === 'string' && n);
    } catch {
      return [];
    }
  });
}

module.exports = { pruneVault, getStats, getCachedStats, statsFetchedAt, kcStandings, skillStandings, cacheLookup, combatLevel, parseStats, getGroupMembers, getGroupMemberIds, getGroupMemberships, getGroupCompetitions, getCompetition, loadVault, mergedPlayers, vaultUpsert, getPlayerIdentity, getPlayerById, getPlayerGains, getGainsTotals, updatePlayer, searchPlayers, GAINS_PERIODS, CACHE_MS, NOTFOUND_MS, groupListOrNull, beginWriteBatch, endWriteBatch, _testGroupGuard: { reloadBaseline: () => { baselineLoaded = false; lastGroupSize = 0; pendingShrink = null; pendingAccept = null; loadBaseline(); }, state: () => ({ lastGroupSize, pendingShrink }) } };
