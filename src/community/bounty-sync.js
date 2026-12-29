// Bounty pool sync: reads the public CSV export of the bounty sheet Master
// tab and swaps data/bounty-pool.json when it validates. On any failure the
// existing pool is left untouched and staff are told in the health channel.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { atomicWrite } = require('../store');

const POOL_FILE = path.join(__dirname, '..', '..', 'data', 'bounty-pool.json');
const TIERS = ['Easy', 'Medium', 'Hard', 'Extreme'];
const LANES = ['PvM', 'Skilling'];
const GENERATED_FROM = 'bounty sheet Master tab';

// Minimal RFC 4180 parser: quoted fields may hold commas, quotes ("") and newlines.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function readCurrentPool() {
  // Stage 5: through the store's snapshot read (STORE_BACKEND
  // aware), with the bundled copy as the same fallback as before.
  const parsed = require('../store').loadJsonPlain(POOL_FILE, () => null);
  if (parsed) return parsed;
  try {
    return require('./bounty-pool.json');
  } catch {
    return { generatedFrom: GENERATED_FROM, contracts: [] };
  }
}

// Pet set comes from the bundled pool: pet=true names without the word pet/pets.
const WORD_PET = /\bpets?\b/i;
let petNames = null;
function getPetNames() {
  if (!petNames) {
    petNames = new Set();
    try {
      for (const c of require('./bounty-pool.json').contracts || []) {
        if (c.pet && !WORD_PET.test(c.name)) petNames.add(String(c.name).toLowerCase());
      }
    } catch {}
  }
  return petNames;
}
function isPet(name) {
  return getPetNames().has(name.toLowerCase()) || WORD_PET.test(name);
}

// ---- Contract sets --------------------------------------------------
// A set contract pays on any one of a named set, and its poster
// shows the whole set side by side, not one member of it (the
// owner's ruling, Dec 28, 2026). The sheet carries one thumbnail
// per contract, so a contract's set is defined here, in code: the
// member names the contract pays on, each with the picture the
// poster draws for it. buildContracts attaches the set to the
// pool entry, so a sheet sync can never wipe it, and the names
// join the entry's proof targets (poolProofTargets below), so
// the proof set and the poster always name the same set.
//
// Any Hunter Pet: the four Hunter pets, by their real names as
// the owner named them off the wiki (Dec 28, 2026) - Baby
// Chinchompa, Herbi, Quetzin, and Mr McGroot. The Chompy chick
// is not a Hunter pet and is not in the set.
const CONTRACT_SETS = {
  'any hunter pet': [
    { name: 'Baby Chinchompa', image: 'https://oldschool.runescape.wiki/images/Baby_Chinchompa_%28grey%29.png?a3a4c' },
    { name: 'Herbi', image: 'https://oldschool.runescape.wiki/images/Herbi_%28follower%29.png?af968' },
    { name: 'Quetzin', image: 'https://oldschool.runescape.wiki/images/Quetzin_%28follower%29.png?ca338' },
    { name: 'Mr McGroot', image: 'https://oldschool.runescape.wiki/images/Mr_McGroot_%28follower%29.png?6cb7d' },
  ],
};

function contractSetFor(name) {
  const set = CONTRACT_SETS[String(name || '').toLowerCase()];
  return Array.isArray(set) && set.length ? set : null;
}

// The line a set contract's board post carries under its closes
// line, naming the set in the post's own words (the owner's
// wording, word for word, approved Dec 28, 2026). The post names
// the baby chinchompa "Baby Chin"; the proof set above keeps the
// real names.
const CONTRACT_SET_LINES = {
  'any hunter pet': 'Four pets can be earned by training Hunter: Baby Chin, Herbi, Quetzin, and Mr McGroot. Bring back any one of the four.',
};

function contractSetLineFor(name) {
  return CONTRACT_SET_LINES[String(name || '').toLowerCase()] || null;
}

const clean = (v) => (v == null ? '' : String(v).trim());

// Returns { contracts } or { error }.
function buildContracts(rows) {
  const contracts = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const name = clean(r[1]);
    if (!name) continue;
    const line = i + 1;
    const idRaw = clean(r[0]);
    const id = Number(idRaw);
    if (!/^\d+$/.test(idRaw) || !Number.isSafeInteger(id) || id < 1) return { error: `row ${line}: bad id "${idRaw}"` };
    const tier = clean(r[3]);
    if (!TIERS.includes(tier)) return { error: `row ${line}: bad tier "${tier}"` };
    const lane = clean(r[10]) || 'PvM';
    if (!LANES.includes(lane)) return { error: `row ${line}: bad lane "${lane}"` };
    const winRaw = clean(r[11]) || '1';
    const winners = Number(winRaw);
    if (!/^\d+$/.test(winRaw) || !Number.isSafeInteger(winners) || winners < 1) return { error: `row ${line}: bad winners "${winRaw}"` };
    const entry = {
      id,
      name,
      content: clean(r[2]),
      tier,
      thumbnail: clean(r[4]) || null,
      lane,
      winners,
      pet: isPet(name),
      blurb: clean(r[12]) || null,
      winLine: clean(r[13]) || null,
    };
    const set = contractSetFor(name);
    if (set) {
      entry.set = set;
      const setLine = contractSetLineFor(name);
      if (setLine) entry.setLine = setLine;
    }
    contracts.push(entry);
  }
  return { contracts };
}

