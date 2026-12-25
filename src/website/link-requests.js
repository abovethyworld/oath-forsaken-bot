// Website link requests: the site validates an RSN link (name
// shape, verified-owner claim, Wise Old Man existence) and drops
// one small JSON file per request into data/plugin-sync/
// link-requests/. This sweep re-validates each request against the
// live link store and applies it through the same serialized
// addRsn the Discord link flow uses, then deletes the file.
// Malformed files and names a plugin sync has since verified to
// someone else are dropped with a log line, never merged. The site
// used to write rsn-links.json directly; moving the write to a
// request drop keeps the website's access inside the sync store
// (security review F1, Nov 5 2026).
//
// A request may carry "quiet": true (the staff link endpoint on
// the site sends these when staff link a name for a member). A
// quiet request applies through linkRsnQuiet instead: the name is
// appended and the member's active name does not move. Absent or
// false keeps the addRsn behaviour above, unchanged.

const fs = require('fs');
const path = require('path');
const { addRsn, linkRsnQuiet, verifiedOwnerOf, otherLinkHolderOf } = require('../rsn-links');
const { RSN_SHAPE } = require('../membership');
const { DAY_MS } = require('../utils');

const REQ_DIR = path.join(__dirname, '..', '..', 'data', 'plugin-sync', 'link-requests');
const RSN_RE = RSN_SHAPE;

function drop(file, name, why) {
  console.error(`Link request merge: dropping ${name}: ${why}`);
  try { fs.unlinkSync(file); } catch { /* already gone */ }
}

// Requests older than this are dropped, not merged (Dec 9, 2026,
// website audit #4): the files carry requestedAt that nothing used
// to read, so a request queued just before a departure - or one
// that can never merge - sat in the folder retrying every minute
// forever. 24 hours is far past any legitimate queue wait.
const MAX_REQUEST_AGE_MS = DAY_MS;

// The deps are injectable for the smoke test, which drives the
// merge against a scratch folder with recording writers instead of
// the live link store. Production callers pass nothing (or
// { guild } from index.js, for the presence leg of the guard).
function mergeSiteLinkRequests(deps = {}) {
  const dir = deps.dir || REQ_DIR;
  const applyAdd = deps.addRsn || addRsn;
  const applyQuiet = deps.linkRsnQuiet || linkRsnQuiet;
  const ownerOf = deps.verifiedOwnerOf || verifiedOwnerOf;
  const holderOf = deps.otherLinkHolderOf || otherLinkHolderOf;
  const now = typeof deps.now === 'number' ? deps.now : Date.now();
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0; // no request folder yet = nothing pending
  }
  let merged = 0;
  const seenPairs = new Set();
  for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
    const file = path.join(dir, name);
    let req;
    try {
      req = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      drop(file, name, `unreadable (${e.message})`);
      continue;
    }
    const did = req && typeof req.discordId === 'string' ? req.discordId : '';
    const rsn = req && typeof req.rsn === 'string'
      ? req.rsn.replace(/\s+/g, ' ').trim()
      : '';
    if (!/^\d{5,25}$/.test(did) || !RSN_RE.test(rsn)) {
      drop(file, name, 'malformed discord id or RSN');
      continue;
    }
    // Expiry + duplicate hygiene (Dec 9, 2026): an identical
    // (member, RSN) request already handled in this sweep makes
    // this file a duplicate - drop it instead of re-applying.
    const pairKey = `${did}|${rsn.toLowerCase()}`;
    if (seenPairs.has(pairKey)) {
      drop(file, name, 'duplicate of a request already handled in this sweep');
      continue;
    }
    seenPairs.add(pairKey);
    let requestedAt = null;
    if (req && typeof req.requestedAt === 'number') requestedAt = req.requestedAt;
    else if (req && typeof req.requestedAt === 'string') {
      const parsed = Date.parse(req.requestedAt);
      if (!Number.isNaN(parsed)) requestedAt = parsed;
    }
    if (requestedAt !== null && now - requestedAt > MAX_REQUEST_AGE_MS) {
      drop(file, name, 'expired (older than 24h)');
      continue;
    }
    // Departed-target guard (Dec 9, 2026): a request for someone
    // who has left - standing 'left', an open cleanup case, or
    // provably absent from the guild - is dropped, never merged.
    // Merging one would un-park a leaver's link behind the cleanup
    // case's back. The guild leg only fires when a populated member
    // cache is at hand; the record legs always apply.
    try {
      const { isDepartedUser } = require('../actionable');
      if (isDepartedUser(did)) {
        drop(file, name, 'target has left (record, case, or departed registry)');
        continue;
      }
      const guild = deps.guild;
      const cache = guild && guild.members && guild.members.cache;
      if (cache && typeof cache.has === 'function' && cache.size > 0 && !cache.has(did)) {
        drop(file, name, 'target is not in the guild');
        continue;
      }
    } catch (e) {
      console.error(`Link request merge: departed check failed on ${name}:`, e.message);
    }
    const owner = ownerOf(rsn);
    if (owner && owner !== did) {
      drop(file, name, 'RSN is verified to another member');
      continue;
    }
    if (holderOf(rsn, did)) {
      drop(file, name, 'RSN is already linked to another member');
      continue;
    }
    try {
      if (req.quiet === true) applyQuiet(did, rsn);
      else applyAdd(did, rsn);
      fs.unlinkSync(file);
      merged++;
    } catch (e) {
      // Leave the file in place; the next sweep retries. The
      // failure is logged, never swallowed.
      console.error(`Link request merge: failed on ${name}:`, e.message);
    }
  }
  if (merged) console.log(`Link request merge: applied ${merged} site link request(s).`);
  return merged;
}

module.exports = { mergeSiteLinkRequests };