async function fetchCsv() {
  const cfg = config.bounty || {};
  if (!cfg.sheetId || !cfg.masterGid) throw new Error('bounty sheet keys missing in config');
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(cfg.sheetId)}/export?format=csv&gid=${encodeURIComponent(cfg.masterGid)}`;
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (res.status !== 200) throw new Error(`sheet export answered HTTP ${res.status}`);
  return res.text();
}

// ---- Staff-added proof targets --------------------------------------
// The Bounty Controls proof target picker offers the names a pool
// entry carries: its name and its content (target). A staffer can
// add a further target for a contract (the owner's ruling,
// Dec 28, 2026: "Improve the system to allow that instead of
// making excuses"). The added target is written into the pool
// itself, through this module's write door - the same store the
// sheet sync fills (data/bounty-pool.json, swapped by
// atomicWrite) - as an addedTargets list on the contract's own
// entry, so the contract posts with it and it stays pickable for
// that contract from then on. A sheet sync carries the lists over
// by contract id (see syncBountyPool), so an added target
// survives the pool's own refresh.
function poolProofTargets(entry) {
  if (!entry) return [];
  const out = [];
  const setNames = Array.isArray(entry.set) ? entry.set.map((s) => s && s.name) : [];
  for (const t of [entry.name, entry.content, ...setNames, ...(Array.isArray(entry.addedTargets) ? entry.addedTargets : [])]) {
    const v = clean(t);
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

function writePool(pool) {
  atomicWrite(POOL_FILE, {
    generatedFrom: pool.generatedFrom || GENERATED_FROM,
    contracts: pool.contracts || [],
  });
}

// Add a proof target to a contract's pool entry. Answers
// { ok, added, target }: added false means the pool already held
// the target for this contract (under any casing), and target is
// the pool's own spelling of it.
function addPoolProofTarget(contractName, target) {
  const t = clean(target);
  if (!t) return { ok: false, error: 'empty target' };
  const pool = readCurrentPool();
  const entry = (pool.contracts || []).find(
    (c) => c.name.toLowerCase() === String(contractName || '').toLowerCase(),
  );
  if (!entry) return { ok: false, error: 'contract not in pool' };
  const held = poolProofTargets(entry).find((h) => h.toLowerCase() === t.toLowerCase());
  if (held) return { ok: true, added: false, target: held };
  entry.addedTargets = [...(Array.isArray(entry.addedTargets) ? entry.addedTargets : []), t];
  writePool(pool);
  return { ok: true, added: true, target: t };
}

// Take a staff-added target back off a contract's pool entry
// (the add door's other half; the live proof uses it to leave
// the pool as it found it). Only the addedTargets list is
// touched: a name or content the sheet itself carries is never
// removed here.
function removePoolProofTarget(contractName, target) {
  const t = clean(target).toLowerCase();
  if (!t) return { ok: false, error: 'empty target' };
  const pool = readCurrentPool();
  const entry = (pool.contracts || []).find(
    (c) => c.name.toLowerCase() === String(contractName || '').toLowerCase(),
  );
  if (!entry) return { ok: false, error: 'contract not in pool' };
  const list = Array.isArray(entry.addedTargets) ? entry.addedTargets : [];
  const next = list.filter((x) => clean(x).toLowerCase() !== t);
  if (next.length === list.length) return { ok: true, removed: false };
  entry.addedTargets = next;
  writePool(pool);
  return { ok: true, removed: true };
}

async function syncBountyPool(client) {
  const fail = async (error) => {
    console.error(`Bounty pool sync failed: ${error}`);
    if (client) {
      try {
        const { alertHealth } = require('../bot-health');
        await alertHealth(client, 'bounty-sync', `Bounty pool sync failed: ${error}. The current pool is unchanged.`);
      } catch {}
    }
    return { ok: false, error };
  };
  try {
    const text = await fetchCsv();
    const built = buildContracts(parseCsv(text));
    if (built.error) return await fail(built.error);
    const current = readCurrentPool();
    const currentCount = (current.contracts || []).length;
    if (built.contracts.length < currentCount / 2) {
      return await fail(`export has ${built.contracts.length} contracts against ${currentCount} in the pool (looks truncated)`);
    }
    // Staff-added proof targets ride over the swap by contract
    // id: the sheet is the pool's source for the contracts
    // themselves, but an added target is the pool's own record
    // and a sync does not wipe it.
    const addedById = new Map();
    for (const c of current.contracts || []) {
      if (Array.isArray(c.addedTargets) && c.addedTargets.length) addedById.set(c.id, c.addedTargets);
    }
    if (addedById.size) {
      for (const c of built.contracts) {
        const carried = addedById.get(c.id);
        if (carried) c.addedTargets = carried;
      }
    }
    const next = { generatedFrom: current.generatedFrom || GENERATED_FROM, contracts: built.contracts };
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      atomicWrite(POOL_FILE, next);
      console.log(`Bounty pool synced: ${built.contracts.length} contracts`);
    }
    return { ok: true, count: built.contracts.length };
  } catch (e) {
    return await fail(e.message || String(e));
  }
}

module.exports = { syncBountyPool, parseCsv, buildContracts, readCurrentPool, poolProofTargets, addPoolProofTarget, removePoolProofTarget, contractSetFor, contractSetLineFor };
